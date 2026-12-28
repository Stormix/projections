---
id: '0093'
title: A schema field is replaced in three steps
status: proposed
date: 2026-12-27
kind: decision
supersedes: []
superseded_by: []
keywords:
  - replace a field
  - replacing a field
  - replacement
  - rename a field
  - renamed field
  - move a field
  - deprecated
  - deprecation
  - removed in v1
  - removal ledger
  - ledger
  - upgrade step
  - upgrade at the edge
  - readers first
  - writers
  - major version
  - v1
  - extraction/v1
  - comparison/v1
  - schema migration
  - additive
paths:
  - "packages/schemas/schemas/**"
  - packages/schemas/src/typebox/**
  - packages/schemas/removed-in-v1.json
  - tools/scripts/removed-in-v1.mjs
  - tools/scripts/check-removed-in-v1.mjs
  - tools/cli/src/lib/pending-removals.ts
  - docs/maintainers/releasing.md
links:
  - .decisions/0012-additive-schemas.md
  - packages/schemas/removed-in-v1.json
  - docs/contracts.md
  - docs/maintainers/releasing.md
---

# A schema field is replaced in three steps

## Decision

A field in a published schema is replaced in three steps:

1. **Readers first.** Readers accept both the old and the new form, while
   writers keep writing the old one, so no reader from an earlier release meets
   a field it can't read.
2. **Writers switch.** In a later release, writers write only the new form.
   Readers still accept the old one, which the schema marks `deprecated` and the
   removal ledger lists with its replacement and its upgrade
   (`packages/schemas/removed-in-v1.json` for v0 schemas).
3. **The next major leaves it out.** The schema's next major version drops the
   old form. Code for that version reads older documents through one upgrade
   step at its edge, so nothing past that step knows the old form.

## Why

Artifacts written by one release are read by another: a pull request compares
against a base artifact an older release published, and hosts and other people's
tools read what they're given ([0012](0012-additive-schemas.md)). Readers going
first means a reader from the Read release on can read anything a later release
in the major writes; a reader from before it can't, so anything that reads newer
artifacts needs at least the Read release. Keeping the old form until the next
major keeps every artifact readable within a major version, as 0012 requires.
One upgrade step at the edge keeps the old form from spreading through the next
major's code.

## Implications

- A check fails when a v0 schema marks a node `deprecated` without a ledger
  entry, or an entry names a node its schema doesn't have, so nothing deprecated
  outlives its major unnoticed.
- Normalization keeps each form as written during steps 1 and 2, so existing
  documents keep their bytes and digests.
- A deprecation in step 2 ships with an open removal issue
  ([0048](0048-deprecation-optional-before-1-0.md)), which step 3 closes.
- A major release can't ship with removals pending: `tools version` refuses to
  bump to a major, and the version check fails one, while that major's removal
  ledger (`removed-in-v1.json` for 1.0.0) still has entries.
- Each replacement's own schedule (which release reads, which writes) lives in
  its pull request and tracking issue, not in a record.

## Rejected alternatives

- Removing the old form after one minor version, as the `--ci` alias was
  ([0041](0041-ci-flag-becomes-remote.md)): a schema field is read from
  artifacts older releases wrote, not typed by a person, and removing it within
  a major version breaks 0012.
- Writers and readers switching in the same release: a reader from the previous
  release would meet the new field and reject it.
- Keeping the old form in the next major, deprecated: every reader would handle
  two forms for as long as that major lasts.
- Rewriting the old form into the new one when a document is normalized: every
  existing document that uses it would change digest, and cached and published
  artifacts would disagree with what they recorded.
