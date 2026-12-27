---
id: '0049'
title: Extractors write how a declaration is written; renderers never parse it
status: accepted
date: 2026-12-20
kind: decision
supersedes: []
superseded_by: []
keywords:
  - written
  - written form
  - fragments
  - declaration fragments
  - display parts
  - signature pieces
  - signature parts
  - rendered
  - parameter spans
  - parameter diff
  - parse signature
  - parsing signatures
  - signature parser
  - syntax highlighting
  - highlighting
  - compact view
  - parameter table
  - JSON Pointer
  - api renderer
  - api/v0
  - separators
  - receiver
  - markers
  - overloads
paths:
  - packages/schemas/src/domains.ts
  - packages/engine/src/data_rules/api.rs
  - packages/engine/src/volatility/assess.rs
  - "packages/renderers/api/src/**"
  - "packages/extractors/*-public-api/**"
  - "packages/extractors/*-api/**"
  - docs/design/signature-pieces.md
links:
  - docs/design/signature-pieces.md
  - "https://github.com/githubnext/projections/pull/1360"
---

# Extractors write how a declaration is written; renderers never parse it

## Decision

An `api/v0` declaration may carry `data.written`: its text as the language
writes it, as ordered fragments, each pointing (a JSON Pointer) at the
`contract` structure it belongs to and optionally naming its lexical kind.
Joined, the fragments equal `data.signature`. Renderers read `written` and never
split `signature` into parameters; without it they diff the text. `written` is
presentation data ([0074](0074-presentation-data.md)): change detection ignores
it.

## Why

The extractor wrote each part of the text and knows which fact it writes.
Recovering that from a string means re-implementing every language's syntax in
the renderer, where each gap silently degrades the diff; syntax stays in the
extractors ([0043](0043-public-api-fidelity.md)). One ordered stream with
pointers into the facts serves the diff and the renderings we expect next
(highlighting, parameter tables, compact views, links, member diffs) without
putting presentation in `contract`.

## Implications

- `written` is the from-scratch shape of a declaration's text. `signature` stays
  required in api/v0 because schemas only grow within a major version
  ([0012](0012-additive-schemas.md)); a future api/v1 drops it and keeps
  `written` as is.
- The Engine rejects `written` whose pointers don't resolve, whose structures'
  runs aren't contiguous, whose parameter list leaves out a parameter, or whose
  text doesn't equal `signature`.
- `api/v0`'s data rules mark `written` as presentation (0074), so the Engine
  ignores it when deciding whether a declaration changed, and readers are
  released before any built-in writes it.
- `api-compatibility` and `printed` are unchanged.
- Each SDK an API extractor uses has a builder that writes `signature` and
  `written` from one call ([0021](0021-built-ins-from-public-parts.md)).

## Rejected alternatives

- The renderer locating parameters with per-language rules: it duplicates syntax
  the extractor owns, and each language it misses falls back silently.
- The renderer rebuilding the text from the facts: it would show our model, not
  the declaration as written.
- Text on the contract's items (`rendered`): presentation inside the fact
  records that every fact comparison must strip, shaped for one way of drawing a
  parameter list.
- Replacing `signature` with `written` in api/v0: removing a required field
  breaks the schema within its major version.
- Character offsets into `signature`: every reader must agree on an encoding,
  and they carry no text to check.
- A `receiver` fact now: it changes how Rust's rules count parameters and needs
  its own migration.
