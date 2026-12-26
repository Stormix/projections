"""Where a Python project keeps the packages it publishes: read from `pyproject.toml` the way its build backend reads it,
without running anything. `locate` applies the rules in order and keeps the first that finds a package; each is a named
function below. They are the rules `projections explore` and `doctor` apply in Rust
(`packages/extractors/python-api/src/layout.rs`), and a test runs both over the same layouts
(`python-api/tests/agreement.rs`)."""

from __future__ import annotations

import bisect
import re
from dataclasses import dataclass, field
from typing import Any, Callable

from .._toml import loads
from .._values import trim
from ._identifiers import ALPHABETIC, NUMERIC
from .constants import PACKAGE_INIT, SETUP_PY, SETUPTOOLS_BACKEND, SOURCE_DIRECTORY, SOURCE_EXTENSION, STUB_EXTENSION

# The characters a setuptools `find` pattern, Poetry's `include` or PDM's `includes` holds when it is a glob, which
# includes files, not a package Python imports by name.
_GLOB = ("*", "?", "[")

# Where each range of the tables of letters and digits (`_identifiers`) starts, to find a code point's.
_ALPHABETIC_STARTS = [start for start, _ in ALPHABETIC]
_NUMERIC_STARTS = [start for start, _ in NUMERIC]


@dataclass
class Package:
    """One importable package (or single-module distribution) of the project."""

    #: Its import name, dotted for a subpackage: `flask`, `acme.client`.
    name: str
    #: Its directory, or for a single module its file without the extension, relative to the project.
    path: str
    #: Whether it is a single module (`acme.py`) rather than a directory of modules.
    module: bool
    #: The rule that found it, as `locate` names them.
    found_by: str
    #: Its subpackages the backend doesn't ship (dotted, `acme.experimental`), whose modules aren't read: setuptools
    #: ships only the packages it lists or finds.
    excluded: list[str] = field(default_factory=list)


def manifest(text: str) -> dict[str, Any]:
    """Parses `pyproject.toml`'s text; `_toml.TomlError` when it isn't TOML."""
    return loads(text)


def declares_project(manifest: Any) -> bool:
    """Whether the manifest declares a distribution (PEP 621's `[project]` table) rather than only configuring tools."""
    return isinstance(_at(manifest, "project"), dict)


def built_by_setuptools(manifest: Any) -> bool:
    """Whether setuptools builds the project, and so runs its `setup.py`: its `[build-system]` names setuptools' backend,
    or no backend, which pip builds with setuptools. `locate` doesn't read `setup.py`."""
    backend = _text(_at(manifest, "build-system", "build-backend"))
    return backend is None or trim(backend).startswith(SETUPTOOLS_BACKEND)


def setup_script(root: str) -> str:
    """The `setup.py` beside the `pyproject.toml` of the project in `root` (relative to the project, empty for its
    root)."""
    return _join(root, SETUP_PY)


def import_name(distribution: str) -> str:
    """The import name a distribution's name suggests: PEP 503's normalized name with `_` for its separators
    (`Flask-Login` imports as `flask_login`)."""
    name = ""
    separated = False
    for character in trim(distribution):
        if character in "-_.":
            separated = True
            continue
        if separated and name:
            name += "_"
        separated = False
        name += character.lower()
    return name


def locate(manifest: Any, names: list[str], root: str, files: list[str]) -> list[Package]:
    """The packages the project in `root` (relative to the project, empty for its root) publishes, whose files are `files`
    (sorted, relative to the project). The first rule that finds any wins:

    1. `names`, the definition's `inputs.packages`, looked up in the source roots (`_source_roots`);
    2. the build backend's own configuration (`_declared_by_backend`);
    3. the `[project]` name's import name, in a source root (`_named_after_project`);
    4. every package directly in `src/` (`_packages_in_src`).
    """
    listed = _Files(files)
    roots = _source_roots(manifest, root)
    if names:
        found = (_find_in_roots(name, roots, listed, "inputs.packages") for name in names)
        return [package for package in found if package is not None]
    rules: list[Callable[[], list[Package]]] = [
        lambda: _declared_by_backend(manifest, root, roots, listed),
        lambda: _named_after_project(manifest, roots, listed),
        lambda: _packages_in_src(root, listed),
    ]
    for rule in rules:
        found = rule()
        if found:
            return found
    return []


