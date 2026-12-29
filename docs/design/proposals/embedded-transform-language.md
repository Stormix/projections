# Proposal: an embedded transform language for built-in extractors

Status: **decisions taken; `openapi-spec` offers scripts, experimentally.**
Built-ins for formats with no language of their own offer Starlark scripts,
`openapi-spec` first, experimental and only with `--trust`, once a built-in's
library exports a factory for each stage
([0100](../../../.decisions/0100-how-a-built-in-is-customized.md));
[customize a built-in with a Starlark script](../../guides/starlark-scripts.md)
documents what's implemented, and
[0053](../../../.decisions/0053-a-definition-names-its-script-and-built-in.md)
records how a definition names a script. Where CEL ends and a script begins is
[0039](../../../.decisions/0039-cel-and-starlark-boundary.md). Every
[decision](#decisions-for-the-owner) is taken. It builds on the extractor model
in [#1309](https://github.com/githubnext/projections/pull/1309) (the
[extractor SDKs proposal](extractor-sdks.md), revised there). Whether an
extractor offers an expression or scripting language is that extractor's choice,
with optional utilities from the platform to help. This proposal designs one
such utility, an embedded scripting language, and proposes which built-in
extractors offer it. It isn't a new tier that every extractor has: an extractor
that doesn't offer it is unaffected. CEL in rules and comparators is unchanged.

**Recommendation:** the platform offers
[Starlark](https://github.com/bazelbuild/starlark/blob/master/spec.md),
evaluated in the CLI with
[starlark-rust](https://github.com/facebook/starlark-rust) (the evaluator Buck2
uses), as an optional utility for extractors written in Rust. Built-in
extractors for language-neutral formats (OpenAPI, Kubernetes, GitHub Actions,
Terraform and the others) opt in, so a team customizes one with a short script
that adds stages to its pipeline exactly as a TypeScript or Rust local extractor
does:

```python
load("@projections/openapi", "openapi")

def pipeline(options, inputs):
    return openapi.defaults(options).after(openapi.OPERATIONS, house_rules(inputs))
```

It has no I/O, is deterministic, runs under an execution budget, and reports
errors with the script's line and column. It adds about 3.9 MB to the CLI's
binary (about 1 MB to the release archive). Rhai is the fallback if that size is
unacceptable. A custom language isn't justified now.

How claims are marked: **measured** results come from spikes run for this
proposal ([how](#appendix-how-the-spikes-measured)); a linked claim is
**verified** against its source; **inferred** marks our own reading, estimate or
expectation.

## The problem

### Customizing a built-in extractor means Rust

Under [#1309](https://github.com/githubnext/projections/pull/1309), a team
customizes an extractor with what that extractor offers: its options, which it
declares and core validates, and, when options aren't enough, a local extractor
that adds its own stages to the published extractor's pipeline, in the
extractor's language. For Prisma that's TypeScript's
`defaults(options).after(…, softDelete)`, as the draft
[`prisma-soft-delete`](https://github.com/githubnext/projections/pull/1312)
example does. An extractor may also offer an expression or scripting language of
its own; that's its choice.

For a code ecosystem, a local extractor is in the language the team already
writes. For a language-neutral format, it isn't. OpenAPI documents, Kubernetes
manifests, GitHub Actions workflows and Terraform plans belong to no programming
language, so #1309 bundles their extractors with the CLI, in Rust. A team's
local extractor for them is then a Rust crate: a `Cargo.toml` that depends on
our crates by Git tag, a Rust toolchain in CI, a build before every run, and a
custom extractor command. The OpenAPI library's own
[extending example](../../../packages/extractors/openapi/README.md#extending) is
exactly that. A platform team that writes YAML and Go, or a .NET team with one
OpenAPI document, won't write it (inferred, but it's the premise of #1309's "in
a language the team already uses").

Most conventions for these formats are options. Some aren't: a convention that
needs a loop, a lookup table, state across items or several outputs from one
stage needs code, and today that code is Rust or nothing.

### The idea

A small, hermetic language that the CLI evaluates itself, offered by the
platform as a utility that an extractor written in Rust can opt into, so a team
can customize a built-in extractor with no toolchain, no build and no process of
its own. It keeps the pipeline model the SDKs share: the script calls the
extractor's `defaults(options)`, then `.before`, `.after`, `.replace` and
`.without` with the extractor's exported, namespaced stage names
(`openapi.OPERATIONS` is `"openapi/operations"`), and adds stages of its own.
The definition names the script as its extractor's entry.

For an extractor that offers it, a script is a local extractor in a language
core runs, rather than in Rust. Nothing changes for an extractor that doesn't.

It's also not
[option B](extractor-sdks.md#option-b-post-processing-in-any-language), which
#1309 withdrew. Option B transformed a finished extraction. A script runs
between the extractor's stages, on the state they share, so it can do what the
extractor's own stages can: read the parsed document, remove a declaration with
its members, or add an item before a later stage relates it.

### Expressions inside an extractor

#1309 asks whether an extractor may declare an option that holds an expression,
evaluated while it reads (a naming strategy, a macro whose routes depend on its
arguments). Under the owner's decision that's each extractor's choice.

For an extractor that offers scripts, a script covers it: an expression the
extractor needs while it reads becomes a function the script passes to a stage
factory, or a stage of the script's own. A naming strategy is
`openapi.defaults(options, naming = my_naming)`, where `my_naming` is a Starlark
function. Such an extractor doesn't need a second, expression-only language in
its options as well, with its own types, error positions and versioning, so this
proposal suggests the built-in extractors that offer scripts don't also offer
expressions in options. Another extractor may choose differently.

### Which extractors offer it

Each extractor decides; this is what we propose for the built-ins.

- **Built-in extractors for language-neutral formats, first.** The ones #1309
  lists as
  [reading configuration](extractor-sdks.md#built-ins-that-read-configuration):
  `openapi-spec`, `kubernetes-resources`, `github-actions-jobs`,
  `terraform-infrastructure`, `terraform-modules`, `azure-what-if` and
  `tetragon-policies`. OpenAPI and Kubernetes go first: their libraries already
  have named stages and documented shared state (`Api`, `Cluster`), so their
  script surface is mostly a binding. `aspire-app-model` doesn't offer it,
  because it moves out to C#.
- **Bundled readers of dependencies and lockfiles**, if #1309 bundles them (its
  open question), on the same terms.
- **Extractors in code ecosystems: not by default.** A Prisma or .NET extractor
  already runs in its ecosystem's runtime, so the team has the language and its
  tools, and a script would be a second way to do the same thing. The utility is
  for extractors written in Rust; one in another language could embed an
  evaluator of its own if its authors chose to.

An extractor that offers scripts declares it in its descriptor, with the module
name a script loads (`@projections/openapi`).

## What the language has to do

From the model above, in order of the principles (correctness, then ergonomic
customization, then the rest):

1. **Hermetic and deterministic.** No files, network, clock, randomness or
   environment, and no unordered iteration that leaks into the output. Then a
   script adds nothing to an extraction's inputs, and the same script, options
   and revision give the same extraction on every machine.
2. **Pipelines as data and functions.** A stage factory is a function that
   captures its options and returns a stage; a pipeline is a value with
   `before`, `after`, `replace` and `without`. That needs first-class functions
   and closures, or at least a way to name a function as a stage.
3. **Assignments, loops and conditionals over JSON-shaped values**, and calls to
   the extractor's methods on its shared state.
4. **Errors with the script's line and column**, readable without knowing the
   evaluator.
5. **Bounded**: an execution budget, a recursion limit, and memory and time
   limits, so a runaway script fails its extraction, never the CLI.
6. **Small and fast enough to bundle**: added binary size, build time and
   evaluation time on a large document.
7. **Tooling and familiarity**: highlighting on GitHub, an editor, a formatter,
   and a syntax developers and coding agents already write well. Agents set most
   repositories up, so what they know matters as much as what people know.

## Candidates

Each candidate's facts, with sources. Versions and dates are as of 2026-12-18.
"Disable" lists what an embedding has to turn off for requirement 1.

### Starlark (`starlark`, starlark-rust)

- **What it is.** A deterministic, hermetic dialect of Python made for Bazel;
  its stated principles are
  [deterministic evaluation and hermetic execution](https://github.com/bazelbuild/starlark/blob/master/README.md#design-principles).
  Implementations in Go, Java and Rust.
- **Rust embedding.** [`starlark`](https://crates.io/crates/starlark) 0.14.3
  (2026-11-21), Apache-2.0, 8.8 million downloads, commits on the default branch
  the day we checked; Buck2 is built on it. Host functions come from
  `#[starlark_module]`; a host value is a type implementing `StarlarkValue`,
  which is how an opaque handle is exposed.
  [README](https://github.com/facebook/starlark-rust#features).
- **Maturity caveats** (verified,
  [README](https://github.com/facebook/starlark-rust#features)): no API
  stability between releases (it follows semver at 0.x), and no aim for minimal
  dependencies. It depends on a REPL, LSP and DAP stack with no feature flags to
  drop them: the spike's tree has 182 crates (measured).
- **Disable.** Nothing to remove: `load` fails without a loader we install, and
  the standard globals have no `print`, time or randomness (measured: both fail
  with "not found"). We'd install a loader that resolves only bundled modules,
  and leave out the `Print`, `Debug` and `Breakpoint` library extensions. Dicts
  keep insertion order. The Standard dialect rejects `while` (measured: "cannot
  use reserved keyword `while`"); unlike Bazel's Starlark, starlark-rust allows
  recursion, bounded by the call stack (measured).
- **Limits.** A tick limit (one tick per function call or loop backedge), a call
  stack limit and a heap limit, all
  [documented as best effort](https://docs.rs/starlark/latest/starlark/eval/struct.Evaluator.html),
  with maintainers recommending an OS-level limit in a subprocess for a hard
  bound. Ticks are deterministic, so a script over its budget fails the same way
  on every machine (inferred from that definition).
- **Errors.** Line and column, with the source line and a traceback (measured;
  see [errors](#errors-and-evidence)).
- **Tooling.** Linguist knows `.star`
  ([languages.yml](https://github.com/github-linguist/linguist/blob/main/lib/linguist/languages.yml)),
  so GitHub highlights it;
  [`starlark_lsp`](https://crates.io/crates/starlark_lsp) is a library for an
  LSP over an embedding's own globals; Bazel's
  [buildifier](https://github.com/bazelbuild/buildtools/blob/main/buildifier/README.md)
  formats any Starlark file with `--type=default`; starlark-rust has a linter
  and optional static type checking.
- **Familiarity.** Python syntax. Used by Bazel, Buck2, Tilt, Copybara, Drone,
  Skycfg, ytt and Isopod; Tilt and Isopod work with Kubernetes
  ([awesome-starlark](https://github.com/laurentlb/awesome-starlark)). Agents
  write Python fluently; the Starlark differences they'll trip on (no `while`,
  no `try`, no classes, strings aren't iterable) fail with a located error
  (inferred).

### Rhai (`rhai`)

- **Rust embedding.** [`rhai`](https://crates.io/crates/rhai) 1.27.0
  (2026-10-21), MIT or Apache-2.0, 17.6 million downloads, active. Made for
  embedding in Rust: closures, function pointers, custom types with methods,
  static modules a host registers.
- **Disable.** `Engine::new()` installs a file module resolver and stdout
  `print` and `debug`, and `timestamp()` reads the clock
  ([source](https://github.com/rhaiscript/rhai/blob/main/src/engine.rs));
  `Engine::new_raw()` with the standard package and the `no_time` feature avoids
  them. Object maps are `BTreeMap`s, so key order is deterministic.
- **Limits.** Operations, call depth, expression depth and string, array and map
  sizes, with an `on_progress` callback
  ([book](https://rhai.rs/book/safety/max-operations.html)). The operation limit
  is unlimited by default.
- **Errors.** Line and position, with no source excerpt. A missing map key is
  `()`, not an error, so a typo surfaces later as a confusing message (measured:
  `op.pth.starts_with("/admin")` reports "Function not found: starts_with ((),
  &str | ImmutableString | String) (line 2, position 12)").
- **Semantics to know.** Values are copied on assignment and iteration, and
  script functions can't see variables outside themselves, only closures can
  ([book](https://rhai.rs/book/language/functions.html)); constants are reached
  through `global::`. It was the slowest of the spikes (measured, below).
- **Tooling.** Linguist knows `.rhai`. The
  [LSP](https://github.com/rhaiscript/lsp) calls itself experimental.
- **Familiarity.** A Rust-and-JavaScript-like syntax few developers have
  written; agents have little Rhai to learn from (inferred).
- **Security.**
  [CVE-2024-36760](https://github.com/advisories/GHSA-67fv-9r7g-432h), a stack
  overflow through 1.18.0.

### Lua and Luau (`mlua`)

- **Rust embedding.** [`mlua`](https://crates.io/crates/mlua) 0.12.3
  (2026-11-22), MIT, 10.5 million downloads, active. It compiles Lua 5.4 or Luau
  from vendored C and C++, so every release target needs a C++ compiler. The
  pure-Rust [`piccolo`](https://github.com/kyren/piccolo) hasn't released
  since 2024.
- **Disable.** Open only `string`, `table` and `math`, and remove `math.random`
  and `math.randomseed` ([library](https://luau.org/library/)) before
  `Lua::sandbox(true)` (Luau only) makes globals read-only; read-only globals
  don't disable a function that's still there. Lua's `pairs` order is
  [unspecified](https://www.lua.org/manual/5.4/manual.html#pdf-next), so every
  script that iterates a map must sort first.
- **Limits.** A memory limit, and Luau's interrupt callback for time or
  instruction budgets. **Measured:** with the CLI's `panic = "abort"`, an
  interrupt that stops a runaway loop aborts the whole process ("panic in a
  function that cannot unwind"); with `panic = "unwind"` it fails the script as
  it should. Adopting Luau means changing the CLI's release profile.
- **Errors.** File and line, no column (measured).
- **Semantics to know.** One table type for lists and maps, so an empty list
  converts to `{}` unless the host asks otherwise (measured; mlua's
  `encode_empty_tables_as_array` fixes it), and indexes start at 1.
- **Tooling.** Linguist knows Lua and Luau;
  [luau-lsp](https://github.com/JohnnyMorganz/luau-lsp) and
  [StyLua](https://github.com/JohnnyMorganz/StyLua) exist.
- **Familiarity.** Lua: 9.2% of respondents used it in the past year
  ([Stack Overflow 2025](https://survey.stackoverflow.co/2025/technology)),
  mostly in games and editors; Luau mostly in Roblox.

### Jsonnet (`jrsonnet-evaluator`)

- **Rust embedding.**
  [`jrsonnet-evaluator`](https://crates.io/crates/jrsonnet-evaluator): its
  latest stable release, 0.4.2, is from 2021-07-12; development ships as
  prereleases (0.5.0-pre97 on 2025-08-21, 0.5.0-pre98 on 2026-05-05).
  **Measured:** the published pre98 crates don't build together (two versions of
  its garbage-collector crate); pinning every crate to pre97 does.
- **Disable.** Imports fail without a resolver (measured: "imports are not
  supported"); `std.native` and external variables are the host's to supply.
- **Limits.** A stack depth limit; no execution budget or memory limit we could
  find.
- **Errors.** Line and column ranges, with suggestions such as "There is a field
  with similar name present: path" (measured).
- **Fit.** A lazy, functional template language with no assignment: a stage
  can't change the shared state, so it returns the edits it wants and core
  applies them ([example](#a-openapi-house-conventions)). That's a second
  contract, the edits, beside the stages.
- **Tooling and familiarity.** Linguist knows it; a
  [language server](https://github.com/grafana/jsonnet-language-server) and a
  formatter exist. Known from Grafana dashboards and older Kubernetes tooling,
  much less widely than Python (inferred).

### jq (`jaq`)

- **Rust embedding.** [`jaq-core`](https://crates.io/crates/jaq-core) 3.1.2
  (2026-10-21), MIT, active, with two
  [independent security audits](https://github.com/01mf02/jaq#security).
- **Disable.** The host supplies inputs and definitions; core filters do no I/O.
- **Limits.** None: jaq states it doesn't prevent time, memory or stack
  exhaustion ([security](https://github.com/01mf02/jaq#security)).
- **Fit.** A filter language: a script is one expression from input to output.
  It has named filters but no function values, so `defaults(options).after(...)`
  has no natural form, and a stage would return edits as Jsonnet's does.
- **Familiarity.** Most developers have written a jq one-liner; few have written
  a hundred-line jq program (inferred).

### Nickel, Pkl, CUE and KCL

Configuration languages: their model is merging, constraints or amending a
value, not editing shared state between named stages. Each would return edits,
as Jsonnet does, with a younger or heavier embedding:

- **Nickel**: Rust, with an embeddable
  [`nickel-lang`](https://docs.rs/nickel-lang/latest/nickel_lang/) crate (2.2.0,
  2026-06-03) separate from the unstable core; NLS and a formatter exist. Its
  limits and error positions in an embedding are unverified.
- **Pkl**: Apple's implementation is JVM or GraalVM. A pure-Rust evaluator,
  [`pklr`](https://github.com/jdx/pklr), is young, and its default features
  include file and HTTP access; its coverage of Pkl is unverified. The
  [`rpkl`](https://crates.io/crates/rpkl) binding runs the `pkl` executable.
- **CUE**: Go only. [`cue-rs`](https://docs.rs/cue-rs/latest/cue_rs/) links the
  Go runtime through cgo and warns that its API is unstable.
- **KCL**: an
  [in-process Rust API](https://www.kcl-lang.io/docs/reference/xlang-api/rust-api)
  from Git dependencies, not crates.io; the crates.io crate named `kcl-api` is
  another project's. Its added size and limits are unverified.

### WebAssembly components

A component is a compiled program, so it moves the question rather than
answering it: the team still picks a language and needs its toolchain to build
the component, which is the setup a local extractor in Rust already has. Our
`wasmi` 2, which runs comparators, has no
[component model support](https://github.com/wasmi-labs/wasmi/issues/897), and
Wasmtime would add a compiler or an interpreter to the CLI. Componentized
JavaScript carries its own engine: Jco's documented example is
[7.61 MiB](https://github.com/bytecodealliance/jco/blob/main/docs/src/example.md).
It fits a sandbox for code we don't trust, as comparators use it, not a
convenient language for a team.

### CEL, extended

CEL is Projections' expression language for rules and comparators, with a
checker and a cost meter in the
[rules interpreter](../../../packages/comparators/rules/README.md). But it's
[designed to terminate and to have no side effects](https://github.com/cel-expr/cel-spec/blob/master/doc/langdef.md):
no assignment, no loops beyond its comprehension macros and no user-defined
functions, so a script can't define a stage. Adding `let`, loops and functions
would make it a different language under CEL's name, while rules and comparators
keep CEL as it is, checkable and cost-bounded before it runs, and it would give
none of a general language's familiarity. An extractor that wants single
expressions can still choose CEL, through the rules interpreter; one that wants
stages needs something else.

### A custom language

See [a custom language](#a-custom-language).

### Comparison

<!-- prettier-ignore -->
| Candidate | Adds named stages | Hermetic once configured | Execution budget | Line and column | Added binary (measured) | Familiarity |
| --- | --- | --- | --- | --- | --- | --- |
| Starlark | yes, functions and closures | yes | ticks, call stack, heap (best effort) | yes, with excerpt | +3.87 MB | Python syntax; build files |
| Rhai | yes, closures | yes, with `new_raw` and `no_time` | operations, depth, sizes | line and position | +1.70 MB | low |
| Luau | yes, closures | yes, with three libraries and `math.random` removed | interrupt (needs `panic = "unwind"`), memory | line only | +1.49 MB | moderate (Lua) |
| Jsonnet | returns edits | yes | stack depth only | yes, ranges | +0.93 MB | moderate (Kubernetes, Grafana) |
| jq (jaq) | returns edits | yes | none | not measured | +1.39 MB | one-liners |
| Nickel, Pkl, CUE, KCL | returns edits | unverified | unverified | unverified | not measured | low |
| Wasm components | yes, in any compiled language | yes | fuel, memory | the source language's | not measured | needs a toolchain |
| CEL, extended | no | yes | cost meter | yes | already linked | Kubernetes rules |

## Measurements

Each spike embeds one evaluator in a small Rust program built with the CLI's
release profile (`lto = true`, `codegen-units = 1`, `strip`, `panic = "abort"`),
runs the same OpenAPI convention over a synthetic 5,000-operation document (1.8
MB of JSON, 1,668 paths), and checks its answer against the same convention in
Rust: keep 4,496 operations, 8 team groups, 250 warnings. All numbers are
**measured** on an Apple silicon Mac (macOS, arm64, 18 cores, rustc 1.97.1), as
medians of five runs.

<!-- prettier-ignore -->
| | Binary | Added | Added, `xz -9` | Clean release build | Records into values | Convention | Whole document into values |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Baseline (`serde_json` only) | 418,592 B | | | 7 s | | 0.74 ms in Rust | |
| Starlark 0.14.3 | 4,290,656 B | +3.87 MB | +1.00 MB | 66 s | 0.54 ms | 0.75 ms | 2.46 ms |
| Rhai 1.27.0 | 2,115,312 B | +1.70 MB | +0.42 MB | 27 s | 2.19 ms | 76.4 ms | 6.95 ms |
| Luau (mlua 0.12.3) | 1,911,376 B | +1.49 MB | +0.43 MB | 23 s | 12.06 ms | 1.13 ms | 42.9 ms |
| jaq 3.1.2 | 1,810,448 B | +1.39 MB | +0.46 MB | 20 s | 4.19 ms | 27.6 ms | 14.6 ms |
| Jsonnet (jrsonnet 0.5.0-pre97) | 1,348,736 B | +0.93 MB | +0.28 MB | 18 s | | 54.1 ms | 55.3 ms |

- **Size, against the CLI.** The 0.9.0 CLI for macOS arm64 is 49,460,912 bytes,
  and its release archive 10,012,228. Starlark would add about 7.8% to the
  binary and about 10% to the archive, if it shares no dependencies with the
  CLI; the CLI already links `serde_json`, `anyhow` and others it uses, so the
  real addition is likely somewhat smaller (inferred).
- **Build time.** Clean release builds with no compile cache, on a machine
  running other jobs, so take them as rough. Starlark adds about a minute to a
  clean build; CI's cached dependencies and the local compile cache absorb it
  after the first build (inferred).
- **Records into values** is converting the 5,000 plain operation records a
  stage would hand a script into the language's values. jaq's figure goes
  through JSON text, Jsonnet's is folded into its convention time (the spike
  passes the data as source).
- **Convention** is the script itself. Starlark compiles to bytecode and runs
  this convention as fast as the Rust baseline does over `serde_json` values.
  Rhai walks its syntax tree
  ([README](https://github.com/rhaiscript/rhai#features)) and copies values; 76
  ms on 5,000 operations is fine for one extraction, but it's two orders of
  magnitude slower.
- **Whole document into values** is converting the entire parsed document. It's
  cheap in Starlark, so the case for opaque handles is invariants and
  versioning, not speed ([the contract](#the-stage-boundary-contract)).
- **The pipeline model in Starlark.** A third Starlark spike runs both
  customizations below, unchanged, through `pipeline`, `defaults` and `after`,
  with the host's handle emulated in Starlark. Over the 5,000 operations with
  internal operations kept, the whole pipeline took 4.4 ms and 76,225 ticks.
  With them dropped, it took 39 ms and 2.47 million ticks, because the emulated
  `remove` rescans every declaration in Starlark for each of 504 removals; a
  native `remove` doesn't run in ticks at all.

## The two customizations, in each top candidate

The top candidates are Starlark, Rhai and Luau; Jsonnet is shown once for the
model its family would need. The handle methods (`declarations`, `object`,
`remove`, `add`, `relate`, `set`, `warn`) are the proposed script surface,
described in [the contract](#the-stage-boundary-contract). **Measured:** the
Starlark versions run as written, against the emulated host, and produce the
groups, warnings and fields described. The Rhai, Luau and Jsonnet versions
compile in their evaluators; they weren't run against a host.

The definition names the script as its extractor's entry. Its `inputs` are the
extractor's options, validated against its schema, plus the team's own, which
pass through to `pipeline` untouched, as in #1309:

```json
{
  "id": "api",
  "title": "Public API",
  "extractor": {"script": ".github/projections/api/extract.star"},
  "renderer": "api",
  "inputs": {"document": "api/openapi.yaml", "includeInternal": false}
}
```

### (a) OpenAPI house conventions

Leave out operations marked `x-internal: true` and those under `/admin`, unless
`includeInternal` says otherwise; group operations by their `team:` tag; and
warn on a `DELETE` without security.

**Starlark:**

```python
load("@projections/openapi", "openapi")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    rules = house_rules(
        include_internal = inputs.get("includeInternal", False),
        team_prefix = inputs.get("teamPrefix", "team:"),
    )
    return openapi.defaults(options).after(openapi.OPERATIONS, rules)

def house_rules(include_internal, team_prefix):
    def run(context):
        teams = {}
        for op in context.declarations(kind = "operation"):
            if not include_internal and is_internal(context, op):
                context.remove(op["id"])
                continue
            for tag in op["data"].get("tags", []):
                if tag.startswith(team_prefix):
                    teams.setdefault(tag.removeprefix(team_prefix), []).append(op["id"])
            if op["data"]["method"] == "DELETE" and not is_secured(op):
                context.warn("{} deletes without security".format(op["label"]), at = op["id"])
        for team, operations in sorted(teams.items()):
            context.add({"id": "team:" + team, "kind": "group", "label": team}, evidence_from = operations)
            for id in operations:
                context.relate("contains", "team:" + team, id)

    return stage("acme/house-rules", run)

def is_internal(context, op):
    return context.object(op["id"]).get("x-internal") == True or op["data"]["path"].startswith("/admin")

def is_secured(op):
    for attribute in op["data"].get("attributes", []):
        if attribute["name"] == "security":
            return attribute["value"] not in ("none", "anonymous")
    return False
```

`is_secured` reads the `security` attribute the extractor already writes: `none`
for an empty requirement list, `anonymous` for an empty alternative, and no
attribute when nothing declares security
([`security.rs`](../../../packages/extractors/openapi/src/security.rs)).

**Rhai.** The host registers `openapi` and `stage` as a static module and a
function (an `import` with a resolver that serves only bundled modules would
work too):

```rust
fn pipeline(options, inputs) {
    let rules = house_rules(inputs.includeInternal ?? false, inputs.teamPrefix ?? "team:");
    openapi::defaults(options).after(openapi::OPERATIONS, rules)
}

fn house_rules(include_internal, team_prefix) {
    stage("acme/house-rules", |context| {
        let teams = #{};
        for op in context.declarations("operation") {
            if !include_internal && is_internal(context, op) {
                context.remove(op.id);
                continue;
            }
            for tag in op.data.tags ?? [] {
                if tag.starts_with(team_prefix) {
                    let team = tag.sub_string(team_prefix.len());
                    if team !in teams { teams[team] = []; }
                    teams[team].push(op.id);
                }
            }
            if op.data.method == "DELETE" && !is_secured(op) {
                context.warn(`${op.label} deletes without security`, op.id);
            }
        }
        for team in teams.keys() {
            context.add(#{ id: `team:${team}`, kind: "group", label: team }, teams[team]);
            for id in teams[team] { context.relate("contains", `team:${team}`, id); }
        }
    })
}

fn is_internal(context, op) {
    context.object(op.id)["x-internal"] == true || op.data.path.starts_with("/admin")
}

fn is_secured(op) {
    for attribute in op.data.attributes ?? [] {
        if attribute.name == "security" { return attribute.value != "none" && attribute.value != "anonymous"; }
    }
    false
}
```

**Luau.** The host provides `openapi` and `stage` as read-only globals:

```lua
function pipeline(options, inputs)
    local rules = houseRules(inputs.includeInternal == true, inputs.teamPrefix or "team:")
    return openapi.defaults(options):after(openapi.OPERATIONS, rules)
end

function houseRules(includeInternal: boolean, teamPrefix: string)
    return stage("acme/house-rules", function(context)
        local teams = {}
        for _, op in context:declarations("operation") do
            if not includeInternal and isInternal(context, op) then
                context:remove(op.id)
                continue
            end
            for _, tag in op.data.tags or {} do
                if tag:sub(1, #teamPrefix) == teamPrefix then
                    local team = tag:sub(#teamPrefix + 1)
                    teams[team] = teams[team] or {}
                    table.insert(teams[team], op.id)
                end
            end
            if op.data.method == "DELETE" and not isSecured(op) then
                context:warn(`{op.label} deletes without security`, op.id)
            end
        end
        -- A table's iteration order is unspecified, so sort before adding items.
        local names = {}
        for team in teams do table.insert(names, team) end
        table.sort(names)
        for _, team in names do
            context:add({ id = `team:{team}`, kind = "group", label = team }, teams[team])
            for _, id in teams[team] do context:relate("contains", `team:{team}`, id) end
        end
    end)
end

function isInternal(context, op): boolean
    return context:object(op.id)["x-internal"] == true or op.data.path:sub(1, 6) == "/admin"
end

function isSecured(op): boolean
    for _, attribute in op.data.attributes or {} do
        if attribute.name == "security" then
            return attribute.value ~= "none" and attribute.value ~= "anonymous"
        end
    end
    return false
end
```

**Jsonnet.** A stage can't change the state, so it returns its edits:

```jsonnet
local openapi = import 'projections/openapi.libsonnet';

local isInternal(context, op) = std.get(context.object(op.id), 'x-internal', false) || std.startsWith(op.data.path, '/admin');
local isSecured(op) = std.length([
  a for a in std.get(op.data, 'attributes', []) if a.name == 'security' && !std.member(['none', 'anonymous'], a.value)
]) > 0;

local houseRules(includeInternal, teamPrefix) = openapi.stage('acme/house-rules', function(context)
  local ops = context.declarations('operation');
  local dropped = [op for op in ops if !includeInternal && isInternal(context, op)];
  local kept = [op for op in ops if !std.member([d.id for d in dropped], op.id)];
  local pairs = [
    { team: std.substr(tag, std.length(teamPrefix), std.length(tag)), id: op.id }
    for op in kept
    for tag in std.get(op.data, 'tags', [])
    if std.startsWith(tag, teamPrefix)
  ];
  {
    remove: [op.id for op in dropped],
    add: [{ id: 'team:' + t, kind: 'group', label: t } for t in std.set([p.team for p in pairs])],
    relate: [{ kind: 'contains', from: 'team:' + p.team, to: p.id } for p in pairs],
    warn: [{ message: op.label + ' deletes without security', at: op.id } for op in kept if op.data.method == 'DELETE' && !isSecured(op)],
  });

function(options, inputs)
  openapi.defaults(options).after(openapi.OPERATIONS, houseRules(std.get(inputs, 'includeInternal', false), std.get(inputs, 'teamPrefix', 'team:')))
```

### (b) Kubernetes workloads

Group resources by their `app.kubernetes.io/part-of` label, and flag workloads
whose containers have no resource limits. The grouping is an option in #1309's
[example](extractor-sdks.md#an-example-of-each) and would stay one; it's here to
compare the languages on a second shape. The limits check is the part that needs
a script: it walks each pod template, whose path differs by kind.

**Starlark:**

```python
load("@projections/kubernetes", "kubernetes")
load("@projections/sdk/extractor", "stage")

PART_OF = "app.kubernetes.io/part-of"
WORKLOADS = ["Deployment", "StatefulSet", "DaemonSet", "Job", "CronJob"]

def pipeline(options, inputs):
    return kubernetes.defaults(options).after(kubernetes.WORKLOADS, part_of(), resource_limits())

def part_of():
    def run(context):
        systems = {}
        for resource in context.resources(kind = "resource"):
            labels = context.object(resource["id"]).get("metadata", {}).get("labels", {})
            if PART_OF in labels:
                systems.setdefault(labels[PART_OF], []).append(resource["id"])
        for system, members in sorted(systems.items()):
            group = "part-of:" + system
            context.add({"id": group, "kind": "resource-group", "label": system}, evidence_from = members)
            for id in members:
                context.relate("contains", group, id)

    return stage("acme/part-of", run)

def resource_limits():
    def run(context):
        for resource in context.resources(kind = "resource"):
            manifest = context.object(resource["id"])
            if manifest["kind"] not in WORKLOADS:
                continue
            unlimited = [c["name"] for c in containers(manifest) if not c.get("resources", {}).get("limits")]
            if unlimited:
                context.set(resource["id"], "unlimited", ", ".join(unlimited))
                context.warn("{} has containers without resource limits: {}".format(resource["label"], ", ".join(unlimited)), at = resource["id"])

    return stage("acme/resource-limits", run)

def containers(manifest):
    spec = manifest.get("spec", {})
    if manifest["kind"] == "CronJob":
        spec = spec.get("jobTemplate", {}).get("spec", {})
    pod = spec.get("template", {}).get("spec", {})
    return pod.get("initContainers", []) + pod.get("containers", [])
```

**Rhai:**

```rust
const PART_OF = "app.kubernetes.io/part-of";
const WORKLOADS = ["Deployment", "StatefulSet", "DaemonSet", "Job", "CronJob"];

fn pipeline(options, inputs) {
    kubernetes::defaults(options).after(kubernetes::WORKLOADS, [part_of(), resource_limits()])
}

fn part_of() {
    stage("acme/part-of", |context| {
        let systems = #{};
        for resource in context.resources("resource") {
            let labels = context.object(resource.id).metadata?.labels ?? #{};
            let system = labels[global::PART_OF];
            if system != () {
                if system !in systems { systems[system] = []; }
                systems[system].push(resource.id);
            }
        }
        for system in systems.keys() {
            let group = `part-of:${system}`;
            context.add(#{ id: group, kind: "resource-group", label: system }, systems[system]);
            for id in systems[system] { context.relate("contains", group, id); }
        }
    })
}

fn resource_limits() {
    stage("acme/resource-limits", |context| {
        for resource in context.resources("resource") {
            let manifest = context.object(resource.id);
            if manifest.kind !in global::WORKLOADS { continue; }
            let unlimited = containers(manifest).filter(|c| (c.resources?.limits ?? ()) == ()).map(|c| c.name);
            if unlimited.len() > 0 {
                context.set(resource.id, "unlimited", unlimited.reduce(|a, b| `${a}, ${b}`));
                context.warn(`${resource.label} has containers without resource limits: ${unlimited}`, resource.id);
            }
        }
    })
}

fn containers(manifest) {
    let spec = manifest.spec ?? #{};
    if manifest.kind == "CronJob" { spec = spec.jobTemplate?.spec ?? #{}; }
    let pod = spec.template?.spec ?? #{};
    (pod.initContainers ?? []) + (pod.containers ?? [])
}
```

**Luau:**

```lua
local PART_OF = "app.kubernetes.io/part-of"
local WORKLOADS = { Deployment = true, StatefulSet = true, DaemonSet = true, Job = true, CronJob = true }

function pipeline(options, inputs)
    return kubernetes.defaults(options):after(kubernetes.WORKLOADS, partOf(), resourceLimits())
end

function partOf()
    return stage("acme/part-of", function(context)
        local systems, names = {}, {}
        for _, resource in context:resources("resource") do
            local metadata = context:object(resource.id).metadata or {}
            local system = (metadata.labels or {})[PART_OF]
            if system then
                if not systems[system] then systems[system] = {}; table.insert(names, system) end
                table.insert(systems[system], resource.id)
            end
        end
        table.sort(names)
        for _, system in names do
            local group = `part-of:{system}`
            context:add({ id = group, kind = "resource-group", label = system }, systems[system])
            for _, id in systems[system] do context:relate("contains", group, id) end
        end
    end)
end

local function containers(manifest)
    local spec = manifest.spec or {}
    if manifest.kind == "CronJob" then spec = (spec.jobTemplate or {}).spec or {} end
    local pod = (spec.template or {}).spec or {}
    local all = table.clone(pod.initContainers or {})
    for _, c in pod.containers or {} do table.insert(all, c) end
    return all
end

function resourceLimits()
    return stage("acme/resource-limits", function(context)
        for _, resource in context:resources("resource") do
            local manifest = context:object(resource.id)
            if WORKLOADS[manifest.kind] then
                local unlimited = {}
                for _, c in containers(manifest) do
                    if not (c.resources and c.resources.limits) then table.insert(unlimited, c.name) end
                end
                if #unlimited > 0 then
                    context:set(resource.id, "unlimited", table.concat(unlimited, ", "))
                    context:warn(`{resource.label} has containers without resource limits: {table.concat(unlimited, ", ")}`, resource.id)
                end
            end
        end
    end)
end
```

### What the examples show

- **Starlark reads like the Rust and TypeScript pipelines**, with
  `defaults(options).after(NAME, stage)` and a stage factory that captures its
  options in a closure, as #1309's
  [options rule](https://github.com/githubnext/projections/pull/1309) asks.
- **Rhai is close**, but missing keys are `()` rather than errors, and its
  constants need `global::` inside functions.
- **Luau needs care for determinism**: every map iteration is sorted by hand,
  and forgetting to sort is a nondeterministic extraction, not an error.
- **Jsonnet and its family need an edits contract**: each stage returns
  `remove`, `add`, `relate` and `warn` lists that core applies. It works, but
  it's a second contract beside the stages, and a later stage in the same script
  can't see an earlier one's edits until core applies them.

## The stage-boundary contract

What a stage hands a script, and how that's versioned.

- **A handle over the state the extractor's stages share.** A script stage gets
  the same state the Rust stages do, `Api` for OpenAPI and `Cluster` for
  Kubernetes ([`api.rs`](../../../packages/extractors/openapi/src/api.rs),
  [`cluster.rs`](../../../packages/extractors/kubernetes/src/cluster.rs)),
  behind a `StarlarkValue` handle, the stage's `context`. It's the same seam a
  Rust or TypeScript stage gets, bound to Starlark, not a new one.
- **Reads return plain values.** `context.declarations(kind = ...)` returns the
  extraction's own items as Starlark dicts and lists, in the shape of core's
  domain schemas (`api/v0`, `architecture/v0`): copies, so changing one does
  nothing until it's written back through a method. Plain values are what agents
  and people expect, and they're cheap (measured: 0.54 ms for 5,000 records).
- **Writes are methods that keep the extractor's invariants.** `remove(id)`
  removes a declaration with its members and every relationship to them, as
  `Api::remove` does today; `add`, `relate`, `set` (a data field) and `warn`
  validate their arguments. A script never assembles the state by hand, so it
  can't leave a relationship pointing at a removed item.
- **Heavy or internal state stays behind the handle.** The parsed document, an
  object's raw manifest and the reference index aren't values the script holds;
  `context.object(id)` copies out only the object asked for. That's not for
  speed (the whole document converts in 2.5 ms, measured), but so the extractor
  can change how it stores them, and so it controls what leaves: the Kubernetes
  handle returns an object with its secrets replaced, as the library's `values`
  already does, so a script never sees a Secret's data.
- **Typed handles, plain records.** Each handle type and its methods are
  declared with starlark-rust's types, so checking a script when it loads
  catches a misspelled or removed method, and the LSP completes them. The
  records a handle returns are dicts, and starlark-rust's checker checks a
  dict's key types, not which keys it has
  ([source](https://github.com/meta/starlark-rust/blob/1a230c6a80d68965592546414d70028bfbd786e8/starlark/src/typing/oracle/ctx.rs#L430-L436)),
  so `op["data"]["verb"]` passes the check and fails when it runs, with the
  script's line and column (measured). Catching a removed field at load would
  need typed record values instead of dicts, at the cost of the plain values
  agents and people expect; that's left for later. Type checking at load is
  optional in starlark-rust; turning it on is part of the
  [decisions](#decisions-for-the-owner).
- **Versioned under the extractor's own semantic version.** The handle's
  methods, the record fields it adds beyond core's domain schemas, and the stage
  names are the extractor's public API, like its Rust stage signatures. A
  breaking change is a major version of the extractor. A script names the major
  version it was written for, `load("@projections/openapi@1", ...)`, and a CLI
  whose built-in OpenAPI extractor is another major version fails the script
  before it runs, naming both, rather than running it against methods that
  changed. Without a version, `@projections/openapi` means the bundled one.
- **Per extractor, not core-wide.** This isn't the facts layer #1309 rejected.
  That was one document that core carried and versioned for every ecosystem.
  Here core owns only the evaluator, `stage`, the pipeline methods, `warn` and
  evidence, loaded from `@projections/sdk/extractor`, the script's counterpart
  of `@githubnext/projections-sdk/extractor`; each extractor owns its handle and
  versions it with itself, and core never reads it. Two extractors' handles have
  nothing in common but the domain schemas their items already follow.

## Errors and evidence

### A script failure

A script that doesn't parse, fails a check, raises at run time or exceeds a
limit fails its extraction, with the extractor protocol's failure report. Its
diagnostic uses the fields the Rust SDK's `Diagnostic` already has (`message`,
`path`, `line`, `column`, `code`): the path is the script's, the line and column
are where it failed, and the message names the stage it was in. Codes tell the
kinds apart: `script/syntax`, `script/runtime`, `script/limit` and
`script/pipeline` (an unknown or duplicate stage name). These are
starlark-rust's own messages, measured, before any wrapping:

```text
error: Parse error: unexpected new line, expected symbol ':'
 --> house_rules.star:2:32
  |
2 |     if op["method"] == "DELETE"
  |                                ^
```

```text
error: Key `"verb"` was not found
  --> house_rules.star:21:16
   |
21 |             if op["data"]["verb"] == "DELETE" and not is_secured(op):
   |                ^^^^^^^^^^^^^^^^^^
```

```text
error: fail: no stage is named `openapi/operation`; the stages are openapi/extensions, openapi/operations, openapi/shared, openapi/schemas, openapi/security
```

In the spike, that last error points at the emulated host's `fail`, with the
script's line only in its traceback. Natively implemented, `after` reports it at
the script's call (inferred: native functions' errors are attributed to the
call).

A runaway loop fails with
`Execution duration limit of 1000000 ticks has been exceeded` (measured). Ticks
count the same on every machine, so a script near its budget can't pass locally
and fail in CI. The budget should be generous: the OpenAPI convention over 5,000
operations took 76,225 ticks (measured), so a default around ten million leaves
two orders of magnitude.

### Warnings

`context.warn(message, at = id)` is the extractor's `warn`: one of the
extraction's warnings, capped at the SDK's `MAX_WARNINGS`, with the location of
the item it's about (the document's file and line), since that's what a reader
fixes. Its code names the stage that warned.

### Evidence on items a script adds

Every item a script adds carries evidence, so a reviewer can see where it came
from:

- `evidence_from = [ids]` copies the evidence of the items it was derived from:
  a `team:payments` group gets the lines of the operations it groups.
- Core appends one entry for the script line that added it:
  `{"kind": "script", "source": ".github/projections/api/extract.star", "location": {"line": 24, "column": 13}}`.
  The extraction schema's evidence `kind` is free text ("such as `file`"), so
  this needs no schema change.
- Its confidence is `derived` unless the script says otherwise.
- An item a script adds can't take an existing ID, so a script's items use a
  prefix of their own (`team:`), as a Rust extractor's stages already do beside
  the library's.

### Caching and provenance

- **The script is part of the definition.** Its bytes are a declared source, so
  the definition digest covers them, and a changed script is never served from
  the [extraction cache](../../runner/caches.md#extraction-cache). Because
  `load` resolves only bundled modules, the script's digest covers all of its
  code: there's nothing else it can read.
- **The evaluator and the built-in extractor** are covered by the Projections
  build the cache key already names, and the extractor's identity version.
- **Provenance** records the script's path and digest beside the bundled
  extractor's name and version, so a reader can see which script made an
  extraction.
- **Determinism stays `pure`.** A script adds no inputs, so an extraction from a
  built-in extractor that reads only files keeps its access mode and stays
  cacheable.

## Running a script

- **Where.** A built-in extractor with a script runs in a worker process, the
  CLI running itself, under an extractor's memory ceiling and timeout.
  starlark-rust's own limits are best effort, so the process is the hard bound
  on resources; the extractor's reader, its stages and the script run together
  in that worker, so nothing crosses a process boundary between stages.
- **Trust.** A script is the repository's code, so it runs only with `--trust`,
  like any custom or local extractor, in any language. Projections runs code as
  a test runner does, and keeps its conservative trust model rather than adding
  machinery to avoid it. Hermeticity (no I/O, an execution budget, memory and
  time limits) is there for determinism and robustness: the same script gives
  the same extraction everywhere, and a runaway one fails its extraction, not
  the CLI. It isn't a trust exemption, and starlark-rust's maintainers
  [say plainly](https://github.com/meta/starlark-rust/blob/1a230c6a80d68965592546414d70028bfbd786e8/starlark/src/eval/runtime/evaluator.rs#L982-L988)
  it shouldn't be considered secure against malicious code. A mode that runs a
  script without `--trust`, in an OS-sandboxed worker with no filesystem or
  network access, is a possible later refinement, as #1309 says of trust by
  declared access; nothing here depends on it.
- **Checking.** `projections check` parses and type-checks a definition's script
  and resolves its stage names without extracting, so an agent setting a
  repository up gets the error before a run.

## A custom language

The owner's point is fair: if a script needs only assignments, loops, functions
and JSON-shaped values, with no I/O, an evaluator is not a large program. What
costs is everything around it. Projections has a measure of that in its own
tree: the [rules interpreter](../../../packages/comparators/rules/README.md),
which adds a checker, macros, a standard library, a cost meter and coverage on
top of an existing CEL parser, is about 13,400 lines of Rust in `src/`, with
another 1,700 for its YAML subset and 2,800 for its editor language service
(measured with `wc -l`).

A custom language would need, beyond the evaluator (estimates inferred from that
precedent):

- **A grammar and parser with spans**, and error recovery good enough for an
  editor.
- **A standard library**: strings, lists, maps, sorting, formatting. Every
  missing function is a support question.
- **Diagnostics** with excerpts and suggestions, which starlark-rust and
  jrsonnet already have.
- **A formatter, an LSP and a highlighting grammar.** GitHub won't highlight it
  until Linguist accepts it, which needs at least
  [2,000 files indexed in a year](https://github.com/github-linguist/linguist/blob/main/CONTRIBUTING.md),
  so pull requests would show it as plain text at first.
- **Documentation**: a language reference, a tutorial and an error catalog.
- **Agent familiarity, which can't be built.** No model has seen it, so every
  agent writes it from our reference, every time, and its mistakes are ours to
  diagnose.
- **Fuzzing and limits**, which starlark-rust gets from
  [OSS-Fuzz](https://github.com/google/oss-fuzz/tree/master/projects/starlark-rust).

Together, likely 10,000 to 20,000 lines and some months before it's as usable as
Starlark is on day one, then maintenance for as long as it ships (inferred).

**When it would be justified:** if no embeddable language could keep the
guarantees this proposal needs, for example if we needed every script proven to
terminate and typed against its handle before it runs, and Starlark's dialect
options and type checker couldn't get close; or if starlark-rust stopped being
maintained and nothing replaced it. A restricted dialect of Starlark (no
recursion, types required) gets most of a custom language's control at none of
its cost, so that's what to try first.

## Recommendation

**Starlark, embedded with starlark-rust, as an optional utility that built-in
extractors for language-neutral formats offer.**

- It meets every requirement: hermetic and deterministic by design, functions
  and closures for stage factories, a deterministic tick budget, line and column
  errors with excerpts, and the fastest evaluation of the spikes.
- It's the most familiar option: Python syntax that developers and agents
  already write, and already used for builds (Bazel, Buck2) and Kubernetes
  tooling (Tilt, Isopod).
- Its tooling exists: GitHub highlighting, a formatter, an LSP library and a
  linter.
- It keeps one pipeline model: the script's
  `defaults(options).after(NAME, stage)` is the TypeScript and Rust SDKs'
  pipeline, with the same stage names.

Its costs, plainly:

- **Size:** about 3.9 MB of binary and 1 MB of release archive, the most of the
  candidates (measured).
- **Dependencies:** 182 crates in the spike, REPL, LSP and DAP included, each a
  license notice and a dependency to review (measured), unless upstream adds the
  feature flags its README says it might.
- **Churn:** no API stability between releases, so each upgrade is work on our
  side (verified, its README).
- **Best-effort limits:** the worker process is the real bound on resources.
- **A Python look-alike:** scripts that look like Python but aren't will trip
  people and agents (no `while`, no `try`), with located errors to recover from.

**Fallback: Rhai**, if 3.9 MB is too much. It's under half the size and is built
for embedding, but its errors are weaker, a missing key isn't one, it's two
orders of magnitude slower here, and few people or agents know it.

**Not recommended:** Luau (C++ build, `panic = "unwind"` across the CLI,
unordered tables); Jsonnet and the other configuration languages (a second
contract of edits; jrsonnet's stable release is from 2021); jq (no limits, no
function values); Wasm components (a toolchain again); extending CEL (a
different language under CEL's name, which rules and comparators keep as it is);
a custom language (above).

## Decisions for the owner

One at a time, in order; each later one assumes the earlier ones. All are taken:
1 to 5 by [0100](../../../.decisions/0100-how-a-built-in-is-customized.md), and
6 to 8 by
[0053](../../../.decisions/0053-a-definition-names-its-script-and-built-in.md).

1. **Provide an embedded scripting utility at all**, for extractors written in
   Rust to offer, or leave customizing a built-in extractor to a local extractor
   in Rust. **Taken** (2026-12-19): provide it. The bundled Rust built-ins offer
   Starlark, `openapi-spec` first, marked experimental, and only after the
   stage-factory fix lands for the `openapi` and `kubernetes` crates
   ([0100](../../../.decisions/0100-how-a-built-in-is-customized.md)). CEL keeps
   a single predicate or value; anything that needs a stage is code
   ([0039](../../../.decisions/0039-cel-and-starlark-boundary.md)).

2. **Which language.** **Taken**: Starlark with starlark-rust, experimental;
   whether it stays is decided after real use.
3. **Which built-in extractors offer it.** **Taken**: those for formats with no
   language of their own, `openapi-spec` first, then others one at a time. An
   expression a built-in needs while reading is a function a script passes to a
   stage factory, not an expression in its options.
4. **Extractors in code ecosystems.** **Taken**: the built-in ones don't offer
   scripts; a team customizes them in its own language, on the native SDK.
5. **Trust.** **Taken**: a script runs only with `--trust`, in a worker process
   under the extractor's limits; running scripts in an OS-sandboxed worker is
   the condition for lifting it.

6. **Versioning.** **Taken**: the script surface is under the extractor's
   semantic version, and a script may name the major version it was written for
   in its `load` (`@projections/openapi@0`), which fails before running on a
   mismatch
   ([0053](../../../.decisions/0053-a-definition-names-its-script-and-built-in.md)).
7. **Checking at load.** **Taken**: starlark-rust's static type checking is on,
   so a script calling a changed or removed method fails when it loads; a
   record's missing key still fails only when the script runs, with its
   location.
8. **Editor support at launch.** **Taken**: docs only, with GitHub's `.star`
   highlighting; type stubs and an LSP wait for wider use.

## Appendix: how the spikes measured

Throwaway programs, not committed. Each is one Rust binary in a Cargo workspace
whose release profile matches the CLI's, depending on `serde_json` and one
evaluator: `starlark` 0.14.3; `rhai` 1.27.0 with `serde`, `sync` and `no_time`
(modules on); `mlua` 0.12.3 with `luau`, `serde` and `vendored`; `jaq-core`
3.1.2, `jaq-std` 3.0.4 and `jaq-json` 2.0.3; and `jrsonnet-evaluator`,
`jrsonnet-stdlib` and `jrsonnet-interner` 0.5.0-pre97. The baseline is the same
program with no evaluator.

- **The document.** A generated OpenAPI 3.1 document: 5,000 operations on 1,668
  paths, a `team:` tag on each, every 17th operation `x-internal`, every 23rd
  base path under `/admin`, a third of `DELETE`s with `security: []`, and a
  global OAuth requirement.
- **The records.** What the `openapi/operations` stage would hand a script: per
  operation, its ID, method, path, tags, effective security schemes and `x-`
  fields.
- **Timing.** Medians of five runs of each phase, in one process, after the
  document is parsed. Each spike checks its result against the convention in
  Rust and fails on any difference.
- **Size.** `stat -f %z` of each stripped binary, and `xz -9` of it.
- **Build time.** `cargo build --release` of each binary into its own empty
  target directory with the compile cache off, one after another, on a machine
  running other builds.
- **Errors and limits.** Small programs ran each evaluator on a syntax error, a
  missing key, a type error, an infinite loop, unbounded recursion, a print and
  an import, with the limits set as an embedding would.
- **The pipeline.** For Starlark, a host emulated in Starlark (`stage`,
  `defaults`, `before`, `after`, `replace`, `without` and the handle's methods)
  loaded through a loader that resolves only `@projections/...` modules, running
  the two customizations above unchanged over the 5,000-operation document and a
  five-manifest cluster.
