"""The facts of the initialized Django model registry: each model's table, columns, keys, indexes, constraints and
relations as Django resolves them, and the convention facts a team's conventions are made of. The library
(`projections_django.schema`) draws the database/v0 graph from them, so a team composes its own conventions on top
without running Django again.

The convention facts are an allowlist of structural facts: class names, method resolution orders, and the *names* of
class attributes, declared Meta options and field options. They never hold a value, since a running project can set any
value from its settings, its environment or its secrets, and an extraction never holds such a value unless a tool marks
it safe or the definition opts in."""

from projections_django_values import Unserializable, qualified, serialize, symbol


class Facts:
    def __init__(self):
        self.limitations = []

    def value(self, where, value, convert=serialize):
        """A value's stable serialization, or null and a limitation naming where it is when it has none."""
        try:
            return convert(value)
        except Unserializable as error:
            reason = str(error)
        except Exception as error:
            # Project code such as deconstruct() raised it; its message may include a memory address.
            reason = "serializing it raised " + qualified(type(error))
        self.limitations.append(where + " was recorded as null: " + reason)
        return None


def ancestors(cls):
    """A class's bases in method resolution order, by qualified name, without itself and `object`."""
    return [qualified(base) for base in cls.__mro__[1:] if base is not object]


# The types of a plain class attribute: a constant, or a collection, whose items aren't examined.
PLAIN = (type(None), str, bool, int, float, list, tuple, set, frozenset, dict)


def attributes(model):
    """The names of the plain public class attributes of a model and its bases (constants and collections, not fields,
    managers, methods, classes or descriptors), where the nearest declaration of each name is plain. Never their values."""
    seen, found = set(), []
    for cls in model.__mro__:
        for name, value in vars(cls).items():
            if name.startswith("_") or name in seen:
                continue
            seen.add(name)
            if type(value) in PLAIN:
                found.append(name)
    return sorted(found)


# The names of the Meta options each model class's own Meta declares, recorded as Django creates the class (see
# `record_declared_meta`): Django keeps no reference to a model's own Meta, and its `original_attrs` also holds what a
# model inherits from an abstract parent's Meta, or from a parent Meta its own subclasses.
DECLARED_META = {}


def record_declared_meta():
    """Records, as each model class is created, the names of the Meta options its own Meta declares, by Django's
    names for them (`DEFAULT_NAMES`). Installed before `django.setup()` imports the models; it changes nothing Django
    does."""
    from django.db.models.base import ModelBase
    from django.db.models.options import DEFAULT_NAMES
    create = ModelBase.__new__

    def recording(cls, name, bases, attrs, **kwargs):
        meta = attrs.get("Meta")
        names = sorted(option for option in vars(meta) if option in DEFAULT_NAMES) if meta is not None else []
        model = create(cls, name, bases, attrs, **kwargs)
        DECLARED_META[model] = names
        return model

    ModelBase.__new__ = staticmethod(recording)


def declared(model):
    """The names of the Meta options the model's own Meta declares, without those it inherits; none for a model
    without a Meta of its own."""
    return DECLARED_META.get(model, [])


def columns(model, names):
    return [model._meta.get_field(name.lstrip("-")).column for name in names]


def model_facts(facts, model, connection):
    """A model's table, its columns and the keys, indexes and constraints declared on it."""
    from django.db.models import NOT_PROVIDED
    opts = model._meta
    result = {
        "label": opts.label, "app": opts.app_label, "name": opts.object_name, "table": opts.db_table,
        "class": qualified(model), "bases": ancestors(model), "attributes": attributes(model),
        "declared": declared(model),
        "managers": {manager.name: qualified(type(manager)) for manager in opts.managers},
        "managed": opts.managed, "autoCreated": bool(opts.auto_created),
        "tablespace": opts.db_tablespace or None,
        "comment": getattr(opts, "db_table_comment", "") or None,
        "fields": [],
    }
    for field in opts.local_fields:
        if not field.column:
            continue
        try:
            data = column(facts, opts.label + "." + field.name, field, connection, NOT_PROVIDED)
        except Exception as error:
            raise RuntimeError(opts.label + "." + field.name + ": " + str(error)) from error
        result["fields"].append({
            "name": field.name, "column": field.column, "class": qualified(type(field)),
            "bases": ancestors(type(field)), "deconstructed": deconstructed(field),
            "primaryKey": bool(field.primary_key), "unique": bool(field.unique), "dbIndex": bool(field.db_index),
            "data": data,
        })
    try:
        result.update(declared_keys(facts, model))
    except Exception as error:
        raise RuntimeError(opts.label + ": " + str(error)) from error
    return result


