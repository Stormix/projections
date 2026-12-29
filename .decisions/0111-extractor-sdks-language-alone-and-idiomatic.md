---
id: '0111'
title: Each extractor SDK depends on its language alone and follows its idioms
status: accepted
date: 2026-12-28
kind: decision
supersedes: ['0058', '0086', '0087']
superseded_by: []
keywords:
  - extractor SDK
  - SDKs
  - standard library
  - dependencies
  - dependency
  - idiom
  - idiomatic
  - naming
  - names
  - package names
  - namespace
  - concept table
  - sdkgen
  - generated types
  - JSON parser
  - strict JSON
  - minimum version
  - Java
  - JDK
  - PHP
  - Elixir
  - OTP
  - Ruby
  - Swift
  - Foundation
  - Go
  - .NET
  - Python
  - Maven
  - Composer
  - Hex
  - RubyGems
  - SwiftPM
paths:
  - 'packages/extractors/sdk/**'
  - 'packages/extractors/sdk-*/**'
  - 'packages/sdk/src/extractor/**'
  - 'packages/cli/python/**'
  - '.sdks/**'
  - 'tools/sdkgen/**'
links:
  - 'https://github.com/githubnext/projections/issues/1787'
  - docs/design/proposals/extractor-sdks.md
  - '.decisions/0013-committed-registry.md'
  - '.decisions/0075-run-and-extract-entry-names.md'
---

# Each extractor SDK depends on its language alone and follows its idioms

## Decision

Each extractor SDK depends on its language's own runtime and standard library
alone, generates its protocol and domain types with `tools/sdkgen`, and follows
its language's idioms where they differ from the concept table's names. Its
package names come from the
[extractor SDK plan](../docs/design/proposals/extractor-sdks.md#per-ecosystem).

Two SDKs are exceptions. The Rust SDK depends on the Engine's crates and a few
common Rust crates, and the TypeScript SDK uses the schemas' TypeBox types
directly.

## Why

- **Its language alone.** A team adds the SDK and resolves nothing else, so no
  version of ours clashes with one of theirs, and the ecosystems the committed
  registry doesn't serve need nothing from it
  ([the plan](../docs/design/proposals/extractor-sdks.md#consumption-in-our-own-builds)).
- **Generated types.** Every SDK reads and writes the same contract, from one
  source, and one conformance suite checks them all.
- **Its language's idioms.** A team reads its SDK as it reads the rest of its
  language's libraries: Java's accessors without `get`, a Ruby predicate ending
  in `?`, Swift's lowerCamelCase constants. The concept table names what each
  SDK offers, not how each language spells it.

## Implications

- Each SDK's README gives its specifics: its package and namespace names, its
  minimum language version, how it builds and tests, and the names that differ
  from the concept table.
- Where a language's own JSON can't read as strictly as the Engine does
  (refusing a member given twice, keeping every number as written), its SDK
  carries its own reader and writer.
- An SDK in an ecosystem the committed registry
  ([0013](0013-committed-registry.md)) doesn't serve builds and tests with only
  what its language installs.
- A built-in's library depends only on its SDK and its language.
- What a language can't express, such as an error that holds several errors or a
  signal's name, is a declared conformance gap.

## Rejected alternatives

- A record per SDK: it repeats the same rule each time, and puts version floors
  that change with each language release into a record meant to last.
- One set of names for every language, mirroring .NET's: they aren't each
  language's case, and a team would read its SDK as a port.
