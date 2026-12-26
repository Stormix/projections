"""The Python a project says it needs, and whether an interpreter is too old to parse it. The interpreter parses the
project's sources with its own `ast`, so one older than the project's `requires-python` fails on syntax it doesn't know
yet (`except A, B:` before 3.14, `match` before 3.10); the parse failure names it (`unmet`). `projections explore` and
`doctor` apply the same rules in Rust (`packages/extractors/python-api/src/requires.rs`).

Only the lower bound counts: a newer interpreter still parses older syntax, so a project's upper bound (`<3.13`) doesn't
stop it. And only the minor version: syntax changes with Python's minor versions, so 3.12.3 parses what `>=3.12.4`
allows."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable

from .._values import WHITESPACE, trim
from .constants import PYPROJECT, SETUP_CFG, SETUP_PY

# The specifier operators that set a lower bound: PEP 440's, then Poetry's caret and tilde. Longer operators first, so
# `>=` isn't read as `>`.
_LOWER_BOUNDS = ("===", "~=", "==", ">=", ">", "^", "~")

# The parts of a version `version` reads: major, minor and micro.
_VERSION_PARTS = 3

# The largest number a version's part may be, as Rust's `u64` holds it.
_LARGEST_PART = 2**64 - 1

# The keyword argument `setup.py` passes the requirement as.
_KEYWORD = "python_requires"


@dataclass(frozen=True)
class Requirement:
    """A project's declared Python requirement: the file that declares it, relative to the project, and its
    specifier."""

    file: str
    specifier: str


def declared(manifest: Any, root: str, read: Callable[[str], str | None]) -> Requirement | None:
    """The requirement of the project in `root` (relative to the project, empty for its root), from the first place that
    declares one: `pyproject.toml`'s `[project] requires-python` (`manifest`, parsed), Poetry's
    `[tool.poetry.dependencies] python`, `setup.cfg`'s `[options] python_requires`, then a literal `python_requires="…"`
    in `setup.py`. `read` reads a file relative to the project, `None` when it is missing."""

    def found(file: str, specifier: str | None) -> Requirement | None:
        if specifier is None or not trim(specifier):
            return None
        return Requirement(_join(root, file), trim(specifier))

    if manifest is not None:
        specifier = _text(manifest, "project", "requires-python")
        if specifier is None:
            specifier = _text(manifest, "tool", "poetry", "dependencies", "python")
        requirement = found(PYPROJECT, specifier)
        if requirement is not None:
            return requirement
    text = read(_join(root, SETUP_CFG))
    if text is not None:
        requirement = found(SETUP_CFG, _setup_cfg(text))
        if requirement is not None:
            return requirement
    text = read(_join(root, SETUP_PY))
    return None if text is None else found(SETUP_PY, _setup_py(text))


def version(text: str) -> tuple[int, int, int] | None:
    """A Python version, `major.minor.micro`, as `python --version` prints it (`Python 3.12.3`) or a specifier names it;
    missing parts are `0`, and a pre-release's suffix (`3.14.0rc1`) is ignored."""
    text = trim(text)
    if text.startswith("Python"):
        text = text[len("Python") :]
    text = trim(text)
    parts = [0] * _VERSION_PARTS
    for index, part in enumerate(text.split(".")[:_VERSION_PARTS]):
        digits = _leading_digits(part)
        if not digits:
            if index == 0:
                return None
            break
        # Compared as text first: Python refuses to convert an integer of thousands of digits.
        significant = digits.lstrip("0") or "0"
        if len(significant) > len(str(_LARGEST_PART)) or int(significant) > _LARGEST_PART:
            return None
        parts[index] = int(significant)
        if len(digits) != len(part):
            break
    return parts[0], parts[1], parts[2]


def oldest(specifier: str) -> tuple[int, int] | None:
    """The oldest `major.minor` the specifier accepts some release of: the highest of its lower bounds (`>=`, `>`, `~=`,
    `==` and `===`, and Poetry's `^`, `~` and bare version, `3.14` or `3.14.*`). `None` when it has none, or when one of
    Poetry's `||` alternatives has none."""
    bounds = [_oldest_of(alternative) for alternative in specifier.split("||")]
    if any(bound is None for bound in bounds):
        return None
    return min(bound for bound in bounds if bound is not None)