def deconstructed(field):
    """How a field deconstructs, as migrations write it: its import path and the names of the options it was declared
    with, never their values."""
    try:
        _, path, _, kwargs = field.deconstruct()
    except Exception:
        return None
    return {"path": path, "options": sorted(kwargs)}


def column(facts, where, field, connection, NOT_PROVIDED):
    """A column's data, its defaults serialized, never evaluated."""
    params = field.db_parameters(connection)
    db_default = getattr(field, "db_default", NOT_PROVIDED)
    data = {
        "type": field.get_internal_type(),
        "databaseType": params.get("type"), "nullable": field.null,
        "primaryKey": field.primary_key, "unique": field.unique,
        "maxLength": field.max_length, "autoCreated": field.auto_created,
        "hasDefault": field.has_default(),
        "default": field.default if field.has_default() else None,
        "dbDefault": db_default if db_default is not NOT_PROVIDED else None,
        "precision": getattr(field, "max_digits", None),
        "scale": getattr(field, "decimal_places", None),
        "autoNow": getattr(field, "auto_now", False),
        "autoNowAdd": getattr(field, "auto_now_add", False),
        "comment": getattr(field, "db_comment", None),
        "collation": params.get("collation"), "check": params.get("check"),
        "tablespace": field.db_tablespace or None,
        "generated": field.expression if getattr(field, "generated", False) else None,
        "persisted": getattr(field, "db_persist", None),
    }
    return {key: facts.value(where + " " + key, value) for key, value in sorted(data.items())}


def declared_keys(facts, model):
    """A model's composite primary key, unique_together, index_together, indexes and constraints."""
    opts = model._meta
    keys = {"primaryKey": None, "uniqueTogether": [], "indexTogether": [], "indexes": [], "constraints": []}
    # Django 5.2 CompositePrimaryKey has no physical column of its own.
    if getattr(opts.pk, "field_names", None):
        keys["primaryKey"] = columns(model, opts.pk.field_names)
    for group in opts.unique_together:
        keys["uniqueTogether"].append(columns(model, group))
    for group in getattr(opts, "index_together", ()):
        keys["indexTogether"].append(columns(model, group))
    for index in opts.indexes:
        _, args, kwargs = index.deconstruct()
        kwargs.pop("name", None)
        kwargs.pop("fields", None)
        keys["indexes"].append({
            "name": index.name, "columns": columns(model, index.fields),
            "definition": facts.value(opts.label + "." + index.name + " definition", (index, args, kwargs), definition),
            "orders": ["desc" if name.startswith("-") else "asc" for name in index.fields],
        })
    for item in opts.constraints:
        _, args, kwargs = item.deconstruct()
        kwargs.pop("name", None)
        kwargs.pop("fields", None)
        fields = columns(model, getattr(item, "fields", ()))
        kind = "unique" if item.__class__.__name__ == "UniqueConstraint" else "check" if item.__class__.__name__ == "CheckConstraint" else "constraint"
        keys["constraints"].append({
            "name": item.name, "type": kind, "columns": fields,
            "definition": facts.value(opts.label + "." + item.name + " definition", (item, args, kwargs), definition),
        })
    return keys


def definition(deconstructed):
    item, args, kwargs = deconstructed
    return serialize({"class": symbol(type(item)), "args": args, "options": kwargs})


def relations(facts, model, models, registry):
    """The foreign keys and ORM-only relations of a model to other tables, each with the model and table it targets
    and whether that model is among `models` (a model of another app isn't, when inputs.apps keeps some)."""
    found = []
    for field in model._meta.local_fields:
        if not field.is_relation or not field.many_to_one and not field.one_to_one:
            continue
        pairs = field.related_fields
        target = pairs[0][1].model if pairs else field.remote_field.model
        if target not in registry:
            raise ValueError("Relation target missing from Django registry: " + str(target))
        found.append({
            "field": field.name,
            "columns": [local.column for local, _ in pairs],
            "references": [remote.column for _, remote in pairs],
            "pairs": [{"table": local.model._meta.db_table, "column": local.column,
                       "targetTable": remote.model._meta.db_table, "targetColumn": remote.column}
                      for local, remote in pairs],
            "target": {"model": target._meta.label, "table": target._meta.db_table, "selected": target in models},
            "databaseConstraint": getattr(field, "db_constraint", False),
            "onDelete": facts.value(model._meta.label + "." + field.name + " onDelete", field.remote_field.on_delete),
        })
    return found
