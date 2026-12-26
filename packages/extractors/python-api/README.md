---
description: "The rules projections explore and doctor find a Python project's public API with, before anything runs"
---

# Python API rules

`projections-extractor-python-api` holds the rules `projections explore` and
`projections doctor` apply to a Python project before anything runs, through the
catalog's `candidacy`: where it keeps the packages it publishes, their modules,
the Python it requires, and which interpreter may parse it. Explore tells a
library, which has a package to import, from an application, and proposes the
[`python-public-api`](../python-public-api/README.md) built-in for it; doctor
and explore report an interpreter older than the project requires as a need.

The built-in extracts with the same rules, in Python: its library,
[`projections_python.api`](../sdk-python/python/README.md), has its own copy,
and `tests/agreement.rs` runs both over the same layouts (the unit tests' and
the built-in's fixtures) and fails when any answer differs, so the two never
drift.

- `src/layout.rs` finds the packages from `pyproject.toml`, each rule a named
  function: `inputs.packages`, the build backend's configuration
  (`declared_by_backend`), the `[project]` name's import name
  (`named_after_project`), then every package in `src/` (`packages_in_src`).
- `src/modules.rs` lists a package's modules: every `.py` and `.pyi` whose path
  is a dotted identifier, a stub standing in for its module, outside the
  subpackages setuptools doesn't ship.
- `src/interpreter.rs` resolves the interpreter through `PATH` and links, and
  refuses or passes over one inside the repository.
- `src/requires.rs` reads the Python the project requires (`requires-python`,
  else Poetry's `python`, `setup.cfg` or `setup.py`'s `python_requires`) and
  tells whether an interpreter is older than its lowest bound.

## Tests

`cargo test -p projections-extractor-python-api` runs the rules' unit tests,
`tests/agreement.rs`, which needs Python 3 on `PATH` and checks every code point
as an import name's first character and a following one, and
`tests/identifiers.rs`, which checks that the library's table of an import
name's letters and digits (`projections_python/api/_identifiers.py`) is the one
this toolchain's `char::is_alphabetic` and `char::is_alphanumeric` write; after
a Rust upgrade that changes them, `npm run tools -- fix` writes it again. The
built-in's own tests, with its fixtures and golden outputs, are in
[`python-public-api`](../python-public-api/README.md#tests).
