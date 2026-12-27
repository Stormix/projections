---
id: '0064'
title: Reserved forms appear only in written free-form data, escaped with ~
status: accepted
date: 2026-12-24
kind: decision
supersedes: ['0059']
superseded_by: []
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
  - read literally
  - literal
  - generated value
  - generated values
  - replay
  - output writer
  - request reader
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
  - .decisions/0059-reserved-forms-escape-with-tilde.md
  - docs/design/proposals/exact-numbers.md
  - docs/contracts/extractions.md
  - "https://www.rfc-editor.org/rfc/rfc6901#section-3"
  - "https://github.com/githubnext/projections/issues/1781"
  - "https://github.com/githubnext/projections/pull/1727"
---

# Reserved forms appear only in written free-form data, escaped with ~

## Decision

A value the protocol reserves appears only in free-form data a writer wrote: an
item's `data` and an extraction's `metadata`. It is a single-key object whose
key is a reserved name listed in the extractions contract. A real object of one
key whose name is a reserved name preceded by zero or more `~` is escaped by
prepending one `~` to its key, whatever its value. Readers strip exactly one. A
definition's `inputs` and a comparator's options are read literally: they hold
no reserved forms, and nothing escapes or unescapes them. Every future reserved
form uses this mechanism, and no other tagging or escaping scheme.

## Why

This keeps [0059](0059-reserved-forms-escape-with-tilde.md)'s rule and its
reasons (why a reserved form needs an escape, why `~`, and why the escape
ignores the value) and corrects one part of its scope. 0059 also put reserved
forms in `inputs` and comparator options, with their authors escaping a
colliding object and the SDK helpers stripping one `~`.

Those values have no writer. People write them, so no output writer ever
produces a form there, and none can escape one. An SDK that stripped a `~` from
them would change what their author wrote: a real `{"~exactNumber": 5}` in an
input would reach the extractor as `{"exactNumber": 5}`, and an author would
have to know the escape rule to pass an object through unchanged. Read
literally, an input or option is exactly what its author wrote, in every SDK,
and the escape stays the writers' business alone.

## Implications

- The [extractions contract](../docs/contracts/extractions.md) lists the
  reserved names and each one's value. A name enters the protocol only by being
  added there.
- Escaping happens in each extractor SDK's single output writer, before the
  writer produces its own reserved forms, so no extractor and no builder escapes
  for itself. Shared `protocol` cases in `packages/schemas/fixtures/sdk/` cover
  it for every SDK: an escaped object, an object already escaped once, and an
  object whose value isn't the form's.
- `inputs` and comparator options are read literally. The shared case
  `inputs-are-read-literally` holds every SDK to it.
- Generated values an extractor wrote and the request replays were written by a
  writer, so each extractor SDK's request reader decodes their tags into native
  exact numbers and strips one `~` from their escaped objects.
- Readers that interpret reserved forms (the renderer SDK's helpers, the kit and
  each extractor SDK's request reader) unescape. A reader that doesn't shows the
  escaped key, which is visible rather than wrong.
- The Engine interprets no reserved form, so it doesn't escape or unescape
  ([0005](0005-separate-layers.md)), and a path names the key as written.
  Digests and comparisons cover the written, escaped form, which is canonical.
- We're pre-1.0, so from this release a single-key `exactNumber` object is a
  tag, including a literal one an older release wrote; none is known. A later
  reserved name is likewise a form from the release that lists it.
- A reserved name never appears with other keys. An object with a reserved name
  and any other key is ordinary data, and nothing escapes it.

## Rejected alternatives

- Reserved forms in `inputs` and options, escaped by their authors and unescaped
  by the SDK helpers (0059's scope): no writer produces a form there, and
  stripping a `~` changes what the author wrote.
- Escaping only when the value matches the form, failing on a colliding object,
  accepting the ambiguity, a `$` sigil, escaping by wrapping, and a separate
  scheme per form: rejected for the reasons
  [0059](0059-reserved-forms-escape-with-tilde.md) gives, which still hold.