def unmet(requirement: Requirement, interpreter: str, reported: str) -> str | None:
    """Why an interpreter reporting the version `reported` (`Python 3.12.3`), named `interpreter`, can't parse a project
    that declares `requirement`, or `None` when it can or either can't be read: older than the oldest Python the project
    accepts."""
    found = version(reported)
    needed = oldest(requirement.specifier)
    if found is None or needed is None or (found[0], found[1]) >= needed:
        return None
    major, minor, _ = found
    needed_major, needed_minor = needed
    return (
        f"{requirement.file} requires Python {requirement.specifier}, but {interpreter} is Python {major}.{minor}, which "
        f"can't parse syntax newer than its own: install Python {needed_major}.{needed_minor} or newer and set "
        f"inputs.python to it (python{needed_major}.{needed_minor} on PATH, or its absolute path)"
    )


def _oldest_of(alternative: str) -> tuple[int, int] | None:
    """The oldest `major.minor` one alternative (comma-separated clauses) accepts."""
    bounds = []
    for written in alternative.split(","):
        clause = "".join(character for character in written if character not in WHITESPACE)
        rest = _bounded(clause)
        found = None if rest is None else version(rest)
        if found is not None:
            bounds.append((found[0], found[1]))
    return max(bounds) if bounds else None


def _bounded(clause: str) -> str | None:
    """The version a clause sets a lower bound at: after its operator, or the clause itself for Poetry's bare version
    (`3.14`, `3.14.*`), an exact one. `>3.13` still accepts 3.13.1, so its minor counts."""
    for operator in _LOWER_BOUNDS:
        if clause.startswith(operator):
            return clause[len(operator) :]
    if clause and clause[0] in "0123456789":
        return clause
    else:
        return None


def _setup_cfg(text: str) -> str | None:
    """`setup.cfg`'s `python_requires` in its `[options]` section, with the indented lines that continue its value (one
    left empty on the key's own line, as in `python_requires =` followed by an indented `>=3.14`)."""
    in_options = False
    lines = iter(_lines(text))
    for raw in lines:
        line = trim(raw)
        if line.startswith("["):
            in_options = line == "[options]"
            continue
        if not in_options:
            continue
        cut = _first_of(line, "=:")
        if cut is None:
            continue
        key, value = line[:cut], line[cut + 1 :]
        if trim(key) != _KEYWORD:
            continue
        parts = [trim(value)]
        for continued in lines:
            if not continued.startswith((" ", "\t")) or not trim(continued):
                break
            if not trim(continued).startswith(("#", ";")):
                parts.append(trim(continued))
        return " ".join(part for part in parts if part)
    return None


def _setup_py(text: str) -> str | None:
    """A literal `python_requires="…"` (or `'…'`) argument in `setup.py`: the first mention, outside a comment, followed
    by `=` and a string. A computed one isn't read, and the source isn't tokenized, so a string that spells the argument
    out would be read as one."""
    for line in _lines(text):
        code = line.split("#", 1)[0]
        at = code.find(_KEYWORD)
        while at != -1:
            value = _literal_at(code, at)
            if value is not None:
                return value
            at = code.find(_KEYWORD, at + len(_KEYWORD))
    return None


def _literal_at(code: str, at: int) -> str | None:
    """The string literal assigned to the keyword at `at` in `code`, if the keyword isn't part of a longer name and a
    string follows its `=`."""
    if at > 0 and (code[at - 1] == "_" or code[at - 1].isalnum()):
        return None
    after = code[at + len(_KEYWORD) :].lstrip(WHITESPACE)
    if not after.startswith("="):
        return None
    after = after[1:].lstrip(WHITESPACE)
    if not after.startswith(('"', "'")):
        return None
    end = after.find(after[0], 1)
    return None if end == -1 else after[1:end]


def _first_of(line: str, characters: str) -> int | None:
    """Where the first of `characters` is in `line`, if any."""
    found = [index for index in (line.find(character) for character in characters) if index != -1]
    return min(found) if found else None


def _lines(text: str) -> list[str]:
    """`text`'s lines as Rust's `str::lines` reads them: split at `\\n`, each without the `\\r` before its `\\n`, and none
    after a final line break."""
    pieces = text.split("\n")
    last = len(pieces) - 1
    lines = [piece[:-1] if index < last and piece.endswith("\r") else piece for index, piece in enumerate(pieces)]
    if lines[-1] == "":
        lines.pop()
    return lines


def _leading_digits(part: str) -> str:
    """The ASCII digits `part` starts with."""
    count = 0
    while count < len(part) and part[count] in "0123456789":
        count += 1
    return part[:count]


def _text(manifest: Any, *keys: str) -> str | None:
    """The string at `keys` in `manifest`, if there is one."""
    value = manifest
    for key in keys:
        if not isinstance(value, dict):
            return None
        value = value.get(key)
    return value if isinstance(value, str) else None


def _join(directory: str, relative: str) -> str:
    """`relative` inside `directory`, both relative to the project; empty means the project itself."""
    return f"{directory}/{relative}" if directory else relative
