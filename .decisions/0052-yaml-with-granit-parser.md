---
id: '0052'
title: YAML is parsed with granit-parser, pinned exactly
status: accepted
date: 2026-12-23
kind: decision
supersedes: []
superseded_by: []
keywords:
  - YAML
  - yml
  - YAML parser
  - granit-parser
  - granit
  - yaml-rust2
  - yaml-rust
  - saphyr
  - saphyr-parser
  - libyaml
  - unsafe-libyaml
  - serde_yaml
  - serde_norway
  - serde-saphyr
  - invalid indentation
  - flow sequence
  - flow collection
  - closing bracket
  - indentation
  - GitHub Actions workflow
  - comparator file
  - rules.wasm
  - unsafe
  - dependency upgrade
paths:
  - packages/extractors/sdk/src/yaml.rs
  - packages/extractors/sdk/src/yaml/**
  - packages/extractors/sdk/src/lines.rs
  - packages/comparators/rules/yaml/**
links:
  - docs/design/declarative-comparators.md#the-cel-and-yaml-implementations
  - https://github.com/githubnext/projections/pull/1653
---

# YAML is parsed with granit-parser, pinned exactly

## Decision

The extractor SDK's YAML reader and the comparator rules reader parse YAML with
[`granit-parser`](https://crates.io/crates/granit-parser), with its default,
lenient indentation, and no other YAML parser. Both pin it to one exact version
(`=3.1.1`), so an upgrade is a deliberate change, never a side effect of
`cargo update`.

## Why

The files Projections reads are written for GitHub Actions and for tools built
on libyaml (PyYAML, Ruby's Psych) or the JavaScript `yaml` package, so what
those accept, people write. A common shape is a flow collection that closes at
its key's indentation:

```yaml
on:
  push:
    paths: [
      'src/**'
    ]
```

YAML 1.2 rejects it, and so do `yaml-rust2` and `saphyr-parser`, which failed
whole workflows that GitHub runs (a release workflow among them) as invalid
YAML. `granit-parser` accepts what libyaml accepts by default, is pure Rust that
forbids `unsafe` code, builds for `wasm32-unknown-unknown` with zero imports,
and gives every event a line and column. Reading it in a parser, not by
rewriting the source around one, keeps every position the reader reports the
source's.

## Implications

- A new reader of YAML in Rust uses `granit-parser` through the SDK's
  `parse_yaml` (or, for comparator files, `projections-rules-yaml`), not another
  crate.
- Upgrading it is a pull request of its own: parse every YAML file in the
  repository and the readers' regression fixtures with the old and the new
  version, and compare the values, key lines and error positions they give.
  Explain every difference in the pull request, and update goldens only for
  differences it explains.
- Its error messages are the parser's words, which goldens pin.
- `granit-parser` keeps the license texts of the code it derives from in
  `.licenses/`, which the builds' `THIRD_PARTY_NOTICES.txt` include.

## Rejected alternatives

- **`yaml-rust2` or `saphyr-parser`**: both reject these files. Their
  maintainers consider the shape invalid YAML and would accept it only behind an
  opt-in flag that hasn't been written.
- **Rewriting the source so `yaml-rust2` accepts it** (moving a closing bracket
  one column and parsing again): it worked, but it is a workaround around a
  tool, and every position has to be translated back.
- **`unsafe-libyaml`, `serde_norway`, `libyaml-rs` or `yaml_serde`**: libyaml
  translated from C to Rust by c2rust, with `unsafe` code throughout.
- **A vendored `yaml-rust2` fork with a ten-line scanner patch**: about 5,000
  lines we would own forever, since upstream won't take the change.
