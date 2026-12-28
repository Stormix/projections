---
id: '0012'
title: JSON Schemas evolve strictly additively within a major version
status: accepted
date: 2026-12-18
kind: invariant
supersedes: []
superseded_by: []
keywords:
  - schema
  - schemas
  - JSON Schema
  - versioning
  - semver
  - breaking change
  - backwards compatible
  - backward compatibility
  - compatibility
  - additive
  - major version
  - migration
  - TypeBox
  - deprecated
  - deprecation
  - before 1.0
  - pre-1.0
paths:
  - "packages/schemas/**"
links:
  - "CONTRIBUTING.md#invariants"
  - docs/maintainers/schema-publishing.md
  - .decisions/0093-schema-field-replaced-in-three-steps.md
---

# JSON Schemas evolve strictly additively within a major version

## Decision

JSON Schemas evolve strictly additively within a major version.

## Why

Artifacts written by one version are read by another: by hosts, by comparisons
against an older commit's artifact, and by other people's tools.

## Implications

- Add optional fields; never remove, rename or narrow one within a major
  version.
- A breaking change is a new major version of the schema.
- Before 1.0, breaking changes are allowed
  ([0048](0048-deprecation-optional-before-1-0.md)) in behavior and output: what
  the Engine judges, what a command prints, what a writer emits. They never
  reach a schema: a schema doesn't drop or narrow anything an older release
  wrote until that schema's next major version.
- A field is replaced as [0093](0093-schema-field-replaced-in-three-steps.md)
  says.
