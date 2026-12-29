---
id: '0053'
title: A definition names a Starlark script with the built-in it composes
status: accepted
date: 2026-12-28
kind: decision
supersedes: []
superseded_by: []
keywords:
  - Starlark
  - script
  - scripts
  - extract.star
  - .star
  - extractor.script
  - extractor.builtin
  - builtin
  - scripted extractor
  - scripted built-in
  - ScriptedExtractor
  - definition
  - projection.json
  - inputs
  - passthrough
  - pass-through
  - options
  - sources
  - definition digest
  - openapi-spec
  - customize a built-in
paths:
  - "packages/extractors/starlark/**"
  - packages/extractors/openapi/src/script.rs
  - packages/cli/src/artifact/scripted.rs
  - packages/schemas/src/typebox/definition.ts
  - docs/guides/starlark-scripts.md
links:
  - .decisions/0100-how-a-built-in-is-customized.md
  - docs/guides/starlark-scripts.md
  - docs/design/proposals/embedded-transform-language.md
---

# A definition names a Starlark script with the built-in it composes

## Decision

A projection whose built-in extractor is composed by a Starlark script names
both: `"extractor": {"builtin": "openapi-spec", "script": "<path>"}`, the path
relative to the definition's project like a custom extractor's program. The
built-in's own inputs are checked as usual, and any other input passes through
untouched to the script's `pipeline(options, inputs)`. The script is one of the
definition's sources, so it's part of the definition digest.

## Why

The proposal's example named only the script, which would leave the CLI to find
the built-in from the script's `load`. Every part of the CLI that treats a
built-in specially (its schema, renderer, timeout, scope, determinism, memory
ceiling, identity version, inputs) would then have to read and parse the script
first. Named in the definition, the built-in is known when the definition loads,
the same way a built-in comparator is named (`{"builtin": ...}`), and a script
that loads another extractor's module fails, naming both.

## Implications

- `builtin` must name an extractor that offers scripts; anything else fails when
  the definition loads, listing those that do.
- A scripted built-in runs as the built-in does: in its own process under its
  memory ceiling and timeout, with its determinism and scope, and its
  extractions cached by the same key plus the script's bytes. Provenance names
  the built-in.
- Like a custom extractor, it runs only with `--trust`
  ([0100](0100-how-a-built-in-is-customized.md)). starlark-rust's maintainers
  say it "should in general not be considered secure against truly malicious
  code"
  ([`evaluator.rs`](https://github.com/facebook/starlark-rust/blob/e6bcc4effd909c006e3843ce2f82167c22f2d909/starlark/src/eval/runtime/evaluator.rs#L975-L978)),
  and its value heap relies on `unsafe` code, so a bug there could corrupt the
  extractor's process rather than fail the script. Running scripts in an
  OS-sandboxed worker is the condition for lifting the requirement.
- Scripts name stages by the names the extractor already exports
  (`openapi-spec/operations` and so on), not shorter script-only names.
- The script surface is versioned under the extractor's semantic version. A
  script may name the major version it was written for
  (`@projections/openapi@0`), and one that names another fails before it runs.
- A script is type-checked statically when it loads, and runs under a
  deterministic execution budget and call depth, so one that runs away fails the
  same way on every machine.
- The feature stays experimental, and only built-ins for formats with no
  language of their own offer it ([0100](0100-how-a-built-in-is-customized.md)).

## Rejected alternatives

- Only `script`, the built-in found from its `load`: the CLI would read and
  parse the script before it knew what kind of extractor the definition has.
- A new top-level field beside `extractor`: a script is how the extractor is
  composed, so it belongs to the extractor, as a command's `sources` do.
