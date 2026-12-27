"""Test helpers for extractors: a request for a fixture directory (`fixture_request`), a run with its own record of the
subject (`isolated`), golden files (`match_golden`), and the check for a pipeline composed on top of a built-in's
(`compose`). Test time, as `@githubnext/projections-sdk/extractor/testing` is for TypeScript."""

from __future__ import annotations

import copy
import json
import os
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any, TypeVar

from . import _subject
from ._canonical import canonical_json
from ._contract import PROTOCOL_VERSION
from ._extraction import _sort_key
from ._messages import _quoted, _say

__all__ = ["UPDATE_GOLDEN", "Composition", "compose", "fixture_request", "isolated", "match_golden"]

T = TypeVar("T")

#: The environment variable that makes `match_golden` write golden files rather than compare with them.
UPDATE_GOLDEN = "PROJECTIONS_UPDATE_GOLDEN"
# The deepest an extraction's JSON nests, counted from the document as depth zero, as the TypeScript harness allows.
_MAX_EXTRACTION_DEPTH = 50
# The largest number JSON may hold in an extraction: JavaScript's safe integers, as the schema's `$defs/number` bounds.
_MAX_SAFE = 2**53 - 1
# An item's fields, as the extraction schema closes them, and those each kind of item needs.
_ITEM_FIELDS = {
    "entities": (("id", "kind"), {"label", "labelFormat", "labelParts", "data", "previousIds", "evidence", "confidence"}),
    "relationships": (("id", "kind", "from", "to"), {"label", "labelFormat", "labelParts", "data", "previousIds", "evidence", "confidence"}),
}
_DOCUMENT_FIELDS = {"protocolVersion", "schema", "vocabularies", "entities", "relationships", "volatile", "presentation", "missingInputs", "presence", "metadata"}
_LABEL_FORMATS = ("code", "text")
_CONFIDENCE = ("authoritative", "derived", "inferred")


def fixture_request(root: str, *, inputs: Mapping[str, Any] | None = None, trusted: bool = False, id: str = "fixture") -> Any:  # noqa: A002 - the projection's `id`, as the protocol names it
    """A request for the revision in `root`, a fixture directory: what the runner would send an extractor for a copy of
    that revision, its files those under `root` (walked, so a fixture needs no Git repository). Pass it to the function
    your extractor's process runs, instead of reading stdin."""
    from . import Request

    absolute = os.path.abspath(root)
    definition = {"id": id, "extractor": {"command": ["python3"]}, "renderer": "graph", "inputs": dict(inputs or {})}
    return Request(
        {
            "protocolVersion": PROTOCOL_VERSION,
            "projection": {"id": id, "definition": definition},
            "repository": {"root": absolute, "checkout": absolute, "mode": "materialized"},
            "capabilities": {"trusted": trusted, "network": False},
        }
    )


def isolated(extract: Callable[[], T]) -> T:
    """Runs `extract` with its own record of which anchors of the subject (`request.subject_exists()`,
    `request.subject_matches()`) it found, as a fresh extractor process has: without it, a second extraction in one test
    process would count the first one's."""
    saved = copy.deepcopy(_subject._subject)
    _subject._subject.update(checked=False, found=False, missing=set())
    try:
        return extract()
    finally:
        _subject._subject.clear()
        _subject._subject.update(saved)


def match_golden(file: str, value: Any) -> None:
    """Checks `value` against the golden file `file` (JSON, two-space indented, ending in a newline), and fails, naming
    the file, when they differ or the file is missing. With `PROJECTIONS_UPDATE_GOLDEN=1` in the environment, it writes
    the file instead: review each difference before committing it."""
    text = json.dumps(value, indent=2, ensure_ascii=False) + "\n"
    if os.environ.get(UPDATE_GOLDEN) == "1":
        os.makedirs(os.path.dirname(os.path.abspath(file)), exist_ok=True)
        with open(file, "w", encoding="utf-8", newline="\n") as golden:
            golden.write(text)
        return
    try:
        with open(file, encoding="utf-8", newline="") as golden:
            expected = golden.read()
    except FileNotFoundError:
        raise AssertionError(f"No golden file {file}: run with {UPDATE_GOLDEN}=1 to write it, then review it") from None
    if expected != text:
        raise AssertionError(f"{file} differs from the value: if the change is intended, run with {UPDATE_GOLDEN}=1 and review the difference")


@dataclass(frozen=True)
class Composition:
    """What `compose` returns for the extension's own assertions: both extractions, checked and in ID order, and the IDs
    of the items the extension adds."""

    built_in: dict[str, Any]
    extraction: dict[str, Any]
    added: list[str]


