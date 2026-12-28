---
id: '0096'
title: An extractor reads another language's source with a parser it pins; core provides no parsing service
status: accepted
date: 2026-12-27
kind: decision
supersedes: []
superseded_by: []
keywords:
  - parsing
  - parser
  - parsers
  - parse
  - syntax
  - syntax tree
  - grammar
  - grammars
  - tree-sitter
  - web-tree-sitter
  - WebAssembly
  - Wasm
  - WASM
  - foreign language
  - another language
  - other languages
  - polyglot
  - native code
  - native side
  - cross-language
  - text matching
  - regex
  - regular expressions
  - parsing service
  - core parsing
  - core service
  - runner service
  - queries
  - React Native
  - codegen
  - Capacitor
  - Expo Modules
  - Objective-C
  - Swift
  - Kotlin
  - Java
  - C++
paths:
  - "packages/extractors/**"
  - "packages/sdk/**"
  - docs/design/proposals/react-native-codegen.md
  - docs/design/proposals/extractor-sdks.md
links:
  - docs/design/proposals/react-native-codegen.md
  - docs/design/proposals/extractor-sdks.md
  - "https://github.com/githubnext/projections/issues/871"
  - .decisions/0018-integrations-as-extractors.md
  - .decisions/0052-yaml-with-granit-parser.md
---

# An extractor reads another language's source with a parser it pins; core provides no parsing service

## Decision

An extractor that has to read source written in a language other than its own
(React Native's TypeScript extractor reading Objective-C, Swift, Kotlin, Java
and C++) parses it with a real syntax parser that the extractor itself depends
on and pins exactly, such as tree-sitter grammars compiled to WebAssembly for
the TypeScript SDK, and resolves names, aliases and inheritance in its own code.
It doesn't find declarations by matching text, and core doesn't provide parsing
to extractors: the extractor protocol stays the one seam.

## Why

- **Pinned with the extractor.** A parser the extractor depends on is pinned by
  the same lockfile as the extractor, so each side of a comparison reads its
  source the way that side's extractor version does. Grammars a CLI provides
  would be pinned by the CLI instead, so one extractor version would extract
  differently under two CLIs.
- **No second contract.** A parsing service's answers are named by each
  grammar's node kinds, which change between grammar versions, so the protocol
  would version every grammar: the per-language contract that
  [0018](0018-integrations-as-extractors.md) rejected as a facts layer.
- **Public SDKs only.** An extractor that depended on a runner capability
  couldn't run or be tested without the CLI
  ([0009](0009-public-sdks-for-first-party.md)).
- **Text matching is a parser written by hand.** Comments, strings, nesting,
  inner classes, declarations over several lines and conformance in another file
  each need a rule, without the tests a grammar has. A parser makes those the
  grammar's problem and leaves the extractor only its ecosystem's own rules.

## Implications

- The parser is the extractor's dependency, never an SDK core's: each SDK's core
  depends on its language's standard library alone
  ([the SDK plan](../docs/design/proposals/extractor-sdks.md#consumption-in-our-own-builds)).
  A reader several extractors share becomes a library package of its own.
- Prefer a build that runs the same on every operating system and needs no
  install scripts (WebAssembly for Node) over native addons.
- Grammars are pinned exactly, and upgrading one is a pull request of its own
  that diffs a corpus of snippets and the facts expected from each, as
  [0052](0052-yaml-with-granit-parser.md) upgrades YAML.
- Matching text stays allowed where it isn't finding declarations: an
  ecosystem's fixed, generated names to choose which files to parse, and a name
  or selector inside a region the parser has already bounded, such as a macro's
  argument or a function body.
- What the parser couldn't recover, or a name the extractor couldn't resolve, is
  reported as unknown with its reason, never as absent
  ([0043](0043-public-api-fidelity.md)).
- What other SDKs' extractors may share is data: the grammar queries and the
  corpus, run by each language's own tree-sitter binding, as the SDK plan's "one
  format in several languages" keeps implementations in step.
- Revisit a parsing service in core, with a record that supersedes this one,
  when extractors in three or more SDK languages need the same grammars, or one
  needs a grammar its language has no binding for.
- While the CLI bundles such an extractor, its parsers ship inside the
  executable's helper, with third-party notices.

## Rejected alternatives

- A parsing service in core, answering queries over the protocol or from a file
  of captures the runner writes: a per-language contract in the protocol,
  grammars pinned by the CLI rather than the extractor, and a runner capability
  an extractor can't be tested without.
- Parsers in an SDK's core: every extractor on that SDK would install grammars
  it doesn't use, and the core depends on the standard library alone.
- Regular expressions over raw text to find declarations: each construct a
  grammar handles becomes a hand-written rule with its own false positives.
- Composing other languages' extractors: stages compose only within one
  language, and no extractor reads another's output
  ([0045](0045-extractions-combine-within-one-extractor.md)).
