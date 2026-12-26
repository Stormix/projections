---
description: "The core of python-public-api, public so a team composes its own API conventions on top"
---

# Python API

`projections-extractor-python-api` is the core of the
[`python-public-api`](../python-public-api/README.md) built-in, public so a team
can encode its own conventions on top of it rather than fork it. The built-in is
this crate's default composition:

```rust
projections_extractor_python_api::extract(cx, projections_extractor_python_api::defaults)
```

An extension is a custom extractor in Rust: the same composition with stages of
its own, run as an extractor process by `run`:

```rust
fn main() -> std::process::ExitCode {
    projections_extractor_python_api::run(|options| defaults(options).after(STAGE_PARSE, [internal()]))
}
```

It parses with the Python helper it ships, run by the interpreter the inputs
name, and uses the [Rust extractor SDK](../sdk/README.md). Add it from this
repository at the release of the Projections that runs it:

```toml
[dependencies]
projections-extractor-python-api = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
projections-extractor-sdk = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
```

## The core

- `src/layout.rs` finds the packages from `pyproject.toml`, each rule a named
  function: `inputs.packages`, the build backend's configuration
  (`declared_by_backend`), the `[project]` name's import name
  (`named_after_project`), then every package in `src/` (`packages_in_src`).
  `projections explore` calls the same rules through the catalog's `candidacy`
  to tell a library from an application.
- `src/modules.rs` lists a package's modules: every `.py` and `.pyi` whose path
  is a dotted identifier, a stub standing in for its module, outside the
  subpackages setuptools doesn't ship.
- `src/interpreter.rs` resolves the interpreter through `PATH` and links, and
  refuses or passes over one inside the repository.
- `src/requires.rs` reads the Python the project requires (`requires-python`,
  else Poetry's `python`, `setup.cfg` or `setup.py`'s `python_requires`) and
  tells whether an interpreter is older than its lowest bound. A parse failure
  names it, and `projections explore` and `doctor` call it through the catalog's
  `candidacy` to report the interpreter to install as a need.
- `src/lib.rs` holds the `Api` the stages build: the packages (`Package`), their
  modules with their sources (`Module`), read through the Context (so the runner
  can serve them from Git objects, `access: files`), then the declarations the
  helper writes. `Api::retain` keeps the declarations a predicate accepts and
  drops every other one with all it contains and the relationships to and from
  them.
- `helper/python_public_api.py` parses them with `ast` and writes the `api/v0`
  model. It imports only `ast`, `json` and `sys`, and runs isolated
  (`python -I -S -B`) from its own directory, so nothing of the examined
  repository, its environment or its `site` runs. Its rules are named functions
  with docstrings: `public_modules`, `public_names`, `is_reexport`, `resolve`,
  `canonical_path`, `dataclass_fields`, `hidden_bases` and the rest; its
  constants are at its top.

The helper is embedded in the released executable as
`helpers/python-public-api/` and works with Python 3.9 or newer. `ast.unparse`
normalizes annotations and defaults, so the extraction is the same whatever the
source's formatting, and the same with every Python from 3.9 (the tests' golden
files hold on Python 3.9 and 3.14 alike).

## Stages

`defaults(options)` runs these stages over an `Api`, in order:

| Stage                                           | What it does                                                                                                                                                                                                                      |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `python-public-api/packages` (`STAGE_PACKAGES`) | Reads `inputs.root`, `inputs.packages` and `pyproject.toml`, and finds the packages (`layout::locate`). A revision without the manifest, or without every package `inputs.packages` names, is absent, and later stages do nothing |
| `python-public-api/modules` (`STAGE_MODULES`)   | Lists each package's modules (`modules::modules`) and reads their sources into `Api::modules`                                                                                                                                     |
| `python-public-api/parse` (`STAGE_PARSE`)       | Has the helper parse the modules into the public declarations (`Api::entities`) and the `contains` relationships between them (`Api::relationships`); a module it can't parse fails, naming its line                              |

Each stage has a factory that makes it: `packages(root, names)`, `modules()` and
`parse(python)`. `defaults(options)` builds the pipeline from them, giving a
stage its part of `Options`, the project's directory, its packages and the
interpreter (`root`, `packages`, `python`), which `options(definition)` reads
once from the definition's inputs; no stage reads the inputs while it runs.

`Pipeline` puts a stage of a team's own `before` or `after` a named one,
`replace`s one or runs `without` one; a composition naming a stage it lacks, or
with two stages of one name, fails, listing the stages it has.
`extract(cx, pipeline)` runs the pipeline and writes the extraction,
`run(pipeline)` runs it as an extractor process.

## Extending

A team's conventions are stages. One after `modules` changes what is parsed: it
removes modules from `Api::modules`, or adds generated ones. A module removed is
left out of the API entirely (`Api::excluded`): what another module imports from
it, and re-exports, isn't a declaration either, rather than a re-export of an
unknown module. One after `parse` changes the declarations: it reads each one's
[contract facts](../../../docs/reference/schemas/api.md#contract) (its
decorators are `data.contract.attributes`) and keeps, drops or annotates it.
This one leaves out every `experimental` subpackage and hides what a team marks
`@internal`, with all it contains:

```rust
use projections_extractor_python_api::{STAGE_MODULES, STAGE_PARSE, Stage, defaults};

fn main() -> std::process::ExitCode {
    let experimental = Stage::new("experimental", |api| {
        api.modules
            .retain(|module| !module.name.split('.').any(|part| part == "experimental"));
        Ok(())
    });
    let internal = Stage::new("internal", |api| {
        api.retain(|declaration| {
            let decorators = declaration["data"]["contract"]["attributes"].as_array();
            !decorators.into_iter().flatten().any(|decorator| decorator == "@internal")
        });
        Ok(())
    });
    projections_extractor_python_api::run(|options| {
        defaults(options)
            .after(STAGE_MODULES, [experimental])
            .after(STAGE_PARSE, [internal])
    })
}
```

Every other declaration is the built-in's, under the same ID, so a comparison
with the built-in's extraction lines up. `tests/extend.rs` is this extension's
conformance test: it runs it through `extract`, checks what it hides and that
the rest is unchanged, and that a composition naming a stage it lacks fails.

## Tests

`cargo test -p projections-extractor-python-api` runs the layout, module,
interpreter and requirement rules' unit tests, the conformance test
(`tests/extend.rs`), and `tests/helper.rs`, which checks the helper imports only
the standard library and itself. The built-in's own tests, with its fixtures and
golden outputs, are in
[`python-public-api`](../python-public-api/README.md#tests).
