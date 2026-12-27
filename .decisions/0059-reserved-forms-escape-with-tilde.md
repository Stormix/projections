---
id: '0059'
title: Reserved forms in free-form data are single-key objects, escaped with ~
status: superseded
date: 2026-12-23
kind: decision
supersedes: []
superseded_by: ['0064']
keywords:
  - reserved form
  - reserved forms
  - reserved name
  - reserved names
  - reserved key
  - tag
  - tagged
  - tagged object
  - tagged value
  - type tag
  - sentinel
  - marker
  - escape
  - escaping
  - unescape
  - tilde
  - "~"
  - collision
  - collisions
  - ambiguity
  - ambiguous
  - exactNumber
  - exact number
  - exact numbers
  - big integer
  - bigint
  - int64
  - unsafe-integer
  - safe integer
  - MAX_SAFE_INTEGER
  - free-form data
  - data
  - metadata
  - inputs
  - options
  - output writer
  - protocol fixture
  - conformance
  - RFC 6901
  - JSON Pointer
  - Extended JSON
  - $numberLong
paths:
  - "packages/extractors/sdk/**"
  - "packages/extractors/sdk-go/**"
  - "packages/extractors/sdk-dotnet/**"
  - "packages/sdk/src/extractor/**"
  - "packages/cli/python/**"
  - "packages/schemas/fixtures/sdk/**"
  - "packages/schemas/src/typebox/**"
  - "packages/renderers/sdk/**"
  - "packages/renderers/kit/**"
  - docs/contracts/extractions.md
  - docs/design/proposals/exact-numbers.md
links:
  - docs/design/proposals/exact-numbers.md
  - docs/contracts/extractions.md
  - "https://www.rfc-editor.org/rfc/rfc6901#section-3"
  - "https://github.com/githubnext/projections/issues/1781"
  - "https://github.com/githubnext/projections/pull/1727"
---

# Reserved forms in free-form data are single-key objects, escaped with ~

## Decision

A value the protocol reserves inside free-form data (an item's `data`, an
extraction's `metadata`, a definition's `inputs`, a comparator's options) is a
single-key object whose key is a reserved name listed in the extractions
contract. A real object of one key whose name is a reserved name preceded by
zero or more `~` is escaped by prepending one `~` to its key, whatever its
value. Readers strip exactly one. Every future reserved form uses this
mechanism, and no other tagging or escaping scheme.

## Why

Free-form data holds whatever a document says, so any form the protocol reserves
there can also occur as real data. Without an escape, a reader can't tell the
two apart, and a change between them compares as no change, which
[0043](0043-public-api-fidelity.md) rules out. Failing on such an object would
bring back a whole-extraction failure over one value. Prefixing one `~` is
reversible, touches only objects of exactly that shape, and never fails. `~`
echoes RFC 6901's escape character in JSON Pointer.

The escape ignores the value. Each reserved form defines its own value (a string
for `exactNumber`, perhaps an object for a later one), and an escape that
checked whether the value matched would differ from one form to the next.
Readers would have to know every form's value shape before they could even
unescape. Escaping on the key alone gives writers and readers one rule for every
form. Its only cost is escaping an object such as `{"exactNumber": 5}` that
could never have been mistaken for the form, which is rare and harmless.

The first reserved form is `exactNumber`, a number past JavaScript's
safe-integer range ([exact numbers](../docs/design/proposals/exact-numbers.md)).

## Implications

- The [extractions contract](../docs/contracts/extractions.md) lists the
  reserved names and each one's value. A name enters the protocol only by being
  added there.
- Escaping happens in each extractor SDK's single output writer, before the
  writer produces its own reserved forms, so no extractor and no builder escapes
  for itself. Shared `protocol` cases in `packages/schemas/fixtures/sdk/` cover
  it for every SDK: an escaped object, an object already escaped once, and an
  object whose value isn't the form's.
- `inputs` and comparator options are written by people, not by a writer. A real
  object there that collides is escaped by its author, and the SDK helpers that
  read them strip one `~` as other readers do.
- Readers that interpret reserved forms (the renderer SDK's helpers, the kit and
  each extractor SDK's request reader) unescape. A reader that doesn't shows the
  escaped key, which is visible rather than wrong.
- The Engine interprets no reserved form, so it doesn't escape or unescape
  ([0005](0005-separate-layers.md)). Digests and comparisons cover the written,
  escaped form, which is canonical.
- We're pre-1.0, so from this release a single-key `exactNumber` object is a
  tag, including a literal one an older release wrote; none is known. A later
  reserved name is likewise a form from the release that lists it.
- A reserved name never appears with other keys. An object with a reserved name
  and any other key is ordinary data, and nothing escapes it.

## Rejected alternatives

- Escaping only when the value matches the form (a string for `exactNumber`):
  the escape rule would then depend on each form's value shape, so readers would
  need every form's shape before they could unescape.
- Failing on a colliding object: it brings back the whole-extraction failure the
  reserved forms exist to remove.
- Accepting the ambiguity: a change between the real object and the form would
  be silently invisible ([0043](0043-public-api-fidelity.md)).
- A `$` sigil, as in MongoDB Extended JSON (`$numberLong`): JSON has no key a
  document can't hold, and `$` keys are already JSON Schema keywords inside the
  OpenAPI and CRD data that holds most of these values.
- Escaping by wrapping (`{"literal": {…}}`): the wrapper is itself a reserved
  form that needs an escape, and it changes the object's shape for every reader
  that doesn't unwrap it.
- A separate scheme per form: every reader would have to learn each one.
