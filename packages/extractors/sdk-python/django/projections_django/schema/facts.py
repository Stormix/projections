"""The facts the Django helper reads from the initialized model registry, as typed values: each model the inputs keep,
with its table, columns, keys, indexes, constraints and relations as Django resolves them, and the convention facts a
team's conventions are made of.

The convention facts are structural: class names, method resolution orders, and the names of class attributes, declared
`Meta` options and field options, never their values. A running project can set any value from its settings,
environment or secrets, and an extraction never holds such a value unless a tool marks it safe or the definition opts
in."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from .constants import FACTS_VERSION


class FactsError(ValueError):
    """Facts this library can't read."""


def _required(value: dict, name: str) -> Any:
    if not isinstance(value, dict) or name not in value:
        raise FactsError(f"missing field `{name}`")
    return value[name]


def _text(value: dict, name: str) -> str:
    found = _required(value, name)
    if not isinstance(found, str):
        raise FactsError(f"`{name}` must be a string")
    return found


def _optional_text(value: dict, name: str) -> str | None:
    found = value.get(name)
    if found is not None and not isinstance(found, str):
        raise FactsError(f"`{name}` must be a string or null")
    return found


def _flag(value: dict, name: str) -> bool:
    found = _required(value, name)
    if not isinstance(found, bool):
        raise FactsError(f"`{name}` must be a boolean")
    return found


def _list(value: dict, name: str) -> list:
    found = _required(value, name)
    if not isinstance(found, list):
        raise FactsError(f"`{name}` must be a list")
    return found


def _texts(value: dict, name: str) -> list[str]:
    found = _list(value, name)
    if not all(isinstance(item, str) for item in found):
        raise FactsError(f"`{name}` must be a list of strings")
    return list(found)


def _columns(items: object, name: str) -> list[str]:
    """Columns as the helper writes them: a field Django has no column for (a composite primary key named in a
    constraint) is null, read as an empty name, which no `constrains` link is drawn to."""
    if not isinstance(items, list) or not all(item is None or isinstance(item, str) for item in items):
        raise FactsError(f"`{name}` must be a list of column names")
    return [item or "" for item in items]


def _groups(value: dict, name: str) -> list[list[str]]:
    return [_columns(group, name) for group in _list(value, name)]


def _object(value: dict, name: str) -> dict:
    found = _required(value, name)
    if not isinstance(found, dict):
        raise FactsError(f"`{name}` must be an object")
    return found


@dataclass
class Deconstructed:
    """How a field deconstructs."""

    #: The import path migrations write (`django.db.models.CharField`, `shop.fields.EncryptedTextField`).
    path: str
    #: The names of the options it was declared with, sorted. Never their values.
    options: list[str]

    @classmethod
    def from_value(cls, value: dict) -> Deconstructed:
        return cls(path=_text(value, "path"), options=_texts(value, "options"))


@dataclass
class Field:
    """One field with a column."""

    name: str
    column: str
    #: The field class's qualified name (`shop.fields.EncryptedTextField`).
    class_: str
    #: The field class's bases in method resolution order, by qualified name, without itself and `object`.
    bases: list[str]
    #: How the field deconstructs, as migrations write it, when it can.
    deconstructed: Deconstructed | None
    primary_key: bool
    unique: bool
    db_index: bool
    #: The column's data as the built-in draws it, its values serialized and defaults never evaluated.
    data: dict

    @classmethod
    def from_value(cls, value: dict) -> Field:
        deconstructed = value.get("deconstructed")
        return cls(
            name=_text(value, "name"),
            column=_text(value, "column"),
            class_=_text(value, "class"),
            bases=_texts(value, "bases"),
            deconstructed=None if deconstructed is None else Deconstructed.from_value(deconstructed),
            primary_key=_flag(value, "primaryKey"),
            unique=_flag(value, "unique"),
            db_index=_flag(value, "dbIndex"),
            data=_object(value, "data"),
        )

    def is_a(self, class_: str) -> bool:
        """Whether the field is of the class `class_` (a qualified name), or a subclass of it."""
        return self.class_ == class_ or class_ in self.bases

    def has_option(self, name: str) -> bool:
        """Whether the field was declared with the option `name` (`max_length`), as `deconstruct()` gives its options."""
        return self.deconstructed is not None and name in self.deconstructed.options


