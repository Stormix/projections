"""Generated values (docs/design/generated-values.md): `basis()` records what a value was generated from,
`basis_digest()` names it, and `generations()` reuses a value the runner's generation store already holds for the same
declared path and basis, so equal inputs give byte-identical text. As the TypeScript, Rust, Go and C# SDKs do."""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Callable, Iterable, Mapping
from typing import Any, TypeVar

from ._canonical import canonical_json
from ._contract import MAX_BASIS_PART_BYTES, MAX_BASIS_PARTS
from ._exact_numbers import _decoded
from ._messages import _quoted, _say

Value = TypeVar("Value")

# A basis part's name: a letter, then up to 63 letters, digits, `_` or `-`.
_PART_NAME = re.compile(r"[A-Za-z][A-Za-z0-9_-]{0,63}\Z")


def sha256(text: str) -> str:
    """`sha256:` and the lowercase hex SHA-256 of `text`'s UTF-8 bytes."""
    return "sha256:" + hashlib.sha256(text.encode("utf-8", "surrogatepass")).hexdigest()


def basis(parts: Mapping[str, Any], *, verbatim: Iterable[str] = ("model",)) -> dict[str, str]:
    """A basis from what a value was generated from: each part hashed (a string as its UTF-8 bytes, anything else as its
    canonical JSON), except the parts named in `verbatim` (default `model`), kept as written so a change can say which
    model replaced which. Put in the source the model read, the prompt (with its examples and parameters) and, when a
    model change should count, the pinned model ID; never seeds, timestamps or credentials."""
    if not isinstance(parts, Mapping) or not 0 < len(parts) <= MAX_BASIS_PARTS:
        count = len(parts) if isinstance(parts, Mapping) else 0
        raise ValueError(_say("basis_part_count", maxBasisParts=MAX_BASIS_PARTS, count=count))
    kept = tuple(verbatim)
    result = {}
    for name, value in parts.items():
        if not isinstance(name, str) or not _PART_NAME.match(name):
            raise ValueError(_say("basis_part_name", name=_quoted(name)))
        if name in kept:
            if not isinstance(value, str) or not value or len(value.encode("utf-8", "surrogatepass")) > MAX_BASIS_PART_BYTES:
                raise ValueError(_say("basis_verbatim_part", name=name, maxBasisPartBytes=MAX_BASIS_PART_BYTES))
            result[name] = value
        else:
            result[name] = sha256(value if isinstance(value, str) else canonical_json(value))
    return result


def basis_digest(of: Mapping[str, str]) -> str:
    """A basis's digest: `sha256:` over its canonical JSON. With a declared path, the generation store's key."""
    return sha256(canonical_json(of))


class Generations:
    """Earlier generated values, by declared path and basis: the generation store's snapshot for this run."""

    def __init__(self, values: Mapping[tuple[str, str], Any] | None = None) -> None:
        self._values = dict(values or {})

    def __len__(self) -> int:
        """How many values the snapshot holds."""
        return len(self._values)

    @property
    def size(self) -> int:
        """How many values the snapshot holds."""
        return len(self._values)

    def get(self, path: str, of: Mapping[str, str]) -> Any:
        """The stored value for a declaration's `path` (its pattern, `*` segments and all) and a basis, or `None`."""
        return self._values.get((path, basis_digest(of)))

    def generate(self, path: str, of: Mapping[str, str], produce: Callable[[], Value]) -> Value:
        """The stored value for `path` and the basis `of` when there is one; otherwise `produce()`'s, generated now."""
        key = (path, basis_digest(of))
        return self._values[key] if key in self._values else produce()


def generations(request: Mapping[str, Any]) -> Generations:
    """The generation store's snapshot the request names (`request["generations"]["file"]`, JSON Lines of `{path, basis,
    value}`), or an empty one: the first run, `--regenerate`, or a runner that keeps no store. Never fails a run over
    the store: an unreadable snapshot is empty, and a damaged line is skipped, its value generated again."""
    values: dict[tuple[str, str], Any] = {}
    settings = request.get("generations") if isinstance(request, Mapping) else None
    file = settings.get("file") if isinstance(settings, Mapping) else None
    if isinstance(file, str) and file:
        try:
            with open(file, encoding="utf-8") as snapshot:
                text = snapshot.read()
        except (OSError, ValueError):
            text = ""
        for line in text.split("\n"):
            if not line.strip():
                continue
            try:
                entry = json.loads(line)
            except ValueError:
                continue
            if isinstance(entry, dict) and isinstance(entry.get("path"), str) and isinstance(entry.get("basis"), str) and "value" in entry:
                # As the extractor wrote it: the store holds what result() wrote ("Reserved forms").
                values[(entry["path"], entry["basis"])] = _decoded(entry["value"])
    return Generations(values)
