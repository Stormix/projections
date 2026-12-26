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
| `python` | The interpreter that parses; default the first of `python3`, `python` and `py -3` that runs the helper. Named on `PATH` (`python3.12`) or by absolute path. One inside the repository (`.venv/bin/python`) never runs, as the repository controls it: named it is refused, on `PATH` passed over (`src/interpreter.rs`) |

## Parts

`src/lib.rs` is the descriptor and the default composition of the
[`python-api`](../python-api/README.md) library's stages
(`python-public-api/packages`, `python-public-api/modules` and
`python-public-api/parse`), which finds the packages from `pyproject.toml`,
lists and reads their modules, and has the helper parse them:

```rust
pub fn collect(cx: &Context) -> Result<Value> {
    extract(cx, defaults)
}
```

The library's README describes each part: the layout rules, which
`projections explore` calls through the catalog's `candidacy` to tell a library
from an application; the module list; the interpreter, never one inside the
repository; the Python the project requires; and `helper/python_public_api.py`,
which parses with `ast` and writes the `api/v0` model. The helper imports only
`ast`, `json` and `sys`, and runs isolated (`python -I -S -B`) from its own
directory, so nothing of the examined repository, its environment or its `site`
runs.

It is embedded in the released executable as `helpers/python-public-api/`.

## Extending

Teams mark their API in ways a static reading can't know: an `experimental`
subpackage that ships but isn't the API yet, or an `@internal` decorator on
functions and methods that are public only by Python's naming rule. Add the
convention as a stage of your own over the library's default composition: after
`modules` to change which modules are parsed, after `parse` to keep, drop or
annotate declarations (`Api::retain` drops one with all it contains). The
extension is a custom extractor: a small Rust program that runs the library's
`run` with the default composition and your stages. Every other declaration is
the built-in's, under the same ID:

```rust
use projections_extractor_python_api::{STAGE_PARSE, Stage, defaults};

fn main() -> std::process::ExitCode {
    let internal = Stage::new("internal", |api| {
        api.retain(|declaration| {
            let decorators = declaration["data"]["contract"]["attributes"].as_array();
            !decorators.into_iter().flatten().any(|decorator| decorator == "@internal")
        });
        Ok(())
    });
    projections_extractor_python_api::run(|options| defaults(options).after(STAGE_PARSE, [internal]))
}
```

```json
{
  "id": "api",
  "extractor": {
    "command": ["cargo", "run", "--quiet", "--manifest-path", "tools/api/Cargo.toml"],
    "sources": ["tools/api"]
  },
  "renderer": "api"
}
```

The [`python-api` README](../python-api/README.md) describes the core (the
`Api`, its packages, modules and declarations, and `retain`), the stages, and
the example its extension conformance test runs.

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
`tests/api.rs` runs the helper with this machine's Python and compares them.
`tests/output.rs` pins the extraction, or the failure, and the diagnostics for
every fixture and input, byte for byte, in `tests/fixtures/goldens`. Regenerate
them with
`PROJECTIONS_UPDATE_GOLDEN=1 cargo test -p projections-extractor-python-public-api`.