def is_identifier(name: str) -> bool:
    """Whether `name` can be imported: a Python identifier (`my-tool` can't be). Its letters and digits are those Rust's
    `char::is_alphabetic` and `char::is_alphanumeric` hold, from the tables the pinned toolchain writes (`_identifiers`),
    so the explore and doctor rules agree, whatever Unicode version this Python has."""
    if not name:
        return False
    first, rest = name[0], name[1:]
    if first != "_" and not _within(first, ALPHABETIC, _ALPHABETIC_STARTS):
        return False
    return all(character == "_" or _alphanumeric(character) for character in rest)


def _alphanumeric(character: str) -> bool:
    """Whether `character` is a letter or a digit, as Rust's `char::is_alphanumeric` reads it."""
    return _within(character, ALPHABETIC, _ALPHABETIC_STARTS) or _within(character, NUMERIC, _NUMERIC_STARTS)


def _within(character: str, ranges: tuple, starts: list) -> bool:
    """Whether `character` is in one of the inclusive `ranges`, whose starts are `starts`."""
    index = bisect.bisect_right(starts, ord(character)) - 1
    return index >= 0 and ord(character) <= ranges[index][1]


class _Files:
    """The project's files, sorted, and the set of them, to look one up."""

    def __init__(self, files: list[str]) -> None:
        self.sorted = files
        self.set = set(files)

    def under(self, prefix: str) -> list[str]:
        """The files whose paths start with `prefix`, in order."""
        return [file for file in self.sorted if file.startswith(prefix)]


def _at(value: Any, *keys: str) -> Any:
    """`value[keys[0]][keys[1]]…`, or `None` where one isn't a table holding the next."""
    for key in keys:
        if not isinstance(value, dict):
            return None
        value = value.get(key)
    return value


def _text(value: Any) -> str | None:
    """`value` when it is a string."""
    return value if isinstance(value, str) else None


def _texts(value: Any) -> list[str]:
    """The strings of `value` when it is an array, in order."""
    return [item for item in value if isinstance(item, str)] if isinstance(value, list) else []


def _source_roots(manifest: Any, root: str) -> list[str]:
    """The directories, relative to the project, where the backend looks for packages by name: the one it is configured
    with (setuptools' `package-dir` for the root package, PDM's `package-dir`, uv's `module-root`, maturin's
    `python-source`), else `src/` and then the project's own directory, the two layouts every backend accepts."""
    tool = _at(manifest, "tool")
    configured = [
        _text(_at(tool, "setuptools", "package-dir", "")),
        _text(_at(tool, "pdm", "build", "package-dir")),
        _text(_at(tool, "uv", "build-backend", "module-root")),
        _text(_at(tool, "maturin", "python-source")),
    ]
    for directory in configured:
        if directory is not None:
            return [_join(root, directory)]
    return [_join(root, SOURCE_DIRECTORY), _join(root, "")]


def _declared_by_backend(manifest: Any, root: str, roots: list[str], files: _Files) -> list[Package]:
    """The packages the build backend's configuration lists, in its own terms: setuptools' `packages` or `packages.find`,
    Hatch's wheel `packages`, Poetry's `packages`, Flit's `module`, uv's `module-name`, PDM's `includes` and maturin's
    `module-name`."""
    tool = _at(manifest, "tool")
    setuptools = _at(tool, "setuptools")
    listed = _at(setuptools, "packages")
    if isinstance(listed, list):
        return _listed_by_setuptools(setuptools, _texts(listed), root, roots, files)
    if isinstance(listed, dict) and "find" in listed:
        return _found_by_setuptools(listed["find"], root, files)
    hatch = _texts(_at(tool, "hatch", "build", "targets", "wheel", "packages"))
    if hatch:
        rule = "tool.hatch.build.targets.wheel.packages"
        return _present(_by_path(_join(root, path), files, rule) for path in hatch)
    poetry = _at(tool, "poetry", "packages")
    if isinstance(poetry, list):
        found = _present(_by_poetry(item, root, files) for item in poetry)
        if found:
            return found
    named: list[str] = []
    for value in (_at(tool, "flit", "module", "name"), _at(tool, "uv", "build-backend", "module-name")):
        if isinstance(value, str):
            named.append(value)
        else:
            named.extend(_texts(value))
    if named:
        rule = "tool.flit.module or tool.uv.build-backend"
        return _present(_find_in_roots(name, roots, files, rule) for name in named)
    pdm = _texts(_at(tool, "pdm", "build", "includes"))
    if pdm:
        found = (_by_path(_join(root, path), files, "tool.pdm.build.includes") for path in pdm if not _globbed(path))
        return _present(found)
    # maturin's `module-name` names the native module (`acme._core`); its package is the first part.
    module = _text(_at(tool, "maturin", "module-name"))
    if module is not None:
        return _present([_find_in_roots(module.split(".")[0], roots, files, "tool.maturin.module-name")])
    return []


