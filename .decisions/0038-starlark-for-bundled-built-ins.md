---
id: '0038'
title: Bundled Rust built-ins offer Starlark scripts, OpenAPI first, as an experiment
status: superseded
date: 2026-12-19
kind: decision
supersedes: []
superseded_by: ['0100']
keywords:
  - Starlark
  - starlark-rust
  - script
  - scripts
  - scripting
  - scripting language
  - embedded language
  - embedded transform language
  - transform language
  - embedded scripting
  - Rhai
  - Luau
  - Lua
  - Jsonnet
  - customize a built-in
  - customizing built-ins
  - bundled built-ins
  - bundled extractors
  - Rust built-ins
  - OpenAPI
  - openapi-spec
  - Kubernetes
  - kubernetes-resources
  - experimental
  - experiment
  - stage factory
  - stage factories
  - no toolchain
paths:
  - "packages/extractors/**"
  - "packages/cli/**"
  - docs/design/proposals/embedded-transform-language.md
links:
  - "https://github.com/githubnext/projections/pull/1343"
  - docs/design/proposals/embedded-transform-language.md
---

# Bundled Rust built-ins offer Starlark scripts, OpenAPI first, as an experiment

## Decision

The built-in extractors bundled with the CLI in Rust offer an embedded scripting
utility: Starlark, evaluated in the CLI with starlark-rust, so a team customizes
one with a short script that composes its pipeline, with no toolchain, build or
process of its own. `openapi-spec` offers it first, marked experimental, and
only after the stage-factory fix lands for the `openapi` and `kubernetes`
crates.

## Why

Without it, customizing a bundled built-in means a local extractor in Rust: a
toolchain and a build for a few lines of house convention. A script keeps the
pipeline model the SDKs share (`defaults(options)`, then `before`, `after`,
`replace` and `without` with the extractor's stage names,
[0019](0019-extractors-are-stage-pipelines.md)), so it's one more language for
the same composition rather than a new mechanism. Starting with one extractor,
marked experimental, lets the binding and the language prove themselves before
more extractors depend on them.

## Implications

- A script is a local extractor in a language core runs: it composes the
  extractor's public stages within that one extractor, like any local extractor
  ([0021](0021-built-ins-from-public-parts.md)).
- A script binds to stages that a factory makes with their options captured
  ([0019](0019-extractors-are-stage-pipelines.md)), which is why the `openapi`
  and `kubernetes` crates' stage-factory fix comes first.
- While it's experimental, its docs say so and the script surface may still
  change.
- Extractors in code ecosystems don't need it: their teams already have the
  language and its tools.
- Which language for good, which other built-ins offer it, trust, versioning,
  checking at load and editor support are still open in
  [the proposal](../docs/design/proposals/embedded-transform-language.md#decisions-for-the-owner).
- Where CEL ends and a script begins is
  [0039](0039-cel-and-starlark-boundary.md).

## Rejected alternatives

- Leaving customization of a bundled built-in to a local extractor in Rust: a
  toolchain and a build for a few lines of convention, in a language most teams
  don't write.
- Offering scripts on every bundled built-in at once: the binding and the
  language would be committed to before one extractor proved them.
