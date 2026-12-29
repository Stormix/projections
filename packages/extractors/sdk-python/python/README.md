---
description: "A Python package's public API for Projections extractors: the core of python-public-api, public so a team composes its own conventions on top"
---

# Python for Projections extractors

`githubnext-projections-python`, imported as `projections_python`, is the
library of the Python built-ins, public so a team can encode its own conventions
on top of them rather than fork them. Its module `projections_python.api` is the
core of the [`python-public-api`](../../python-public-api/README.md) built-in,
which is its default composition, run by the built-in's program
([`cmd/python-public-api/main.py`](../cmd/python-public-api/main.py)):

```python
from projections_python.api import defaults, run

run(defaults)
```

An extension is a custom extractor in Python: the same composition with stages
of its own, run as an extractor process by `run`:

```python
run(lambda options: defaults(options).after(STAGE_PARSE, Stage("internal", internal)))
```

It needs Python 3.9 or newer, and uses the
[Python extractor SDK](../../../cli/python/README.md), `projections`, at exactly
its own version. Neither is on PyPI yet: until they are, the CLI bundles both to
run the built-in
([0102](../../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)),
and an extension installs both from the release of the Projections that runs it.
Each release attaches their wheels, each with its `.sha256` and the release
approval's attestation: download and verify them as
[the SDK's guide](../../../cli/python/README.md#install-it-from-a-release) does,
then install the library from that directory alone (`--no-index`), which brings
the SDK from it too:

```sh
python3 -m pip install --no-index --find-links wheels "githubnext-projections-python==<version>"
```

Or install both from this repository at the release's tag:

```sh
python3 -m pip install \
  "githubnext-projections @ git+https://github.com/githubnext/projections@v<version>#subdirectory=packages/cli/python" \
  "githubnext-projections-python @ git+https://github.com/githubnext/projections@v<version>#subdirectory=packages/extractors/sdk-python/python"
```

## The core

- `layout` finds the packages from `pyproject.toml`, each rule a named function:
  `inputs.packages`, the build backend's configuration (`_declared_by_backend`),
  the `[project]` name's import name (`_named_after_project`), then every
  package in `src/` (`_packages_in_src`). It reads TOML 1.1, as the Rust rules
  do, with the copy of [`tomli`](projections_python/_vendor/tomli/LICENSE) 2.5.0
  (MIT) the library ships, privately, in `projections_python._vendor`, on every
  Python, never the standard library's `tomllib`, so a manifest reads the same
  whichever Python runs it. An import name's letters and digits are those of a
  table the pinned Rust toolchain writes (`_identifiers`, generated), so the
  library reads a name as the Rust rules do whatever Unicode version its Python
  has.
- `modules` lists a package's modules: every `.py` and `.pyi` whose path is a
  dotted identifier, a stub standing in for its module, outside the subpackages
  setuptools doesn't ship.
- `interpreter` resolves the interpreter through `PATH` and links, and refuses
  or passes over one inside the repository.
- `requires` reads the Python the project requires (`requires-python`, else
  Poetry's `python`, `setup.cfg` or `setup.py`'s `python_requires`) and tells
  whether an interpreter is older than its lowest bound: a parse failure names
  it.
- `Api` is what the stages build: the packages (`Package`), their modules with
  their sources (`Module`), read through the SDK's request (so the runner can
  serve them from Git objects, `access: files`), then the declarations the
  helper writes. `Api.retain` keeps the declarations a predicate accepts and
  drops every other one with all it contains and the relationships to and from
  them.
- The helper, `projections_python/api/helper/python_public_api.py`, parses the
  modules with `ast` and writes the `api/v0` model. It imports only `ast`,
  `json` and `sys`, and runs isolated (`python -I -S -B`) from its own
  directory, through the SDK's tool runner, with the interpreter `inputs.python`
  names, else the first of `python3`, `python` and `py -3` that runs it. So
  nothing of the examined repository, its environment or its `site` runs, and it
  needs no `--trust`. Its rules are named functions with docstrings:
  `public_modules`, `public_names`, `is_reexport`, `resolve`, `canonical_path`,
  `dataclass_fields`, `hidden_bases` and the rest; its constants are at its top.

