"""The core of the `django-schema` built-in, public so a team composes its own Django conventions on top of it rather than
fork it: the tables, columns, keys, indexes, constraints and relations of a Django project's initialized model registry,
as `database/v0`.

The helper (`helper/django_schema.py`), run with the project's own Python, calls `django.setup()` with database access
blocked and writes the registry's `Facts`: each concrete `Model` of the apps the inputs keep, with its `Field`s, `Index`es,
`Constraint`s and `Relation`s as Django resolves them, and the convention facts a team's conventions are made of: the
model's class and bases (its mixins), the names of its plain class attributes and of the `Meta` options it declares, its
managers, and each field's class, bases and the names of its options. The convention facts are structural, never
values: a running project can take any value from its settings, environment or secrets.

The built-in is `defaults`, a composition of named stages over a `Schema`, each made by its factory: `tables_stage`
(`STAGE_TABLES`) draws each table, its columns and their own keys, `constraints_stage` (`STAGE_CONSTRAINTS`) the keys,
indexes and constraints a model declares, `relations_stage` (`STAGE_RELATIONS`) its foreign keys and `metadata_stage`
(`STAGE_METADATA`) the metadata. None of them takes a setting: the definition's inputs, read once into `Options`, say how
`read` runs the helper. A team's convention is a stage of its own that reads the same facts: a custom field type, a
soft-delete mixin, a table naming rule. `main` runs a composition as an extractor:

    from projections import Stage
    from projections_django.schema import STAGE_TABLES, column_id, defaults, main, table_id


    def conventions(schema):
        # `shop.fields.EncryptedTextField` columns hold ciphertext, and `SoftDeleteModel` tables keep deleted rows.
        for model in schema.facts.models:
            for field in model.fields:
                column = schema.graph.entity(column_id(model.table, field.column))
                if field.is_a("shop.fields.EncryptedTextField") and column is not None:
                    column["data"]["encrypted"] = True
            table = schema.graph.entity(table_id(model.table))
            if model.inherits("shop.models.SoftDeleteModel") and table is not None:
                table["data"]["softDelete"] = "deleted_at"


    main(lambda options: defaults(options).after(STAGE_TABLES, Stage("conventions", conventions)))
"""

from __future__ import annotations

from typing import Any, Callable

from projections import Pipeline, Stage

from .._failure import Failure, report
from .constants import (
    AUTHORITATIVE,
    AUTHORITY,
    COLUMN,
    CONSTRAINS,
    CONSTRAINT,
    CONTAINS,
    EVIDENCE,
    EXTRACTOR,
    FACTS_VERSION,
    FOREIGN_KEY,
    FRAMEWORK,
    LIMITATIONS,
    REFERENCES,
    RELATION,
    SCHEMA,
    STAGE_CONSTRAINTS,
    STAGE_METADATA,
    STAGE_RELATIONS,
    STAGE_TABLES,
    TABLE,
)
from .drawing import Graph, Schema, column_id, constraint_id, edge_id, identity, table_id
from .facts import Constraint, Deconstructed, Facts, FactsError, Field, Index, Model, Pair, Relation, Target
from .options import Options, options
from .pipeline import (
    column,
    constraints,
    constraints_stage,
    defaults,
    metadata,
    metadata_stage,
    relations,
    relations_stage,
    table,
    tables,
    tables_stage,
)
from .read import Read, read, settings_exist

__all__ = [
    "AUTHORITATIVE",
    "AUTHORITY",
    "COLUMN",
    "CONSTRAINS",
    "CONSTRAINT",
    "CONTAINS",
    "EVIDENCE",
    "EXTRACTOR",
    "FACTS_VERSION",
    "FOREIGN_KEY",
    "FRAMEWORK",
    "LIMITATIONS",
    "REFERENCES",
    "RELATION",
    "SCHEMA",
    "STAGE_CONSTRAINTS",
    "STAGE_METADATA",
    "STAGE_RELATIONS",
    "STAGE_TABLES",
    "TABLE",
    "Constraint",
    "Deconstructed",
    "Facts",
    "FactsError",
    "Failure",
    "Field",
    "Graph",
    "Index",
    "Model",
    "Options",
    "Pair",
    "Pipeline",
    "Read",
    "Relation",
    "Schema",
    "Stage",
    "Target",
    "build",
    "collect",
    "column",
    "column_id",
    "constraint_id",
    "constraints",
    "constraints_stage",
    "defaults",
    "edge_id",
    "identity",
    "main",
    "metadata",
    "metadata_stage",
    "options",
    "read",
    "relations",
    "relations_stage",
    "settings_exist",
    "table",
    "table_id",
    "tables",
    "tables_stage",
]

#: What makes a composition from the definition's `Options`: `defaults`, or a team's on top of it.
Compose = Callable[[Options], Pipeline]

# An extraction's fields besides its schema, entities and relationships, which `result()` writes as given.
_FIELDS = ("metadata", "missingInputs", "presence", "vocabularies", "volatile")


def build(facts: Facts, pipeline: Pipeline) -> dict[str, Any]:
    """The extraction `pipeline` draws from `facts`."""
    schema = Schema(facts)
    pipeline.run(schema)
    return schema.into_extraction()


def collect(request: Any, compose: Compose = defaults) -> dict[str, Any]:
    """The extraction `compose(options)` draws from the model registry of the Django project the definition names, at
    the revision `request` examines, as the built-in reads it, the definition's inputs read into `Options` first: a
    pre-exported snapshot (`Options.snapshot`) as it is, and an empty extraction for a revision without the settings
    module."""
    read_options = options(request.definition)
    pipeline = compose(read_options)
    found = read(request, read_options)
    if found.extraction is not None:
        return found.extraction
    return build(Facts.from_value(found.facts), pipeline)


def main(compose: Compose = defaults) -> None:
    """Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout,
    or the failure report a `Failure` says. The built-in is `main(defaults)`."""
    import projections

    try:
        extraction = collect(projections.request, compose)
    except Exception as error:  # noqa: BLE001 - a failure the library reports is its own; any other, the SDK's
        report(error)
        return
    fields = {name: extraction[name] for name in _FIELDS if name in extraction}
    projections.result(extraction["entities"], extraction["relationships"], schema=extraction["schema"], **fields)
