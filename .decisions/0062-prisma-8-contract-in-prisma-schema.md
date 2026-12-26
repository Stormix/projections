---
id: '0062'
title: "prisma-schema stays bundled, in Rust, and reads a Prisma 8 project's committed contract.json"
status: accepted
date: 2026-12-24
kind: decision
supersedes: []
superseded_by: []
keywords:
  - Prisma
  - Prisma 8
  - prisma-schema
  - contract.json
  - contract
  - prisma-8
  - prisma-next
  - prisma7Schema
  - formatVersion
  - language-neutral
  - bundled
  - Rust
  - "@githubnext/projections-prisma"
  - IDs
  - index IDs
  - history
  - MongoDB
paths:
  - "packages/extractors/prisma/**"
  - "packages/extractors/prisma-schema/**"
  - "packages/extractors/prisma-typescript/**"
  - docs/builtins/extractors/prisma-schema.md
  - docs/design/proposals/extractor-sdks.md
links:
  - ".decisions/0018-integrations-as-extractors.md"
  - ".decisions/0048-deprecation-optional-before-1-0.md"
  - "https://github.com/githubnext/projections/pull/1794"
  - "docs/design/proposals/extractor-sdks.md#worked-examples"
---

# prisma-schema stays bundled, in Rust, and reads a Prisma 8 project's committed contract.json

## Decision

The bundled Rust built-in `prisma-schema` reads Prisma 8 projects. For a schema
it already detects as Prisma 8 (marked `// use prisma-8`, or the legacy
`// use prisma-next`), it reads the `contract.json` Prisma emits from it and the
project commits, statically: no Node, none of the project's code, no `--trust`.
A missing or unreadable contract, or one of a newer format version, fails with
an authored message that says what to commit. It reads SQL contracts only; a
MongoDB contract fails with an authored message.

Its items get exactly the IDs the Prisma 5–7 reader gives the same model, so a
project moving from Prisma 7 to Prisma 8 keeps its history: codecs read as
Prisma scalars, the late-bound namespace (`unbound`) is the default schema, and
a key with Prisma 7's conventional name is identified by its columns. An index
Prisma 8 named itself (it records a `prefix`) is identified by its content,
always, as Prisma 8.0.1's `computeIndexContentHash` tells indexes apart: its
columns with their orders and nulls placement (or an expression index's SQL),
its `type`, its `options` and its `where`, not its prefix, as
`@githubnext/projections-prisma` identifies it (#1794).

This supersedes the earlier text that `prisma-schema` skips Prisma 8 schemas
(not supported yet; explore leaves them out), and the plan's text that
`prisma-schema` moves out to a TypeScript extractor,
`@githubnext/projections-prisma`, and removes its Rust library.

## Why

`contract.json` is deterministic, versioned (`formatVersion` 1) and documented
for tools, and Prisma 8 projects commit it. That makes it a language-neutral
format, which [0018](0018-integrations-as-extractors.md) and
[0048](0048-deprecation-optional-before-1-0.md) keep as Rust built-ins bundled
with the CLI. Reading what is committed needs nothing a team would customize in
TypeScript, and keeps the built-in safe on any pull request.

## Implications

- The extraction is only as current as the committed contract: if
  `contract.json` is out of date with its schema source, so is the projection.
  The built-in's documentation says so.
- `@githubnext/projections-prisma` stays a TypeScript extractor beside the
  built-in, for a team that writes stages in TypeScript or has its own Prisma
  emit the contract (`emit`, with `--trust`). Both readers give the same IDs.
- A Prisma 8 schema written only in TypeScript (`contract.ts`) has no `.prisma`
  file, so the built-in doesn't detect it.

## Rejected alternatives

- Moving `prisma-schema` out to TypeScript and removing its Rust library: a
  format that needs no code would need Node to read it.
- Emitting the contract during extraction: that runs the project's configuration
  and code, so it would need `--trust`.
- Qualifying an index Prisma 8 named only when it collides with another on the
  same columns: an unrelated index added to the table would change its ID.
- Identifying an index Prisma 8 named by its prefix: Prisma allows two with one
  prefix and different content, which would collide.