`ast.unparse` normalizes annotations and defaults, so the extraction is the same
whatever the source's formatting, and the same with every Python from 3.9.
`projections explore` and `doctor` apply the layout, module, requirement and
interpreter rules before anything runs, in Rust
([`python-api`](../../python-api/README.md)), whose `tests/agreement.rs` runs
both copies over the same layouts so they never drift.

`extract(request, compose)` runs a composition as the built-in does, and
`run(compose)` runs it as an extractor process. A failure the library reports
itself is a `Failure`, whose `summary` says in its own words what went wrong and
what to do, and `run` reports it with the SDK's `fail`.

## Stages

A `Stage` is the SDK's named step, here over the `Api` stages share.
`defaults(options)` is, in order:

| Stage                                           | What it does                                                                                                                                                                                                          |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `python-public-api/packages` (`STAGE_PACKAGES`) | Reads `pyproject.toml` in the project's directory and finds the packages (`layout.locate`). A revision without the manifest, or without every package `inputs.packages` names, is absent, and later stages do nothing |
| `python-public-api/modules` (`STAGE_MODULES`)   | Lists each package's modules (`modules.modules`) and reads their sources into `Api.modules`                                                                                                                           |
| `python-public-api/parse` (`STAGE_PARSE`)       | Has the helper parse the modules into the public declarations (`Api.entities`) and the `contains` relationships between them (`Api.relationships`); a module it can't parse fails, naming its line                    |

Each stage has a factory that makes it: `packages_stage(root, names)`,
`modules_stage()` and `parse_stage(python)`. `defaults(options)` builds the
pipeline from them, giving a stage its part of `Options`, the project's
directory, its packages and the interpreter (`root`, `packages`, `python`),
which `options(definition)` reads once from the definition's inputs; no stage
reads the inputs while it runs, and each checks its part as the input is
checked.

Compose with the SDK's `Pipeline` methods `before`, `after`, `replace` and
`without`, by stage name. A composition that names a stage it doesn't have, or
has two stages with one name, fails, naming the stages it has.

## Extending

A team's conventions are stages. One after `modules` changes what is parsed: it
removes modules from `Api.modules`, or adds generated ones. A module removed is
left out of the API entirely (`Api.excluded`): what another module imports from
it, and re-exports, isn't a declaration either, rather than a re-export of an
unknown module. One after `parse` changes the declarations: it reads each one's
[contract facts](../../../../docs/reference/schemas/api.md#contract) (its
decorators are `data.contract.attributes`) and keeps, drops or annotates it.
This one leaves out every `experimental` subpackage and hides what a team marks
`@internal`, with all it contains:

```python
from projections import Stage
from projections_python.api import STAGE_MODULES, STAGE_PARSE, defaults, run


def experimental(api):
    """Leaves out the modules of every `experimental` subpackage: they ship, but aren't the API yet."""
    api.modules = [module for module in api.modules if "experimental" not in module.name.split(".")]


def internal(api):
    """Hides the declarations decorated `@internal`, and what they contain."""
    api.retain(lambda declaration: "@internal" not in declaration["data"].get("contract", {}).get("attributes", []))


run(
    lambda options: defaults(options)
    .after(STAGE_MODULES, Stage("experimental", experimental))
    .after(STAGE_PARSE, Stage("internal", internal))
)
```

Every other declaration is the built-in's, under the same ID, so a comparison
with the built-in's extraction lines up. `tests/test_extend.py` is this
extension's conformance test: it runs it through `extract`, checks what it hides
and that the rest is unchanged, and that a composition naming a stage it lacks
fails.

## Tests

`cargo test -p projections-extractor-python-public-api --test library` runs the
conformance test and the library's own (`tests/`: the layout, module,
requirement, interpreter and TOML rules, the stage factories, and that the
helper imports only the standard library and itself) with Python 3, the SDK and
the library on `PYTHONPATH`:

```sh
PYTHONPATH=packages/cli/python:packages/extractors/sdk-python/python \
  python3 -m unittest discover -s packages/extractors/sdk-python/python/tests
```

The built-in's fixtures and golden outputs are in
[`python-public-api`](../../python-public-api/README.md#tests), whose
`tests/output.rs` pins its output byte for byte.
