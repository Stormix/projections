---
id: '0083'
title: Volatile, generated, propagated and presentation values are peers
status: proposed
date: 2026-12-27
kind: decision
supersedes: []
superseded_by: []
keywords:
  - special values
  - special value
  - peers
  - peer concepts
  - volatile
  - volatility
  - tolerance
  - varied
  - generated
  - generated value
  - basis
  - language model
  - LLM
  - AI summary
  - semantic compute
  - propagated
  - propagated value
  - cause
  - derived
  - presentation
  - presentation data
  - idiom
  - decision test
  - which kind
  - noise
  - not a change
paths:
  - packages/schemas/schemas/extraction/v0.json
  - packages/schemas/schemas/comparison/v0.json
  - packages/schemas/src/typebox/extraction.ts
  - packages/schemas/src/typebox/comparison.ts
  - packages/engine/src/volatility/**
  - packages/engine/src/parse/volatile.rs
  - packages/renderers/sdk/src/generated.ts
  - docs/contracts/extractions.md
  - docs/concepts/special-values.md
  - docs/design/generated-values.md
links:
  - docs/concepts/special-values.md
  - docs/design/proposals/generated-declarations.md
  - .decisions/0074-presentation-data.md
  - "https://github.com/githubnext/projections/pull/1660"
---

# Volatile, generated, propagated and presentation values are peers

## Decision

Volatile, generated, propagated and presentation values are peer kinds of
special value: values whose differences the Engine judges by a rule of their
own, each for its own reason.

- A **volatile** value differs between runs at one revision because of the
  inspected system's own nature, and a tolerance people set says which
  differences count.
- A **generated** value was written about the system by semantic compute outside
  it, a language model, and is judged by its basis, the inputs it was written
  from, never by its wording.
- A **propagated** value is computed by a fixed rule from facts outside its
  item; its difference stays visible, and counts as a change only when no part
  of its cause changed with it (0077, proposed in
  [#1660](https://github.com/githubnext/projections/pull/1660)).
- A **presentation** value is how the ecosystem says something, in its own
  idiom; a comparison judges only the structured fields
  ([0074](0074-presentation-data.md)).

None is a subset or a kind of another, and a value is at most one of them. Each
is declared in its own list, and a comparison reports each in its own place.

## Why

Each kind answers a different question about a difference: whether the system
fluctuates, who wrote the value, what the value follows, or how it is said. The
answers lead to different judgments, different rerun rules and different views.
A declaration that names its kind tells extractor authors, reviewers, renderers
and agents which question it answers. Folding one kind into another, even when
they share a mechanism, makes the declaration say something untrue about the
value.

## Implications

- An extraction declares volatile, generated and propagated values in its
  `volatile`, `generated` and `propagated` lists, and presentation in its
  `presentation` list or through a schema's data rule. No kind is a flag or an
  option on another's declaration. Where a schema nests one in another, the
  nested form is replaced as
  [0093](0093-schema-field-replaced-in-three-steps.md) says a field is replaced.
- Within one extraction, the Engine rejects a value declared as two kinds. A
  generated value's basis and a propagated value's cause are ordinary data that
  no declaration may cover; each is read only through its value. Identity (IDs,
  kinds, labels, relationship endpoints and what matching reads) is never a
  special value.
- A comparison reports volatile values in `varied`, generated values in
  `generated` and propagated values in `propagated`. Presentation is reported
  nowhere.
- Between two runs at one revision, only volatile differences within tolerance
  and generated differences with an equal basis are excused. Propagated and
  presentation values must reproduce.
- A deterministic value computed from an identifiable input isn't generated: it
  is ordinary data, or propagated.
- The definitions, side by side, and the order to test a field in live on one
  page, [special values](../docs/concepts/special-values.md). Records about one
  kind link here for how it relates to the others rather than restating it.

## Rejected alternatives

- Generated as a kind of volatile, judged by a basis instead of a tolerance: it
  says a model's summary is the system's run-to-run variation, and admits any
  value produced from an identifiable input.
- Presentation or propagated as volatile without a tolerance: volatile
  differences are listed as variation and excused in reruns, while these must
  reproduce, and presentation is never listed at all.
- Presentation and propagated as one kind of "difference that doesn't count":
  presentation is shown as content with no change signal, while a propagated
  difference is listed with its cause, because it can matter.
- One list of special values with a kind field: each kind has its own fields
  (tolerance, basis, cause, whole field or pointer) and its own pairing rule, so
  every field would be optional and every combination would need a rule.
- A value that is two kinds, the stricter judgment winning: the declarations
  disagree about what the value is, and one of them means nothing.
