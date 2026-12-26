---
id: '0065'
title: A built-in's end-to-end tests are data cases, run by one runner through the CLI
status: accepted
date: 2026-12-25
kind: decision
supersedes: []
superseded_by: []
keywords:
  - end-to-end
  - end to end
  - e2e
  - end-to-end tests
  - end-to-end cases
  - extractor cases
  - test cases
  - case.yaml
  - expected.json
  - golden
  - goldens
  - bless
  - PROJECTIONS_UPDATE_GOLDEN
  - PROJECTIONS_REQUIRE_TOOLCHAINS
  - native tests
  - native_tools
  - output.rs
  - Rust tests
  - built-in tests
  - extractor tests
  - test runner
  - regression test
paths:
  - 'packages/extractors/*/tests/**'
  - 'packages/cli/tests/native_tools/**'
  - 'tools/scripts/extractor-cases.mjs'
  - 'tools/scripts/extractor-cases/**'
links:
  - 'https://github.com/githubnext/projections/issues/1787'
  - packages/extractors/README.md#end-to-end-cases
  - '.decisions/0018-integrations-as-extractors.md'
  - '.decisions/0015-synthetic-fixtures.md'
---

# A built-in's end-to-end tests are data cases, run by one runner through the CLI

## Decision

A built-in extractor's end-to-end test is a case made of files beside the
extractor, in `packages/extractors/<id>/tests/cases/<case>/`: the repository it
examines, the definition's inputs, the toolchains it needs and the outcome it
expects (the extraction, or the failure, and the warnings; for two revisions,
also their comparison). One runner, `tools/scripts/extractor-cases.mjs`, runs
every case through the `projections` CLI, as a user runs it, offline, and
compares the outcome byte for byte. A contributor adds a test by adding files.

Rust test code is for the CLI's own tests and for the few things a case can't
express, such as an extraction a team's own pass edits before it is compared.

## Why

Built-ins are moving to their ecosystems' languages
([0018](0018-integrations-as-extractors.md),
[#1787](https://github.com/githubnext/projections/issues/1787)), but their
end-to-end tests were Rust, so a contributor who fixed a Python or Java
extractor had to write Rust to add a regression test for it. Data needs no
language, and running it through the CLI tests what users run, not a harness
beside it.

## Implications

- A case whose toolchain isn't installed is skipped with the reason; a CI job
  that installs it names it in `PROJECTIONS_REQUIRE_TOOLCHAINS`, and there the
  case fails instead.
- Outputs are machine-independent: the runner commits each repository with a
  fixed author and date, and writes the scratch repository and the home
  directory as placeholders.
- `--bless`, or `PROJECTIONS_UPDATE_GOLDEN=1`, writes what a case expects; a
  reviewer reads every file it wrote.
- Each built-in's Rust end-to-end tests (`tests/output.rs`,
  `packages/cli/tests/native_tools/`) move to cases, one built-in at a time,
  deleting only the tests the cases fully replace. Unit tests stay in the
  extractor's own language.

## Rejected alternatives

- End-to-end tests in each extractor's language: one harness per language, each
  calling the CLI its own way, to test the same thing.
- Calling extractors in-process from the test: it skips the CLI's definition,
  trust, normalization and failure reporting, which are what users get.
