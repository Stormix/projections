---
description: "The Python built-ins' libraries and programs, which the CLI bundles until they publish to PyPI"
---

# The Python extractors

The libraries and programs of the built-in extractors written in Python, on the
[Python extractor SDK](../../cli/python/README.md) (`projections`). Each library
is a distribution a team installs to compose its own conventions on top of a
built-in, rather than fork it
([built-ins from public parts](../../../docs/design/built-ins-from-public-parts.md)):

| Directory                    | Distribution, module                                  | Built-ins                                                                                                                                                            |
| ---------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`django`](django/README.md) | `githubnext-projections-django`, `projections_django` | [`django-schema`](../django-schema/README.md) (`projections_django.schema`), [`django-migrations`](../django-migrations/README.md) (`projections_django.migrations`) |
| [`python`](python/README.md) | `githubnext-projections-python`, `projections_python` | [`python-public-api`](../python-public-api/README.md) (`projections_python.api`)                                                                                     |

Each built-in is a program, `cmd/<id>/main.py`, that runs its library's default
composition, as a team's own extractor runs it with stages of its own.

Until the libraries publish to PyPI, the CLI bundles them with the programs and
the SDK (`helpers/python-extractors` and `helpers/python-sdk`), and each
built-in's Rust crate runs its program through the interim bridge
[`python-support`](../python-support/src/lib.rs), with the machine's Python 3.9
or newer, never one the examined repository holds
([0102](../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)).
Each library is versioned with Projections, and `npm run tools -- version` sets
its `pyproject.toml`, and its requirement of the SDK at exactly that version.
Each release attaches every library's wheel and sdist with the SDK's, which a
team installs with pip
([installing](../../cli/python/README.md#install-it-from-a-release));
`scripts/release-asset.mjs` builds them and `scripts/check-dists.mjs` proves
them ([PyPI publishing](../../../docs/maintainers/pypi-publishing.md)).
