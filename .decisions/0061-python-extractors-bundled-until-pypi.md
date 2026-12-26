---
id: '0061'
title: "Interim: the CLI bundles the Python extractors, in Python, until they publish to PyPI"
status: accepted
date: 2026-12-24
kind: decision
supersedes: []
superseded_by: []
keywords:
  - interim
  - exception
  - bundled
  - bundle
  - Python
  - PyPI
  - django-schema
  - python-public-api
  - projections_django
  - githubnext-projections-django
  - program
  - helper
  - bridge
  - Rust crate
  - machine Python
paths:
  - "packages/extractors/python-support/**"
  - "packages/extractors/django-schema/**"
  - "packages/extractors/sdk-python/**"
  - "packages/cli/build.rs"
links:
  - ".decisions/0030-bundled-extractors.md"
  - ".decisions/0018-integrations-as-extractors.md"
  - ".decisions/0036-dotnet-extractors-bundled-until-nuget.md"
  - docs/design/proposals/extractor-sdks.md
---

# Interim: the CLI bundles the Python extractors, in Python, until they publish to PyPI

## Decision

Until the Python extractors' libraries publish to PyPI, the CLI keeps shipping
`django-schema` and `python-public-api` as each moves to Python, one at a time
(`django-schema` first): each one's existing Rust crate then runs its Python
program (`packages/extractors/sdk-python/cmd/<id>/main.py`) with the machine's
Python 3.9 or newer, the Python SDK and its library, which the CLI embeds
(`helpers/python-sdk` and `helpers/python-extractors`). This is a temporary
exception to [0030](0030-bundled-extractors.md), as
[0036](0036-dotnet-extractors-bundled-until-nuget.md) is for .NET. It ends when
the libraries publish to PyPI: then the extractors move out as packages a team
installs ([0018](0018-integrations-as-extractors.md)), and the bridge is
deleted.

The Django built-ins' library is the distribution
`githubnext-projections-django`, imported as `projections_django`;
`django-schema`'s core is its module `projections_django.schema`. Each later
Django built-in is a module of the same package.

## Why

Registry publishing isn't set up for the Python libraries yet. Moving the
extractors to Python now, behind the same definitions and with byte-identical
output, lets their libraries and public stages ship without changing anyone's
definition twice.

## Implications

- The Rust-to-Python bridge stays thin and is marked interim in code
  (`python-support`'s `run`, each crate's call to it, the CLI's
  `helpers/python-sdk` and `helpers/python-extractors`), so it can be deleted at
  the switch.
- The program runs with the machine's Python (`python3`, `python` or `py -3` on
  `PATH`), never an interpreter the examined repository holds or names; what the
  library runs in the project, such as `django-schema`'s helper under
  `inputs.python`, it runs through the SDK's tool runner, behind `--trust`.
- Each Rust Python duplicate is removed in the release its Python extractor
  ships: `django-models` with `django-schema`'s.
- `django-migrations` reads migrations without Python today, so it stays in Rust
  until moving it, and so requiring Python, is decided.

## Rejected alternatives

- Moving them out as packages now: there's no registry to publish them to yet,
  and every team would change its definitions before the packages exist.
- Running the program with `inputs.python`: the project's interpreter may be
  older than the SDK supports, and it is the repository's to choose, so it runs
  only what the library asks of it, behind `--trust`.
