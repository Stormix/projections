"""The SDK's tool runner: a program run from an argument list, never through a shell
(.decisions/0033-no-shell-string-parsing.md), with exactly the environment it's given, its stdout bounded and the end of
its stderr kept, as every SDK runs a tool. A failed run is a `ToolError`, which a failure's summary says in the SDK's
words, led by the run's `purpose` (_failed_tools.py). The runner supervises the extractor's whole process tree and
bounds it by the definition's `execution.timeoutMs`; a tool stays in that tree, so the runner's timeout stops it with the
extractor."""

import os
import signal
import subprocess
import threading
from collections import namedtuple

from ._contract import DEFAULT_STDOUT, MAX_STDERR, MAX_STDOUT

# What precedes the kept end of a longer output.
_OMITTED = "[earlier output omitted]\n"
# How much of a failed tool's output its message keeps, in bytes: with the extractor's context around it, it stays
# inside the 4,096 characters of an extractor's stderr that the runner shows.
_SHOWN_BYTES = 3 * 1024
# How much of a pipe one read takes.
_CHUNK_BYTES = 8 * 1024
# The characters cmd.exe reads as syntax in a batch file's arguments.
_BATCH_SYNTAX = frozenset('"%&|<>^!\r\n')
# A kibibyte and a mebibyte, for sizes said to people.
_KIBIBYTE = 1024
_MEBIBYTE = 1024 * 1024

ToolOutput = namedtuple("ToolOutput", ["stdout", "stderr"])
ToolOutput.__doc__ = """What a tool wrote, when it ran to a usable result: its `stdout`, as UTF-8, and the end of its
`stderr` (its last `MAX_STDERR` bytes, from the start of a line, after a note when it wrote more)."""


# The variables every tool's base environment copies from the extractor's environment when it has them: the search path,
# the Windows directory, the temporary directory the runner gives the extractor, the toolchain caches the runner gives
# every extractor (Go's build and module caches, Cargo's target directory, and the list of those it set), and on Windows
# the machine's locations and settings the runner gives every extractor and the empty stand-ins for the user's data
# folders it gives one unless the definition grants the real ones, and the ecosystems' offline variables the runner sets.
_BASE_VARIABLES = (
    "PATH",
    "SystemRoot",
    "TMPDIR",
    "TMP",
    "TEMP",
    "GOCACHE",
    "GOMODCACHE",
    "CARGO_TARGET_DIR",
    "PROJECTIONS_TOOLCHAIN_CACHES",
    "SystemDrive",
    "windir",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "ProgramW6432",
    "CommonProgramFiles",
    "CommonProgramFiles(x86)",
    "CommonProgramW6432",
    "ProgramData",
    "ALLUSERSPROFILE",
    "PROCESSOR_ARCHITECTURE",
    "PROCESSOR_ARCHITEW6432",
    "PATHEXT",
    "ComSpec",
    "NUMBER_OF_PROCESSORS",
    "OS",
    "APPDATA",
    "LOCALAPPDATA",
    # Set only offline (--offline), by the runner, so the tools an extractor runs download nothing where they can.
    "CARGO_NET_OFFLINE",
    "GOPROXY",
    "GONOPROXY",
    "npm_config_offline",
    "YARN_ENABLE_OFFLINE_MODE",
    "COREPACK_ENABLE_NETWORK",
    "PIP_NO_INDEX",
    "UV_OFFLINE",
    "COMPOSER_DISABLE_NETWORK",
    "MAVEN_ARGS",
    "GIT_NO_LAZY_FETCH",
)


def _execution(definition):
    """The definition's `execution` settings, or `{}`."""
    settings = definition.get("execution") if isinstance(definition, dict) else None
    return settings if isinstance(settings, dict) else {}


def _max_tool_output(definition):
    """The definition's `execution.maxOutputBytes`, `DEFAULT_STDOUT` unless it says otherwise, never more than
    `MAX_STDOUT`."""
    limit = _execution(definition).get("maxOutputBytes")
    if isinstance(limit, bool) or not isinstance(limit, int):
        return DEFAULT_STDOUT
    return min(max(limit, 1), MAX_STDOUT)


