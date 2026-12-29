"""Which interpreter parses the sources. It runs isolated and imports only its standard library, but the interpreter itself
must not be one the examined repository controls: a script named `python3`, or an interpreter whose `pyvenv.cfg` points
its standard library into the repository. So every interpreter is resolved to the file it runs, through `PATH` and
symlinks, before it runs, and one inside the repository is passed over or refused (`resolve`). `projections doctor` and
`explore` resolve the interpreter they ask for its version the same way, in Rust
(`packages/extractors/python-api/src/interpreter.rs`)."""

from __future__ import annotations

import os
from pathlib import PurePath, PurePosixPath, PureWindowsPath


class InterpreterError(Exception):
    """An interpreter that can't run: missing, or inside the repository."""


def resolve(program: str, path: str | None, repositories: list[str]) -> str:
    """The interpreter file `program` names: an absolute path as it is, or the first `program` on `path` outside the
    repository. One inside `repositories` (canonical directories), or linking into one, is refused, and on `path` passed
    over, so a virtual environment the repository holds never runs. A relative path with a separator
    (`.venv/bin/python`) names a file inside the repository, so it is refused without looking."""
    if os.path.isabs(program):
        if _inside(program, repositories):
            raise InterpreterError(
                f"{program} is inside the repository, which controls what it runs; name an interpreter outside it in "
                "inputs.python"
            )
        return program
    if "/" in program or "\\" in program:
        raise InterpreterError(
            f"{program} is a path inside the repository, which controls what it runs; name an interpreter on PATH "
            "(python3.12) or by its absolute path"
        )
    found = _on_path(program, path)
    for file in found:
        if not _inside(file, repositories):
            return file
    if not found:
        raise InterpreterError(f"{program} isn't on PATH")
    else:
        raise InterpreterError(
            f"{program} is on PATH only inside the repository ({found[0]}), which controls what it runs; put another on "
            "PATH or name one in inputs.python"
        )


def repositories(request: dict) -> list[str]:
    """The directories holding the examined repository, canonical: its root and the working checkout, where there are any
    on disk, and, for a commit read from Git objects, which has neither, its Git directory and every checkout of it, one
    of which the run may have started in. No interpreter inside them runs (`resolve`)."""
    repository = request.get("repository") or {}
    directories = [repository.get(key) for key in ("root", "checkout")]
    git = (repository.get("git") or {}).get("directory")
    if isinstance(git, str):
        directories.append(git)
        directories.extend(_checkouts(git))
    return [os.path.realpath(directory) for directory in directories if isinstance(directory, str) and os.path.exists(directory)]


def _checkouts(git: str) -> list[str]:
    """The checkouts of the Git directory `git`: the one holding the `.git` it is in or under (a submodule's is in its
    superproject's `.git/modules`), the one its `core.worktree` names (a submodule's own), and its linked worktrees (each
    `worktrees/<name>/gitdir` names the `.git` file at the top of one). Paths are read as bytes, which on Unix may be any."""
    found = []
    at = os.path.normpath(git)
    while os.path.basename(at) and os.path.basename(at) != ".git":
        at = os.path.dirname(at)
    if os.path.basename(at) == ".git":
        found.append(os.path.dirname(at))
    worktree = _core_worktree(_read(os.path.join(git, "config")))
    if worktree is not None:
        found.append(os.path.join(git, worktree))
    worktrees = os.path.join(git, "worktrees")
    for name in sorted(os.listdir(worktrees)) if os.path.isdir(worktrees) else []:
        named = _read(os.path.join(worktrees, name, "gitdir"))
        if named is not None:
            found.append(os.path.dirname(os.path.join(worktrees, name, os.fsdecode(named.strip()))))
    return found


def _read(path: str) -> bytes | None:
    """The bytes of the file `path`, or `None` when it can't be read."""
    try:
        with open(path, "rb") as file:
            return file.read()
    except OSError:
        return None


