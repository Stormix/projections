---
id: '0067'
title: "Built-ins move to their ecosystem's SDK even when that adds a runtime requirement"
status: superseded
date: 2026-12-26
kind: decision
supersedes: []
superseded_by: ['0092']
keywords:
  - runtime requirement
  - runtime requirements
  - toolchain
  - toolchains
  - toolchain on PATH
  - Python on PATH
  - Go on PATH
  - JDK on PATH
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
  - Python SDK
  - Go SDK
  - Java SDK
  - TypeScript SDK
  - django-migrations
  - go-orm-schema
  - jpa-schema
  - prisma-schema
  - customization
  - customisation
  - customize
  - trade-off
  - tradeoff
  - CI machines
  - dev boxes
paths:
  - packages/extractors/README.md
  - "packages/extractors/django-migrations/**"
  - "packages/extractors/django/**"
  - "packages/extractors/go-orm-schema/**"
  - "packages/extractors/sdk-go/goorm/**"
  - "packages/extractors/sdk-go/cmd/go-orm-schema/**"
  - "packages/extractors/jpa-schema/**"
  - "packages/extractors/sdk-java/jpa/**"
  - "packages/extractors/java-support/**"
  - "packages/extractors/prisma-schema/**"
  - "packages/extractors/prisma/**"
  - docs/design/proposals/extractor-sdks.md
links:
  - "https://github.com/githubnext/projections/issues/1787"
  - docs/design/proposals/extractor-sdks.md
  - ".decisions/0002-runs-last-in-ci.md"
  - ".decisions/0016-like-a-test-runner.md"
  - ".decisions/0017-correctness-over-zero-setup.md"
  - ".decisions/0018-integrations-as-extractors.md"
  - ".decisions/0036-dotnet-extractors-bundled-until-nuget.md"
  - ".decisions/0111-extractor-sdks-language-alone-and-idiomatic.md"
  - "https://github.com/githubnext/projections/pull/1820"
---

# Built-ins move to their ecosystem's SDK even when that adds a runtime requirement

## Decision

A built-in for a code ecosystem moves to that ecosystem's language SDK even when
it reads source statically and needs no toolchain today, so after the move it
needs that ecosystem's runtime on `PATH`: `django-migrations` moves to Python,
`go-orm-schema` to Go, `jpa-schema` to Java and `prisma-schema` to TypeScript.
We assume the toolchain is already present where Projections runs, on CI
machines and dev boxes, and Projections never installs it. A team customizing an
extractor in the language it already writes is worth more than an extractor that
needs nothing installed.

## Why

- **It's a conscious trade-off.** The owner's words: "we are assuming that
  relevant tool chains are probably already present in the places that we care
  about which is CI machines and dev boxes and we are highly valuing the ability
  for customers to customize their extraction pipelines using the technologies
  they are already familiar with".
- **The runtime is already there.** Projections runs last in CI, after the
  team's own steps installed its toolchain ([0002](0002-runs-last-in-ci.md)),
  and a developer working on a Django, Go or Java project has its runtime. A
  team that uses `django-migrations` writes Python.
- **Customization is in the team's language.** A stage of a team's own, such as
  a custom Django migration operation or a JPA naming strategy, is code in the
  language it writes, composed with the built-in's public stages
  ([0018](0018-integrations-as-extractors.md)), not a Rust crate and toolchain
  added to its build. Correctness and ergonomic customization already rank above
  zero setup ([0017](0017-correctness-over-zero-setup.md)), and Projections
  already runs code like a test runner ([0016](0016-like-a-test-runner.md)).
- **One implementation per integration.** Keeping static built-ins in Rust would
  split the code ecosystems into two kinds, or mean two implementations of each
  that drift ([the proposal](../docs/design/proposals/extractor-sdks.md)).

## Implications

- Nothing is ever installed for the user: a missing runtime fails the
  extraction, naming what's missing, as for any toolchain
  ([0002](0002-runs-last-in-ci.md)).
- A built-in that stays static after its move (it reads files and never runs the
  project) still needs no `--trust`; only the runtime is new. Moving changes the
  language, not what the extractor runs.
- Each moved built-in's docs page and the runtime requirements in
  [the extractors' README](../packages/extractors/README.md#runtime-requirements)
  say which runtime it now needs, from the release that moves it, and the
  release notes list it under behavior changes.
- Until each ecosystem's packages publish to its registry, the CLI bundles the
  moved built-in in its new language, as it does for .NET
  ([0036](0036-dotnet-extractors-bundled-until-nuget.md)) and Java
  ([0063](https://github.com/githubnext/projections/pull/1820)); the Java SDK
  itself needs only the JDK
  ([0111](0111-extractor-sdks-language-alone-and-idiomatic.md)).
- Language-neutral formats and lockfile readers stay bundled in Rust
  ([0048](0048-deprecation-optional-before-1-0.md)): they belong to no language
  a team would customize them in.

## Rejected alternatives

- Keeping static built-ins in Rust so they need nothing installed: a team
  customizing one needs a Rust toolchain and Rust code, which most teams don't
  write, and zero install isn't a goal
  ([0017](0017-correctness-over-zero-setup.md)).
- Two implementations, Rust for teams without the runtime and the ecosystem's
  language for teams that extend it: double the maintenance of every stage, and
  the two drift.
- Installing the runtime when it's missing: Projections never installs
  toolchains ([0002](0002-runs-last-in-ci.md)), and it would run setup the team
  never reviewed.
