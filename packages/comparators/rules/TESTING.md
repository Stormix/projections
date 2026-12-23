# Testing the rules comparator

The rules comparator (`projections-comparator-rules`) reads and runs every
comparator file and structural rules file, so it is held to the coverage and
mutation testing gates of the Engine, with thresholds of its own. The policy,
the commands and CI are in [testing the Engine](../../engine/TESTING.md); this
page covers what is particular to this crate. Commands run from the repository
root.

## Tests

`tests/` holds the suites, one behavior each:

- Comparator files: reading and its diagnostics (`reading.rs`), the load-time
  type checker and the types it gives operators and functions (`checking.rs`,
  `operators.rs`), the standard library (`library.rs`, `generated_only.rs`), the
  macros (`macros.rs`), evaluation and its context (`evaluation.rs`,
  `context.rs`), the step operations (`steps.rs`), cost (`cost.rs`), rule
  coverage and its condition text (`coverage.rs`, `rule_coverage_text.rs`),
  generated values (`generated.rs`) and the module ABI's functions, natively
  (`abi.rs`).
- Structural rules: reading (`structural_reading.rs`), evaluation and exceptions
  (`structural_evaluation.rs`), the rule test suites (`structural_suites.rs`),
  the entry points (`structural_entry_points.rs`), recording (`recording.rs`,
  with unit tests in `src/structural/recording`) and end to end
  (`structural.rs`).
- Equivalence with the default comparator and the built-in comparators over the
  shared corpus and generated pairs (`default.rs`, `api.rs`, `custom.rs`,
  `divergences.rs`, `determinism.rs`), which take most of the suite's two
  minutes.
- The Wasm module, built and run in the sandbox (`module.rs`). The coverage and
  mutation gates skip it: native coverage can't see inside the module, and a
  mutant changes the module and the native result it is compared with alike.

## Coverage

`npm run test:rust:coverage -- rules` runs the crate's tests with every feature
(the editor's `editing` too) and holds `src/` to 98.5% of lines and 96.5% of
regions. The region threshold was 97.5% until Rust 1.100: the same code then
measured 97.80% of 18,869 regions, but 1.100's coverage instrumentation counts
11,665 regions and leaves 96.79% covered. What stays uncovered is unreachable:
guards for what an earlier stage rules out, such as a call with the wrong number
of arguments (the checker rejects it), a map entry that isn't one, an item that
isn't an object after validation, or an expression without a position. Don't add
a test that only pretends to reach them.

## Mutation testing

`.cargo/mutants.toml` examines `src/` but `wasm.rs`, compiled only for `wasm32`.
Each mutant rebuilds the crate, which debug builds optimize (see the root
`Cargo.toml`), and runs the suites, so run the files you change:

```sh
npm run test:rust:mutants -- --jobs 2 --file packages/comparators/rules/src/value.rs
```

CI tests the mutants of a pull request's changed lines and every mutant weekly
([CI](../../engine/TESTING.md#ci)).
