"""What an extractor reports besides its extraction: `warn()` reports something about the revision without failing,
written beside the extraction as one of its `warnings`, and `fail()` ends the extractor with why it failed, as a failure
report on stdout (docs/contracts/extractors.md#failures-and-warnings). The TypeScript, Rust and Go SDKs report the
same shapes."""

import json
import os
import subprocess
import sys
import threading
from collections.abc import Mapping

from ._contract import MAX_WARNINGS, PROTOCOL_VERSION
from ._failed_tools import _next, _stored, _tool_failure, _tool_purpose
from ._messages import _described, _quoted, _say
from ._own_words import _WHITE_SPACE, _own_words, _without_tool
from ._pipeline import _stage_words
from ._publish import _publish_report
from ._tools import ToolError

_warnings = []


def _diagnostic(given, label):
    """`given` checked, without its unset fields: a message (a string is one), and a location and code if it has them."""
    value = {"message": given} if isinstance(given, str) else given
    if not isinstance(value, Mapping):
        raise TypeError(_say("diagnostic_not_object", label=label, kind=_described(value)))
    message = value.get("message")
    if not isinstance(message, str) or not message.strip():
        raise TypeError(_say("diagnostic_needs_message", label=label, message=_quoted(message)))
    for name in ("path", "code"):
        if value.get(name) is not None and not isinstance(value[name], str):
            raise TypeError(_say("diagnostic_field_not_string", label=label, field=name, value=_quoted(value[name])))
    for name in ("line", "column"):
        field = value.get(name)
        if field is not None and (isinstance(field, bool) or not isinstance(field, int) or field < 1):
            raise TypeError(_say("diagnostic_field_not_positive", label=label, field=name, value=_quoted(field)))
    return {name: value[name] for name in ("message", "path", "line", "column", "code") if value.get(name) is not None}


def _diagnostic_text(diagnostic):
    """`src/app.py:12 E1: message`: its location, its code and its message, as much of them as it has."""
    location = None
    if "path" in diagnostic:
        parts = [diagnostic["path"]]
        if "line" in diagnostic:
            parts.append(str(diagnostic["line"]))
            if "column" in diagnostic:
                parts.append(str(diagnostic["column"]))
        location = ":".join(parts)
    code, message = diagnostic.get("code"), diagnostic["message"]
    if location is not None and code is not None:
        return f"{location} {code}: {message}"
    if location is not None:
        return f"{location}: {message}"
    if code is not None:
        return f"{code}: {message}"
    return message


def warn(warning):
    """Reports `warning` about the examined revision without failing: a message, or a dict with a `message` and, where
    known, its `path` (relative to the project), `line`, `column` and `code`. `result()` writes it beside the extraction
    among its `warnings`, which Projections records with the saved extraction's limitations; it also goes to stderr. At
    most `MAX_WARNINGS` are kept."""
    checked = _diagnostic(warning, "A warning")
    sys.stderr.write(f"warning: {_diagnostic_text(checked)}\n")
    if len(_warnings) < MAX_WARNINGS:
        _warnings.append(checked)


# Held while a document goes to stdout and is recorded as written: an extraction, a failure report, or an uncaught
# exception's, from any thread, so two never interleave and only the first is written.
_stdout_lock = threading.RLock()


