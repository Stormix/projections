---
id: '0092'
title: "A built-in for a code ecosystem is written in that ecosystem's language and may require its runtime"
status: accepted
date: 2026-12-27
kind: decision
supersedes: ['0067']
superseded_by: []
keywords:
  - runtime requirement
  - runtime requirements
  - ecosystem runtime
  - toolchain
  - toolchains
  - toolchain on PATH
  - runtime on PATH
  - Python on PATH
  - Go on PATH
  - JDK on PATH
  - Node on PATH
  - Ruby on PATH
  - Elixir on PATH
  - PHP on PATH
  - Swift on PATH
  - .NET runtime
  - static
  - static extractor
  - static built-in
  - reads source
  - no toolchain
  - zero install
  - zero-install
  - no install
  - nothing to install
  - single binary
  - one binary
  - bundled
  - Rust
  - move out
  - moving out
  - ecosystem SDK
  - language SDK
  - native language
  - native ecosystem
  - customization
  - customisation
  - customize
  - trade-off
  - tradeoff
  - CI machines
  - dev boxes
paths:
  - "packages/extractors/**"
  - ".built-ins/extractors/**"
  - "docs/builtins/extractors/**"
  - docs/guides/contribute-a-built-in-extractor.md
  - docs/design/proposals/extractor-sdks.md
links:
  - ".decisions/0002-runs-last-in-ci.md"
  - ".decisions/0016-like-a-test-runner.md"
  - ".decisions/0017-correctness-over-zero-setup.md"
  - ".decisions/0018-integrations-as-extractors.md"
  - ".decisions/0036-dotnet-extractors-bundled-until-nuget.md"
  - ".decisions/0048-deprecation-optional-before-1-0.md"
  - ".decisions/0061-python-extractors-bundled-until-pypi.md"
  - ".decisions/0067-built-ins-move-to-their-ecosystem-runtime.md"
  - docs/design/proposals/extractor-sdks.md
  - "packages/extractors/README.md"
---

# A built-in for a code ecosystem is written in that ecosystem's language and may require its runtime

## Decision

A built-in extractor for a code ecosystem is written in that ecosystem's
language, on its extractor SDK, and may require that ecosystem's runtime on
`PATH`, even when it only reads files. Projections assumes the toolchain is
already present where it runs, on CI machines and dev boxes, and never installs
it. A team customizing an extractor in the language it already writes is worth
more than an extractor that needs nothing installed. Built-ins for
language-neutral formats and lockfiles stay in Rust, bundled with the CLI
([0048](0048-deprecation-optional-before-1-0.md)).

This supersedes [0067](0067-built-ins-move-to-their-ecosystem-runtime.md), which
stated the same trade as a list of built-ins to move; the rule doesn't depend on
which have moved.

## Why

- **It's a conscious trade-off.** The owner's words: "we are assuming that
  relevant tool chains are probably already present in the places that we care
  about which is CI machines and dev boxes and we are highly valuing the ability
  for customers to customize their extraction pipelines using the technologies
  they are already familiar with".
- **The runtime is already there.** Projections runs last in CI, after the
  team's own steps installed its toolchain ([0002](0002-runs-last-in-ci.md)),
  and a developer working on a project in an ecosystem has its runtime.
- **Customization is in the team's language.** A stage of a team's own is code
  in the language it writes, composed with the built-in's public stages
  ([0018](0018-integrations-as-extractors.md)), not a Rust crate and toolchain
  added to its build. Correctness and ergonomic customization already rank above
  zero setup ([0017](0017-correctness-over-zero-setup.md)), and Projections
  already runs code like a test runner ([0016](0016-like-a-test-runner.md)).
- **One implementation per integration.** Keeping built-ins that read source
  statically in Rust would split code ecosystems into two kinds, or mean two
  implementations of each that drift.

## Implications

- Nothing is ever installed for the user: a missing runtime fails the
  extraction, naming what's missing, as for any toolchain
  ([0002](0002-runs-last-in-ci.md)).
- A built-in that only reads files needs no `--trust`, whatever runtime it
  needs: the runtime changes the language, not what the extractor runs.
- Each built-in's docs page and the runtime requirements in
  [the extractors' README](../packages/extractors/README.md#runtime-requirements)
  say which runtime and version it needs, and a release that adds a requirement
  lists it under behavior changes.
- Until an ecosystem's packages publish to its registry, the CLI bundles its
  built-ins in their own language, as it does for .NET
  ([0036](0036-dotnet-extractors-bundled-until-nuget.md)) and Python
  ([0061](0061-python-extractors-bundled-until-pypi.md)).

## Rejected alternatives

- Keeping built-ins that read source statically in Rust so they need nothing
  installed: a team customizing one needs a Rust toolchain and Rust code, which
  most teams don't write, and zero install isn't a goal
  ([0017](0017-correctness-over-zero-setup.md)).
- Two implementations, Rust for teams without the runtime and the ecosystem's
  language for teams that extend it: double the maintenance of every stage, and
  the two drift.
- Installing the runtime when it's missing: Projections never installs
  toolchains ([0002](0002-runs-last-in-ci.md)), and it would run setup the team
  never reviewed.