@dataclass
class Index:
    """One `Meta.indexes` index."""

    name: str
    #: Its columns: none for an index of expressions.
    columns: list[str]
    #: How Django deconstructs it, or `None` when it has no stable form.
    definition: Any
    #: Each column's order, `asc` or `desc`.
    orders: list[str]

    @classmethod
    def from_value(cls, value: dict) -> Index:
        return cls(
            name=_text(value, "name"),
            columns=_columns(_required(value, "columns"), "columns"),
            definition=_required(value, "definition"),
            orders=_texts(value, "orders"),
        )


@dataclass
class Constraint:
    """One `Meta.constraints` constraint."""

    name: str
    #: `unique`, `check` or `constraint` (another class).
    kind: str
    columns: list[str]
    #: How Django deconstructs it, or `None` when it has no stable form.
    definition: Any

    @classmethod
    def from_value(cls, value: dict) -> Constraint:
        return cls(
            name=_text(value, "name"),
            kind=_text(value, "type"),
            columns=_columns(_required(value, "columns"), "columns"),
            definition=_required(value, "definition"),
        )


@dataclass
class Pair:
    """A column of a relation and the column it references."""

    table: str
    column: str
    target_table: str
    target_column: str

    @classmethod
    def from_value(cls, value: dict) -> Pair:
        return cls(
            table=_text(value, "table"),
            column=_text(value, "column"),
            target_table=_text(value, "targetTable"),
            target_column=_text(value, "targetColumn"),
        )


@dataclass
class Target:
    """The model a relation targets."""

    model: str
    table: str
    #: Whether the inputs keep its app, so its table is drawn.
    selected: bool

    @classmethod
    def from_value(cls, value: dict) -> Target:
        return cls(model=_text(value, "model"), table=_text(value, "table"), selected=_flag(value, "selected"))


@dataclass
class Relation:
    """One foreign key or one-to-one field."""

    field: str
    #: Its columns.
    columns: list[str]
    #: The target's columns it references.
    references: list[str]
    #: Each column and the target column it references.
    pairs: list[Pair]
    target: Target
    #: Whether the database enforces it (`db_constraint`).
    database_constraint: bool
    #: What Django's ORM does when the target is deleted (`{"callable": "django.db.models.deletion.CASCADE"}`).
    on_delete: Any

    @classmethod
    def from_value(cls, value: dict) -> Relation:
        return cls(
            field=_text(value, "field"),
            columns=_texts(value, "columns"),
            references=_texts(value, "references"),
            pairs=[Pair.from_value(pair) for pair in _list(value, "pairs")],
            target=Target.from_value(_object(value, "target")),
            database_constraint=_flag(value, "databaseConstraint"),
            on_delete=_required(value, "onDelete"),
        )