def _granted(definition):
    """The names of the environment variables the definition grants its tools (`execution.environment`)."""
    granted = _execution(definition).get("environment")
    if granted is None:
        return []
    if not isinstance(granted, list) or not all(isinstance(name, str) for name in granted):
        raise ValueError("The definition's execution.environment must be an array of variable names")
    return list(granted)


def _tool_environment(names):
    """The base environment (a UTF-8 locale, UTC, and `_BASE_VARIABLES`) plus each of `names` this process has."""
    environment = {"LANG": "C.UTF-8", "LC_ALL": "C.UTF-8", "TZ": "UTC"}
    for name in (*_BASE_VARIABLES, *names):
        value = os.environ.get(name)
        if value is not None:
            environment[name] = value
    return environment


def _one_line(purpose):
    """`purpose` on one line, its whitespace runs made single spaces; `None` when nothing is left."""
    words = purpose.split() if isinstance(purpose, str) else []
    return " ".join(words) or None


# The signals whose numbers every POSIX system shares, by name: a platform whose signal module names fewer (Windows
# names neither SIGKILL nor SIGTERM's peers) still says them, as every SDK does.
_STANDARD_SIGNALS = {
    1: "SIGHUP",
    2: "SIGINT",
    3: "SIGQUIT",
    4: "SIGILL",
    5: "SIGTRAP",
    6: "SIGABRT",
    8: "SIGFPE",
    9: "SIGKILL",
    11: "SIGSEGV",
    13: "SIGPIPE",
    14: "SIGALRM",
    15: "SIGTERM",
}


def _stopped_by(number):
    """What stopped a process, said after `was stopped by`: the signal `number`'s name when the platform knows it
    (`SIGKILL`), else its POSIX-standard name, else `signal` and its number."""
    try:
        return signal.Signals(number).name
    except ValueError:
        return _STANDARD_SIGNALS.get(number, f"signal {number}")


def _size(count):
    """`count` bytes for people: `64 MiB`, `1.5 MiB`, `812 KiB`, `96 bytes`."""
    if count >= _MEBIBYTE and count % _MEBIBYTE == 0:
        return f"{count // _MEBIBYTE} MiB"
    if count >= _MEBIBYTE:
        return f"{count / _MEBIBYTE:.1f} MiB"
    if count >= _KIBIBYTE:
        return f"{count // _KIBIBYTE} KiB"
    return f"{count} bytes"


class ToolError(subprocess.SubprocessError):
    """A tool `Request.run` ran that couldn't run to a usable result: it didn't start (`ToolNotStartedError`), failed
    (`ToolFailedError`), wrote more than the extraction may read (`ToolOutputTooLargeError`), or wrote stdout that isn't
    UTF-8. A failure's summary says only which tool and how, led by its `purpose`."""

    def __init__(self, message, tool, words, purpose=None):
        super().__init__(message)
        self.tool = tool
        self.purpose = _one_line(purpose)
        # What a failure's summary says of it.
        self._words = words

    def __str__(self):
        return self.args[0]


class ToolNotStartedError(ToolError):
    """A tool that didn't start: it doesn't exist, isn't executable, or its working directory is missing."""

    def __init__(self, tool, purpose=None):
        super().__init__(f"Could not start {tool}", tool, f"Could not start {tool}", purpose)


class ToolFailedError(ToolError):
    """A tool that ran and failed: it exited with a `returncode` other than 0, or a signal stopped it (a negative one).
    Its message ends with what it `said`: the end of its `stderr`, else of its `stdout`."""

    def __init__(self, tool, returncode, stdout, stderr, purpose=None):
        if returncode < 0:
            words = f"{tool} was stopped by {_stopped_by(-returncode)}"
        else:
            words = f"{tool} exited with exit code {returncode}"
        said = _said(stdout, stderr)
        super().__init__(f"{words}: {said}" if said else words, tool, words, purpose)
        self.returncode = returncode
        self.stdout = stdout
        self.stderr = stderr
        self.said = said


