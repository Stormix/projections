"""Stages: the steps that draw the extraction from the facts. `defaults` is the `django-schema` built-in; an extension is
the defaults with stages of its own put before or after a named one, or one replaced."""

from __future__ import annotations

import copy

from projections import Pipeline, Stage

from .constants import (
    AUTHORITY,
    COLUMN,
    CONTAINS,
    FOREIGN_KEY,
    FRAMEWORK,
    LIMITATIONS,
    REFERENCES,
    RELATION,
    STAGE_CONSTRAINTS,
    STAGE_METADATA,
    STAGE_RELATIONS,
    STAGE_TABLES,
    TABLE,
)
from .drawing import Graph, Schema, column_id, table_id
from .facts import Field, Model
from .options import Options


def tables_stage() -> Stage:
    """The tables stage (`STAGE_TABLES`): each model's table, its columns and their own keys (`tables`)."""
    return Stage(STAGE_TABLES, tables)


def constraints_stage() -> Stage:
    """The constraints stage (`STAGE_CONSTRAINTS`): the keys, indexes and constraints each model declares
    (`constraints`)."""
    return Stage(STAGE_CONSTRAINTS, constraints)


def relations_stage() -> Stage:
    """The relations stage (`STAGE_RELATIONS`): each model's foreign keys and relations (`relations`)."""
    return Stage(STAGE_RELATIONS, relations)


def metadata_stage() -> Stage:
    """The metadata stage (`STAGE_METADATA`): the extraction's metadata (`metadata`)."""
    return Stage(STAGE_METADATA, metadata)


def defaults(options: Options | None = None) -> Pipeline:
    """The `django-schema` built-in: its stages, in order. None takes a part of the `Options`, which say how `read` runs
    the helper."""
    return Pipeline([tables_stage(), constraints_stage(), relations_stage(), metadata_stage()])


def tables(schema: Schema) -> None:
    """Draws each model's table, its columns, and each column's own key: its primary key, its unique key, or its index."""
    for model in schema.facts.models:
        table(schema.graph, model)


def table(graph: Graph, model: Model) -> None:
    """Draws `model`'s table, its columns and their single-column keys."""
    data = {
        "managed": model.managed,
        "autoCreated": model.auto_created,
        "tablespace": model.tablespace,
        "comment": model.comment,
    }
    graph.add_entity(TABLE, table_id(model.table), model.table, data, model)
    for field in model.fields:
        column(graph, model, field)


def column(graph: Graph, model: Model, field: Field) -> None:
    """Draws `field`'s column of `model`'s table, and its own key."""
    table = table_id(model.table)
    id = column_id(model.table, field.column)
    data = copy.deepcopy(field.data)
    data["table"] = table
    graph.add_entity(COLUMN, id, field.column, data, model)
    graph.link(CONTAINS, table, id)
    columns = [field.column]
    if field.primary_key:
        graph.constraint(model, "primary-key", columns)
    elif field.unique:
        graph.constraint(model, "unique", columns)
    if field.db_index and not field.unique:
        graph.constraint(model, "index", columns)


def constraints(schema: Schema) -> None:
    """Draws each model's composite primary key, `unique_together` and `index_together` groups, indexes and
    constraints."""
    for model in schema.facts.models:
        _declared(schema.graph, model)


def _declared(graph: Graph, model: Model) -> None:
    """Draws the keys, indexes and constraints `model` declares."""
    if model.primary_key is not None:
        graph.constraint(model, "primary-key", model.primary_key)
    for group in model.unique_together:
        graph.constraint(model, "unique", group)
    for group in model.index_together:
        graph.constraint(model, "index", group)
    for index in model.indexes:
        options = {"definition": copy.deepcopy(index.definition), "orders": list(index.orders)}
        graph.constraint(model, "index", index.columns, index.name, options)
    for constraint in model.constraints:
        options = {"definition": copy.deepcopy(constraint.definition)}
        graph.constraint(model, constraint.kind, constraint.columns, constraint.name, options)


def relations(schema: Schema) -> None:
    """Draws each model's foreign keys (`foreign-key`) and the relations only Django's ORM knows (`relation`, for
    `db_constraint=False`): a key and its links to the table and the columns it references. A key to a model whose app
    the inputs don't keep names its table, but links to none."""
    for model in schema.facts.models:
        for relation in model.relations:
            kind = FOREIGN_KEY if relation.database_constraint else RELATION
            options = {
                "target": table_id(relation.target.table),
                "references": list(relation.references),
                "databaseConstraint": relation.database_constraint,
                "onDelete": copy.deepcopy(relation.on_delete),
            }
            key = schema.graph.constraint(model, kind, relation.columns, None, options)
            if not relation.target.selected:
                continue
            schema.graph.link(REFERENCES, key, table_id(relation.target.table))
            for pair in relation.pairs:
                start = column_id(pair.table, pair.column)
                end = column_id(pair.target_table, pair.target_column)
                schema.graph.link(kind, start, end, key)


def metadata(schema: Schema) -> None:
    """Writes the metadata: the framework and its versions, the settings, the database backend and what the extraction
    is not (`LIMITATIONS`, the apps it keeps, and each value recorded as null)."""
    facts = schema.facts
    limitations = list(LIMITATIONS)
    if facts.apps is not None:
        limitations.append(
            f"Only the apps inputs.apps names ({', '.join(facts.apps)}); keys to other apps' tables name their table but "
            "link to none."
        )
    limitations.extend(sorted(facts.limitations))
    schema.metadata.update(
        {
            "framework": FRAMEWORK,
            "frameworkVersion": facts.django,
            "pythonVersion": facts.python,
            "authority": AUTHORITY,
            "settings": facts.settings,
            "backend": facts.backend,
            "limitations": limitations,
        }
    )