def _listed_by_setuptools(setuptools: Any, names: list[str], root: str, roots: list[str], files: _Files) -> list[Package]:
    """setuptools' `packages` list: each listed package whose parent isn't listed, in its `package-dir` or a source root,
    without the subpackages it doesn't list. setuptools lists every subpackage too: those whose parent is listed are
    inside it."""
    rule = "tool.setuptools.packages"
    found = []
    for name in names:
        if any(name.startswith(f"{other}.") for other in names):
            continue
        mapped = _text(_at(setuptools, "package-dir", name))
        path = None if mapped is None else _join(root, mapped)
        if path is not None and _is_package(path, files):
            package: Package | None = Package(name, path, False, rule)
        else:
            package = _find_in_roots(name, roots, files, rule)
        if package is not None:
            found.append(_without_unlisted(package, names, files))
    return found


def _by_poetry(item: Any, root: str, files: _Files) -> Package | None:
    """The package one of Poetry's `packages` includes, from its `from` directory; none for a glob, which includes files,
    not a package Python imports by name."""
    include = _text(_at(item, "include"))
    if include is None or _globbed(include):
        return None
    source = _text(_at(item, "from")) or ""
    return _by_path(_join(_join(root, source), include), files, "tool.poetry.packages")


def _found_by_setuptools(find: Any, root: str, files: _Files) -> list[Package]:
    """setuptools' `packages.find`: the packages (directories with `__init__.py`, each inside another or a `where`
    directory, default the project's) whose dotted names its `include` patterns match (default all) and its `exclude`
    ones don't. Each selected package whose parent isn't selected is one found, without the subpackages it doesn't
    select (`exclude = ["acme.experimental*"]`)."""
    wheres = _texts(_at(find, "where")) or [""]
    include = _texts(_at(find, "include"))
    exclude = _texts(_at(find, "exclude"))
    found = []
    for where in wheres:
        directory = _join(root, where)
        selected = [
            name
            for name in _every_package(directory, files)
            if (not include or any(_wildcard(pattern, name) for pattern in include))
            and not any(_wildcard(pattern, name) for pattern in exclude)
        ]
        for name in selected:
            if _parent_package(name) in selected:
                continue
            path = _join(directory, name.replace(".", "/"))
            found.append(_without_unlisted(Package(name, path, False, "tool.setuptools.packages.find"), selected, files))
    return found


def _without_unlisted(found: Package, selected: list[str], files: _Files) -> Package:
    """`found` without the subpackages below it that `selected` (every package the backend ships, dotted) leaves out."""
    if found.module:
        return found
    base = found.path.rsplit("/", 1)[0] if "/" in found.path else ""
    prefix = f"{found.name.rsplit('.', 1)[-1]}."
    qualifier = f"{found.name.rsplit('.', 1)[0]}." if "." in found.name else ""
    found.excluded = [
        qualified
        for qualified in (f"{qualifier}{name}" for name in _every_package(base, files) if name.startswith(prefix))
        if qualified not in selected
    ]
    return found


def _parent_package(name: str) -> str:
    """The dotted package that holds `name`: `acme` for `acme.client`, empty for a top-level one."""
    return name.rsplit(".", 1)[0] if "." in name else ""


def _every_package(directory: str, files: _Files) -> list[str]:
    """Every package below `directory`, dotted, sorted: a directory with `__init__.py` or `__init__.pyi` whose parents up
    to `directory` are packages too, as setuptools finds them."""
    prefix = f"{directory}/" if directory else ""
    inits = {f"{PACKAGE_INIT}.{extension}" for extension in (SOURCE_EXTENSION, STUB_EXTENSION)}
    names = set()
    for file in files.under(prefix):
        rest = file[len(prefix) :]
        if "/" not in rest:
            continue
        path, name = rest.rsplit("/", 1)
        if name in inits and all(is_identifier(part) for part in path.split("/")):
            names.add(path.replace("/", "."))
    found = sorted(names)

    def rooted(name: str) -> bool:
        parent = _parent_package(name)
        while parent:
            if parent not in names:
                return False
            parent = _parent_package(parent)
        return True

    return [name for name in found if rooted(name)]


