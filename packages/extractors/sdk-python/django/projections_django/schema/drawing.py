"""The extraction a pipeline draws, and the drawing utilities its stages share, so an extension's items read like the
built-in's.

The built-in's IDs, each part percent-encoded and the parts joined with `/`:

- a table: `table:<table>`;
- a column: `column:<table ID>/<column>`;
- a key, index or constraint: `constraint:<table ID>/<type>/<name>`, or, without a name, `<type>` and the JSON list of
  its columns;
- a relationship: `<kind>:<from>/<to>/<discriminator>`, the discriminator empty but for a foreign key's column links,
  which name the key.

Items an extension adds use kinds and ID prefixes of their own, so they never collide with these."""

from __future__ import annotations

from typing import Any

from projections import extraction

from .._failure import Failure
from .._values import json_text, percent
from .constants import AUTHORITATIVE, COLUMN, CONSTRAINS, CONSTRAINT, CONTAINS, EVIDENCE, SCHEMA, TABLE
from .facts import Facts, Model


def identity(kind: str, parts: list[str]) -> str:
    """An ID: `kind` and the percent-encoded `parts`, joined with `/`."""
    return f"{kind}:{'/'.join(percent(part) for part in parts)}"


def table_id(table: str) -> str:
    """The ID of the table `table`."""
    return identity(TABLE, [table])


def column_id(table: str, column: str) -> str:
    """The ID of the column `column` of the table `table`."""
    return identity(COLUMN, [table_id(table), column])


def constraint_id(table: str, kind: str, columns: list[str], name: str | None = None) -> str:
    """The ID of a key, index or constraint of the type `kind` on `table`: by its name, or without one by its columns."""
    discriminator = json_text(list(columns)) if name is None else name
    return identity(CONSTRAINT, [table_id(table), kind, discriminator])


def edge_id(kind: str, from_: str, to: str, discriminator: str) -> str:
    """The ID of a relationship of the kind `kind` from `from_` to `to`, told apart from another between them by
    `discriminator`."""
    return identity(kind, [from_, to, discriminator])


class Graph:
    """The entities and relationships drawn so far, by ID."""

    def __init__(self) -> None:
        self.entities: dict[str, dict[str, Any]] = {}
        self.relationships: dict[str, dict[str, Any]] = {}

    def add_entity(self, kind: str, id: str, label: str, data: dict, model: Model) -> None:
        """Draws the entity `id`, with Django's `_meta` of `model` as its evidence. An ID drawn already fails: two models
        share a table, or a model declares a key twice."""
        if id in self.entities:
            raise Failure(
                "Two models declare one table, column or key: give each its own name, or keep one's app out with "
                "inputs.apps",
                f"{model.label}: Ambiguous database identity {id}",
            )
        self.entities[id] = {
            "id": id,
            "kind": kind,
            "label": label,
            "data": data,
            "confidence": AUTHORITATIVE,
            "evidence": [{"kind": EVIDENCE, "source": model.label}],
        }

    def entity(self, id: str) -> dict[str, Any] | None:
        """The entity `id`, to change what it says."""
        return self.entities.get(id)

    def link(self, kind: str, from_: str, to: str, discriminator: str = "") -> str:
        """Draws a relationship of the kind `kind` from `from_` to `to` (`edge_id`), once, and returns its ID."""
        id = edge_id(kind, from_, to, discriminator)
        self.relationships.setdefault(
            id, {"id": id, "kind": kind, "from": from_, "to": to, "confidence": AUTHORITATIVE}
        )
        return id

    def constraint(
        self, model: Model, kind: str, columns: list[str], name: str | None = None, options: dict | None = None
    ) -> str:
        """Draws a key, index or constraint of the type `kind` on `model`'s table (`constraint_id`), with `options` in
        its data, its `contains` link from the table and a `constrains` link to each column. Returns its ID."""
        table = table_id(model.table)
        id = constraint_id(model.table, kind, columns, name)
        data = {"table": table, "type": kind, "columns": list(columns), "databaseName": name, **(options or {})}
        label = f"{kind} ({', '.join(columns)})" if name is None else name
        self.add_entity(CONSTRAINT, id, label, data, model)
        self.link(CONTAINS, table, id)
        for column in columns:
            if column:
                self.link(CONSTRAINS, id, column_id(model.table, column))
        return id


class Schema:
    """What a pipeline's stages share: the facts, the graph they draw and the metadata."""

    def __init__(self, facts: Facts) -> None:
        """A schema with nothing drawn from `facts` yet."""
        self.facts = facts
        self.graph = Graph()
        self.metadata: dict[str, Any] = {}

    def finish(self) -> None:
        """Called by the pipeline after its last stage: the graph is drawn already."""

    def into_extraction(self) -> dict[str, Any]:
        """The `database/v0` extraction drawn: entities and relationships in ID order, and the metadata."""
        entities = [self.graph.entities[id] for id in sorted(self.graph.entities)]
        relationships = [self.graph.relationships[id] for id in sorted(self.graph.relationships)]
        for entity in entities:
            if entity["kind"] == "column":
                kind = (entity.get("data") or {}).get("type")
                if not isinstance(kind, str) or not kind.strip() or "\0" in kind:
                    raise ValueError(f"Database column {json_text(entity['id'])} data.type must be a nonempty string")
        return extraction(entities, relationships, schema=SCHEMA, metadata=self.metadata)