def _core_worktree(config: bytes | None) -> str | None:
    """The `worktree` of the `[core]` section of a Git config's bytes, as Git writes it for a submodule."""
    core = False
    for line in (config or b"").split(b"\n"):
        line = line.strip()
        if line.startswith(b"["):
            # The section's name runs to its `]`; a comment may follow.
            core = line[1:].split(b"]", 1)[0].strip().lower() == b"core"
        elif core and b"=" in line:
            key, value = line.split(b"=", 1)
            if key.strip().lower() == b"worktree":
                return os.fsdecode(_config_value(value))
    return None


_ESCAPES = {ord("n"): ord("\n"), ord("t"): ord("\t"), ord("b"): 0x08}


def _config_value(raw: bytes) -> bytes:
    """A Git config value as Git reads it: double quotes removed, `\\`, `\"`, `\n`, `\t` and `\b` unescaped, ended by `#`
    or `;` outside quotes, and trimmed of the whitespace outside quotes at its ends."""
    value, kept, quoted, escaped = bytearray(), 0, False, False
    for byte in raw:
        if escaped:
            value.append(_ESCAPES.get(byte, byte))
            escaped = False
            kept = len(value)
        elif byte == ord("\\"):
            escaped = True
        elif byte == ord('"'):
            quoted = not quoted
            kept = len(value)
        elif not quoted and byte in b"#;":
            break
        elif not quoted and byte in b" \t\r" and not value:
            continue
        else:
            value.append(byte)
            if quoted or byte not in b" \t\r":
                kept = len(value)
    return bytes(value[:kept])


def _inside(file: str, repositories: list[str]) -> bool:
    """Whether `file`, as it is named, as its directory resolves through links (a checkout reached through a link to it,
    whose virtual environment links its interpreter out of it) or as it resolves itself, is inside one of
    `repositories`."""
    canonical = os.path.realpath(file) if os.path.exists(file) else file
    directory = os.path.join(os.path.realpath(os.path.dirname(file)), os.path.basename(file))
    return any(_starts_with(named, repository) for named in (file, directory, canonical) for repository in repositories)


def _starts_with(file: str, directory: str) -> bool:
    """Whether `file` is `directory` or inside it, comparing whole components."""
    parts, prefix = PurePath(file).parts, PurePath(directory).parts
    return parts[: len(prefix)] == prefix


def _on_path(program: str, path: str | None) -> list[str]:
    """Every file named `program` (or, on Windows, `program.exe`) in the absolute directories of `path`, in order. A
    relative one names a directory from wherever the caller runs, which may be the repository, so it is passed over, as
    the runner's own lookup and `projections doctor`'s pass it over."""
    if path is None:
        return []
    names = [program]
    if os.name == "nt":
        names.append(f"{program}.exe")
    return [
        candidate
        for directory in _split_path(path, os.name == "nt")
        if _absolute(directory, os.name == "nt")
        for candidate in (os.path.join(directory, name) for name in names)
        if os.path.isfile(candidate)
    ]


def _absolute(directory: str, windows: bool) -> bool:
    """Whether `directory` is absolute as Rust's `Path::is_absolute` reads it: on Windows, with a drive and a root
    (`C:\\Tools`), never one relative to the current drive (`\\Tools`), which `os.path.isabs` takes for absolute before
    Python 3.13."""
    return (PureWindowsPath(directory) if windows else PurePosixPath(directory)).is_absolute()


def _split_path(path: str, windows: bool) -> list[str]:
    """The directories of the search path `path`, as Rust's `std::env::split_paths` reads them: on Windows, separated by
    `;` outside double quotes, which are removed (`"C:\\Program Files\\Python"`); elsewhere, by `:`."""
    if not windows:
        return path.split(":")
    directories, current, quoted = [], "", False
    for character in path:
        if character == '"':
            quoted = not quoted
        elif character == ";" and not quoted:
            directories.append(current)
            current = ""
        else:
            current += character
    return [*directories, current]
