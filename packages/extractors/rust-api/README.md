---
description: "The core of rust-public-api, public so a team composes its own API conventions on top"
---

# Rust API

`projections-extractor-rust-api` is the core of the
[`rust-public-api`](../rust-public-api/README.md) built-in, public so a team can
encode its own conventions on top of it rather than fork it. The built-in is
this crate's default composition:

```rust
projections_extractor_rust_api::extract(cx, projections_extractor_rust_api::defaults)
```

An extension is a custom extractor in Rust: the same composition with stages of
its own, run as an extractor process by `run`:

```rust
fn main() -> std::process::ExitCode {
    projections_extractor_rust_api::run(|options| defaults(options).after(STAGE_DECLARATIONS, [stable_only()]))
}
```

It runs the project's own `cargo rustdoc` with a nightly toolchain, or imports
rustdoc JSON, and uses the [Rust extractor SDK](../sdk/README.md). Add it from
this repository at the release of the Projections that runs it:

```toml
[dependencies]
projections-extractor-rust-api = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
projections-extractor-sdk = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
```

## The core

The [`rust-public-api` README](../rust-public-api/README.md) describes what is
read and how: the model, re-exports and the contract facts. What a stage works
with is public:

- `Api` is what the stages build: the `documentation` (the crate's rustdoc JSON,
  `dependencies` for the crates its re-exports expand, what couldn't be
  documented, and the directory span paths are relative to), then the
  `entities`, `relationships` and `metadata` of the extraction. A revision
  without the crate has its `absent` extraction instead.
- `Api::item(id)` is the rustdoc item entity `id` is drawn from, as its
  document's `index` holds it: its `docs`, `attrs`, `deprecation` and `inner`,
  which the extraction doesn't carry.
- `Api::retain(keep)` keeps the declarations `keep` accepts and drops every
  other one with all it contains (a module's items, a type's fields, methods and
  implementations, a trait's items) and the relationships to and from them.
- `convert(document, dependencies, base)` converts rustdoc JSON into the
  extraction with each entity's rustdoc item (`Converted`); `api` is the
  extraction alone. `FORMAT_VERSIONS` is the rustdoc JSON formats it reads.
- `options(definition)` reads the definition's inputs once into `Options`: the
  rustdoc JSON to import (`inputs.rustdocJson`), or the `Build` that documents
  the package (its manifest, package, features, toolchain, flags and `cargo`).
- `rustdoc(cx, build)` documents a package with `cargo rustdoc`, as the built-in
  does, into a `Documentation`, after checking `build` as its inputs are
  checked.

## Stages

`defaults(options)` runs these stages over an `Api`, in order:

| Stage                                                 | What it does                                                                                                                                                                                                                                                                   |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `rust-public-api/rustdoc` (`STAGE_RUSTDOC`)           | Imports `inputs.rustdocJson`, or runs `cargo rustdoc` for the package's library, then for each crate its glob re-exports, or named re-exports of a workspace crate, read from. A revision without the manifest, the file or the package is absent, and later stages do nothing |
| `rust-public-api/declarations` (`STAGE_DECLARATIONS`) | Converts the rustdoc JSON into the crate's public declarations and the `contains` relationships between them, with what couldn't be documented among its limitations                                                                                                           |

Each stage has a factory that makes it: `rustdoc_stage(rustdoc_json, build)` and
`declarations()`. `defaults(options)` builds the pipeline from them, giving the
rustdoc stage the rustdoc JSON and build of `Options`, which
`options(definition)` reads once from the definition's inputs; no stage reads
the inputs while it runs. The rustdoc stage checks what it's given as the inputs
are checked, before it reads or runs anything.

`Pipeline` puts a stage of a team's own `before` or `after` a named one,
`replace`s one or runs `without` one; a composition naming a stage it lacks, or
with two stages of one name, fails, listing the stages it has.
`extract(cx, compose)` reads the options, runs the pipeline `compose(options)`
makes and writes the extraction; `run(compose)` runs it as an extractor process.

## Extending

A team's conventions are stages after `declarations`. They read each
declaration's rustdoc item (`Api::item`) for what the team marks it with, and
keep, drop or annotate it. This one hides what a team documents as unstable,
with everything it contains:

```rust
use projections_extractor_rust_api::{STAGE_DECLARATIONS, Stage, defaults};

fn main() -> std::process::ExitCode {
    let stable_only = Stage::new("stable-only", |api| {
        api.retain(|api, entity| {
            let docs = entity["id"].as_str().and_then(|id| api.item(id)).and_then(|item| item["docs"].as_str());
            !docs.is_some_and(|docs| docs.starts_with("**Unstable:**"))
        });
        Ok(())
    });
    projections_extractor_rust_api::run(|options| defaults(options).after(STAGE_DECLARATIONS, [stable_only]))
}
```

Every other declaration is the built-in's, under the same ID, so a comparison
with the built-in's extraction lines up. `tests/extend.rs` is this extension's
conformance test, on `tests/fixtures/conventions` (a queue client with an
unstable module and method and a deprecated type) read from the rustdoc JSON
nightly-2026-09-17 wrote for it: it checks what it hides and that the rest is
unchanged, that `Api::item` is the entity's own item, and that a composition
naming a stage it lacks fails.

## Tests

`cargo test -p projections-extractor-rust-api` runs the model's and Cargo runs'
unit tests (`src/tests.rs`, with a simulated Cargo) and the conformance test
(`tests/extend.rs`). The built-in's own tests, with its fixtures and golden
outputs, are in [`rust-public-api`](../rust-public-api/README.md).
