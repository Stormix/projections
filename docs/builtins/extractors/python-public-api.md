# Python public API

This extractor captures the public API of a Python library: the modules people
import, and the functions, classes, methods, properties, constants and type
aliases they expose, with full signatures. It reads the source with Python's own
`ast` module and never imports the package, so no code from the repository runs.
Compared across a pull request, it shows what changed for code that imports the
library.

<!-- generated: facts -->

- ID: `python-public-api`
- Extraction schema: [`api/v0`](../../reference/schemas/api.md)
- Drawn by default with: [`api`](../renderers/api.md)
- Needs `--trust`: No (`none`)
- Default timeout: 30 seconds (`execution.timeoutMs` 30000)
- Suggested when the repository has: `pyproject.toml`, `**/pyproject.toml`

<!-- end generated: facts -->

## When to use it

Use this extractor for a Python package that other code imports, such as a
library published to PyPI or an SDK shared within a monorepo, when you want to
review API changes as declarations instead of a source diff. Parameters becoming
keyword-only or positional-only, a new overload, a dataclass field reordered, a
property losing its setter or a name dropping out of `__all__` all stand out at
a glance.

It needs Python 3.9 or newer to parse with, and nothing else: no virtual
environment, no installed dependencies and no `--trust`. Applications, such as a
Django site or a service, usually publish no package to import, so
`projections explore` doesn't propose it for them. Nor does it yet propose a
setuptools project whose packages only `setup.py` lists
(`packages=find_packages()`), which these rules don't read: it lists it under
`notProposed`, naming the `setup.py` line, and `packages` reads it. For
TypeScript use [`typescript-public-api`](typescript-public-api.md), for Go use
[`go-public-api`](go-public-api.md), and for Rust use
[`rust-public-api`](rust-public-api.md).

In a repository with several libraries, `projections explore` proposes the
root's and at most eight below it, each with `inputs.root`. It proposes first
those most likely to be published: outside test, fixture, example, docs and
vendored directories, then those whose `pyproject.toml` names the distribution
(`[project] name`), then shallower ones, then those with more Python files, then
by path. It lists the rest under `notProposed`, each with where it ranked: to
read one, write its definition with `inputs.root`.

## What it reads

The extractor reads `pyproject.toml` from the project's directory (`root`, by
default the repository root) to find the packages the project publishes. It
applies these rules in order and stops at the first one that finds a package:

1. **`packages`**, when the definition names them (`["acme"]`, or a subpackage
   such as `["acme.client"]`), looked up in the source roots.
2. **The build backend's configuration**: setuptools' `packages` or
   `packages.find`, Hatch's wheel `packages`, Poetry's `packages`, Flit's
   `module`, uv's `module-name`, PDM's `includes` and maturin's `module-name`.
3. **The `[project]` name**, normalized the way Python imports it (`Flask-Login`
   becomes `flask_login`), as a package or single module in `src/` (a src
   layout) or beside `pyproject.toml` (a flat layout).
4. **Every package in `src/`**.

