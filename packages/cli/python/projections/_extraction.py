"""The extraction `result()` writes: its items checked and in the Engine's order, and its fields."""

from collections.abc import Iterable, Mapping

from ._contract import DEFAULT_SCHEMA, PROTOCOL_VERSION
from ._messages import _article, _described, _quoted, _say
from ._subject import _with_subject

# An extraction's optional fields, besides its entities and relationships.
_OPTIONAL = ("metadata", "missingInputs", "presence", "presentation", "vocabularies", "volatile")
_PYTHONIC = {"missing_inputs": "missingInputs"}
_REQUIRED = {
    "entities": (("kind", "label"), "entity"),
    "relationships": (("kind", "from", "to"), "relationship"),
}


def _sort_key(identifier):
    # The Engine's order: UTF-16 code units, which big-endian UTF-16 bytes compare in.
    return identifier.encode("utf-16-be", "surrogatepass")


def _items(items, field):
    required, singular = _REQUIRED[field]
    listed = []
    if isinstance(items, Mapping):
        for key, item in items.items():
            if not isinstance(item, Mapping):
                raise TypeError(_say("item_not_object", field=field, key=_quoted(key), kind=_described(item)))
            if "id" in item and item["id"] != key:
                raise ValueError(_say("item_key_mismatch", field=field, key=_quoted(key), id=_quoted(item["id"])))
            listed.append({"id": key, **item})
    elif isinstance(items, (str, bytes)) or not isinstance(items, Iterable):
        raise TypeError(_say("items_not_collection", field=field, kind=_described(items)))
    else:
        for index, item in enumerate(items):
            if not isinstance(item, Mapping):
                raise TypeError(_say("item_not_object", field=field, key=index, kind=_described(item)))
            if "id" not in item:
                raise ValueError(_say("item_no_id", field=field, index=index))
            listed.append(dict(item))
    for item in listed:
        identifier = item["id"]
        if not isinstance(identifier, str) or not identifier:
            raise ValueError(_say("item_id_not_string", item=_article(singular).capitalize(), id=_quoted(identifier)))
        for name in required:
            if not isinstance(item.get(name), str):
                raise ValueError(_say("item_needs_field", item=singular, id=_quoted(identifier), field=name))
    return sorted(listed, key=lambda item: _sort_key(item["id"]))


def _named(item):
    """An item as a duplicate ID's message names it, as the Engine does: its label (a relationship without one, its
    endpoints), and where its first evidence is."""
    if item.get("label") is None and "from" in item:
        name = "{} \u2192 {}".format(_quoted(item["from"]), _quoted(item.get("to")))
    else:
        name = _quoted(item.get("label"))
    # Evidence is the runner's to check: a malformed one names nothing, rather than failing here.
    evidence = item.get("evidence")
    first = evidence[0] if isinstance(evidence, list) and evidence else None
    if not isinstance(first, dict) or not isinstance(first.get("source"), str):
        return name
    location = first.get("location")
    line = location.get("line") if isinstance(location, dict) else None
    # A whole number written as `3.0` is line 3, as the Engine reads it.
    if isinstance(line, float) and line.is_integer():
        line = int(line)
    return "{} ({}{})".format(name, first["source"], ":{}".format(line) if isinstance(line, int) else "")

def extraction(entities=(), relationships=(), *, schema=None, **fields):
    """The extraction `result()` writes, without writing it.

    `entities` and `relationships` are lists of dicts with an `id`, or dicts of
    them keyed by ID. Every entity needs `kind` and `label`; every relationship
    `kind`, `from` and `to`. `schema` is the domain schema (default `graph/v0`).
    `fields` adds the extraction's optional `metadata`, `volatile`,
    `presentation`, `vocabularies`, `presence` and `missingInputs` (or
    `missing_inputs`).
    When the extractor checked its subject (`request.subject_exists()`,
    `request.subject_matches()`), `presence` is filled in unless given:
    `absent` when none of the anchors exists, which fails if there are items,
    else `present`. The anchors it lacks are added to `missingInputs` when
    none exists, or when `presence` is given as `absent`: once one exists,
    those checked beside it aren't missing.
    """
    schema = DEFAULT_SCHEMA if schema is None else schema
    if not isinstance(schema, str) or "/" not in schema:
        raise ValueError(_say("schema_not_domain", defaultSchema=_quoted(DEFAULT_SCHEMA), schema=_quoted(schema)))
    document = {
        "protocolVersion": PROTOCOL_VERSION,
        "schema": schema,
        "entities": _items(entities, "entities"),
        "relationships": _items(relationships, "relationships"),
    }
    seen = {}
    for item in document["entities"] + document["relationships"]:
        if item["id"] in seen:
            first = _named(seen[item["id"]])
            raise ValueError(_say("duplicate_id", id=_quoted(item["id"]), first=first, second=_named(item)))
        seen[item["id"]] = item
    for name, value in fields.items():
        name = _PYTHONIC.get(name, name)
        if name not in _OPTIONAL:
            raise TypeError(_say("extraction_unknown_field", field=_quoted(name), fields=", ".join(_OPTIONAL)))
        if value is not None:
            document[name] = value
    return _with_subject(document)
