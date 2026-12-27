---
id: '0057'
title: A count of a subset of a kind comes directly after that kind's count
status: accepted
date: 2026-12-22
kind: decision
supersedes: []
superseded_by: []
keywords:
  - summary bar
  - summary order
  - figure order
  - count order
  - subset
  - subsets
  - subclass
  - subkind
  - kind of a kind
  - parent
  - parent kind
  - triggered jobs
  - summaryItems
  - nouns
  - declared nouns
  - DeclaredNoun
  - SummaryKindCount
  - distinct
  - i18n
  - translation
paths:
  - packages/renderers/sdk/src/summary.ts
  - packages/renderers/sdk/src/summary-parents.ts
  - packages/renderers/sdk/src/summary-derived.ts
  - packages/renderers/sdk/src/summary-distinct.ts
  - packages/renderers/sdk/src/protocol/summary/figure.ts
  - packages/renderers/kit/src/summary.ts
  - packages/host/core/src/summary.ts
  - "packages/renderers/*/src/declared-nouns.ts"
links:
  - "docs/guides/summary-bar-order.md"
  - "https://github.com/githubnext/projections/pull/1666"
---

# A count of a subset of a kind comes directly after that kind's count

## Decision

In every summary bar, a count of a subset of a kind's items comes directly after
that kind's count (`5 jobs · 3 triggered jobs · 3 needs`). The parent is the
kind a noun declares (`parent`, or `parent: false` for none); else, for a
relationship kind, the one the data shows; never one found by matching words.

The data shows a parent when, in every revision, a relationship kind's items
each reach a different entity of one kind at one end and every entity at the
other end is of a kind with no figure, or the kind is counted by key and every
key is the ID of the entity at one end, all of one kind. Several subsets of one
kind keep their default order among themselves.

## Why

A subset read away from its kind reads as a separate thing, and the reader has
to work out what it's a subset of. Most subsets need no declaration because the
data says what they count. Authors still need the last word, both to place what
the data can't show and to keep a count where the data would move it.

## Implications

- `summaryItems` decides the order, so every renderer that uses it, and the
  host's own summary when no renderer sends one, follows the rule. A renderer
  that writes its own items sends them in this order.
- A declared `parent` always beats the derived one.
- The derived rule looks only at kinds, endpoints and keys, never at nouns, so
  it holds in every language and can't match by coincidence. A relationship
  between two counted kinds (needs between jobs, foreign keys between tables)
  relates them and keeps its place.

## Rejected alternatives

- Placing a count after the kind whose plural its own words end with: breaks
  once the words are translated, and matches by coincidence.
- Ordering figures as the nouns table lists them: every renderer would have to
  restate its whole order to move one subset, and the order would drift from the
  counts.
- Deriving a parent whenever a relationship kind's items reach distinct entities
  of one kind: most structure relationships (containment, foreign keys) do in
  some extractions and not in others, so their place would change with the data.
