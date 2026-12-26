"""Reading TOML with the copy of `tomli` the library ships (`_vendor`), on every Python, never the standard library's
`tomllib`: it reads TOML 1.1, as the Rust `toml` crate `projections explore` and `doctor` read a manifest with does, so a
manifest reads the same whichever Python runs the library, as the extraction must (its determinism is `pure`)."""

from __future__ import annotations

from typing import Any

from ._vendor import tomli


class TomlError(ValueError):
    """A document that doesn't parse as TOML: the parser's `message`, and the `line` and `column` it failed at, from 1."""

    def __init__(self, message: str, line: int, column: int) -> None:
        super().__init__(message)
        #: What the parser says is wrong, without where.
        self.message = message
        #: The line it failed at.
        self.line = line
        #: The column, in characters, it failed at.
        self.column = column


def loads(text: str) -> dict[str, Any]:
    """`text` parsed as a TOML document; `TomlError` when it isn't one."""
    try:
        return tomli.loads(text)
    except tomli.TOMLDecodeError as error:
        raise TomlError(error.msg, error.lineno, error.colno) from error