def _depth(value: Any, depth: int = 0) -> None:
    if depth > _MAX_EXTRACTION_DEPTH:
        raise ValueError(f"Extraction JSON nesting exceeds {_MAX_EXTRACTION_DEPTH} levels")
    children = value.values() if isinstance(value, Mapping) else value if isinstance(value, list) else ()
    for child in children:
        _depth(child, depth + 1)


def _malformed(where: str) -> ValueError:
    return ValueError(f"Extraction is not well formed: {where}")


def _text(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _unique_texts(value: Any) -> bool:
    return isinstance(value, list) and all(_text(each) for each in value) and len(set(value)) == len(value)


def _position(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and 1 <= value <= _MAX_SAFE


def _check_numbers(value: Any, at: str) -> None:
    if isinstance(value, (int, float)) and not isinstance(value, bool) and abs(value) > _MAX_SAFE:
        raise _malformed(f"{at} is a number beyond ±{_MAX_SAFE}")
    children = value.items() if isinstance(value, Mapping) else enumerate(value) if isinstance(value, list) else ()
    for key, child in children:
        _check_numbers(child, f"{at}/{key}")


def _check_evidence(evidence: Any, at: str) -> None:
    if not isinstance(evidence, list):
        raise _malformed(f"{at} must be an array")
    for index, each in enumerate(evidence):
        where = f"{at}/{index}"
        if not isinstance(each, Mapping) or set(each) - {"kind", "source", "location"} or not (_text(each.get("kind")) and _text(each.get("source"))):
            raise _malformed(f"{where} must be an object with a kind and a source, and nothing else but a location")
        location = each.get("location")
        if location is not None and (
            not isinstance(location, Mapping)
            or set(location) - {"line", "column"}
            or not _position(location.get("line"))
            or ("column" in location and not _position(location["column"]))
        ):
            raise _malformed(f"{where}/location must be an object with a line, and a column, from 1")


def _check_item(item: Any, field: str, index: int) -> None:
    at = f"/{field}/{index}"
    needs, optional = _ITEM_FIELDS[field]
    if not isinstance(item, Mapping):
        raise _malformed(f"{at} must be an object")
    for name in needs:
        if not _text(item.get(name)):
            raise _malformed(f"{at}/{name} must be a nonblank string")
    unknown = sorted(set(item) - set(needs) - optional)
    if unknown:
        raise _malformed(f"{at} has no field {unknown[0]}")
    if field == "entities" and not isinstance(item.get("label"), str):
        raise _malformed(f"{at}/label must be a string")
    if "label" in item and not isinstance(item["label"], str):
        raise _malformed(f"{at}/label must be a string")
    if "labelFormat" in item and item["labelFormat"] not in _LABEL_FORMATS:
        raise _malformed(f"{at}/labelFormat must be code or text")
    parts = item.get("labelParts")
    if "labelParts" in item and (
        not isinstance(parts, list)
        or not parts
        or not all(
            isinstance(part, Mapping)
            and set(part) == {"text", "format"}
            and isinstance(part["text"], str)
            and part["text"]
            and part["format"] in _LABEL_FORMATS
            for part in parts
        )
    ):
        raise _malformed(f"{at}/labelParts must be runs of text, each with its format")
    if "data" in item and not isinstance(item["data"], Mapping):
        raise _malformed(f"{at}/data must be an object")
    if "previousIds" in item and not _unique_texts(item["previousIds"]):
        raise _malformed(f"{at}/previousIds must be distinct nonblank strings")
    if "evidence" in item:
        _check_evidence(item["evidence"], f"{at}/evidence")
    if "confidence" in item and item["confidence"] not in _CONFIDENCE:
        raise _malformed(f"{at}/confidence must be one of {', '.join(_CONFIDENCE)}")


def _check_extraction(document: Mapping[str, Any]) -> None:
    """`document` checked against the extraction schema's structure: its fields, closed, and its items'. The names of
    domain schemas and vocabularies, and their rules, are the Engine's to check."""
    unknown = sorted(set(document) - _DOCUMENT_FIELDS)
    if unknown:
        raise _malformed(f"an extraction has no field {unknown[0]}")
    version = document.get("protocolVersion")
    if isinstance(version, bool) or version != PROTOCOL_VERSION:
        raise _malformed(f"/protocolVersion must be {PROTOCOL_VERSION}")
    if not isinstance(document.get("schema"), str) or "/" not in document["schema"]:
        raise _malformed("/schema must name a domain schema")
    for field in ("entities", "relationships"):
        if not isinstance(document.get(field), list):
            raise _malformed(f"/{field} must be an array")
        for index, item in enumerate(document[field]):
            _check_item(item, field, index)
    if "vocabularies" in document and not _unique_texts(document["vocabularies"]):
        raise _malformed("/vocabularies must be distinct vocabulary names")
    if "volatile" in document and not (isinstance(document["volatile"], list) and all(isinstance(each, Mapping) for each in document["volatile"])):
        raise _malformed("/volatile must be an array of objects")
    if "presentation" in document and not (isinstance(document["presentation"], list) and all(isinstance(each, Mapping) for each in document["presentation"])):
        raise _malformed("/presentation must be an array of objects")
    if "missingInputs" in document and not _unique_texts(document["missingInputs"]):
        raise _malformed("/missingInputs must be distinct nonblank paths")
    if "metadata" in document and not isinstance(document["metadata"], Mapping):
        raise _malformed("/metadata must be an object")
    presence = document.get("presence")
    if "presence" in document and presence not in ("present", "absent"):
        raise _malformed("/presence must be present or absent")
    if presence == "absent" and (document["entities"] or document["relationships"] or not document.get("missingInputs")):
        raise _malformed("an absent extraction has no items, and names what is missing in /missingInputs")
    _check_numbers(document, "")


def _normalized(document: Any) -> dict[str, Any]:
    """`document` checked as an extraction and deep-copied, its items in ID order, so nothing the extractor holds is
    shared with it."""
    if not isinstance(document, Mapping):
        raise _malformed("an extraction is an object")
    canonical_json(document)
    _depth(document)
    _check_extraction(document)
    normalized = copy.deepcopy(dict(document))
    for field in ("entities", "relationships"):
        normalized[field] = sorted(normalized[field], key=lambda item: _sort_key(item["id"]))
    ids: set[str] = set()
    for item in normalized["entities"] + normalized["relationships"]:
        if item["id"] in ids:
            raise _malformed(f"two items have the id {_quoted(item['id'])}")
        ids.add(item["id"])
    claims: dict[str, str] = {}
    for field in ("entities", "relationships"):
        for item in normalized[field]:
            for previous in item.get("previousIds") or []:
                claimed = claims.get(previous)
                if previous in ids or (claimed is not None and claimed != field):
                    raise ValueError(_say("extension_ambiguous_previous_id", id=_quoted(previous)))
                claims[previous] = field
    drawn = {entity["id"] for entity in normalized["entities"]}
    for edge in normalized["relationships"]:
        if edge["from"] not in drawn or edge["to"] not in drawn:
            raise ValueError(f"Relationship {edge['id']} has an endpoint not drawn by the extraction")
    return normalized


def compose(
    built_in: Callable[[], Mapping[str, Any]],
    extend: Callable[[], Mapping[str, Any]],
    *,
    equivalent: Callable[[Mapping[str, Any], Mapping[str, Any]], bool] | None = None,
) -> Composition:
    """Checks that an extension, a pipeline composed on top of a built-in's, preserves every item the built-in draws,
    unchanged, keeps its schema and draws the same extraction when run again; returns both extractions and the items it
    adds, for the extension's own assertions. `built_in` and `extend` each run a fresh analysis and pipeline, each with
    its own record of the subject (`isolated`). `equivalent` is a documented built-in-specific exception to exact
    preservation, if any: whether an item the extension changed still counts as the built-in's."""
    # Checked and copied before the extension runs, which could change what the built-in's run shares with it.
    before = _normalized(isolated(built_in))
    drawn = isolated(extend)
    if not isinstance(drawn, Mapping) or before["schema"] != drawn.get("schema"):
        raise ValueError(_say("extension_changed_schema"))
    extended = _normalized(drawn)
    repeated = _normalized(isolated(extend))
    if canonical_json(extended) != canonical_json(repeated):
        raise ValueError(_say("extension_not_deterministic"))

    def same(old: Mapping[str, Any], new: Mapping[str, Any]) -> bool:
        if canonical_json(old) == canonical_json(new):
            return True
        return equivalent is not None and equivalent(copy.deepcopy(old), copy.deepcopy(new)) is True

    for field in ("entities", "relationships"):
        by_id = {item["id"]: item for item in extended[field]}
        for item in before[field]:
            found = by_id.get(item["id"])
            if found is None:
                raise ValueError(_say("extension_lost_item", id=item["id"]))
            if not same(item, found):
                raise ValueError(_say("extension_changed_item", id=item["id"]))
    existing = {item["id"] for item in before["entities"] + before["relationships"]}
    added = sorted((item["id"] for item in extended["entities"] + extended["relationships"] if item["id"] not in existing), key=_sort_key)
    return Composition(built_in=before, extraction=extended, added=added)
