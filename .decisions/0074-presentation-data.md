---
id: '0074'
title: Presentation data is never a change; the schema or the extraction that owns a field declares it
status: accepted
date: 2026-12-21
kind: decision
supersedes: []
superseded_by: []
keywords:
  - presentation
  - idiom
  - local idiom
  - ecosystem idiom
  - presentation data
  - display data
  - written
  - formatting
  - cosmetic
  - never a change
  - change detection
  - volatile
  - generated
  - basis
  - data rules
  - one-sided
  - printed
paths:
  - packages/schemas/src/domains.ts
  - packages/schemas/src/typebox/extraction.ts
  - packages/engine/src/volatility/**
  - packages/engine/src/data_rules.rs
  - packages/engine/src/comparison/integrity.rs
  - packages/renderers/sdk/src/**
  - docs/design/presentation-data.md
links:
  - docs/design/presentation-data.md
  - "https://github.com/githubnext/projections/pull/1360"
  - .decisions/0083-special-values-are-peers.md
---

# Presentation data is never a change; the schema or the extraction that owns a field declares it

## Decision

Some of what people need to see of an item is best said in its ecosystem's own
idiom: a declaration as its language writes it, a version constraint in its
package manager's syntax, a setting in its tool's notation. Modeling every such
idiom as structured data would be exhausting, and would build each ecosystem's
semantics into extractors and renderers alike. So an extractor may supply a
value in its ecosystem's idiom specifically for presentation: renderers show it
as it is, and nothing has to understand it.

A top-level `data` field that holds such a value is **presentation**. The item's
structured fields stay the semantic source of truth: they are what a comparison
judges. Factual content belongs in the structured fields; presentation is for
how the ecosystem says it. The line between the two isn't sharp, since rendering
something in its idiom can itself carry nuance the structured fields don't
capture. Whatever a presentation value carries, the comparison judges only the
structured fields, so an extractor that wants a fact judged models it as
structured data.

- A schema declares presentation for the fields it defines, with
  `presentation: true` on the data rule's field.
- An extraction declares it for whole fields it owns, in a top-level
  `presentation` list of `{field, kinds?, collection?}`.
- A field is presentation for a matched pair when it is for both versions, each
  marked by the schema or declared by its own extraction.

A difference in a presentation field on a matched item is never a change on its
own, whether both sides have the value or only one does. It isn't listed in
`varied`, and it can't hide or make a change. Its value is still shown. An added
or removed item is still a change. Presentation is still validated, and it stays
in the canonical form and digest. Two runs at one revision must still agree on
it.

## Why

Presentation lets an extractor say what its ecosystem says the way that
ecosystem says it, without first turning each idiom into structured data that
every extractor and renderer would then need ecosystem-specific semantics to
produce and read. The structured fields carry what a comparison must judge, so a
presentation field can vary with its idiom (a printer's spacing, a different but
equivalent spelling) without that being a change.

Whether a field is presentation is part of what the field means, so whoever
defines the field says so, in the open, where schemas, extractors and renderers
can all read it.

- A list in Engine code can't be read and needs an Engine change for every new
  field.
- A declaration only in the extraction would make every extractor restate a
  schema fact. An extractor that forgot would turn reformatting into a change.

## Implications

- What a comparison judges is what the structured fields model. A change that
  shows only in a presentation value is shown, never counted. Extractor authors
  should put facts in structured fields and keep presentation for display
  concerns; when unsure, model it as structured data.
- Presentation is a peer of volatile, generated and propagated values: see
  [0083](0083-special-values-are-peers.md) (proposed).
- `api/v0`'s `written` (0049) is presentation through its data rule, with no
  list in Engine code.
- An extraction can't declare a field any rule of its schema defines, in any
  vocabulary. A declared field can't overlap a `volatile` path, a generated
  value's basis or a tolerance input, and neither can a field the schema marks.
  Because a pair's field must be presentation for both versions, these per-side
  checks keep every volatile rule off it.
- The rerun check never skips presentation.
- All six extractor SDKs (Rust, TypeScript, Python, Go, .NET and Java) gain a
  `Presentation` type and the extraction's `presentation` field (0035 sign-off).
  The renderer SDK gains `presentationFields`, and the kit's generic data rows
  skip presentation.
- `contract.printed`'s one-sided skip is not presentation. A printed change on
  both sides stays an API change (0043).
- The new extraction field is read before any bundled extractor writes it, so
  older Engines never see it (0012).

## Rejected alternatives

- Modeling each ecosystem's idioms as structured data, for renderers to derive
  what people read: exhausting, and it builds every ecosystem's semantics into
  extractors and renderers.
- Extraction-only declarations, with SDK builders such as `Written` adding them:
  they restate schema facts, fail silently when an extractor omits them, and
  would make #1360 wait a release.
- A list in Engine code: no one else can read or extend it.
- Schema-only flags: extractors couldn't mark their own open data.
- Extraction pointers with `*` segments, combined from either side like
  `volatile`: one side, or one wildcard, could silence real changes.
- Treating presentation as volatile without tolerance: volatile values count as
  expected variation in `varied` and are excused in reruns, while presentation
  is reproducible and never reported.
