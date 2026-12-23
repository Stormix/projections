---
section: fixes
---

- **`typescript-public-api` describes merged type-alias value surfaces and drops merged companion values on type-only re-exports** (fixes #1521). Merged `interface` or `type` alias exports with runtime `const`/`function` companions now count as runtime surfaces for `export type` detection, emit companion value/static members on value exports, and omit those value members (and value declarations in `printed` output) when re-exported with `export type { ... }` or `export type *`. Thanks to @joefeser.
