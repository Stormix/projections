"""The library's failures, as its built-ins report them: a summary in their own words of what went wrong and what to do,
shared where others read it, and the error itself as the first error's message, which stays in the run's log
(.decisions/0034-failure-summaries-are-the-sdks-words.md). `run` writes one as the failure report with
`projections.fail`."""

from __future__ import annotations

import traceback

from projections import ToolError, fail

# How many errors deep a failure is looked for through an exception's causes: a cycle ends there.
_MAX_CAUSES = 16

# What an error the library didn't report itself, and no tool the SDK ran explains, is summarized as: the shared words,
# as the Rust built-ins say it, never the error's type or message.
EXTRACTOR_FAILED = "The extractor failed"


class Failure(Exception):
    """A failure a built-in reports itself: its `summary`, in its own words, says what went wrong and what to do, and its
    `first` error (a message, or a dict with a `message` and, where known, its `path`, `line`, `column` and `code`) is
    the error itself."""

    def __init__(self, summary: str, first: str | dict | None = None) -> None:
        super().__init__(_said(summary, first))
        #: What went wrong and what to do, in the built-in's own words.
        self.summary = summary
        #: The first error, as `projections.fail` takes it, or `None`.
        self.first = first


def _said(summary: str, first: str | dict | None) -> str:
    """`summary`, then its first error's message: `The build failed. First: …`, as every SDK says a failure."""
    if first is None:
        return summary
    message = first if isinstance(first, str) else first.get("message", "")
    stop = "" if summary.endswith((".", "!", "?", ":")) else "."
    return f"{summary}{stop} First: {message}"


def _held(error: BaseException | None, kind: type) -> BaseException | None:
    """The `kind` of error `error` is, or was raised from or while handling, if any."""
    seen = set()
    for _ in range(_MAX_CAUSES):
        if error is None or id(error) in seen:
            return None
        seen.add(id(error))
        if isinstance(error, kind):
            return error
        error = error.__cause__ or (None if error.__suppress_context__ else error.__context__)
    return None


def found(error: BaseException | None) -> Failure | None:
    """The `Failure` `error` is, or was raised from or while handling, if any."""
    held = _held(error, Failure)
    return held if isinstance(held, Failure) else None


def chain(error: BaseException) -> str:
    """`error`'s text, then each error it was raised from, joined with `: `, as the Rust SDK writes an error's chain."""
    said = []
    seen = set()
    current: BaseException | None = error
    while current is not None and id(current) not in seen and len(said) < _MAX_CAUSES:
        seen.add(id(current))
        said.append(str(current))
        current = current.__cause__
    return ": ".join(text for text in said if text)


def failing(summary: str, error: BaseException, path: str | None = None) -> Failure:
    """`error` reported as failing for `summary`, its text and its causes' (`chain`) the first error's message, at `path`
    when it names one. An error that already is or holds a `Failure` is kept, so the more precise summary wins."""
    held = found(error)
    if held is not None:
        return held
    first: dict = {"message": chain(error)}
    if path is not None:
        first["path"] = path
    return Failure(summary, first)


def report(error: BaseException) -> None:
    """Ends the extractor with the `Failure` `error` holds, as its failure report; raises `error` again for the SDK to
    say how a tool it ran ended; or else ends it with `EXTRACTOR_FAILED`, the whole error on stderr, the run's log."""
    held = found(error)
    if held is not None:
        fail(held.summary, held.first)
    elif _held(error, ToolError) is not None:
        raise error
    else:
        traceback.print_exception(type(error), error, error.__traceback__)
        fail(EXTRACTOR_FAILED)


def toml(summary: str, path: str, error: BaseException) -> Failure:
    """`failing` for the TOML document `path` that doesn't parse (`_toml.TomlError`): located at the line and column the
    parser names, its message the parser's."""
    from ._toml import TomlError

    held = found(error)
    if held is not None or not isinstance(error, TomlError):
        return failing(summary, error, path)
    return Failure(summary, {"message": error.message, "path": path, "line": error.line, "column": error.column})
