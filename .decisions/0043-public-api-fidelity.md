---
id: '0043'
title: A public API change is never silently invisible
status: accepted
date: 2026-12-19
kind: decision
supersedes: []
superseded_by: []
keywords:
  - public API
  - public-api
  - API compatibility
  - api-compatibility
  - fidelity
  - no change
  - silent
  - invisible
  - fail visible
  - printed
  - contract.printed
  - declaration emit
  - d.ts
  - IDs
  - identity
  - duplicate ID
  - unique IDs
  - documentation ID
  - oracle
  - differential testing
  - mutation testing
  - ApiCompat
  - apidiff
  - cargo-semver-checks
paths:
  - "packages/extractors/*-public-api/**"
  - "packages/extractors/typescript-support/**"
  - "packages/extractors/python-api/**"
  - "packages/extractors/dotnet-support/**"
  - "packages/sdk/src/extractors/typescript-public-api/**"
  - "packages/comparators/api-compatibility/**"
  - docs/design/public-api-fidelity.md
  - "docs/models/api-compatibility*"
links:
  - docs/design/public-api-fidelity.md
  - "https://github.com/githubnext/projections/pull/1459"
  - .decisions/0071-fact-editions.md
---

# A public API change is never silently invisible

## Decision

The `*-public-api` extractors stop reporting a real change as no change, in
three moves, in this order:

1. **IDs are unique, or extraction says why not.** Where IDs are made, a second
   item with an ID fails, naming both declarations, their evidence and the ID.
   IDs come from the compiler's canonical forms and hold only what identifies a
   declaration.
2. **Fail visible.** Each declaration records how its language's toolchain
   prints it, as the contract fact `printed` (TypeScript first). A change only
   that fact shows is classified `unknown` by `api-compatibility`'s `printed`
   rule, never `compatible` and never nothing.
3. **Oracles.** Our CI mutates declarations and checks that our comparison
   reports a break whenever the compiler, or the ecosystem's own compatibility
   tool, says a consumer breaks.

## Why

Each extractor diffs a hand-picked model of its language's public surface, so
anything outside the model compares as unchanged, with nothing to say so. Six
reports in one day and the measurements in
[public API fidelity](../docs/design/public-api-fidelity.md) showed the tail
doesn't end. A coarse `unknown` is better than a confident silence
([0017](0017-correctness-over-zero-setup.md)).

## Implications

- `printed` is an optional contract fact ([0012](0012-additive-schemas.md)), per
  entity: a container's text leaves out the members drawn as entities of their
  own. It is produced by a named public stage of each library
  ([0019](0019-extractors-are-stage-pipelines.md),
  [0021](0021-built-ins-from-public-parts.md)), so a team can replace or drop
  it.
- `printed` present on only one side (an older artifact, a stage dropped, emit
  that failed) doesn't make a declaration modified, in change detection or in
  any comparator rule. Only `printed`: other facts, such as `readonly`, which is
  left out when false, still count when added or removed. (This "only `printed`"
  part is superseded by [0071](0071-fact-editions.md): any fact without a
  `default` is compared only when both sides have a value.)
- Readers first: the Engine and `api-compatibility` accept `printed` in a
  release before any built-in writes it, since today's Engine rejects an unknown
  contract field.
- The two-revision tools run only in our own test suites, never in a user's
  extraction (see
  [API compatibility](../docs/models/api-compatibility.md#where-it-is-computed)).
- The design document records the options, measurements and open details.

## Rejected alternatives

- Fixing each reported gap in the model alone: the gaps don't run out, and each
  one is silent until someone reports it.
- Hashing the printed text into the ID: every change to a declaration would
  become a removal and an addition.
- Disambiguating colliding IDs by declaration order: adding an overload would
  rename another.
