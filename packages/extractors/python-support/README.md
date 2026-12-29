---
description: "Interim: the bridge from a Rust built-in to its Python extractor, until the Python extractors publish to PyPI"
---

# Python support

`projections-extractor-python-support` is shared by the Python built-ins; it
registers no extractor itself. It is interim
([0102](../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)):
it is deleted when the Python extractors publish to PyPI and move out of the
CLI.

The Python built-ins are `django-schema` and `python-public-api`. Each is a
program of its own, [`sdk-python/cmd/<id>/main.py`](../sdk-python/README.md),
that runs its library's default composition as a team's own extractor runs it.
Its Rust crate describes it and runs the program with `run`:

```rust
const PROGRAM: Program = Program {
    id: "django-schema",
    libraries: &["django"],
    schema: "database/v0",
    validate,
};

projections_extractor_python_support::run(cx, &PROGRAM)
```

`run` runs the program with the machine's Python, the request on stdin and the
revision's files listed for it. The Python runs isolated (`-I -B`), so it reads
no `PYTHON*` variable, and a small bootstrap puts the program's own directory,
the Python SDK (`projections`) and the built-in's libraries first on `sys.path`.
Nothing the repository holds is imported before the standard library, even when
a granted `PYTHONPATH` names the working directory, and what the program runs,
such as a helper, gets the granted variables exactly as they are. Its warnings
are the extractor's, a failure it reports is the extractor's failure, in its
words, and its extraction is read again here, so its numbers are written as a
Rust built-in writes them, and checked against its schema and `validate`.

## Requirements

- Python 3.9 or newer on `PATH`, outside the examined repository: the first of
  `python3`, `python` and `py -3` that is runs the program. One the repository
  holds or links to (a virtual environment, a script named `python3`) is passed
  over, since the repository controls what it runs. Nothing is installed.
- Nothing else. A distribution of Projections ships the SDK's module
  (`helpers/python-sdk`) and the Python built-ins' programs and libraries
  (`helpers/python-extractors`); a source checkout runs them from
  `packages/cli/python` and `packages/extractors/sdk-python`.

What a library runs in the project, such as `django-schema`'s helper under
`inputs.python`, it runs through the SDK's tool runner, behind `--trust`.
`python-public-api`'s parser runs only its interpreter's standard library, so it
runs through the tool runner without `--trust`.

## Tests

`cargo test -p projections-extractor-python-support` runs stand-in programs with
the machine's Python, the SDK and their libraries, reads the failure one
reports, picks the first Python new enough among stand-in launchers, passes over
one inside the repository, and says when a distribution lacks a program.
