# Upstream license texts

Some crates compiled into the native CLI, the Engine and the rules interpreter don't include their license files in
the published crate package. These are the license files from their upstream repositories, at the released
versions, for the builds' `THIRD_PARTY_NOTICES.txt` ([`tools/scripts/crate-notices.mjs`](../tools/scripts/crate-notices.mjs)).

[`notices.json`](notices.json) records each directory's crates, the exact locked versions it covers, the upstream
repository and tag, and its files (with their upstream names where they differ). The table below is written from it
by `node tools/scripts/notices.mjs --write`:

<!-- generated: notices -->
<!-- prettier-ignore -->
| Directory | Crates | Files | Source | Notes |
|---|---|---|---|---|
| `allocative/` | `allocative` 0.3.7 | `LICENSE-APACHE`<br>`LICENSE-MIT` | https://github.com/facebook/buck2 at `allocative-v0.3.7` | A dependency of `starlark`. buck2's `NOTICE` covers only other directories of the repository. |
| `allocative_derive/` | `allocative_derive` 0.3.6 | `LICENSE-APACHE` | https://github.com/facebookexperimental/allocative at `fc41670cf9cfebd86ba597925081577897112c51` | The archived mirror of buck2's `allocative/` has no `0.3.6` tag: this is its 0.3.6 commit (buck2's `1209cd7`). The package declares Apache-2.0 alone, so only that text. |
| `cel/` | `cel` 0.15.0 | `LICENSE` | https://github.com/cel-rust/cel-rust at `v0.15.0` |  |
| `clipboard-win/` | `clipboard-win` 5.5.0 | `LICENSE` | https://github.com/DoumanAsh/clipboard-win at `a71229f8eab05000491982a0e6b4b3e66b3e0c6c` | A Windows dependency of `rustyline`, `starlark`'s REPL line editor. The repository has no tags; this is the commit 5.5.0 was published from. |
| `convert_case/` | `convert_case` 0.4.0 | `LICENSE` | https://github.com/rutrum/convert-case at `0.5.0` | A dependency of `verus_builtin_macros`. Its repository has no license file at `0.4.0`; this is the MIT text it added at `0.5.0`. |
| `crc-catalog/` | `crc-catalog` 2.5.0 | `LICENSE-APACHE` (upstream `LICENSES/Apache-2.0.txt`)<br>`LICENSE-MIT` (upstream `LICENSES/MIT.txt`) | https://github.com/akhilles/crc-catalog at `2.5.0` | A dependency of `crc`, which `postcard` uses for `pagable`'s serialization. |
| `debugserver-types/` | `debugserver-types` 0.5.0 | `LICENSE` | https://github.com/Marwes/debugserver-types at `0.5.0` | `starlark`'s Debug Adapter Protocol types. Its Cargo.toml declares MIT with Markus Westerlind as author, but neither crate nor repository has a license file; this is the standard MIT text with that name, as `pratt/` has. |
| `display_container/` | `display_container` 0.9.0 | `LICENSE-APACHE`<br>`LICENSE-MIT` | https://github.com/facebookincubator/gazebo at `13efb6d415c4729178dfccc36fa9c87491f0813d` | A dependency of `starlark`. The repository has no `v0.9.0` tag and the package records no commit; this is the commit that prepared the release, whose files match the package. |
| `fxhash/` | `fxhash` 0.2.1 | `LICENSE-APACHE`<br>`LICENSE-MIT` | https://github.com/rust-lang/rust at `1.19.0` | Neither the crate nor its repository has a license file; its code comes from rustc, whose license files its header names: these, at Rust 1.19.0, the last release before fxhash 0.2.1. |
| `Inflector/` | `Inflector` 0.11.4 | `LICENSE.md` | https://github.com/whatisinternet/inflector at `a4a95eac75043f4bffb127c7c8ec886b5b106053` | A dependency of `schemafy`, which generates `debugserver-types`' types. The repository has no `0.11.4` tag; this is the commit 0.11.4 was published from. |
| `lock_free_hashtable/` | `lock_free_hashtable` 0.1.4 | `LICENSE-APACHE`<br>`LICENSE-MIT` | https://github.com/facebook/buck2 at `48ae5c61c93c808e0831b27104d3bc7262f06bd4` | A dependency of `static_interner`. buck2 has no tag for it and the package records no commit; this is the last commit to change it before 0.1.4 was published, and its files match the package. |
| `pagable/` | `pagable` 0.4.2<br>`pagable_derive` 0.4.2 | `LICENSE` | https://github.com/facebook/starlark-rust at `7764eea4c3c99d6a9b416131435d0dfa16e78420` | Dependencies of `starlark`; `pagable_derive`'s Cargo.toml names no repository. The repository has no `pagable` tags; this is the commit both were published from. |
| `pratt/` | `pratt` 0.4.0 | `LICENSE` | https://github.com/segeljakt/pratt at `4a00d5eaf44aabc0856ae4e1d05fcd8eab646a94` | A dependency of `hcl-edit`, `terraform-modules`' HCL parser. Its Cargo.toml declares MIT with Klas Segeljakt as author, but neither crate nor repository has a license file; this is the standard MIT text with that name. The repository has no tags; this is 0.4.0's commit. |
| `schemafy/` | `schemafy_core` 0.5.2<br>`schemafy_lib` 0.5.2 | `LICENSE` | https://github.com/Marwes/schemafy at `5f835025d16d691f168315dda93efc52ae1e4e5e` | Dependencies of `debugserver-types`. The repository has no `0.5.2` tag; this is the commit both were published from. |
| `sorted_vector_map/` | `sorted_vector_map` 0.2.1 | `LICENSE-APACHE`<br>`LICENSE-MIT` | https://github.com/facebookexperimental/rust-shed at `756ae7daba100d194aa0260131937b7d96672549` | A dependency of `pagable`. The repository has no tags; this is the commit 0.2.1 was published from. |
| `starlark_syntax/` | `starlark_derive` 0.14.2<br>`starlark_map` 0.14.2<br>`starlark_syntax` 0.14.2 | `LICENSE` | https://github.com/facebook/starlark-rust at `v0.14.2` |  |
| `static_interner/` | `static_interner` 0.1.3 | `LICENSE-APACHE`<br>`LICENSE-MIT` | https://github.com/facebook/buck2 at `77ab09e80c2b5e8d7645a4b99f401f089984105b` | A dependency of `pagable`. buck2 has no tag for it; it was published from `f90bfd1` with uncommitted Cargo.toml changes, which this release commit adds, and its files match the package. The license files are the same at both. |
| `strong_hash/` | `strong_hash` 0.1.0<br>`strong_hash_derive` 0.1.0 | `LICENSE-APACHE`<br>`LICENSE-MIT` | https://github.com/facebook/buck2 at `e70bc31b87465f74ded2feacf2937b32597b3659` | Dependencies of `pagable` and `starlark`. buck2 has no tag for them and the packages record no commit; this is buck2's head when both were published, and its files match the packages. |
| `verus_builtin_macros/` | `verus_builtin_macros` 0.0.0-2026-11-01-0251 | `LICENSE` | https://github.com/verus-lang/verus at `release/0.2026.11.02.8bf68ee` | Erases `packages/engine/verified`'s proofs at build time. Published from `9efe4d9` (merged as `a58c936`), first released in this tag; `LICENSE` is identical at all three. |
| `wasmi/` | `wasmi` 2.0.0<br>`wasmi_collections` 2.0.0<br>`wasmi_core` 2.0.0<br>`wasmi_ir` 2.0.0 | `LICENSE-APACHE`<br>`LICENSE-MIT` | https://github.com/wasmi-labs/wasmi at `v2.0.0` |  |
| `wasmparser/` | `wasmparser` 0.228.0 | `LICENSE-APACHE`<br>`LICENSE-Apache-2.0_WITH_LLVM-exception`<br>`LICENSE-MIT` | https://github.com/bytecodealliance/wasm-tools at `v1.228.0` |  |
<!-- end generated: notices -->

A build uses a crate's own license files when it ships them and only falls back to this directory otherwise. A crate
with neither, or at a version `notices.json` doesn't cover, fails the build. `npm run check:notices` (part of
`npm run check`) also fails when an entry covers a version no build needs it for, such as after an upgrade or once a
crate ships its own license files. To move a crate to a new version, fetch its license from the upstream repository at
the matching tag, update `notices.json` and run `node tools/scripts/notices.mjs --write`.

`notices.json`'s `vendored` list names the third-party code, not crates, that
the CLI embeds among its helpers, such as `tomli` in the Python built-ins'
library: its name, version, license and where it is, with the license files
beside it, which the builds' notices include after the crates'. Update its
version with the copy, and `npm run check:notices` checks its license files are
there.
