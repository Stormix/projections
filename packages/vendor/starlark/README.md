# starlark 0.14.3, patched

[starlark](https://crates.io/crates/starlark) 0.14.3, the Starlark evaluator
[`projections-extractor-starlark`](../../extractors/starlark/README.md) runs
scripts with, with three upstream changes backported. The root `Cargo.toml` puts
it in place of the crates.io release with `[patch.crates-io]`.

## Why

starlark 0.14.0 to 0.14.3 turn on `serde_json`'s `arbitrary_precision` feature.
Cargo unifies a crate's features across everything built with it, so that one
dependency would change how the native Engine in the CLI parses, compares and
prints numbers, while the Wasm Engine, built without starlark, kept the default:
one Engine with two behaviors, against
[decision 0004](../../../.decisions/0004-one-engine.md).
`npm run check:serde-json` fails the build when any crate turns the feature on.

Upstream's `main` no longer turns it on, but no release has that yet:

- [c5178abd2](https://github.com/meta/starlark-rust/commit/c5178abd274d12aad43e3bf21fc957de066ccb35)
  dropped the feature from the manifest.
- [#252](https://github.com/meta/starlark-rust/pull/252) and
  [#253](https://github.com/meta/starlark-rust/pull/253) keep `json.decode` and
  `json.encode` exact for integers beyond 64 bits without it.

## What differs from the release

- [`patches/`](patches) holds the three changes, in `git am` form against
  upstream's `v0.14.3` tag: #252, #253, and the manifest change, with a test
  that fails if the feature comes back. Applied to the published crate, they
  give `src/` exactly.
- `Cargo.toml` turns on `raw_value` instead of `arbitrary_precision`, and allows
  `unreachable_code`, which newer compilers report in code upstream's derives
  expand to.
- `LICENSE` is upstream's (Apache-2.0), which `notices/notices.json` lists among
  the vendored components.

## When it goes

Delete this directory and the `[patch.crates-io]` entry once a starlark release
leaves `arbitrary_precision` off, which
[meta/starlark-rust#295](https://github.com/meta/starlark-rust/issues/295) asks
for, and move `projections-extractor-starlark` and
`projections-extractor-openapi` to that release.

To check the patched crate:
`cargo test --manifest-path packages/vendor/starlark/Cargo.toml`.
