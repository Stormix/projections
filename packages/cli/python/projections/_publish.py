"""Publishing the extractor's one document, the extraction or a failure report (.decisions/0070-extractor-result-file.md):
to the file the request names in `result`, written beside it and renamed to it once, so nothing else the process prints
can mix with it; else to stdout, as the runner reads it from an extractor that doesn't publish one."""

import os
import sys
from collections.abc import Mapping


# Where the runner asked for the one document (the request's `result`, .decisions/0070-extractor-result-file.md), once a
# request named a file: `{"file", "maxBytes"}`.
_result = []


def _publish_to(result):
    """Records where to publish the document, when the request's `result` names a file the SDK can publish to."""
    if not isinstance(result, Mapping):
        return
    file, max_bytes = result.get("file"), result.get("maxBytes")
    if not isinstance(file, str) or not os.path.isabs(file):
        return
    if isinstance(max_bytes, bool) or not isinstance(max_bytes, int) or max_bytes < 1:
        return
    _result[:] = [{"file": file, "maxBytes": max_bytes}]


def _over_bound(encoded):
    """The most bytes the runner reads, when it asked for the document in a file and `encoded` is larger."""
    if _result and len(encoded) > _result[0]["maxBytes"]:
        return _result[0]["maxBytes"]
    return None


def _publish(encoded):
    """Publishes `encoded`, the one document, whole: to the request's result file, written to `<file>.tmp` (which must
    not exist), closed, then renamed to it; else to stdout."""
    if not _result:
        _write_stdout(encoded)
        return
    file = _result[0]["file"]
    temporary = f"{file}.tmp"
    # Readable by anyone who reaches it, which the private directory the runner puts it in limits to the runner, whose
    # user a container engine may map the extractor's away from (rootless Podman's does).
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0), 0o644)
    with os.fdopen(descriptor, "wb") as written:
        # Its mode as said, whatever the umask took from it.
        if hasattr(os, "fchmod"):
            os.fchmod(written.fileno(), 0o644)
        written.write(encoded)
    os.replace(temporary, file)


def _publish_report(encoded):
    """Publishes `encoded`, a failure report, as far as it can: one that can't be published (its file unwritable, say) is
    said on stderr, and the failure still ends the extractor with status 1 and its own error on stderr."""
    try:
        _publish(encoded)
    except OSError as unpublished:
        try:
            sys.stderr.write(f"error: the failure report could not be published: {unpublished}\n")
        except BaseException:  # noqa: BLE001, S110 - whatever logging raised, even a SystemExit(0), the extractor fails
            pass


def _write_stdout(encoded):
    # UTF-8 whatever the locale's encoding.
    sys.stdout.flush()
    buffer = getattr(sys.stdout, "buffer", None)
    if buffer is not None:
        buffer.write(encoded)
        buffer.flush()
    else:
        sys.stdout.write(encoded.decode("utf-8"))
        sys.stdout.flush()