Source roots are `src/` and then the project's own directory, unless the backend
names another one (setuptools' or PDM's `package-dir`, uv's `module-root` or
maturin's `python-source`).

Every `.py` and `.pyi` file in a package is one of its modules, with a stub read
in place of its module when both exist, as type checkers read them. setuptools
ships only the packages it lists or finds, so a subpackage its `packages` or
`packages.find` leaves out (`exclude = ["acme.experimental*"]`) isn't read. The
interpreter (`python3`, then `python`, then `py -3`, or the one `python` names)
runs only its standard library, isolated (`-I -S -B`) in Projections' own helper
directory, and receives the sources on its standard input. It never imports or
runs your package. `python` names an interpreter on `PATH` (`python3.12`) or by
its absolute path. An interpreter inside the repository, such as
`.venv/bin/python`, never runs, because the repository controls it: named, it is
refused, and on `PATH` (an activated virtual environment) it is passed over for
the next one, following links. The extractor itself is a Python program that
Projections ships and runs with the machine's Python 3.9 or newer on `PATH`
(`python3`, `python` or `py -3`), never an interpreter inside the repository; it
needs nothing installed, and a revision without `pyproject.toml` needs no Python
at all.

A revision without `pyproject.toml` (before the project was added) has an
absent, empty API. A `pyproject.toml` from which none of the rules finds a
package fails and asks you to name the packages in `packages`.

## What counts as public

The extractor follows the rules that Python's users and type checkers share (the
typing specification's library interface):

- **Modules**: every module whose dotted path has no part starting with `_`. A
  private module (`acme._core`) contributes only what a public module
  re-exports. Test packages (`tests`, `test`) inside a package aren't API.
- **Names**: a module's `__all__`, when it declares one that can be read without
  running the module (a list or tuple of strings, `+=`, `.append`, `.extend`, or
  another module's `__all__` added; any other change to it, such as `.remove`,
  `.pop` or `del __all__[0]`, counts as computed, including one in an `if` or
  `while` test, a default value, a decorator or a loop target). Otherwise, the
  names it defines that don't start with `_`, plus what it re-exports: a
  redundant alias (`from .app import Flask as Flask`), or, in a package's
  `__init__`, anything it imports from its own submodules
  (`from .views import View`). Other imports (`import typing as t`,
  `from os import path`) are for the module's own use. A computed or conditional
  `__all__` is reported as a warning and the naming rule is applied instead;
  `__all__` set inside an `if`, `try`, `for`, `while` or `with` block counts as
  conditional.
- **Re-exports**: a declaration reachable by several public paths is shown once,
  at the shortest (`flask.Flask` rather than `flask.app.Flask`), with every path
  in `contract.native.paths`. A name re-exported from another distribution is a
  `re-export` entity naming its source.
- **Class members**: public methods, special methods (`__init__`, `__call__` and
  so on), properties, class and instance attributes (those `__init__` assigns to
  `self`), nested classes, and enumeration members. A dataclass gets the
  `__init__` its fields generate, with the fields after `KW_ONLY` and
  `kw_only=True` keyword-only and `init=False` fields left out, a subclass
  redeclaring a field included. Members a class inherits from a base that isn't
  public itself (`class Ledger(_Closable)`) are shown on it, marked
  `contract.native.inheritedFrom`, because nothing else shows them; they are
  found in Python's method resolution order, so a diamond's override wins as it
  does at run time. A subclass of an enumeration or a `TypedDict` is one too.

Each declaration's signature is written as Python writes it, normalized by the
parser, so reformatting the source (quotes, line breaks) changes nothing:

- **Functions and methods**: `def` or `async def`, with every parameter's
  annotation and default, `/` after positional-only parameters, `*` or `*args`
  before keyword-only ones and `**kwargs`. A function with `typing.overload`
  variants shows each overload, one per line, and hides the implementation.
  `contract.signatures` lists each overload's parameters without `self` or
  `cls`, and `contract.native.parameterKinds` gives each parameter's kind in
  Python's terms (`positional-only`, `keyword-only`, …).
- **Classes**: `class Name(Base, metaclass=Meta)`, with their decorators as an
  attribute (`@dataclass(frozen=True)`). Enumerations, protocols, `TypedDict`s
  and `NamedTuple`s each record their own `term`.
- **Properties**: `name: type`, with an `access` attribute that says `read-only`
  or `read and write`.
- **Constants and variables**: `NAME: type = value`. A module name in capitals,
  or a `Final` annotation, makes a constant. The value is written whole, however
  long, so a change anywhere in it shows; `contract.value` records a constant's,
  and a module's metadata's (`__version__`), which
  `presentation.versionAttributes` names so `explore --sweep` reads a release
  that only moves the version as a version bump, not an API change.
- **Type aliases**: `TypeAlias` annotations, `type` statements, subscripted
  generics assigned at module level (`Headers = dict[str, str]`), `TypeVar`s and
  `NewType`s.

IDs are `python:` followed by the canonical import path
(`python:ledgerkit.Ledger.post`), so moving a declaration between private
modules without changing what the package exports produces no diff. Evidence
points to the defining file and line. The extraction declares
`metadata.ecosystem: "python"`, and `metadata.packages` lists the packages read
and the rule that found each.

## Options

<!-- generated: inputs -->
<!-- prettier-ignore -->
| Input | Meaning |
|---|---|
| `packages` | Import names of the packages to read (`acme`, `acme.client`); default those pyproject.toml publishes. |
| `python` | Python 3.9+ interpreter that parses the sources with its standard library, by name on PATH or absolute path; default python3, python or py -3. |
| `root` | The project's directory, holding pyproject.toml, relative to the repository; default the root. |

<!-- end generated: inputs -->

## Extending it with your conventions

The built-in is composable: it is composed from the public Python library
[`projections_python`](../../../packages/extractors/sdk-python/python/README.md)
(`projections_python.api`). When your team marks its API in ways Python's naming
rules don't show (an `experimental` subpackage that ships but isn't the API yet,
or an `@internal` decorator on functions that are public only by their names),
add the convention as a pass: leave modules out before they are parsed, or keep,
drop or annotate declarations after. You write this in a small Python program,
run as a custom extractor, without forking the built-in; every other declaration
is the built-in's, under the same ID. See
[Extending](../../../packages/extractors/python-public-api/README.md#extending).

## What a comparison shows

The [`api`](../renderers/api.md) renderer shows every module and declaration
with its signature, either side by side or as a unified diff. Added, removed and
modified declarations appear with inline signature diffs, and a member's name is
qualified by its module and class (`ledgerkit.Ledger.post`). The summary bar
counts declarations and changes.

The
[`api-compatibility`](../../../packages/comparators/api-compatibility/README.md)
comparator has no Python rules yet, so it applies only the rules every ecosystem
shares.

## Start from this definition

<!-- generated: definition -->

```json
{
  "extractor": "python-public-api",
  "id": "python-public-api",
  "presentation": {
    "versionAttributes": [
      "value"
    ]
  },
  "renderer": "api",
  "title": "Python public API"
}
```

<!-- end generated: definition -->

## Limitations

- Names are read statically. A module `__getattr__` that serves names lazily, an
  `__all__` computed or set conditionally at import time, and names created by
  `exec`, `globals()` or decorators that replace a function aren't seen; the
  first two are reported as warnings.
- Markers your team gives its API (an `@internal` decorator, an `experimental`
  subpackage) don't change what is public, unless you add them as a convention
  (see [Extending](#extending-it-with-your-conventions)).
- Inherited members are shown only from first-party bases that aren't public
  themselves. A public base's members appear once, on that base.
- Compiled extension modules (`.so`, `.pyd`) have no source to read. A stub file
  (`.pyi`) beside one is read in its place.
- The interpreter must parse every module: a package using Python 3.12 syntax
  needs Python 3.12 or newer to parse with. When the interpreter is older than
  the project's `requires-python` (in `pyproject.toml`, Poetry's
  `[tool.poetry.dependencies] python`, or `python_requires` in `setup.cfg` or
  `setup.py`), `projections explore` and `projections doctor` report the Python
  to install as a need, and a module that then fails to parse fails naming it.
  Set `python` to an interpreter that new (`python3.14` on `PATH`, or its
  absolute path). Only the lowest version it accepts counts: a newer interpreter
  still parses older syntax.

## Related

- [`api`](../renderers/api.md) is the renderer that displays these declarations.
- [`python-dependencies`](python-dependencies.md) maps the same project's
  dependencies.
- [`typescript-public-api`](typescript-public-api.md),
  [`go-public-api`](go-public-api.md), [`rust-public-api`](rust-public-api.md),
  [`swift-public-api`](swift-public-api.md) and
  [`dotnet-public-api`](dotnet-public-api.md) provide the same model for other
  languages.

## How it works

See the
[package README](../../../packages/extractors/python-public-api/README.md) for
how the parts fit together.

## Build your own

Consider writing a custom extractor when the declarations a package exports
aren't the surface you need to review:

- **Another surface**, such as a web framework's routes, a CLI's commands and
  options (Click, Typer or `argparse`), or the settings a service reads.
- **Facts the parser doesn't have**, like deprecation warnings a function emits,
  or names a plugin system registers at import time.

Try the lighter options first: `packages` scopes the API to the packages you
publish, and `root` points at a project below the repository root. To change the
visual layout, keep this extractor and write a custom renderer.

**With the CLI**, scaffold a Python extractor while keeping the `api` renderer:

```sh
projections init <id> --language python --renderer api
```

Any extractor that emits `api/v0` declarations with a `data.signature` works
with the `api` renderer. Walk through
[Write your first extractor](../../guides/first-extractor.md) to get started.
