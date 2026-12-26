"""Reading a definition's values as every built-in reads them, and the IDs they draw: the checks and their messages are
the Rust SDK's, so an input fails the same way whichever language reads it."""

from __future__ import annotations

import json
import os
from urllib.parse import quote

# What separates a path's directories on this platform: a backslash does only on Windows, and elsewhere is part of a name.
_SEPARATORS = ("/", "\\") if os.name == "nt" else ("/",)

# The characters a percent-encoded ID part keeps, besides ASCII letters, digits, `-`, `_`, `.` and `~`.
_KEPT = "!*'()"


class InputError(ValueError):
    """An input that isn't what it must be."""


def text(value: object, label: str) -> str:
    """`value` when it is a nonempty string without NULs, else `InputError` naming it as `label`."""
    if not isinstance(value, str):
        raise InputError(f"{label} must be a nonempty string")
    if not value.strip() or "\0" in value:
        raise InputError(f"{label} must be a nonempty string without NULs")
    return value


def given(definition: dict, name: str, fallback: str | None = None) -> str:
    """`inputs.<name>` of `definition` as `text` reads it, or `fallback` when it is missing or null."""
    value = (definition.get("inputs") or {}).get(name)
    if value is not None:
        return text(value, f"inputs.{name}")
    if fallback is None:
        raise InputError(f"inputs.{name} must be a nonempty string")
    return fallback


def relative_path(relative: str) -> str:
    """`relative`, a path that must stay within the repository, as a `/`-separated path without `.` segments (empty for
    the root itself); else `InputError`."""
    problem = InputError(f"Path must stay within the repository: {relative}")
    drive = os.name == "nt" and relative[1:2] == ":"
    if "\0" in relative or relative.startswith(_SEPARATORS) or drive:
        raise problem
    for separator in _SEPARATORS[1:]:
        relative = relative.replace(separator, "/")
    parts = [part for part in relative.split("/") if part not in ("", ".")]
    if ".." in parts:
        raise problem
    return "/".join(parts)


def percent(value: str) -> str:
    """`value` percent-encoded as an ID part: each UTF-8 byte but ASCII letters, digits and `-_.!~*'()` as `%XX`."""
    return quote(value, safe=_KEPT)


def json_text(value: object) -> str:
    """`value` as compact JSON, non-ASCII kept: what an ID's discriminator holds of a list of names."""
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))
