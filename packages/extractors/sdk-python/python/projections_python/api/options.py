"""The built-in's inputs, read once from the definition (`options`) into the typed `Options` a composition is built from:
the only module that reads `inputs`, so each stage gets its part when it's created, never while it runs. The stages
check their parts as the inputs are checked (`check_packages`, `check_python`, `project_root`)."""

from __future__ import annotations

from dataclasses import dataclass, field

from .._failure import Failure
from .._values import InputError, relative_path, strings, text
from .layout import is_identifier

# What to set each input to, when it isn't what it must be.
_INVALID = {
    "root": "inputs.root isn't a directory in the repository: set it to the project's directory, relative to the "
    "repository's root",
    "packages": "inputs.packages isn't a list of Python import names: set it to the packages to read, such as acme or "
    "acme.client",
    "python": "inputs.python isn't an interpreter's name: set it to one on PATH, such as python3.12, or to an absolute "
    "path",
}


@dataclass
class Options:
    """The built-in's inputs. The default reads the project at the repository's root, the packages its manifest
    publishes, with the first Python 3 launcher that runs."""

    #: `inputs.root` as written: the project's directory, relative to the repository; `"."` for its root.
    #: `packages_stage` takes it.
    root: str = "."
    #: `inputs.packages`: the import names to read; none to find them from the manifest. `packages_stage` takes it.
    packages: list[str] = field(default_factory=list)
    #: `inputs.python`: the interpreter that parses the sources; `None` tries each default launcher. `parse_stage` takes
    #: it.
    python: str | None = None


def invalid(name: str, error: Exception) -> Failure:
    """The failure of `inputs.<name>` that `error` says is invalid, saying what to set it to."""
    return Failure(_INVALID[name], str(error))


def options(definition: dict) -> Options:
    """The built-in's inputs, read from the definition, failing as the built-in does on an invalid one: `inputs.root`,
    `inputs.packages`, then `inputs.python`."""
    inputs = definition.get("inputs") or {}
    root = "."
    if "root" in inputs:
        try:
            root = text(inputs["root"], "inputs.root")
        except InputError as error:
            raise invalid("root", error) from error
    project_root(root)
    packages: list[str] = []
    if "packages" in inputs:
        try:
            packages = strings(inputs["packages"], "inputs.packages")
        except InputError as error:
            raise invalid("packages", error) from error
    check_packages(packages)
    python = None
    if "python" in inputs:
        try:
            python = text(inputs["python"], "inputs.python")
        except InputError as error:
            raise invalid("python", error) from error
    return Options(root=root, packages=packages, python=python)


def check_packages(names: list[str]) -> None:
    """That `names` are Python import names, as `inputs.packages`' must be: each a nonempty string without NULs, then each
    a dotted name such as `acme.client`."""
    for name in names:
        try:
            text(name, "inputs.packages")
        except InputError as error:
            raise invalid("packages", error) from error
    for name in names:
        if not name or not all(is_identifier(part) for part in name.split(".")):
            problem = InputError(
                f"inputs.packages names Python import names such as `acme` or `acme.client`, not {_quoted(name)}"
            )
            raise invalid("packages", problem)


def check_python(python: str) -> None:
    """That `python` names an interpreter as `inputs.python` must: a nonempty string without NULs."""
    try:
        text(python, "inputs.python")
    except InputError as error:
        raise invalid("python", error) from error


def project_root(root: str) -> str:
    """The project's directory `root` as a repository path, as `inputs.root` gives it and the packages stage reads it:
    `/`-separated, without `.` segments, empty for the repository's root."""
    try:
        text(root, "inputs.root")
    except InputError as error:
        raise invalid("root", error) from error
    try:
        return relative_path(root)
    except InputError as error:
        problem = InputError(f"inputs.root must be a directory relative to the project: {error}")
        raise invalid("root", problem) from error


def _quoted(name: str) -> str:
    """`name` quoted as Rust's `{:?}` writes a string: in double quotes, with `"`, `\\` and control characters
    escaped."""
    escaped = []
    for character in name:
        if character in ('"', "\\"):
            escaped.append(f"\\{character}")
        elif character == "\n":
            escaped.append("\\n")
        elif character == "\r":
            escaped.append("\\r")
        elif character == "\t":
            escaped.append("\\t")
        elif character == "\0":
            escaped.append("\\0")
        elif ord(character) < 0x20 or ord(character) == 0x7F:
            escaped.append(f"\\u{{{ord(character):x}}}")
        else:
            escaped.append(character)
    return f'"{"".join(escaped)}"'
