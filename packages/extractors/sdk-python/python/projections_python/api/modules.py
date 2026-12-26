"""The modules of a located package: every `.py` and `.pyi` file under its directory that Python can import, named by its
dotted path, a module's stub read in its place when both exist (as type checkers read them). The rule `projections
explore` applies in Rust too (`packages/extractors/python-api/src/modules.rs`)."""

from __future__ import annotations

import bisect
from collections.abc import Iterator, Sequence
from dataclasses import dataclass

from .constants import PACKAGE_INIT, SOURCE_EXTENSION, STUB_EXTENSION
from .layout import Package, is_identifier


@dataclass(frozen=True)
class ModuleFile:
    """One module the helper parses."""

    #: Its dotted import name: `acme.client.session`.
    name: str
    #: Its file, relative to the project.
    path: str
    #: Whether it is a package's `__init__`, whose relative imports start from the package itself.
    package: bool


def modules(package: Package, files: Sequence[str]) -> list[ModuleFile]:
    """The modules of `package` among `files` (sorted, relative to the project), sorted by name. A file whose path isn't a
    dotted Python identifier (a `my-scripts/` directory, `setup-helpers.py`) can't be imported, so it isn't one."""
    found: dict[str, tuple[str, bool, bool]] = {}

    def add(name: str, path: str, is_package: bool) -> None:
        stub = path.endswith(f".{STUB_EXTENSION}")
        held = found.get(name)
        # A stub stands in for its module; a module never replaces a stub.
        if held is not None and held[2] and not stub:
            return
        found[name] = (path, is_package, stub)

    if package.module:
        for extension in (SOURCE_EXTENSION, STUB_EXTENSION):
            path = f"{package.path}.{extension}"
            if _contains(files, path):
                add(package.name, path, False)
    else:
        prefix = f"{package.path}/"
        for file in _under(files, prefix):
            relative = file[len(prefix) :]
            if "." not in relative:
                continue
            stem, extension = relative.rsplit(".", 1)
            if extension not in (SOURCE_EXTENSION, STUB_EXTENSION):
                continue
            parts = stem.split("/")
            if not all(is_identifier(part) for part in parts):
                continue
            is_package = parts[-1] == PACKAGE_INIT
            if is_package:
                parts = parts[:-1]
            add(".".join([package.name, *parts]), file, is_package)
    return [
        ModuleFile(name, path, is_package)
        for name, (path, is_package, _) in sorted(found.items())
        if not _excluded(package, name, is_package)
    ]


def _contains(files: Sequence[str], path: str) -> bool:
    """Whether `path` is one of `files`, sorted."""
    index = bisect.bisect_left(files, path)
    return index < len(files) and files[index] == path


def _under(files: Sequence[str], prefix: str) -> Iterator[str]:
    """The files of `files`, sorted, that start with `prefix`, found by where they start rather than by reading all."""
    index = bisect.bisect_left(files, prefix)
    while index < len(files) and files[index].startswith(prefix):
        yield files[index]
        index += 1


def _excluded(package: Package, name: str, is_package: bool) -> bool:
    """Whether the module `name` (a package's `__init__` when `is_package`) is in a subpackage `package` doesn't ship."""
    holder = name if is_package or "." not in name else name.rsplit(".", 1)[0]
    return any(holder == excluded or holder.startswith(f"{excluded}.") for excluded in package.excluded)
