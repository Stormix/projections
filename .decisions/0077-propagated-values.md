---
id: '0077'
title: A propagated difference stays visible, attributed to its cause, without counting as a change
status: accepted
date: 2026-12-27
kind: decision
supersedes: []
superseded_by: []
keywords:
  - propagated
  - propagated values
  - change propagation
  - derived
  - derived values
  - checksum
  - Helm
  - chart label
  - comparison noise
  - cause
  - basis
  - attribution
  - presentation
  - volatile
  - generated
  - special values
  - decision test
paths:
  - docs/contracts/extractions.md
  - docs/contracts/comparisons.md
  - docs/design/propagated-values.md
  - "packages/engine/**"
  - "packages/schemas/**"
  - "packages/extractors/kubernetes/**"
  - "packages/renderers/**"
links:
  - docs/design/propagated-values.md
  - "https://github.com/githubnext/projections/pull/1616"
---

# A propagated difference stays visible, attributed to its cause, without counting as a change

## Decision

A **propagated** value is computed by a fixed rule from facts outside its item,
such as a Helm pod template's checksum of a ConfigMap. Its difference means
something it depends on changed. It stays visible, but it doesn't count as a
change on its own. How propagated values relate to volatile, generated and
presentation values is recorded in 0083, `0083-special-values-are-peers.md`
(proposed in [#1873](https://github.com/githubnext/projections/pull/1873)): they
are peers.

- An extraction declares propagated `/data/` paths in a top-level `propagated`
  list of `{path, cause, kinds?, collection?}`. `cause` is required: a
  declaration without one is invalid.
- The `cause` points to named parts in the same item: the items or outside facts
  the value is computed from. The cause explains the difference ("changed
  because ConfigMap `shop-config` changed"). It also acts as a safety check: a
  difference counts as an ordinary change unless some part of its cause changed
  too.
- A path is propagated for a matched pair only when both versions declare it,
  with the same cause pointer, and both items carry the cause. On an item
  without it, such as a plain manifest, the path is ordinary data.
- Comparisons list propagated differences in a separate `propagated` field, with
  `because` naming the cause's parts that changed. Changes-only views fold
  propagated-only items into a summary line. Text and agent views list them
  under their own heading.

Propagated and presentation (0074) stay separate concepts at the API surface.
The Engine judges both through one path for differences that don't count, and
keeps the reason as its own kind.

## Why

Chart labels and config checksums change on every Helm resource when a chart or
a ConfigMap changes. Counted as changes, they bury the one real change. Hidden,
they would lose a fact that matters: a changed checksum restarts pods.

The line has to be easy to draw. The design gives a decision test that places a
field in exactly one of volatile, generated, presentation, propagated or
ordinary data, and runs it on 16 examples.

## Implications

- Identity, kinds, labels, relationship endpoints and anything matching reads
  can never be propagated.
- A propagated path can't overlap a volatile path, a generated value or its
  basis, a tolerance input, a presentation field or another propagated
  declaration that covers the same items, so each propagated value has one
  cause.
- The rerun check never skips a propagated value. Two runs at one revision must
  still agree on it.
- Propagated values stay in the canonical form and digest.
- The first user is `kubernetes-resources` with Helm input: `helm.sh/chart`
  labels and pod-template `checksum/*` annotations, only where the extractor
  established the value's inputs and recorded them as its cause. A checksum
  annotation that matches no input, such as a deliberate rollout token, stays an
  ordinary change. Annotations the extractor treats as sensitive, such as
  `checksum/secret`, keep reading `(sensitive value)` and are never propagated.
  This is settled: copying a checksum through would let anyone holding two
  extractions test guesses against a weak secret offline.
  `app.kubernetes.io/version` stays an ordinary change.
- Each value's cause holds only its own inputs. A part whose reference changes
  counts as a changed cause; a part with a path counts only when that path's
  value changed.
- A value whose purpose is to catch an unexpected change in its inputs, such as
  an integrity hash or a signature, is never propagated.
- A value is propagated only when a change in its inputs is visible elsewhere:
  as another item in the same extraction, or as an outside fact its cause
  records by value. A cause's item parts must name other items in the same
  extraction, never the item carrying the value, and a cause can't overlap its
  own declaration's path. Only ordinary data can explain a difference: a cause
  can't point at another propagated value, and a referenced item's propagated
  values don't count as its changes, so two values can't explain each other in a
  circle. A value that is the only sign its inputs changed stays ordinary data.
  So a difference whose cause has no changed part counts as an ordinary change,
  and a changed cause part is reported even when the value is the same. There's
  no exception: every declaration names a cause, so the Engine can always check
  that something visible explains a difference.
- The name is "propagated", the term of art for change propagation in
  spreadsheets, reactive programming and build systems. The extraction and
  comparison field is `propagated`. The design records why not "derived" or the
  other candidates.
- The pointer is named `cause`: a noun parallel to generated values' `basis`,
  matching the comparison's `because`. A basis stands in for comparing the
  value; a cause explains a difference the comparison still shows. Generated
  values' `Basis` is already public in the SDKs, so it keeps its one meaning.
- Exact visuals return to the owner before anything ships.

## Rejected alternatives

- Treating a propagated value as presentation: its difference would vanish, and
  a checksum change that restarts pods would go unseen.
- Treating it as volatile: nothing about it varies between runs, and no
  tolerance applies.
- A cause that stands in for comparing the value, as a generated value's basis
  does: a propagated value can be compared directly, and its difference should
  stay visible. The cause only checks that something visible explains it.
- An optional cause, with the extractor vouching that a cause-free value's
  inputs show their changes elsewhere: the Engine couldn't check it, so a
  propagated difference could be the only sign of a change. A value whose inputs
  don't fit in a cause's 16 parts, such as a count over many items, stays
  ordinary data for now. Letting one cause part name a group of inputs is
  tracked in [#1899](https://github.com/githubnext/projections/issues/1899).
- Naming the pointer `basis`, `from`, `origin` or `provenance`: `basis` would
  give one public name two meanings, `from` is a relationship endpoint, and
  `origin` and `provenance` suggest who wrote a value, not what it follows.
- Applying one side's declaration to the pair, as `volatile` does: a newer
  extractor could quietly demote a fact the older extraction counted.
- Rendering both revisions with a fixed chart version: it hides the version
  difference and can change what templates render.
