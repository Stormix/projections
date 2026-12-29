---
description: "A Python package's public API, parsed with ast without importing it (python-public-api)"
---

# Python public API — `python-public-api`

The public modules and declarations of the packages a Python project publishes,
read statically: `pyproject.toml` says which packages, and Python's own `ast`
parses their modules without importing them. The user guide is
[its page](../../../docs/builtins/extractors/python-public-api.md).

```json
{
  "extractor": "python-public-api",
  "renderer": "api",
  "inputs": { "root": "sdk/python", "packages": ["acme"] }
}
```

<!-- prettier-ignore -->
| Input | Meaning |
|---|---|
| `root` | The project's directory, holding `pyproject.toml`; default the repository root |
| `packages` | Import names of the packages to read (`acme`, `acme.client`); default those `pyproject.toml` publishes |
| `python` | The interpreter that parses; default the first of `python3`, `python` and `py -3` that runs the helper. Named on `PATH` (`python3.12`) or by absolute path. One inside the repository (`.venv/bin/python`) never runs, as the repository controls it: named it is refused, on `PATH` passed over |

## Parts

Everything it extracts is the public Python library
[`projections_python.api`](../sdk-python/python/README.md), and its extraction
is that library's default composition of stages (`python-public-api/packages`,
`python-public-api/modules` and `python-public-api/parse`), which finds the
packages from `pyproject.toml`, lists and reads their modules, and has the
helper parse them. The built-in's program,
[`cmd/python-public-api/main.py`](../sdk-python/cmd/python-public-api/main.py),
runs it as a custom extractor composing its own conventions on top would:

```python
from projections_python.api import defaults, run

run(defaults)
```

`src/lib.rs` is the descriptor, the relevance hints and the programs `doctor`
checks, and runs the program through the interim bridge
[`python-support`](../python-support/README.md), with the machine's Python 3.9
or newer, never one the examined repository holds
([0102](../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)).
A revision without the project's `pyproject.toml` has no API, which it says
without running Python.

The library's README describes each part: the layout rules; the module list; the
interpreter, never one inside the repository; the Python the project requires;
and the helper, `projections_python/api/helper/python_public_api.py`, which
parses with `ast` and writes the `api/v0` model. The helper imports only `ast`,
`json` and `sys`, and runs isolated (`python -I -S -B`) from its own directory,
so nothing of the examined repository, its environment or its `site` runs.
`projections explore` and `doctor` apply the same layout, module, requirement
and interpreter rules before anything runs, in Rust
([`python-api`](../python-api/README.md)), and a test runs both copies over the
same layouts.

The released executable embeds the library and the program in
`helpers/python-extractors/`, with the Python SDK in `helpers/python-sdk/`.

## Extending

Teams mark their API in ways a static reading can't know: an `experimental`
subpackage that ships but isn't the API yet, or an `@internal` decorator on
functions and methods that are public only by Python's naming rule. Add the
convention as a stage of your own over the library's default composition: after
`modules` to change which modules are parsed, after `parse` to keep, drop or
annotate declarations (`Api.retain` drops one with all it contains). The
extension is a custom extractor: a small Python program that runs the library's
`run` with the default composition and your stages. Every other declaration is
the built-in's, under the same ID:

```python
from projections import Stage
from projections_python.api import STAGE_PARSE, defaults, run


def internal(api):
    # Declarations decorated `@internal` are hidden, with what they contain.
    api.retain(lambda declaration: "@internal" not in declaration["data"].get("contract", {}).get("attributes", []))


run(lambda options: defaults(options).after(STAGE_PARSE, Stage("internal", internal)))
```

```json
{
  "id": "api",
  "extractor": {
    "command": ["python3", "tools/api/extract.py"],
    "sources": ["tools/api"]
  },
  "renderer": "api"
}
```

The program runs with a Python 3.9 or newer that has the library installed; the
[`projections_python` README](../sdk-python/python/README.md) says how to
install it, and describes the core (the `Api`, its packages, modules and
declarations, and `retain`), the stages, and the example its extension
conformance test runs.

## Contract facts

Each declaration carries `data.contract`, its
[language-neutral contract facts](../../../docs/reference/schemas/api.md#contract):
its `declaration` and Python's `term` (`function`, `async method`, `property`,
`cached_property`, `class variable`, `instance attribute`, `enum`, `protocol`,
`TypedDict`, `NamedTuple`, `TypeVar`, …), every overload's `signatures` (without
`self` or `cls`), `static` for a `staticmethod` or `classmethod`, `abstract` for
an `abstractmethod`, `readonly` for constants, read-only properties and frozen
dataclass fields, `optional` for a `TypedDict`'s optional keys, `supertypes`
from a class's bases and `attributes` from its decorators. Python's own facts
are in `native`: `parameterKinds` (each overload's parameters' kinds), `binding`
(`staticmethod` or `classmethod`), `paths` (every public path of a re-exported
declaration), `inheritedFrom` (a member shown from a private base) and
`generated: "dataclass"` on a dataclass's generated `__init__`.

## Tests

`tests/fixtures/ledgerkit/{v1,v2}` is a src-layout package (Hatch, named after
its project) two releases apart: re-exports from a private module, a star
import, `__all__` in a submodule, overloads, a frozen dataclass with `KW_ONLY`
and `field(...)`, properties with and without a setter, class and static
methods, an async method, an enum, a `TypedDict`, a private base's inherited
members and a test package inside it. `tests/fixtures/tinyconf` is a flat layout
(setuptools) with `__all__ += submodule.__all__`, positional-only and
keyword-only parameters, a `Protocol`, `NamedTuple`s, `Final`, a `TypeVar`, a
`TYPE_CHECKING` import from a private vendored module, and files outside the
package. The api renderer's Python scenario
(`packages/renderers/api/fixtures/python-{before,after}.json`) is `ledgerkit`'s
extraction, and `tests/fixtures/tinyconf.expected.json` `tinyconf`'s;
`tests/api.rs` runs the built-in with this machine's Python and compares them.
`tests/output.rs` pins the extraction, or the failure (its summary and first
error), and the warnings for every fixture and input, byte for byte, in
`tests/fixtures/goldens`. Regenerate them with
`PROJECTIONS_UPDATE_GOLDEN=1 cargo test -p projections-extractor-python-public-api`.
`tests/library.rs` runs the library's own tests
(`packages/extractors/sdk-python/python/tests`), its extension conformance test
among them, with Python 3, the SDK and the library on `PYTHONPATH`.
