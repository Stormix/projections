"""Reading a definition's values as every built-in reads them: the checks and their messages are the Rust SDK's, so an
input fails the same way whichever language reads it."""

from __future__ import annotations

import os

# What separates a path's directories on this platform: a backslash does only on Windows, and elsewhere is part of a name.
_SEPARATORS = ("/", "\\") if os.name == "nt" else ("/",)

# The characters Rust's `char::is_whitespace` (Unicode's White_Space) counts, which `trim` strips: Python's `str.strip`
# strips the information separators (U+001C to U+001F) too.
WHITESPACE = (
    "\t\n\v\f\r \x85\xa0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a"
    "\u2028\u2029\u202f\u205f\u3000"
)


class InputError(ValueError):
    """An input that isn't what it must be."""


def trim(value: str) -> str:
    """`value` without leading and trailing whitespace, as Rust's `str::trim` strips it."""
    return value.strip(WHITESPACE)


def text(value: object, label: str) -> str:
    """`value` when it is a nonempty string without NULs, else `InputError` naming it as `label`."""
    if not isinstance(value, str):
        raise InputError(f"{label} must be a nonempty string")
    if not trim(value) or "\0" in value:
        raise InputError(f"{label} must be a nonempty string without NULs")
    return value


def strings(value: object, label: str) -> list[str]:
    """`value` when it is a list of strings each `text` accepts, else `InputError` naming it as `label`."""
    if not isinstance(value, list):
        raise InputError(f"{label} must be an array")
    return [text(item, label) for item in value]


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