def _over_words(tool, limit, written, extraction_limit):
    """What `tool` writing `written` bytes (`None`: more than `MAX_STDOUT`) past `limit` says: the run's own `max_stdout`
    when that was `limit`, below the extraction's (`extraction_limit`), else the definition's
    `execution.maxOutputBytes`."""
    most = _size(MAX_STDOUT)
    if written is None:
        return (
            f"{tool} wrote more than {MAX_STDOUT} bytes ({most}) to stdout, the most execution.maxOutputBytes may "
            "allow: narrow what the projection extracts (its inputs or execution.scope) or split it into several"
        )
    if extraction_limit is None:
        return (
            f"{tool} wrote {written} bytes ({_size(written)}) to stdout, more than the extraction's limit of {limit} "
            f"bytes ({_size(limit)}), which execution.maxOutputBytes sets: set execution.maxOutputBytes to at least "
            f"{written} (it may be up to {MAX_STDOUT}, {most})"
        )
    over = (
        f"{tool} wrote {written} bytes ({_size(written)}) to stdout, more than the command's limit of {limit} bytes "
        f"({_size(limit)}), which its max_stdout sets"
    )
    if written <= extraction_limit:
        return (
            f"{over}: set max_stdout to at least {written} (it may be up to the extraction's limit of "
            f"{extraction_limit} bytes, {_size(extraction_limit)})"
        )
    return (
        f"{over}: set max_stdout and execution.maxOutputBytes to at least {written} (execution.maxOutputBytes may be up "
        f"to {MAX_STDOUT}, {most})"
    )


class ToolOutputTooLargeError(ToolError):
    """A tool that wrote more to stdout than the extraction may read, or than its run allowed (`max_stdout`): its message
    says which setting (the run's `max_stdout` or the definition's `execution.maxOutputBytes`) raises the `limit`, or
    that none can. `written` is how much it wrote, `None` when that was more than `MAX_STDOUT`; `extraction_limit` is the
    extraction's limit when the run's own, lower `max_stdout` was `limit`, else `None`."""

    def __init__(self, tool, limit, written, purpose=None, extraction_limit=None):
        words = _over_words(tool, limit, written, extraction_limit)
        super().__init__(words, tool, words, purpose)
        self.limit = limit
        self.written = written
        self.extraction_limit = extraction_limit


def _tail(data, maximum):
    """The last `maximum` bytes of `data`, from the start of a line, after a note when anything was left out: a line the
    cut falls inside is left out whole, since its end alone can hold what its start would have marked, such as a URL's
    password without its `://`."""
    if len(data) <= maximum:
        return data.decode("utf-8", "replace")
    kept = data[len(data) - maximum :]
    if data[len(data) - maximum - 1 : len(data) - maximum] != b"\n":
        newline = kept.find(b"\n")
        kept = b"" if newline < 0 else kept[newline + 1 :]
    return _OMITTED + kept.decode("utf-8", "replace")


def _said(stdout, stderr):
    """What a failed tool said: the end of its stderr or, for a tool that reports errors on stdout, of its stdout."""
    blank = not (stderr[len(_OMITTED) :] if stderr.startswith(_OMITTED) else stderr).strip()
    said = stdout if blank and stdout.strip() else stderr
    return _tail(said.lstrip("\r\n").encode("utf-8"), _SHOWN_BYTES).strip()


def _read_bounded(pipe, limit, counted):
    """What `pipe` writes, kept up to `limit` bytes, with how much it wrote in `counted`, up to past `MAX_STDOUT`."""
    kept = bytearray()
    while True:
        chunk = pipe.read(_CHUNK_BYTES)
        if not chunk:
            return bytes(kept)
        counted[0] += len(chunk)
        if counted[0] <= limit:
            kept += chunk
        if counted[0] > MAX_STDOUT:
            return bytes(kept)