@dataclass
class Model:
    """One concrete model and its table."""

    #: `app_label.ObjectName` (`shop.Order`).
    label: str
    app: str
    name: str
    #: The table's name, `db_table`, whether declared or derived.
    table: str
    #: The model class's qualified name (`shop.models.Order`).
    class_: str
    #: The model class's bases in method resolution order, by qualified name, without itself and `object`: the mixins
    #: and abstract models it inherits from (`shop.models.SoftDeleteModel`), and Django's own.
    bases: list[str]
    #: The names of the plain public class attributes of the model and its bases (constants and collections, not fields,
    #: managers, methods, classes or descriptors) whose nearest declaration is plain, sorted. Never their values.
    attributes: list[str]
    #: The names of the `Meta` options the model's own `Meta` declares, sorted: not one it inherits from an abstract
    #: parent's `Meta` or a `Meta` its own subclasses, and not a derived `db_table`. Never their values.
    declared: list[str]
    #: Each manager, by name, and its class's qualified name.
    managers: dict[str, str]
    managed: bool
    #: Whether Django created it, as it does a many-to-many relation's table.
    auto_created: bool
    tablespace: str | None
    comment: str | None
    #: Each field with a column, in declaration order.
    fields: list[Field]
    #: A composite primary key's columns (Django 5.2 `CompositePrimaryKey`).
    primary_key: list[str] | None
    #: Each `unique_together` group's columns.
    unique_together: list[list[str]]
    #: Each `index_together` group's columns (before Django 5.1).
    index_together: list[list[str]]
    indexes: list[Index]
    constraints: list[Constraint]
    #: Each foreign key and one-to-one field, in declaration order.
    relations: list[Relation]

    @classmethod
    def from_value(cls, value: dict) -> Model:
        managers = _object(value, "managers")
        if not all(isinstance(manager, str) for manager in managers.values()):
            raise FactsError("`managers` must name each manager's class")
        primary_key = value.get("primaryKey")
        if primary_key is not None:
            primary_key = _texts(value, "primaryKey")
        return cls(
            label=_text(value, "label"),
            app=_text(value, "app"),
            name=_text(value, "name"),
            table=_text(value, "table"),
            class_=_text(value, "class"),
            bases=_texts(value, "bases"),
            attributes=_texts(value, "attributes"),
            declared=_texts(value, "declared"),
            managers=dict(sorted(managers.items())),
            managed=_flag(value, "managed"),
            auto_created=_flag(value, "autoCreated"),
            tablespace=_optional_text(value, "tablespace"),
            comment=_optional_text(value, "comment"),
            fields=[Field.from_value(item) for item in _list(value, "fields")],
            primary_key=primary_key,
            unique_together=_groups(value, "uniqueTogether"),
            index_together=_groups(value, "indexTogether"),
            indexes=[Index.from_value(item) for item in _list(value, "indexes")],
            constraints=[Constraint.from_value(item) for item in _list(value, "constraints")],
            relations=[Relation.from_value(item) for item in _list(value, "relations")],
        )

    def inherits(self, class_: str) -> bool:
        """Whether the model inherits from the class `class_` (a qualified name, `shop.models.SoftDeleteModel`)."""
        return class_ in self.bases

    def field(self, name: str) -> Field | None:
        """The field named `name`."""
        return next((field for field in self.fields if field.name == name), None)

    def declares(self, option: str) -> bool:
        """Whether the model's own `Meta` declares the option `option` (`db_table`), rather than Django deriving it."""
        return option in self.declared

    def has_attribute(self, name: str) -> bool:
        """Whether the model or a base declares the plain class attribute `name` (`soft_delete = True`)."""
        return name in self.attributes


@dataclass
class Facts:
    """The facts of a Django project's model registry."""

    #: `django-models/v0`.
    version: str = FACTS_VERSION
    #: Django's version (`5.2.1`).
    django: str = ""
    #: Python's version (`3.12.4`).
    python: str = ""
    #: The settings module.
    settings: str = ""
    #: The engine of the database alias whose backend gives column types (`django.db.backends.postgresql`).
    backend: str = ""
    #: The app labels `inputs.apps` keeps, sorted, or `None` for every app.
    apps: list[str] | None = None
    #: Each concrete model of the kept apps, auto-created many-to-many tables included, in the registry's order.
    models: list[Model] = field(default_factory=list)
    #: What the helper recorded as null because it has no stable form, each naming where it is.
    limitations: list[str] = field(default_factory=list)

    @classmethod
    def from_value(cls, value: object) -> Facts:
        """The facts the helper wrote; fails, saying why, on facts of another version or that this library can't read."""
        try:
            facts = cls._read(value)
        except FactsError as error:
            raise FactsError(f"The Django helper wrote facts this library can't read: {error}") from None
        if facts.version != FACTS_VERSION:
            raise FactsError(f"The Django helper wrote {facts.version} facts; this library reads {FACTS_VERSION}")
        return facts

    @classmethod
    def _read(cls, value: object) -> Facts:
        if not isinstance(value, dict):
            raise FactsError("the facts must be an object")
        apps = value.get("apps")
        if apps is not None:
            apps = _texts(value, "apps")
        return cls(
            version=_text(value, "facts"),
            django=_text(value, "django"),
            python=_text(value, "python"),
            settings=_text(value, "settings"),
            backend=_text(value, "backend"),
            apps=apps,
            models=[Model.from_value(item) for item in _list(value, "models")],
            limitations=_texts(value, "limitations"),
        )

    def model(self, label: str) -> Model | None:
        """The model labelled `label` (`shop.Order`), when the inputs keep its app."""
        return next((model for model in self.models if model.label == label), None)
