---
id: '0071'
title: A fact missing on one side is never ambiguous
status: accepted
date: 2026-12-28
kind: decision
supersedes: []
superseded_by: []
keywords:
  - fact editions
  - edition
  - editions
  - unrecorded
  - one-sided
  - one side
  - ONE_SIDED
  - missing fact
  - absent fact
  - default value
  - defaults
  - mixed-version comparison
  - mixed versions
  - older release
  - older extractor
  - upgrade test
  - contract.native
  - native facts
  - api/v0
  - api-compatibility
  - vocabulary
  - fieldRefKind
  - refLike
  - placed
  - printed
  - scoped
  - since
  - recovery
  - recovered
  - nonexistence
  - edition 1
  - signature fallback
  - not recorded
  - database/v0
  - namespace
paths:
  - packages/engine/src/volatility/**
  - packages/engine/src/comparison/**
  - packages/engine/src/data_rules/**
  - packages/comparators/api-compatibility/**
  - packages/comparators/runtime/**
  - packages/schemas/schemas/**
  - "packages/extractors/*-public-api/**"
  - docs/design/public-api-fidelity.md
links:
  - docs/design/proposals/fact-editions.md
  - "https://github.com/githubnext/projections/pull/1848"
  - "https://github.com/githubnext/projections/pull/1821"
  - "https://github.com/githubnext/projections/pull/1828"
  - "https://github.com/githubnext/projections/pull/1830"
  - "https://github.com/githubnext/projections/pull/1929"
---

# A fact missing on one side is never ambiguous

## Decision

Each fact in a domain schema or vocabulary declares the edition that added it
(`since`) and, when absence means a value, that value (`default`); without a
`default`, absence means not recorded. Each extraction declares the editions it
writes (`editions`) and the facts it didn't record, for the run or for one item
(`unrecorded`). After items are matched, one rule in the Engine compares every
fact:

- known to both sides: compared, with absent read as its default;
- known to one side only: its default there reports no change, and a non-default
  value makes the item `modified` with the fact listed as `unrecorded`;
- without a `default`: compared only when both sides have a value.

Comparators classify a fact only where both sides know it. Where one side
doesn't, an ecosystem's rules may recover it from the declaration itself, such
as a .NET signature; otherwise `api-compatibility` adds an `unknown` finding
beside the others, so a proven break still wins. An extraction without editions
reads as edition 1, the facts every earlier release recorded. `api/v0` adopts
this first, with one typed vocabulary per ecosystem for its native facts;
`database/v0` follows.

## Why

A pull request's base is often extracted by an older release than its head
([0003](0003-ci-job-projects-own-commit.md)). Without editions, an extraction
can't distinguish an omitted default from a fact its extractor didn't record, so
each new fact settles that by hand, in the Engine's `ONE_SIDED` allowlist, in
the comparator rules and in prose, and .NET's native facts got three different
mechanisms: an allowlist entry (#1821), a rule that ignores a one-sided fact and
per-fact readings of the signature (#1828, #1830, #1929). Defaults alone would
turn an old base into false breaks, an allowlist hides real changes, and
extractor versions don't reach third-party or command extractors. See the
[proposal](../docs/design/proposals/fact-editions.md).

## Implications

- Supersedes the "Only `printed`" implication of
  [0043](0043-public-api-fidelity.md): `printed` becomes a fact without a
  `default`, like any other, and `ONE_SIDED` goes away. "No change reported" for
  a one-sided default isn't proof of equality: an older extraction can't report
  what it never recorded.
- `since` is a plain keyword on the property, with no `x-` prefix: JSON Schema
  ignores keywords it doesn't know. Whether a fact has a default is whether
  `default` is present. Where absence means "there is none", the default is the
  value that says so (`false`, `[]`, `{}`), and absence inside a fact's value
  keeps its plain meaning, so a removed setter is still a change.
- A fact's meaning, `since` and `default` never change within a major; one that
  must change is replaced in three steps
  ([0093](0093-schema-field-replaced-in-three-steps.md)).
- Additive within `v0` ([0012](0012-additive-schemas.md)): optional envelope and
  item fields and schema annotations. Readers ship a release before any writer.
- Edition 1 holds the facts every release that wrote the schema recorded, and a
  survey of release history gives later facts their editions. An extraction
  without editions is never placed by its provenance release; it knows a later
  fact only for an item that writes it. A customized pipeline that dropped an
  edition 1 fact's stage can't say so until it stamps its editions.
- Rules read each side's facts as known or unknown, never turning an unknown
  into a default. Recovery needs the value itself, from the declaration's own
  facts and signature, never its presentation, and recoveries stay for the rest
  of the major. Any finding that reads a fact still unknown becomes `unknown`,
  on the same declaration or another one, such as an added abstract member whose
  type's `sealed` is unknown.
- The SDKs write `editions` from a generated constant and `unrecorded` from the
  stages that ran, so an extractor that has no stage for a fact lists it
  ([0019](0019-extractors-are-stage-pipelines.md),
  [0021](0021-built-ins-from-public-parts.md)).
- The Engine resolves each comparison's ecosystem vocabulary once and records
  it, so integrity and replay agree. Native keys outside it compare strictly
  when both sides have them and are unrecorded when one side does.
- The default comparator and the `api` renderer show an unrecorded fact as not
  recorded on that side, distinct from an ordinary modification.
- The upgrade test (#1848) stays as the guardrail, without adding known
  failures. Its identity check passes a change only when the Engine reports its
  unrecorded facts as its only difference and each is recovered as equal or
  `unknown`. Written controls cover an unchanged legacy `ref struct` (passes
  identity), `struct` to `ref struct` and back (breaking) and an unreadable
  signature (`unknown`).

## Rejected alternatives

- The status quo allowlist and per-rule handling: every author must remember,
  and a skipped path hides a change the base's extractor couldn't see.
- Defaults without editions: an old extractor's missing non-default value reads
  as the default, so an unchanged API reports a break.
- The producer's version with a minimum extractor version per fact: raw
  extractor output and command extractors carry no version, extractors are
  versioned per ecosystem ([0018](0018-integrations-as-extractors.md)), and it
  can't express a dropped stage.
- The full list of recorded facts in each extraction: exact, but a list of paths
  in every extraction that can drift from what the extractor writes, where
  editions plus `unrecorded` say the same compactly because facts are only
  appended ([0012](0012-additive-schemas.md)).
- Placing an extraction without editions by its provenance release: raw output
  and command extractors carry none, so it would be a second path that covers
  only our built-ins.
- Edition 1 as the facts of the last release before the readers: an older writer
  that didn't record one of them would have its omission read as the default, a
  false break.
- A third marker for "absent means it doesn't exist": a default value says the
  same, so `default` stays the one marker.
- Recovery in the Engine, so recovered equality is no change: the Engine would
  read every ecosystem's syntax, which its rules already own.
- An identity exception for any compatible change: it would pass real changes
  too, which defeats the upgrade test.