def _named_after_project(manifest: Any, roots: list[str], files: _Files) -> list[Package]:
    """The package or module named after the `[project]` name (`import_name`) in the first source root holding it."""
    name = _text(_at(manifest, "project", "name"))
    if name is None:
        return []
    return _present([_find_in_roots(import_name(name), roots, files, "project.name")])


def _packages_in_src(root: str, files: _Files) -> list[Package]:
    """Every package (a directory with `__init__.py`) directly inside `src/`: a `src` layout holds only what it
    publishes."""
    directory = _join(root, SOURCE_DIRECTORY)
    return [Package(name, _join(directory, name), False, "src") for name in _top_level_packages(directory, files)]


def _find_in_roots(name: str, roots: list[str], files: _Files, rule: str) -> Package | None:
    """The package `name` (dotted for a subpackage) in the first of `roots` holding it as a package or a single module."""
    relative = name.replace(".", "/")
    for root in roots:
        path = _join(root, relative)
        if _is_package(path, files):
            return Package(name, path, False, rule)
        if _is_module(path, files):
            return Package(name, path, True, rule)
    return None


def _by_path(path: str, files: _Files, rule: str) -> Package | None:
    """The package or module a backend names by its path (`src/acme`), its import name its last part."""
    path = path.rstrip("/")
    for extension in (SOURCE_EXTENSION, STUB_EXTENSION):
        if path.endswith(f".{extension}"):
            path = path[: -len(extension) - 1]
            break
    name = path.rsplit("/", 1)[-1]
    if _is_package(path, files) or (not _is_module(path, files) and _has_files_under(path, files)):
        return Package(name, path, False, rule)
    if _is_module(path, files):
        return Package(name, path, True, rule)
    return None


def _top_level_packages(directory: str, files: _Files) -> list[str]:
    """The names of the packages directly inside `directory`, sorted."""
    prefix = f"{directory}/" if directory else ""
    inits = {f"{PACKAGE_INIT}.{extension}" for extension in (SOURCE_EXTENSION, STUB_EXTENSION)}
    names = set()
    for file in files.under(prefix):
        rest = file[len(prefix) :]
        if "/" not in rest:
            continue
        name, inside = rest.split("/", 1)
        if inside in inits and is_identifier(name):
            names.add(name)
    return sorted(names)


def _is_package(path: str, files: _Files) -> bool:
    """Whether `path` is a regular package: a directory with `__init__.py` or `__init__.pyi`."""
    return any(_join(path, f"{PACKAGE_INIT}.{extension}") in files.set for extension in (SOURCE_EXTENSION, STUB_EXTENSION))


def _is_module(path: str, files: _Files) -> bool:
    """Whether `path` (without its extension) is a module file."""
    return bool(path) and any(f"{path}.{extension}" in files.set for extension in (SOURCE_EXTENSION, STUB_EXTENSION))


def _has_files_under(path: str, files: _Files) -> bool:
    """Whether any file is under the directory `path`: the first file sorted at or after its prefix starts with it."""
    prefix = f"{path}/"
    start = bisect.bisect_left(files.sorted, prefix)
    return start < len(files.sorted) and files.sorted[start].startswith(prefix)


def _globbed(path: str) -> bool:
    """Whether `path` is a glob."""
    return any(character in path for character in _GLOB)


def _present(found: Any) -> list[Package]:
    """The packages of `found`, without the `None`s of those not found."""
    return [package for package in found if package is not None]


def _join(directory: str, relative: str) -> str:
    """`relative` inside `directory`, both relative to the project; `.` and empty mean the project itself."""
    directory, relative = _clean(directory), _clean(relative)
    if not directory:
        return relative
    elif not relative:
        return directory
    else:
        return f"{directory}/{relative}"


def _clean(path: str) -> str:
    """`path` without trailing `/`s and leading `./`s; empty for `.`."""
    path = path.rstrip("/")
    while path.startswith("./"):
        path = path[2:]
    return "" if path == "." else path


def _wildcard(pattern: str, name: str) -> bool:
    """A setuptools `find` pattern, where `*` matches any characters (`acme*`, `tests.*`)."""
    expression = ".*".join(re.escape(part) for part in pattern.split("*"))
    return re.fullmatch(expression, name, re.DOTALL) is not None
