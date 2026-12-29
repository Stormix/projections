---
id: '0100'
title: A built-in is customized with data, then a stage in its ecosystem's language, or a Starlark script when its format has none
status: accepted
date: 2026-12-28
kind: decision
supersedes: ['0038', '0068']
superseded_by: []
keywords:
  - customize a built-in
  - customizing built-ins
  - customization
  - customisation
  - customize
  - house conventions
  - conventions
  - data conventions
  - inputs.conventions
  - extractor options
  - options
  - settings
  - hooks
  - CEL hooks
  - option hooks
  - value hook
  - name hook
  - expression
  - expressions
  - expression language
  - CEL
  - Common Expression Language
  - Rust SDK hooks feature
  - projections_rules_hook
  - rules.wasm
  - deprecated
  - prisma-schema
  - go-orm-schema
  - stage
  - stages
  - stage factory
  - stage factories
  - programming model
  - code ecosystem
  - code ecosystems
  - ecosystem language
  - native SDK
  - language SDK
  - extractor SDK
  - Starlark
  - starlark-rust
  - script
  - scripts
  - scripting
  - scripting language
  - embedded language
  - embedded transform language
  - transform language
  - Rhai
  - Luau
  - Lua
  - Jsonnet
  - language-less
  - language-neutral
  - language-neutral formats
  - no programming language
  - format
  - formats
  - OpenAPI
  - openapi-spec
  - Kubernetes
  - kubernetes-resources
  - SQL DDL
  - bundled built-ins
  - Rust built-ins
  - experimental
  - experiment
  - trust
  - --trust
  - no toolchain
paths:
  - "packages/extractors/**"
  - ".built-ins/extractors/**"
  - "packages/cli/**"
  - packages/schemas/src/typebox/conventions.ts
  - docs/contracts/conventions.md
  - docs/design/proposals/embedded-transform-language.md
  - docs/design/proposals/extractor-sdks.md
links:
  - ".decisions/0012-additive-schemas.md"
  - ".decisions/0017-correctness-over-zero-setup.md"
  - ".decisions/0019-extractors-are-stage-pipelines.md"
  - ".decisions/0021-built-ins-from-public-parts.md"
  - ".decisions/0037-compose-parts-of-any-extractors.md"
  - ".decisions/0039-cel-and-starlark-boundary.md"
  - ".decisions/0092-built-ins-may-require-ecosystem-runtimes.md"
  - docs/contracts/conventions.md
  - docs/design/proposals/embedded-transform-language.md
  - docs/design/proposals/extractor-sdks.md
  - "https://github.com/githubnext/projections/pull/1256"
  - "https://github.com/githubnext/projections/pull/1343"
---

# A built-in is customized with data, then a stage in its ecosystem's language, or a Starlark script when its format has none

## Decision

A team customizes a built-in extractor with data first, and with code only for
what data can't say:

- **Data.** An extractor's settings are data: its inputs, conventions included
  (`inputs.conventions`: documentation tags, naming prefixes, suffixes and
  cases). They take no expression language and no hooks.
- **A stage in the ecosystem's language.** A built-in for an ecosystem built on
  a programming language is customized with a stage of the team's own, written
  in that language on the built-in's native SDK
  ([0092](0092-built-ins-may-require-ecosystem-runtimes.md)).
- **A Starlark script for a format with no language.** A built-in for a format
  with no programming language of its own, such as an OpenAPI document, a
  Kubernetes manifest or SQL DDL, is customized with a Starlark script that
  composes its public stages, evaluated in the CLI. Scripts are experimental and
  run only with `--trust`. `openapi-spec` offers them first, and other built-ins
  for such formats offer them one at a time.
- **CEL holds a single predicate or value**, in structural rules and custom
  comparators ([0039](0039-cel-and-starlark-boundary.md)). Anything that needs a
  stage is code.
- **A team can always write its own extractor**, in any SDK language, composing
  the published extractors' parts available in that language
  ([0037](0037-compose-parts-of-any-extractors.md)).

## Why

- **Data first.** Data is checked, documented and the same in every language;
  most house conventions are a tag, a prefix or a case.
- **One way beyond data.** Expression hooks were a second programming model
  beside stages, with another language to learn, check, bound and document. A
  stage keeps the pipeline model every SDK shares
  ([0019](0019-extractors-are-stage-pipelines.md)), with its language's errors,
  tests and versioning ([0021](0021-built-ins-from-public-parts.md)).
- **A language the team already has**
  ([0017](0017-correctness-over-zero-setup.md)). A Django or Go team writes
  Python or Go. A format has no language that goes with it: the services an
  OpenAPI document describes may be written in several, and Rust, which the
  format built-ins are written in, is one most teams don't write. A Starlark
  script needs no toolchain, build or process of its own and runs the same in
  every repository.
- **An experiment proves itself first.** Offering scripts on one extractor,
  marked experimental, lets the binding and the language prove themselves before
  more extractors depend on them.

## Implications

- Built-ins for code ecosystems don't offer Starlark scripts. Built-ins for
  formats with no language stay in Rust, bundled with the CLI
  ([0092](0092-built-ins-may-require-ecosystem-runtimes.md)), and don't ask a
  team for an ecosystem SDK.
- A definition that gives a CEL hook fails to load, naming where it is and
  saying to write a stage instead. The hooks `prisma-schema` and `go-orm-schema`
  took (`fields.<key>.value`, `naming.<rule>.name`) are removed, with the Rust
  SDK's `hooks` feature and `rules.wasm`'s `projections_rules_hook` export. New
  extractors and SDKs don't add expression options or CEL utilities.
- `conventions/v0.json` keeps those properties and their `hook` definition,
  marked `deprecated`, so the schema stays additive within v0
  ([0012](0012-additive-schemas.md)). They're removed before 1.0, with the other
  legacy paths.
- A script composes the built-in's public stages within that one extractor, like
  any local extractor ([0021](0021-built-ins-from-public-parts.md)). It binds to
  stages a factory makes with their options captured
  ([0019](0019-extractors-are-stage-pipelines.md)), so a built-in offers scripts
  only once its library exports a factory for each stage.
- While scripts are experimental, their docs say so and the script surface may
  change in any release. Whether Starlark stays is decided after real use.
- A script runs only with `--trust`, like any local extractor: starlark-rust
  isn't hardened against malicious code. Running scripts in an OS-sandboxed
  worker is the condition for lifting that.

## Rejected alternatives

- Expression hooks in extractor options, as each extractor's own choice: a
  second programming model beside stages, where the team's own language or a
  script already does the job.
- Native SDKs for every built-in, formats included: a team customizing its
  OpenAPI document would have to pick a language and install its toolchain, or
  write Rust, for a format that has neither.
- Starlark for every built-in, code ecosystems included: a second programming
  model beside the language the team already writes.
- A local extractor in Rust for a format with no language: a toolchain and a
  build for a few lines of house convention.
- Offering scripts on every format built-in at once: the binding and the
  language would be committed to before one extractor proved them.
- Removing the deprecated hook properties from `conventions/v0.json` now: it
  would narrow a v0 schema ([0012](0012-additive-schemas.md)).