def _read_end(pipe, ending):
    """The end of what `pipe` writes, into `ending`: its last `MAX_STDERR` bytes and one more, to tell whether the cut
    falls between lines."""
    kept = bytearray()
    for chunk in iter(lambda: pipe.read(_CHUNK_BYTES), b""):
        kept += chunk
        if len(kept) > 2 * (MAX_STDERR + 1):
            del kept[: len(kept) - MAX_STDERR - 1]
    ending.append(bytes(kept))


def _write(pipe, data):
    """Writes `data` to the tool and closes its stdin; a tool that stopped reading is fine."""
    try:
        pipe.write(data)
    except (BrokenPipeError, OSError):
        pass
    finally:
        try:
            pipe.close()
        except OSError:
            pass


def _check_batch_arguments(program, arguments):
    """Refuses arguments a Windows batch file could not receive literally, without quoting their contents."""
    if not program.lower().endswith((".cmd", ".bat")):
        return
    for position, argument in enumerate(arguments, 1):
        if _BATCH_SYNTAX.intersection(argument):
            raise ValueError(
                f"Argument {position} of a batch file holds a character cmd.exe reads as syntax "
                '(" % & | < > ^ ! or a line break), which no argument list can pass to it as given: '
                "run cmd.exe itself with the command line you mean, or a program rather than a batch file"
            )


def _run_tool(tool, arguments, cwd, stdin, environment, limit, purpose, extraction_limit=None):
    """Runs `tool` with `arguments` in `cwd` with exactly `environment`, writing `stdin` to it, and waits for it. Stdout is
    bounded to `limit` bytes (at most `MAX_STDOUT`): a tool that writes more fails, saying how much it wrote, counted up
    to `MAX_STDOUT`. Only the end of stderr is kept. `extraction_limit` is the extraction's limit when `limit` is the
    run's own, lower `max_stdout`."""
    argv = [tool, *arguments]
    if not tool or not all(isinstance(part, str) and "\0" not in part for part in argv):
        raise ValueError("Extractor command must be a nonempty argv without NULs")
    if os.name == "nt":
        # Popen uses CreateProcess without a shell: bare names try .exe, not PATHEXT's batch files.
        _check_batch_arguments(tool, arguments)
    limit = min(max(limit, 0), MAX_STDOUT)
    data = stdin.encode("utf-8") if isinstance(stdin, str) else bytes(stdin or b"")
    pipe = subprocess.PIPE
    try:
        process = subprocess.Popen(argv, cwd=cwd, env=environment, stdin=pipe, stdout=pipe, stderr=pipe)  # noqa: S603
    except OSError as error:
        raise ToolNotStartedError(tool, purpose) from error
    ending = []
    readers = [threading.Thread(target=_read_end, args=(process.stderr, ending), daemon=True)]
    readers.append(threading.Thread(target=_write, args=(process.stdin, data), daemon=True))
    for reader in readers:
        reader.start()
    counted = [0]
    output = _read_bounded(process.stdout, limit, counted)
    if counted[0] > MAX_STDOUT:
        # The reader stopped early; stop the tool rather than wait on a full pipe.
        process.kill()
    process.wait()
    for reader in readers:
        reader.join()
    process.stdout.close()
    process.stderr.close()
    stderr = _tail(ending[0] if ending else b"", MAX_STDERR)
    if counted[0] > limit:
        written = counted[0] if counted[0] <= MAX_STDOUT else None
        raise ToolOutputTooLargeError(tool, limit, written, purpose, extraction_limit)
    if process.returncode != 0:
        raise ToolFailedError(tool, process.returncode, output.decode("utf-8", "replace"), stderr, purpose)
    try:
        return ToolOutput(output.decode("utf-8"), stderr)
    except UnicodeDecodeError as error:
        raise ToolError("Extractor tool stdout is not UTF-8", tool, "Extractor tool stdout is not UTF-8", purpose) from error
