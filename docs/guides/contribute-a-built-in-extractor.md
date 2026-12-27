# Contribute a built-in extractor

A built-in extractor ships inside the `projections` executable and describes
what a framework, format or tool means for everyone who uses it: the tables an
ORM's schema declares, the routes a web framework registers, the packages a
lockfile resolves. It writes an **extraction**: the entities it found and the
relationships between them, for one revision. A **renderer** displays that
extraction, and a **comparator** matches its entities across two revisions to
show what changed. This page is for anyone who wants to add a built-in. It
explains what makes a good one, and lists what a pull request needs before it
can merge. Before you write much code, open an issue as
[Proposing one](#proposing-one) describes. That issue needs the source of truth,
so settle that first.

If you only need Projections to understand your own codebase, you don't need a
built-in: [write your first extractor](first-extractor.md) instead. That
extractor uses the same protocol, one JSON request in and one extraction out,
and you can start today.

## Is it a built-in?

A built-in fits when the thing it reads is defined by a public framework, format
or tool, and many unrelated repositories would want that same reading of it. A
team's own conventions don't belong in a built-in, even when the team uses a
popular framework: a helper that wraps the router, an annotation that names an
owner, a naming rule for tables. Those go on top of a built-in, in one of the
[customization tiers](#where-conventions-go) below, so a built-in stays useful
to everyone and a team never has to fork it.

## Projections runs last

Projections is meant to run at the end of a CI job, after everything else: the
dependencies are installed, the project is built and its tests have run. The job
that built and tested a commit runs Projections on that same commit, in the
job's working tree rather than a separate checkout, and those projections may
use that job's build, lint and test output and its environment
([AGENTS.md](../../AGENTS.md#invariants)). That is the intended way to use it,
not a constraint to work around. So a built-in can rely on the project's
installed tools and dependencies, its built code and its test output, and should
use them whenever they give the more definitive answer.

When something the extractor needs isn't there, such as a package that should
have been installed, Projections ran too early in the pipeline. The extractor's
error should say so: name what's missing and say to run the projection after the
step that provides it.

## Step one: find the source of truth

Correctness comes first. An extraction that is subtly wrong is worse than none,
because a reviewer trusts what a projection shows them. So before you design
anything, find what the ecosystem itself treats as authoritative, and read that.
In order of preference:

1. **What the ecosystem already produced.** Lockfiles, schema dumps, committed
   snapshots and published schema files (`Gemfile.lock`, Rails' `schema.rb`, a
   GraphQL SDL file) were written by the ecosystem's own tools, and so were the
   build and test output the CI job left behind (a SCIP index, OpenRewrite's
   data tables, a Terraform plan). Reading them is exact.
2. **The ecosystem's own computation.** When nothing like that exists, run what
   the ecosystem runs: its compiler, its CLI, or its library's API, using the
   project's own installed toolchain and dependencies. That may mean a helper in
   another language, such as the Go programs behind `go-public-api`, the .NET
   helper behind `efcore-schema` or the Python helper behind `django-schema`.
   Running real project code is expected, not a cost to avoid: it runs only
   after the user passes `--trust` (the [trust gate](#trust)), which exists for
   exactly this.
3. **Your own reading of the source.** Parse files yourself, or replay what a
   tool would do, only when neither of the above is available or reliable.
   Record the reason in the extractor's README as a deliberate exception, and
   list what it can't see under **Limitations** on its docs page
   (`docs/builtins/extractors/<id>.md`).
   [The extractors README](../../packages/extractors/README.md#runtime-requirements)
   records the exceptions so far: `prisma-schema` parses schemas itself because
   Prisma has no stable public API for them, and `rails-schema` reads
   `db/schema.rb` rather than booting the application, so every revision can be
   extracted without its gems.

Some points to keep in mind:

- **Reimplementing a tool is where subtle errors come from.** Replaying an ORM's
  migration files, resolving version ranges or evaluating a framework's routing
  macros in your own code means matching every edge case the real tool handles.
  If the tool can compute the answer for you, prefer that.
- **Ask the tool's maintainers.** If a tool computes what you need but doesn't
  expose it, ask them. They are often glad to add a function that returns the
  model, and the built-in can call it instead of rebuilding it.
- **Offer more than one source when users need them.** `django-schema` loads the
  application by default, which needs `--trust`, and reads a pre-exported
  `snapshot` without it. Say in each input's description whether that way of
  reading needs `--trust`.
- **Never fall back to a guess.** When the authoritative source fails (a missing
  toolchain, a compile error, an unknown file version), fail with a clear error.
  Don't quietly return an approximation or an empty extraction. A revision that
  simply doesn't have what the projection describes is not this case: report it
  as absent, as
  [Failures, warnings and diagnostics](#failures-warnings-and-diagnostics)
  describes.

## Deterministic by default, explicit when not

The same revision gives the same extraction, in the same order. That's what lets
a comparison show real changes rather than noise. The baseline: sort every
collection by a stable key, and never read the clock, random numbers, the
network (outside a [declared live mode](#no-network-by-default)) or environment
values other than those that select the toolchain, the installed dependencies,
or which code in the revision to read. `projections check` reruns an extraction
and warns, naming what varied. CI fails a built-in whose rerun differs, via
`--strict-determinism`.

Where something legitimately isn't determined by the files alone, say so
explicitly rather than hiding it or dropping it. Each mechanism has its
contract:

- **The determinism class.** The descriptor declares how the whole extraction
  may be reused: `pure` (only the files; cached by Git tree), `environmental`
  (also the toolchain and installed dependencies) or `observed` (a live
  observation, never reused silently). A projection definition names the same
  three classes in `execution.determinism`
  ([determinism and authority](../models/domain-model/extension-points.md#determinism-and-authority)).
- **Volatile data.** Individual fields that vary between runs of an otherwise
  comparable extraction, such as a test's duration or a benchmark's mean, are
  declared `volatile`, with a tolerance, so a comparison treats variation within
  that tolerance as unchanged
  ([volatile data](../contracts/extractions.md#volatile-data)).
- **Generated values.** Text produced from identifiable inputs, such as a
  language-model summary, is marked generated. Its basis records those inputs,
  and a comparison judges the text by that basis rather than by its wording
  ([generated values](../contracts/extractions.md#generated-values), and
  [the design](../design/generated-values.md)).

## Where conventions go

Teams customize a built-in with the first of these that can say what they mean.
[Built-ins from public parts](../design/built-ins-from-public-parts.md) is the
rule, and the
[extractor SDKs proposal](../design/proposals/extractor-sdks.md#conventions-options-then-code)
plans the tiers in full:

<!-- prettier-ignore -->
| Level | What a team writes | Needs `--trust` | Today |
|---|---|---|---|
| 1. Configuration | The built-in's `inputs` in a projection definition (the configuration that runs the extractor), such as `openapi-spec`'s `extensions`, or [conventions](../contracts/conventions.md) as data, never expressions ([0068](../../.decisions/0068-extractors-take-data-conventions-not-hooks.md)) | No | Available. Each built-in declares its own inputs |
| 2. Code | A custom extractor that composes the built-in's public library with a named stage of its own (see [stages](#the-library-and-its-stages)) | Yes | Available for every built-in with public parts |

For a contributor, that means:

- **Code must work from your first pull request.** The built-in is a thin
  composition of a public, typed library, and a team adds a convention with a
  small stage on top: no forking, patching, swapping a helper or setting an
  environment variable. `npm run check:built-ins` enforces it (see
  [the anatomy](#the-library-and-its-stages) below).
- **An input is only sugar over a stage.** Add inputs for the common cases, but
  each one builds a stage a team could also write. Static configuration can't
  express every real convention, so it is never the only way in.
- **A team that needs facts you already gathered shouldn't have to parse
  again.** Expose them from the library, so a convention reads them instead.

The library is the only way in: a custom extractor never receives a built-in's
finished extraction ([extractor composition](../design/extractor-composition.md)
says why), so a team that wants to add facts to your items composes your stages
too.

## Language and layout

Every built-in's entry is a Rust crate under `packages/extractors/`. Look at
`sql-schema`, `graphql-schema`, `prisma-schema` and `rails-schema` as models:

<!-- prettier-ignore -->
| Path | Holds |
|---|---|
| `packages/extractors/<id>/` | The built-in itself, crate `projections-extractor-<id>`: `src/lib.rs` (its descriptor, trust rule, relevance and `collect`), `README.md` and `tests/`, with its end-to-end cases in `tests/cases/` and shared fixtures in `tests/fixtures/` |
| Its public library | The reader (the code that reads the source), the typed model it returns, the named stages and the default pipeline, with an extension conformance test: a Rust crate under `packages/extractors/<library>/` (with `tests/extend.rs`), a Go package in the [Go SDK module](../../packages/extractors/sdk-go/README.md), or an export of `@githubnext/projections-sdk` |
| `packages/extractors/<id>/helper/`, or a shared `*-support` crate | A program in the ecosystem's language, when the source of truth is the ecosystem's runtime |
| `.built-ins/extractors/<id>.yaml` | Its declaration: library, entry, composition and conformance test |

The rules for each part:

- **The entry imports only its library and the public SDKs.** The entry file is
  at most 300 lines of code, not counting tests. Extractors depend on the
  [extractor SDK](../../packages/extractors/sdk/README.md), never on the CLI,
  the runner or the Engine (`npm run check:boundaries`).
- **Logic that needs the ecosystem's runtime lives in the ecosystem's
  language.** Go built-ins run programs in the
  [Go SDK module](../../packages/extractors/sdk-go/README.md), TypeScript ones
  the Node helper in
  [`typescript-support`](../../packages/extractors/typescript-support/README.md),
  .NET ones the helper in
  [`dotnet-support`](../../packages/extractors/dotnet-support/README.md). Reuse
  the existing support crate for your ecosystem, when it has one, rather than
  adding a second one. A built-in that reads files without the ecosystem's
  toolchain keeps its core in Rust.
- **Helpers ship inside the executable.** They use only the ecosystem's standard
  library and the project's own installed packages, and never download anything
  while extracting
  ([embedded helpers](../../packages/extractors/README.md#embedded-helpers)).
- **Files stay readable.** Hand-written files keep to
  [the file standards](../maintainers/file-standards.md): at most 500 lines of
  code, a complexity of 60 (scc's count of branches and loops over the whole
  file) and 50,000 bytes each. Split a large reader into modules, as
  `sql-ddl/src/apply/` does. Put sizes and limits in named constants
  (`sql-ddl/src/constants.rs`), and write decisions as named rules rather than
  nested conditionals. Lint enforces both of those in TypeScript.
- **Code is OS-neutral.** `npm run check:portability` flags shells, POSIX-only
  paths and launchers.

### The library and its stages

[Built-ins from public parts](../design/built-ins-from-public-parts.md#checklist-for-a-new-or-changed-built-in)
has the full checklist. In short:

- The library's core utilities load, parse and resolve, and return typed facts.
  They never decide which of those facts the extraction includes.
- Each step that shapes the extraction is a named stage, so an extension can put
  its own before or after it, or replace it.
- The built-in is the library's default pipeline, for example
  `extract(cx, defaults)` in `sql-schema/src/lib.rs`.
- Each stage has a public factory that makes it, named for the stage, such as
  `pub fn schemas() -> Stage`. A stage with settings takes its typed part of the
  options, which it keeps from then on (`extensions(options.extensions)`), and
  `defaults(options: &Options)` is built from the factories alone
  ([decision 0019](../../.decisions/0019-extractors-are-stage-pipelines.md);
  `openapi` and `kubernetes` are the models).
- The definition's `inputs` are read once, by the library's options module
  (`options.rs`, `options.ts` or `options.go`, or a directory `options/`; in C#
  `Options.cs` or `<Name>Options.cs`), into a typed `Options`. No other library
  code reads them, and no stage reads them while it runs.
- A conformance test composes a sample convention on top of the default
  composition through the library alone (`sql-ddl/tests/extend.rs`).
- The library's README has an `## Extending` section with a complete, working
  example.

`npm run check:built-ins` checks the last two from source: a factory is a public
function (or, in C#, a `public static` property) that returns a stage and names
the stage's exported constant (`STAGE_SCHEMAS`, `PRISMA.TABLES`, `StageTables`)
in its body. Both count only if a custom extractor can import them: through the
crate root in Rust (`pub mod`s, or a `pub use` of the item, its module or a
glob), and through the library's public entry in TypeScript. A read of the
inputs is code such as `["inputs"]`, `.get("inputs")` or `.pointer("/inputs…")`
on the definition however it's reached (`cx.definition()`, a variable or
parameter holding it), the SDK's `input(…)`, `request.inputs` or `DecodeInputs`;
an index into another document by another key (`value["sig"]["inputs"]`) isn't
one. When another document's `inputs` is read some other way, say so on its line
or the line above, and the check leaves it out:

```rust
// projections: not the definition's inputs (rustdoc JSON)
let inputs = &parenthesized["inputs"];
```

Besides the options module, only the library's `run` (`Run` in Go and C#), which
runs a composition as an extractor, may read them. Libraries that don't follow
them yet are listed in `.built-ins/stages-pending.json`, which only shrinks: a
new violation fails, and so does a listed library that now follows the rule
until you remove it.

### The descriptor

`descriptor()` in `src/lib.rs` tells the CLI, `explore` and the docs about the
built-in ([`descriptor.rs`](../../packages/extractors/sdk/src/descriptor.rs)):

<!-- prettier-ignore -->
| Field | Set it to |
|---|---|
| `id` | A kebab-case name for what it reads: `<framework>-<thing>`, such as `prisma-schema` or `laravel-routes` |
| `schema`, `renderer` | The domain schema the extraction follows, and the built-in renderer that displays that extraction (see [schema](#schema-and-identity)) |
| `trust` | `Trust::None` when it only reads files; `Trust::WhenExecutingTools` when it can run a tool or project code |
| `access` | `Access::Files` when it reads files only through the SDK context (`files`, `entry`, `read_source`), so the runner can serve them from Git objects; `Access::Checkout` when a tool needs a directory |
| `determinism` | `Pure` when the files alone decide the output; `Environmental` when the toolchain or installed packages matter; `Observed` when each run is a live observation |
| `inputs` | Each input's name and a description that says its default |
| `detects` | Globs whose files mean it may apply, so `projections explore` can propose it |

Beside the descriptor, `requires_trust(inputs)` answers whether these inputs run
anything, `relevance(inputs)` names the files whose changes may change the
output, and `programs(inputs)` names the tools it runs, so `projections doctor`
and `explore` can say when one is missing.

## Schema and identity

### Reuse a domain schema

Have the extraction follow an existing domain schema whenever one fits, so the
built-in renderer and comparator for it work with no new code, and the
extractor's name doesn't need adding to the Engine. The
[schema guide](schemas.md#extraction-schema) lists them: `database/v0` for
databases and data models, `api/v0` for public interfaces and routes, `graph/v0`
for dependencies, `architecture/v0` for components and infrastructure, `dag/v0`
for pipelines, `metrics/v0` for measurements, `treemap/v0` for containment. For
a kind of system that `architecture/v0` already covers but whose conventions
need to be typed, a vocabulary over it (typed conventions layered on that
schema) may fit, such as `dependency-injection/v0`
([shared models](../README.md#shared-models)).

Follow what the schema's other extractors do. Every `database/v0` built-in puts
the declared type in a column's `data.type` and the native database type, when
known, in `data.databaseType`; read two other extractors for that schema before
choosing a field name. The [schema reference](../reference/schemas/README.md)
lists the typed fields. Everything else in `data` is free-form, but it is still
compared, so keep it deterministic.

### Propose a new schema

When no schema fits, propose one in an issue before writing the extractor. Say
what the extraction's entities and relationships are (the item kinds, and how
they connect), which `data` fields a renderer would read, and why an existing
schema or vocabulary can't hold them. A model page such as
[one model for infrastructure](../models/infrastructure-model.md) shows the
depth to aim for. A new schema touches several places: its typed rules in
[`domains.ts`](../../packages/schemas/src/domains.ts), the Engine's rule table
that must equal them, the generated JSON Schema, a model page and usually a
renderer. Schemas evolve only additively within a major version, so the first
version needs care.

### Stable IDs

The default comparator matches entities and relationships by ID, so IDs decide
whether a change reads as a modification or as a removal and an addition:

- **Name the thing itself**, such as `table:orders` or `package:@acme/auth`,
  never its position, version, line number or a value that changes with
  unrelated edits. Locations belong in `evidence`, which the comparator ignores.
- **Prefix each kind** (`table:`, `route:`, `func:`) and document the prefixes
  in the README, so items an extension adds never collide with the built-in's.
- **Declare renames only when the source declares them.** When the ecosystem
  records a rename, such as Terraform's `moved` blocks, put the old ID in the
  item's `previousIds` (see [extraction identity](../contracts/extractions.md)).
  Never infer a rename from similar names or contents. When the source doesn't
  record a rename, that change shows as a removal and an addition: say so under
  **Limitations**.

## Running safely and reproducibly

### Trust

Built-ins that only read files run without `--trust`, because their code ships
in the executable. A built-in that runs the project's toolchain runs repository
code, so it requires `--trust`, like any custom extractor
([security architecture](security.md#layer-2-repository-code-runs-only-with-explicit-trust)).
Declare it honestly: `Trust::WhenExecutingTools`, with `requires_trust` true for
every input combination that runs something. The runner starts those tools
without a shell, and a tool sees only the environment variables the projection
definition grants. Run each through the SDK's runner,
`cx.tool(program).args(args)`, with a `purpose` that says what the extractor was
doing (`.purpose("Building the project with Maven")`): a failure's summary leads
with it. It is shared beyond the run's log, so keep it a fixed phrase, never a
tool's output, a path or anything from the environment.

### Determinism

Every built-in follows
[deterministic by default, explicit when not](#deterministic-by-default-explicit-when-not).
Declare its class truthfully: `Pure` only when the files alone decide the
output, since a pure extraction is cached by Git tree and reused forever. Keep
absolute paths and temporary directories out of the output too.

### No network by default

A new built-in reads nothing from the network by default. It reads the
dependencies the project already installed, not a registry's latest, and its
helpers never download anything. Its tests run offline, which CI's offline job
enforces ([network use](../runner/network.md#checking-it-in-ci)). If the
ecosystem's tool would fetch something, run it in a mode that doesn't. When what
it would fetch isn't installed, fail with a message that names it and says to
run the projection after the project's install step.

URLs read from a repository are inert text: never fetch, open or resolve them,
and never render them as links or resource references. This is separate from
explicitly remote actions. A loopback canary exercises files-only built-ins, and
the network check rejects network and process dependencies and source APIs in
those extractors and their libraries. Exceptions need a documented reason in the
check.

Some answers only a live service has: `azure-what-if`'s `templateFile` mode asks
Azure what a deployment would change. A mode like that runs only with `--trust`
and a definition that says `"execution": {"network": true}`, so the repository
says so in review. Say in its input's description that it contacts the service,
and offer a mode beside it that reads a saved result instead
([its page](../builtins/extractors/azure-what-if.md)).

`--trust` isn't network permission, so a built-in that runs a tool says what the
tool reaches, given its inputs: a `network(inputs)` beside its
`requires_trust(inputs)`, returning a `Network` (from the extractor SDK) or
`None`, and an entry beside its `programs` in the catalog's `TOOLS`
([`catalog/src/lib.rs`](../../packages/extractors/catalog/src/lib.rs)), which a
catalog test requires of every built-in that runs a tool. Its `kind` says
whether it reaches a registry, a live service or the application's own services,
and its `offline` whether the tool has an offline mode. With one, `--offline`
runs the extractor with the ecosystems' offline variables (`OFFLINE_VARIABLES`),
and the extractor runs its tools offline when `cx.network_allowed()` is false.
Without one, `--offline` refuses it, saying what to read instead. `explore`,
`doctor` and hosts show the declaration ([network use](../runner/network.md)).

### Caches and limits

The runner gives every extractor Projections' Go build cache in `GOCACHE` and a
Cargo target directory in `CARGO_TARGET_DIR`, and unpacks embedded helpers into
a verified per-user cache ([caches](../runner/caches.md)). The per-projection
[extractor cache](../runner/caches.md#extractor-caches)
(`PROJECTIONS_EXTRACTOR_CACHE`) is for custom extractors; built-ins get none. A
definition's `execution.timeoutMs` covers the extractor and every tool it runs,
and an extraction's size is capped
([extraction size](../runner/execution.md#extraction-size)). A built-in that
compiles the project or runs a slow tool needs a larger default timeout. Set
that default on its entry in the catalog's `registry!`
([`catalog/src/lib.rs`](../../packages/extractors/catalog/src/lib.rs)). It
applies when a definition sets no `execution.timeoutMs`. Size it for a first run
on a cold cache.

### Failures, warnings and diagnostics

- **Fail clearly.** Report one failure whose summary says what went wrong in a
  line, and whose first diagnostic names the file, line and the tool's
  diagnostic `code` where known
  ([failures and warnings](../contracts/extractors.md#failures-and-warnings)).
  Say what to do about it: which input to set, or which step (an install, a
  build) the projection has to run after. Built-ins run with
  `run_with(Summaries::Messages, …)`, which designates their errors' messages
  for output: keep a tool's output, paths from the environment and secrets out
  of them, and prefer `fail` with a summary you wrote
  ([0034](../../.decisions/0034-failure-summaries-are-the-sdks-words.md)).
- **Warn about what you skipped.** Something you couldn't read, such as one
  statement, or a file outside what the extractor supports: warn with
  `Context::warn` (at most 20 warnings) rather than failing the extraction or
  omitting that statement or file silently.
- **Report an absent subject.** At a revision that doesn't have what the
  projection describes, emit an absent extraction through the SDK's subject
  checks rather than failing
  ([an absent subject](../contracts/extractors.md#an-absent-subject)). That is
  not a fallback for a failed read: a missing toolchain or a compile error still
  fails.

## Discovery

`projections explore` proposes built-ins for a repository. Give yours:

- `detects` globs in its descriptor;
- exactly one explore policy in
  [`policies.rs`](../../packages/cli/src/explore/policies.rs), which every
  catalogued built-in needs or the CLI doesn't compile:
  `Policy::template("<id>")` proposes it wherever its `detects` globs match,
  `Policy::undiscoverable` never proposes it, and a module of its own in
  `packages/cli/src/explore/` decides when matching a glob isn't enough (as
  `graphql.rs` keeps only files that define a schema);
- candidacy rules, when explore would otherwise restate what the extractor
  accepts or how it picks inputs: export them from its crate and list them in
  [`candidacy.rs`](../../packages/extractors/catalog/src/candidacy.rs), so
  explore calls the extractor's own rules;
- `template_inputs`, when a new definition should start with inputs filled in.

Register it in the [catalog](../../packages/extractors/catalog/README.md)'s
`registry!` list, which sets the order `projections extractor list` shows.

## Tests

### Fixtures

Fixtures are small synthetic projects written for the test, in each case's
directory under `tests/cases/` and, when cases share them, `tests/fixtures/`.
Never copy files from a real project, open source or not: fixtures carry the
repository's license, and must hold no third-party code, credentials or machine
state ([invariants](../../CONTRIBUTING.md#invariants)). Name things generically
(a storefront, a billing service), and compare two revisions of a project.

### What the tests cover

- **End-to-end cases**, pinned byte for byte, for every fixture, input and error
  ([format](../../packages/extractors/README.md#end-to-end-cases)). Write and
  review a case's outcome with
  `PROJECTIONS_UPDATE_GOLDEN=1 npm run tools -- test extractor-cases --filter <id>/<case>`.
- **Focused tests** for each rule the reading code applies, in the extractor's
  or the library's tests.
- **The conformance test** in the library, composing a sample convention.
- **The renderer scenario.** Add a before-and-after scenario for the renderer
  that displays the extraction, in that renderer's `scenarios.json`
  ([scenarios](../contracts/scenarios.md)), whose fixtures are your extractor's
  own output, pinned by a test (as
  `the_database_renderer_scenario_is_this_extractor_s_output` in
  `sql-schema/tests/schema.rs` does).
- **The shared suites.** Add the built-in to the suites that run every built-in:
  `packages/cli/tests/first_party.rs` (it runs identically as a custom command),
  `packages/extractors/catalog/tests/presence.rs` (it reports whether the
  subject is present), the missing-input case in
  `packages/cli/tests/extractors.rs`, and the extractor list in
  `packages/cli/test/cli.test.mjs`.
- **Native tests** in Rust only for what a case can't express
  ([0065](../../.decisions/0065-end-to-end-tests-are-data-cases.md)), such as
  `sql-schema`'s real-database suite: a missing tool skips locally, fails in CI.

No line or branch coverage threshold applies to extractor crates today. The
built-in rules comparators (comparators written as rule files) do have one: if
your change adds rules to one, such as `api-compatibility`, keep that
comparator's 100% coverage.

### Running them

```sh
npm run tools -- check --fast
npm run tools -- test packages/extractors/<id>   # its crate's tests and its cases
npm run tools -- test projections-extractor-<library>
npm run check:built-ins
```

Then `npm run tools -- check --affected` and `npm run tools -- test --affected`
before you ask for review.

## Documentation

- **A page per built-in** at `docs/builtins/extractors/<id>.md`, for people
  using it, in the section order
  [writing a page](../builtins/README.md#writing-a-page) gives.
  `npm run docs:generate` fills its generated blocks and the reference pages;
  `npm run docs:check` fails when a built-in has no page.
- **READMEs.** The crate's README says what it reads, what the extraction
  contains, the ID prefixes, how to extend it and how to run its tests. The
  library's README has the `## Extending` section.
- **Verification notes.** A line for it in
  [runner coverage](../maintainers/runner-coverage.md#preserved-adapter-capabilities)
  saying what its fixtures cover.
- **Related pages.** Link it from its renderer's page, such as
  `docs/builtins/renderers/database.md`.
- **A changelog fragment** in the `built-ins` section
  ([changelog fragments](../../changelog.d/README.md)).

## Proposing one

1. **Open an issue** with the
   [feature request form](https://github.com/githubnext/projections/issues/new?template=feature_request.yml)
   before you write much code. Say what users would see, where the
   [source of truth](#step-one-find-the-source-of-truth) is and why, which
   schema it writes (or the schema you propose), its inputs and ID scheme, and
   whether it needs `--trust`.
2. **Open a draft pull request early**, even with a single fixture, so direction
   can be settled before the details.
3. **Describe it in the pull request.** Follow the
   [pull request template](../../.github/pull_request_template.md), and include
   an invented example of a team adding a house convention on top, such as
   reading an `@owner` comment into each table's data.
4. **Answer review.** Maintainers request an automated GitHub Copilot code
   review as well as their own; answer its comments as you would a person's.

## Acceptance checklist

A pull request that adds a built-in extractor merges when it has:

- [ ] A source of truth that is the ecosystem's own (what it already produced,
      or its tool run with the project's installed toolchain), or a README
      section explaining why it reads the source itself, and a **Limitations**
      section on its docs page listing what that misses.
- [ ] Errors for anything missing from the CI job (an install, a build) that say
      the projection ran too early, and what it needs to run after.
- [ ] A Rust entry crate and a public, typed library (a Rust crate, a Go SDK
      package or an SDK export), with a helper in the ecosystem's language only
      where its runtime is the source of truth.
- [ ] A design made of public parts: named stages, a default pipeline, a
      conformance test, an `## Extending` README section and its `.built-ins/`
      declaration (`npm run check:built-ins` passes).
- [ ] Inputs that are sugar over stages, each with a description and default.
- [ ] An existing domain schema, or a new one agreed in an issue first.
- [ ] Stable, prefixed IDs; `previousIds` only for declared renames.
- [ ] A truthful descriptor: trust, access, determinism, detection, relevance
      and the programs it runs.
- [ ] Deterministic output, with anything that varies declared (its determinism
      class, `volatile` data, generated values); no network access by default
      and no silent fallbacks: clear failures, warnings for what it skipped and
      an absent extraction for a missing subject.
- [ ] Synthetic fixtures at two revisions, an end-to-end case for every fixture,
      input and error, and its place in the shared suites and its renderer's
      scenarios.
- [ ] A page under `docs/builtins/extractors/`, regenerated reference docs,
      READMEs, a runner coverage note and a changelog fragment.
- [ ] Passing checks: `tools check --fast`, the crates' tests, `docs:check` and
      CI.

## Related

- [Write your first extractor](first-extractor.md), and the
  [Rust](../reference/extractor-sdk.md) and
  [Go](../reference/go-extractor-sdk.md) extractor SDK references
- [Built-ins from public parts](../design/built-ins-from-public-parts.md) and
  the [extractor stage contract](../design/extractor-stages.md)
- [The extractor request contract](../contracts/extractors.md)
- [The built-ins](../builtins/README.md)
- [Contributing](../../CONTRIBUTING.md)
