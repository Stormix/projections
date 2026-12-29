---
id: '0068'
title: Extractors take data conventions, not expression hooks
status: superseded
date: 2026-12-26
kind: decision
supersedes:
  - '0029'
superseded_by: ['0100']
keywords:
  - CEL
  - Common Expression Language
  - expressions
  - expression language
  - hooks
  - CEL hooks
  - option hooks
  - extractor options
  - conventions
  - data conventions
  - inputs.conventions
  - fields
  - value hook
  - naming
  - name hook
  - tiers
  - tier 2
  - Rust SDK hooks feature
  - projections_rules_hook
  - rules.wasm
  - prisma-schema
  - go-orm-schema
  - customization
  - customisation
  - customize
  - programming model
  - stage
  - stages
  - deprecated
paths:
  - "packages/extractors/conventions/**"
  - "packages/extractors/sdk/**"
  - "packages/extractors/prisma/**"
  - "packages/extractors/prisma-schema/**"
  - "packages/extractors/sdk-go/goorm/**"
  - "packages/extractors/go-orm-schema/**"
  - packages/schemas/src/typebox/conventions.ts
  - docs/contracts/conventions.md
  - docs/design/proposals/extractor-sdks.md
links:
  - docs/contracts/conventions.md
  - docs/design/proposals/extractor-sdks.md
  - ".decisions/0012-additive-schemas.md"
  - ".decisions/0017-correctness-over-zero-setup.md"
  - ".decisions/0021-built-ins-from-public-parts.md"
  - ".decisions/0039-cel-and-starlark-boundary.md"
  - ".decisions/0067-built-ins-move-to-their-ecosystem-runtime.md"
  - ".decisions/0092-built-ins-may-require-ecosystem-runtimes.md"
  - "https://github.com/githubnext/projections/pull/1256"
---

# Extractors take data conventions, not expression hooks

## Decision

An extractor's conventions are data (`inputs.conventions`: documentation tags,
naming prefixes, suffixes and cases), with no expression language. What data
can't say is a stage in the team's own extractor, written in its own language
with the extractor's native SDK. The CEL hooks `prisma-schema` and
`go-orm-schema` took (`fields.<key>.value`, `naming.<rule>.name`) are removed,
with the Rust SDK's `hooks` feature and `rules.wasm`'s `projections_rules_hook`
export.

## Why

Hooks were a second custom programming model beside stages: another language to
learn, check, bound and document, for the few conventions data can't say.
Built-ins move to their ecosystem's SDK
([0092](0092-built-ins-may-require-ecosystem-runtimes.md)), so a team already
customizes them in a language it uses, with that language's errors, tests and
versioning ([0017](0017-correctness-over-zero-setup.md),
[0021](0021-built-ins-from-public-parts.md)). One way to go beyond data is
simpler to learn and to keep correct than two.

## Implications

- A definition that gives a hook fails to load, naming where it is and saying to
  use a stage in your own language instead.
- `conventions/v0.json` keeps `fields.<key>.value`, `naming.<rule>.name` and
  their `hook` definition, marked `deprecated`, so the schema stays additive
  within v0 ([0012](0012-additive-schemas.md)). They're removed before 1.0, with
  the other legacy paths.
- New extractors and SDKs don't add expression options or CEL utilities.
- CEL stays the language of structural rules and custom comparator files:
  [0039](0039-cel-and-starlark-boundary.md) still sets the size of what one of
  their expressions may do.

## Rejected alternatives

- Keeping hooks as each extractor's own choice
  ([0029](0029-cel-is-each-extractors-choice.md)): two custom programming models
  where the team's own language already does the job.
- Removing the hook properties from `conventions/v0.json` now: it would narrow a
  v0 schema, which [0012](0012-additive-schemas.md) rules out, and the schemas
  aren't bumped to v1 before 1.0.
