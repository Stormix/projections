# Testing the Engine

The core Rust Engine (`projections-engine`, this directory) and the default
comparator (`projections-comparator-default`, `packages/comparators/default`)
hold every rule that decides whether an extraction or a comparison is valid, so
they are held to very high unit test coverage and to mutation testing. The same
gates, with thresholds of their own, hold the rules comparator
(`projections-comparator-rules`; see
[its testing notes](../comparators/rules/TESTING.md)) and the CLI's structural
verification ([below](#the-clis-structural-verification)). Commands below run
from the repository root.

## Tests

- `packages/engine/src/parse/json.rs` and
  `packages/comparators/default/src/order/tests.rs` have unit tests for private
  behavior that no public entry point reaches.
- `packages/engine/tests/` covers the request ABI and its size limits
  (`requests.rs`), the executable (`binary.rs`), strict JSON (`json.rs`),
  extraction validation (`validation.rs`), comparison integrity
  (`comparison.rs`) and the shared conformance corpus (`conformance.rs`).
- `packages/comparators/default/tests/` covers the module function (`call.rs`),
  correspondence (`comparator.rs`, `matching.rs`), ordering (`order.rs`), the
  shared corpus and the Wasm module's imports and exports (`module.rs`).
- `properties.rs` in both crates holds
  [proptest](https://proptest-rs.github.io/proptest/) invariants:
  canonicalization and normalization are idempotent and independent of input
  order, digests match, validation rejects corrupted documents with the right
  diagnostic, an extraction compared with itself has no changes, every change
  references real items, results are deterministic, and the reverse comparison
  mirrors the forward one. Run more cases with
  `PROPTEST_CASES=5000 cargo test -p projections-comparator-default --test properties`.
  Failing inputs are not persisted; turn a reported minimal input into a regular
  test.

Tests assert behavior: the diagnostic code, path and message, the exact output,
or the boundary on both sides of a limit. A test that only executes a line is
not enough, which is what mutation testing checks.

## Coverage

```sh
rustup component add llvm-tools
cargo install cargo-llvm-cov@0.9.1 --locked
npm run test:rust:coverage                # every gate
npm run test:rust:coverage -- engine      # one gate
```

`.cargo/coverage.json` holds every coverage gate and its thresholds, in one
place, and `tools/scripts/rust-coverage.mjs` enforces them with
[cargo-llvm-cov](https://github.com/taiki-e/cargo-llvm-cov). Each gate runs its
own packages' tests on their own, so code another crate's tests happen to run
doesn't count, prints the lines its files leave uncovered and holds each
threshold's files, summed, to a line and a region percentage:

| Gate                      | Files                                                     | Lines | Regions |
| ------------------------- | --------------------------------------------------------- | ----- | ------- |
| `engine`                  | `packages/engine/src`, `packages/comparators/default/src` | 98%   | 98%     |
| `rules`                   | `packages/comparators/rules/src`                          | 98.5% | 96.5%   |
| `structural-verification` | `packages/cli/src/verification.rs`                        | 100%  | 100%    |

Each threshold sits at or just below what the code meets, so a change that
removes tests or adds untested code fails. Raise a threshold when tests raise
coverage; lower one only with a reason in the pull request. Add `--html` for a
browsable report of each gate in `target/llvm-cov/<gate>`. Branch coverage needs
a nightly toolchain (`cargo +nightly llvm-cov --branch ...`) and is
informational only.

## Mutation testing

```sh
cargo install cargo-mutants@27.1.0 --locked
npm run test:rust:mutants -- --jobs 3 --file packages/engine/src/lib.rs   # one file
git diff --relative origin/main... > /tmp/changes.diff
npm run test:rust:mutants -- --jobs 3 --in-diff /tmp/changes.diff         # changed code only
npm run test:rust:mutants -- --config .cargo/mutants-cli.toml --jobs 3    # the CLI's
```

[cargo-mutants](https://mutants.rs) changes the code under test one mutation at
a time and expects a test to fail. `.cargo/mutants.toml` configures it for the
Engine, the default comparator and the rules comparator; it turns on every
feature (the rules comparator's `editing`) and skips the tests that build a Wasm
module. `.cargo/mutants-cli.toml` configures it for the CLI's structural
verification, running only the CLI library's `verification::` tests. Results are
in `mutants.out/`; delete it once read. Every mutant of the first takes hours on
one machine (the rules comparator's ~1,800 each rebuild an optimized crate and
run suites of about two minutes), so run the files you change and leave full
runs to CI.

## Proofs

The Engine's core promises are proved rather than only tested: Verus proves the
decisions in `packages/engine/verified` for every input, and the Engine and the
default comparator call them. `VERIFICATION.md` lists each promise, what is
proved, what is trusted and what is evidence. Run the proofs and their mutation
check with `npm run tools -- verify` (`--install` the first time); CI runs them
in the `verus` job, alongside the main check. Proofs are not part of
`cargo test`, and need no change to it.

## CI

The Projections workflow enforces the coverage gates (`coverage`) on every push
to `main`, nightly and on each pull request that reaches a crate a gate measures
or changes a file a gate watches, and mutation tests the changed code of each
pull request that changes a file a cargo-mutants configuration examines
(`mutants-diff`, both configurations in each of six shards), alongside the main
check ([what CI runs](../../CONTRIBUTING.md#what-ci-runs)). The `Engine quality`
workflow runs every mutant weekly and on manual dispatch: `.cargo/mutants.toml`
in 20 shards and `.cargo/mutants-cli.toml` in one.

## The CLI's structural verification

`packages/cli/src/verification.rs` writes verification and enforcement documents
as text, and its unit tests (`verification/tests.rs`) assert the exact text.
Recording (`projections enforce --record`) is the rules comparator's
(`src/structural/recording`), under its gates. The rest of `enforce`
(`commands/enforce.rs`, `runtime/verify.rs`) needs a repository and the embedded
rules module, so `packages/cli/tests/enforce.rs` tests it through the
executable, outside these gates.

## Exclusions

There are no coverage exclusions. The Engine's few uncovered regions are
unreachable error arms, such as canonicalizing a `serde_json::Value`, which
cannot fail; do not add a test that only pretends to reach them. If code must be
excluded, say why in a comment next to it.

Every viable mutant must be killed by a test. A mutant may be excluded in
`.cargo/mutants.toml` only when

- it is equivalent: no input can observe the difference;
- it only hangs, so the suite could detect it only by timing out; or
- native tests cannot run it (`wasm.rs` and `memory.rs`, compiled only for
  `wasm32`; the Engine ABI and allocator are exercised by the
  `packages/engine/js` tests and the comparator ABIs by the comparator runtime's
  and the rules module's tests), or the run doesn't compile it (code only for a
  build without a feature the run turns on).

Each exclusion carries a comment with its reason and is anchored to one mutant
name from `cargo mutants --list` (with `--config .cargo/mutants-cli.toml` for
the CLI's). It names the file, function and mutation; it also names the line and
column only when the function has several identical mutations. A stale line
anchor stops matching, so the mutant is tested again rather than silently
skipped. Unviable mutants (those that do not compile) need no action.