def fail(summary, first=None):
    """Ends the extractor because it failed for `summary`, the first error it found being `first` (a message, or a dict
    as `warn()` takes): writes the failure report to stdout, with the warnings reported so far, and the failure to
    stderr, and exits with status 1. Projections then names that error as the reason."""
    if not isinstance(summary, str) or not summary.strip():
        raise TypeError(_say("fail_needs_summary", function="fail()", summary=_quoted(summary)))
    located = None if first is None else _diagnostic(first, "The first error")
    failure = {"summary": summary}
    if located is not None:
        failure["first"] = located
    report = {"protocolVersion": PROTOCOL_VERSION, "failure": failure}
    if _warnings:
        report["warnings"] = _warnings
    with _stdout_lock:
        # Unless stdout already holds its one document, as when an exception's report came first.
        if not _extracted:
            _publish_report(json.dumps(_well_formed(report), ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
            # Stdout holds its one document now: an exception raised while the extractor exits is the log's alone.
            _extracted.append(True)
    stop = "" if summary.endswith((".", "!", "?", ":")) else "."
    said = f"{summary}{stop} First: {_diagnostic_text(located)}" if located is not None else summary
    try:
        sys.stderr.write(f"error: {said}\n")
        sys.stderr.flush()
    except BaseException:  # noqa: BLE001, S110 - whatever logging raised, even a SystemExit(0), the extractor fails
        pass
    raise SystemExit(1)


# How many errors deep a failure's summary follows an exception's cause (`raise … from …`): a cycle ends there.
_MAX_CAUSES = 16
# The longest class name a failure's summary says.
_MAX_TYPE_CHARS = 128
# The most characters a summary of an uncaught exception keeps, as the Rust SDK's: a reason is one line someone reads.
_MAX_SUMMARY_CHARS = 1000
# Whether stdout holds its one document, the extraction `result()` wrote or a failure report: a failure after it is the
# log's alone.
_extracted = []


# What a failure report's summary shares: `"sdk"` or `"messages"` (`set_summaries`).
_SUMMARIES = ["sdk"]


def set_summaries(summaries):
    """Makes a failure report's summary share what `summaries` says, of an exception the extractor doesn't report with
    `fail()` (.decisions/0034-failure-summaries-are-the-sdks-words.md): `"sdk"`, only the SDK's words (the default), or
    `"messages"`, the exception's message, then its causes' (`raise … from …`), outermost first, a failed subprocess still
    said only in the SDK's words. Choosing `"messages"` designates your exceptions' messages for output, shared beyond the
    run's log (a pull request comment, a CI artifact): you are responsible for none of them holding a subprocess's
    output or a secret. Either way the
    traceback goes to stderr. Call it before reading the request."""
    if summaries not in ("sdk", "messages"):
        raise ValueError(f"Summaries are 'sdk' or 'messages', not {summaries!r}")
    _SUMMARIES[0] = summaries


def _message_of(error):
    """`error`'s message, for `"messages"` summaries; nothing when it can't be had, as a `__str__` that raises."""
    try:
        said = str(error)
        return said.strip() if type(said) is str else ""
    except BaseException:  # noqa: BLE001 - a message that can't be had says nothing
        return ""


def _type_of(error):
    """The class `error` is (`RuntimeError`), as a failure's summary may say it: a name, never text; `None` when its
    class has none, asked of its type, never its own `__class__`."""
    try:
        # `type`'s own descriptor, never a metaclass's `__name__`, which could say anything.
        name = type.__dict__["__name__"].__get__(type(error), type)
        return name if type(name) is str and name.isidentifier() and len(name) <= _MAX_TYPE_CHARS else None
    except BaseException:  # noqa: BLE001 - a class whose name can't be read leaves it unsaid
        return None


def _failure_summary(error):
    """A failure's summary, in the SDK's words alone (.decisions/0034-failure-summaries-are-the-sdks-words.md): which of
    a pipeline's stages failed (`_stage_words`), outermost first, then how a failed subprocess the exception holds ended
    (`_tool_failure`), through its causes (`raise … from …`) and the exceptions it was raised while handling, else the
    class of the first exception that isn't a stage's failure (`_type_of`). Never a message: one could repeat what a
    subprocess was given or wrote, or a secret, and the summary is shared beyond the run's log, which keeps the whole
    error and which the runner's summary points to. Report a reason you want shared with `fail()`."""
    visited = set()
    messages = []
    stages = []
    kind = None
    at = error
    for _ in range(_MAX_CAUSES):
        if at is None or id(at) in visited:
            break
        visited.add(id(at))
        said = _tool_failure(at)
        if said:
            # The purpose a tool's run was given leads either way.
            if _SUMMARIES[0] != "messages":
                return _led(_tool_purpose(at), ": ".join([*stages, said]))
            # With messages shared, a failed subprocess follows the words around it, its own message never: nor does a
            # message holding the whole message of a tool the SDK's runner ran, which ends with what the tool wrote.
            whole = _message_of(at) if issubclass(type(at), ToolError) else ""
            own = [_without_tool(message, whole) for message in _own_words(messages, _message_of(at))]
            own = [message for message in own if message]
            return _led(_tool_purpose(at), ": ".join([*own, said]))
        stage = _stage_words(at)
        if stage is None:
            kind = kind or _type_of(at)
        elif stage not in stages:
            stages.append(stage)
        # An exception's text is asked for only when it may be shared: a `__str__` can write or wait. A stage's failure
        # says the pipeline's words, whatever its message says since.
        message = stage or (_message_of(at) if _SUMMARIES[0] == "messages" else "")
        if message and message not in messages:
            messages.append(message)
        try:
            at = _next(at)
        except BaseException:  # noqa: BLE001 - a chain that can't be read ends here
            break
    if _SUMMARIES[0] == "messages":
        own = _own_words(messages)
        return _bounded(": ".join(own)) if own else _say("extractor_failed")
    failed = stages.pop() if stages else _say("extractor_failed")
    return _bounded(": ".join([*stages, f"{failed} with {kind}" if kind else failed]))


def _led(purpose, summary):
    """`summary` led by `purpose`, the author's words for what the extractor was doing, when there is one; bounded."""
    return _bounded(f"{purpose} failed: {summary}" if purpose else summary)


def _bounded(text):
    """`text` when it has at most `_MAX_SUMMARY_CHARS` characters, else at most that many of them followed by an
    ellipsis, as the Rust SDK cuts a summary. A cut inside a word keeps none of that word: a URL cut before its `@host`
    would keep credentials no redaction can recognise."""
    if len(text) <= _MAX_SUMMARY_CHARS:
        return text
    end = _MAX_SUMMARY_CHARS
    while end > 0 and text[end] not in _WHITE_SPACE:
        end -= 1
    return f"{text[:end].rstrip(''.join(_WHITE_SPACE))}…"


def _well_formed(value):
    """`value` with every string in it UTF-8 can encode: a lone surrogate (`\\udcff`, from an undecodable byte) is
    written out as that escape's text, as a summary shows it, rather than losing the report when it is encoded."""
    if isinstance(value, str):
        return value.encode("utf-8", "backslashreplace").decode("utf-8")
    if isinstance(value, dict):
        return {_well_formed(key): _well_formed(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_well_formed(item) for item in value]
    return value


def log(*args):
    """Writes `args` to stderr, the run's log, as `print()` writes them, on a line of their own. The way to write
    diagnostics: stdout isn't the extraction's any more, but stderr is always the log. A warning that should be shown
    with the projection is `warn()`'s, which reports it in the extraction."""
    print(*args, file=sys.stderr, flush=True)


def _report_uncaught(error):
    """Writes an uncaught exception's failure report, unless stdout already holds its document, and its line on stderr."""
    summary = _failure_summary(error)
    with _stdout_lock:
        if not _extracted:
            report = {"protocolVersion": PROTOCOL_VERSION, "failure": {"summary": summary}}
            if _warnings:
                report["warnings"] = _warnings
            _publish_report(json.dumps(_well_formed(report), ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
            _extracted.append(True)
    sys.stderr.write(f"error: {summary}\n")
    _log_subprocess_output(error)


def _log_subprocess_output(error):
    """Writes to stderr, the run's log, what each failed or timed-out subprocess `error` holds captured
    (`capture_output=True`),
    which Python's traceback leaves out: the log is where the summary points for the whole error."""
    visited = set()
    at = error
    for _ in range(_MAX_CAUSES):
        if at is None or id(at) in visited:
            break
        visited.add(id(at))
        try:
            if issubclass(type(at), (subprocess.CalledProcessError, subprocess.TimeoutExpired)):
                for name in ("stdout", "stderr"):
                    # Both keep stdout as `output`.
                    said = _stored(at, "output" if name == "stdout" else name)
                    if isinstance(said, bytes):
                        said = said.decode("utf-8", "replace")
                    if isinstance(said, str) and said.strip():
                        sys.stderr.write(f"The failed command's {name}:\n{said.rstrip()}\n")
            at = _next(at)
        except BaseException:  # noqa: BLE001 - the log keeps what it could write
            break


def _report_failures():
    """Makes every exception the extractor doesn't catch a failure report, as `fail()` writes one: its summary is only
    the SDK's words (`_failure_summary`), with the warnings reported so far, on stdout, and the traceback on stderr, the
    run's log the summary points to; the
    extractor then exits as Python does. That includes a `BaseException` such as `KeyboardInterrupt`; Python never hooks
    `SystemExit`, the extractor's own exit. An exception a worker thread doesn't catch ends the extractor too, with status
    1, so it can't go on to write a partial extraction. Reading the request from stdin calls it."""
    if getattr(sys.excepthook, "_projections", False):
        return
    shown = sys.excepthook
    shown_in_thread = threading.excepthook

    def hook(kind, error, traceback):
        _report_uncaught(error)
        shown(kind, error, traceback)

    def end(status):
        # The extractor ends here whatever showing the error did: a hook or stderr that raises can't let it go on.
        try:
            sys.stderr.flush()
        except BaseException:  # noqa: BLE001 - the exit still comes
            pass
        os._exit(status)

    def thread_hook(uncaught):
        if issubclass(uncaught.exc_type, SystemExit):
            # fail() in a worker ends the extractor with its status, as it would on the main thread.
            code = uncaught.exc_value.code
            if code not in (None, 0):
                # Not while another thread writes stdout's one document: the process would end mid-document.
                with _stdout_lock:
                    end(code if isinstance(code, int) else 1)
            shown_in_thread(uncaught)
            return
        try:
            _report_uncaught(uncaught.exc_value)
            shown_in_thread(uncaught)
        finally:
            end(1)

    hook._projections = True
    sys.excepthook = hook
    threading.excepthook = thread_hook
