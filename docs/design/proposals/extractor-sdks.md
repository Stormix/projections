# Proposal: an extractor SDK for every ecosystem

Status: **proposed; the model is decided and its details are open** (see
[decided](#decided) and [open questions](#open-questions)). Nothing here is
implemented. This revision makes every integration an extractor: core has one
seam, a versioned extractor protocol, and each integration is a pipeline of
named, typed stages with a version of its own, written in its ecosystem's
language and pinned by its package manager, or bundled with the CLI in Rust for
a language-neutral format. It replaces the previous revision's facts seam. The
rest designs what that model needs, in order: the one contract the SDKs share,
what is generated from it and what is written by hand, one conformance suite,
packaging per ecosystem, the changes to the rule that built-ins are built from
public parts, and its gate, conventions as options, then code, with every
built-in classified by what it needs, what this means for built-ins that read
configuration, and the order of work. A language-neutral post-processing
alternative is described and deferred.

## Decision summary

**What it optimizes for** ([principles](#what-it-optimizes-for)). Correctness
first, then ergonomic customization: a team extends an integration in a language
it already uses. Working with no setup ranks far below both and isn't a goal of
its own. And Projections runs code, as a test runner does: the design doesn't
try to avoid running code, so extractors run under today's conservative
`--trust` model ([trust](#trust)).

**Integrations are extractors**
([integrations as extractors](#integrations-as-extractors)). Core, the Rust CLI,
has one seam: a versioned extractor protocol, in which an extractor takes the
repository and its options and returns an extraction. Core versions the protocol
and the extraction format, and those rarely break. Each extractor has a semantic
version of its own, so a breaking change in one ecosystem never bumps core's
major version. An extractor for a code ecosystem is written in that ecosystem's
language and installed and pinned by its package manager, as a development
dependency. Extractors for language-neutral formats (Kubernetes, OpenAPI, GitHub
Actions and the like) are written in Rust and bundled with the CLI, each with
its own version, since those formats have no ecosystem language to write them
in. Comparisons extract each side with the extractor version pinned at that
commit.

**An extractor is a pipeline of named stages**
([stages](#an-extractor-is-a-pipeline-of-named-stages)). It exports small,
typed, public stages, each with a stable name (for Prisma, something like
`readSchema`, `resolveRelations`, `applyNaming` and `toItems`), and its default
extractor is a short pipeline of them in order, sharing a typed context. A
team's local extractor composes that pipeline with stages of its own (`before`,
`after`, `replace` and `without`), so it can insert, replace or drop a stage
anywhere. There are no fixed hook points and no single facts slot. The stages
run in the team's process, in its language, which is why an extractor is written
in its ecosystem's language.

**Extractors don't depend on each other**
([self-contained](#extractors-are-self-contained)). Within one extractor, a team
may compose stages, utilities and primitives from any published extractors
however it likes; we don't prevent it and don't particularly encourage it.
Extractions combine only that way, within one extractor. No extractor runs
downstream of another, receives another's extraction or reads another's output
([0045](../../../.decisions/0045-extractions-combine-within-one-extractor.md)).

**No facts layer in core.** Core sees only extractions. How an extractor reads
its source, and any helper it runs, are its own: the .NET extractors still run a
helper that loads the application and passes JSON to their C# code, but that
JSON is private to them. A team that needs facts of its own adds a stage in a
local extractor.

**Most conventions need no code.** Conventions come at
[two levels](#conventions-options-then-code): options, whose schema each
extractor declares and core validates, and, as the deep fallback, a local
extractor in the repository that composes a published extractor's stages with
its own. Options are data, with no expression language: what data can't say is
code in the team's own language. Options need no SDK in the team's language and
add no `--trust` requirement of their own: the extractor they configure runs
under its own rules, so a published extractor still needs `--trust`
([trust](#trust)). Of 46 built-ins, 37 need only options, two need none, and
seven need code regularly: the four dependency injection built-ins,
`go-request-flows`, `rails-routes` and `phoenix-routes`
([every built-in by what it needs](#every-built-in-by-what-it-needs)).

**Migration, with no big bang** ([order of work](#order-of-work)). First, every
built-in runs through the extractor protocol in process, each with its own
version. Then they move out, one at a time, to extractors in their ecosystems:
the .NET ones first, on the .NET SDK (`net10.0`), from which they require a .NET
10 runtime; Java (`spring-di`) next, with the Ruby, Elixir, PHP and Swift SDKs
beside it. Every built-in that reads an ecosystem's source or runs its toolchain
moves ([0018](../../../.decisions/0018-integrations-as-extractors.md)). GORM
moves to the Go SDK, which exists, and Drizzle and NestJS routes to TypeScript.
Prisma stays bundled: a Prisma 8 project commits its schema as `contract.json`,
a language-neutral format the Rust built-in reads
([0062](../../../.decisions/0062-prisma-8-contract-in-prisma-schema.md)). A new
built-in for a code ecosystem starts on that ecosystem's SDK, with an issue
first while the SDK isn't released. We're before 1.0, so a move may change an
extractor's API.

**Generated from one source** (the published JSON Schemas, plus a new `sdk.ts`
contract for what isn't a schema), by our own generator in `tools/sdkgen/`:
protocol types, domain data types, constants and limits, the diagnostics
envelope's codes, token weights, shared messages and the concept table. The Rust
SDK gains a typed `schema` module, adopted incrementally by new or touched
built-ins. Each runtime and every extractor stays hand-written. quicktype,
measured on our schemas, drops the `if`/`then` refinements and fails for Python
and Java ([why our own](#our-generator-or-an-off-the-shelf-one)).

**One conformance suite**: shared fixtures and expected outputs in
`packages/schemas/fixtures/sdk/`, one runner, a small driver per SDK, gaps
declared in one file, seeded from `sdk-go`'s `conformance_test.go` and
`drift_test.go` ([the suite](#one-conformance-suite)).

**Packaging**: every SDK package at the CLI's version, in lockstep, and every
extractor at its own version. Every package is named under a GitHub-owned
namespace, never a general one such as `@projections/*`:
`@githubnext/projections-<ecosystem>` (npm), `GitHubNext.Projections.*` (NuGet),
`com.githubnext.projections:<artifact>` (Maven), `githubnext-projections` (PyPI,
RubyGems) and `githubnext_projections` (Hex), with each extractor's name
extending its registry's ([extractor names](#extractor-names)). Registry
ownership and approval are deferred, so every package ships through release
assets and Git tags until then, npm included. Swift and PHP ship from mirror
repositories (`githubnext/projections-swift`, `-php`), synced by the Release
workflow, built only when each SDK starts. Our builds never consume our own
packages from a registry ([packaging](#packaging-and-distribution)).

**Rust libraries that move.** A Rust library for an integration that moves out
to its ecosystem stays only until its extractor ships, and is removed in that
same release with a migration note: `dotnet-services` (`dotnet-di`) in the .NET
release, `spring-beans` (`spring-di`) in the Java one, and so on. No long-term
support and no parallel maintenance: most first shipped in 0.7.0, so nobody
depends on them yet, we're at 0.x, and keeping both would double the work. Until
then they are marked provisional. `efcore-schema`'s Rust library
([#1185](https://github.com/githubnext/projections/pull/1185)) and the library
for `dotnet-public-api` are held until phase 1, with no provisional merge.
Bundled extractors keep their Rust libraries, which are their home
([built-ins that move out](#built-ins-that-move-out)).

**Option B**, a transform over a built-in's finished extraction in any language,
is **withdrawn**: it ran downstream of the built-in, and no extractor runs
downstream of another ([option B](#option-b-post-processing-in-any-language)).

**Decided**: the model, recorded in [decided](#decided). Its details are
[open questions](#open-questions): reading CI artifacts by default in local
hosts (decided provisionally), the protocol's transport and renderers.

## Integrations as extractors

Decided by the owner on 2026-12-17. It replaces the previous revision's facts
seam, in which a built-in's reader wrote a facts document that core carried to a
library in another language. That made facts a second contract core had to
version for every ecosystem, split one integration across two languages, and
gave a team one place to add its own facts, after the reader, rather than
anywhere it needed them.

### What it optimizes for

In order:

1. **Correctness.** A projection says what the code means, the way its ecosystem
   means it, and each side of a comparison is extracted the way that commit
   would be.
2. **Ergonomic customization**: a team extends an integration in a language it
   already uses, with its own types and tools, rather than learning ours.
3. **Working with no setup** ranks far below both, and isn't a goal on its own.
   Teams are expected to write their own renderers to be really happy, and a web
   UI is much harder to write than a stage of processing logic, so Projections
   isn't a low-setup product. And with coding agents, people mostly aren't the
   ones doing the setup.

A decision that trades setup for correctness or ergonomics takes correctness or
ergonomics.

### Trust

Projections is like a test runner. Running Jest or xUnit runs a project's code
and its dependencies, which nobody reviewed line by line, and needs no flag to
say so. Projections runs code too, extractors and their dependencies included,
and the design doesn't try to avoid that; avoiding it isn't worth the trade.

It keeps today's conservative model, which suits a fast-moving project that may
still have security problems nobody has found: an extractor is code from the
repository's installed dependencies, so it runs under `--trust`, as a custom
extractor does. That's a documented, minor regression from built-ins, which run
without `--trust` when they only read files, and each moved built-in's migration
note says so. A built-in that runs the project's toolchain, such as `dotnet-di`,
needs `--trust` already.

**Extraction runs only on the repository owner's own compute**: their machine or
their CI. Nothing Projections operates (hosted views, the website, any service)
ever runs an extractor; hosted views only read artifacts the repository's own CI
published. That's the existing architecture, held by
[the invariants](../../../CONTRIBUTING.md#invariants), and extractors change
nothing about it.

The only case where extraction runs code from someone other than the
repository's owner is a pull request from a fork, and it needs nothing new. Its
extractors run in the same CI job as the fork's tests, which already runs the
fork's code under the CI provider's restrictions for forks (on GitHub Actions, a
read-only token and no secrets), so Projections adds no exposure that job
doesn't already have. The step that compares artifacts and comments on the pull
request, which runs with write access, never runs an extractor: it only reads
artifacts.

Declaring an extractor's access, so that one that only reads files could run
sandboxed without `--trust` where its runtime can enforce that, is a possible
later refinement, not a requirement.

### One seam: the extractor protocol

Core, the Rust CLI, talks to every integration the same way. An extractor takes
the repository and its options and returns an extraction: the
[extractor request](../../../packages/schemas/schemas/extractor-request/v0.json)
and [extraction](../../../packages/schemas/schemas/extraction/v0.json) that
custom extractors already use. Core versions the two:

- **The protocol** (`protocolVersion`) and **the extraction format**
  (`extraction/v0` and the domain schemas) are core's, and they rarely break.
- **Each extractor has its own semantic version.** When an ecosystem breaks (a
  framework's new major version, a new schema language), its extractor takes a
  major version, and core doesn't.

Much of the protocol already works for an extractor. A Prisma 8 prototype
([#1312](https://github.com/githubnext/projections/pull/1312), a draft) runs
today as a custom extractor, with no change to core: its failure reports and its
absent extraction, for a revision without a contract, go through the protocol as
a built-in's do.

Precedents:

- **Terraform providers**, the closest. Terraform core speaks a versioned plugin
  protocol to providers, each released and versioned on its own, and a
  configuration's lock file pins each provider's version.
- **ESLint and Prettier plugins**: npm packages with their own versions, which
  declare the core versions they support, installed and pinned by the project's
  package manager.
- **`gh` and `az` extensions**: separate repositories and versions behind one
  command line. Unlike those, which the CLI installs, ours are installed by the
  ecosystem's package manager.

### An extractor is a pipeline of named stages

This is what [the rule for built-ins](../built-ins-from-public-parts.md), that
each is built from public parts, means for an extractor. An extractor exports
small, typed, public **stages**, each with a stable name, and its default
extractor is a short **pipeline** of them in order. The stages share a typed
**context** that carries the data being processed: for Prisma, the schema it
read and the items it has added so far.

```ts
export const STAGE_SCHEMA = 'prisma/schema'
export const STAGE_RELATIONS = 'prisma/relations'
export const STAGE_NAMING = 'prisma/naming'
export const STAGE_ITEMS = 'prisma/items'

export function defaults(options: Options): Pipeline<PrismaContext> {
  return new Pipeline([readSchema(), resolveRelations(), applyNaming(options.naming), toItems()])
}
```

A team's local extractor composes the default pipeline with stages of its own.
`before`, `after`, `replace` and `without` put a stage anywhere, replace one or
drop one, and a team can also build a pipeline of its own from the exported
stages. Larkspur marks soft-deleted models with a `/// @softDelete`
documentation comment, and a review should show which models are soft-deleted:

```ts
import {main, defaults, STAGE_RELATIONS, type PrismaContext, type Stage} from '@githubnext/projections-prisma'

const markSoftDeletes: Stage<PrismaContext> = {
  name: 'larkspur/soft-deletes',
  run(context) {
    for (const model of context.schema.models) {
      if (model.documentation.includes('@softDelete')) model.data.softDelete = true
    }
  },
}

await main(options => defaults(options).after(STAGE_RELATIONS, markSoftDeletes))
```

There are no fixed hook points and no single facts slot: a team adds its own
facts with a stage wherever it needs them, before naming or after it, and core
never sees anything but the extraction. That requires, of every extractor:

- **The context has public types**: `PrismaContext`, the `PrismaSchema` in it
  and everything else a stage reads or writes are documented, exported types, so
  a team's stage reads and writes the same model the extractor's stages do.
- **The default pipeline stays short enough to read and copy.** It's a few lines
  that name each stage, so a team sees where its own stage goes, or starts its
  own pipeline from it.
- **Stage names and signatures are covered by the extractor's semantic
  version.** Renaming a stage, changing what it reads or writes in the context,
  or removing it is a breaking change, like any other public API.
- **Stages run in process, in the team's language.** A team's stage reads and
  writes the extractor's typed context, with no serialization between stages.
  That's the real reason an extractor is written in its ecosystem's language:
  it's where its users write the stages that go between its own.

**The trade-off.** A team that builds a pipeline of its own doesn't
automatically pick up a change to the default: if a release adds a stage to the
default pipeline, the team's runs without it until the team adds it. A team that
composes the default with `before`, `after`, `replace` and `without` does pick
it up, which is why that's the usual way in. Two more things keep the cost
small: the default pipeline stays short, so a difference is easy to see, and an
extractor's changelog calls out every change to its default pipeline, with the
line to add. The [stage contract](../extractor-stages.md) describes the
pipeline's operations.

Core has no facts layer and no notion of drawing: it receives an extraction.
Today's APIs say `draw` (`Draw` in C#) for adding items to an extraction, as the
TypeScript public API library's `api.draw` does. This proposal says "add"; a
rename is a possible follow-up before 1.0.

### Options reach stages when they're created

1. **Parse once, typed.** The extractor declares an options schema, core
   validates a definition against it, and the extractor parses the options into
   a typed `Options` value before any stage runs.
2. **Configure stages when they're created, not while they run.** A stage is
   made by a factory that captures its options, such as
   `applyNaming(options.naming)`, and `defaults(options)` builds the pipeline
   from those factories. The context the stages share carries only the data
   being processed, never settings. Closures or structs do this in TypeScript,
   Go, Rust, C# and Swift alike.
3. **A team's options pass through.** `compose` gets the extractor's typed
   options and the rest of `inputs`, untouched, so a team's own stages parse
   their own options:

   ```ts
   await main((options, inputs) =>
     defaults(options).after(STAGE_RELATIONS, softDelete({column: String(inputs.softDeleteColumn ?? 'deleted_at')})),
   )
   ```

4. **Today's code doesn't do this yet; moving it is migration work.** The
   TypeScript prototype
   ([#1312](https://github.com/githubnext/projections/pull/1312)) parses typed
   options, but its stages ignore them. Rust built-ins read raw
   `definition["inputs"]` while their stages run, as `prisma-schema`'s files and
   conventions stages do. Both move to the pattern above.

### How a stage is named

A pipeline refers to a stage, to insert before or after it, replace it or drop
it, by a stable string name that the extractor exports as a constant
(`STAGE_RELATIONS`), not by the function's identity. Function identity doesn't
carry across languages: Go's function values aren't comparable, Rust closures
have no equality and function pointers' equality isn't guaranteed, Swift
closures aren't `Equatable`, and two C# lambdas are never equal.

- **Names are namespaced per extractor** (`prisma/relations`), so two extractors
  composed together can't collide.
- **Names are public API**, under the extractor's semantic version, like stage
  signatures.
- **A language may check names when it compiles** (literal types in TypeScript;
  a typed name wrapper in Rust, C# or Swift), but the set of names stays open,
  never a closed enum, because teams and other extractors add stages.
- **A pipeline fails before any stage runs** on an unknown or duplicate name, as
  it does in the TypeScript, Rust and Go SDKs, and in the C# SDK in
  [#1292](https://github.com/githubnext/projections/pull/1292).

### Written and pinned in its ecosystem

An extractor for a code ecosystem is written in that ecosystem's language, on
its SDK, and the ecosystem's package manager installs and pins it: for example
`@githubnext/projections-prisma` as an npm development dependency, or
`GitHubNext.Projections.Extractors.DotnetServices` as a NuGet package reference.
A definition names the extractor's package, not a script, and core resolves it
from the dependencies installed for the revision being extracted and starts it
with the ecosystem's runtime. Core never installs one: if it's missing, the
extraction fails, naming the package and how to add it. The package declares, in
a `projections` field of its manifest, what a built-in's descriptor declares
today: its entry and runtime, the protocol version it speaks, its output schema,
its default renderer, its options schema, the paths that suggest it applies, and
its timeout and determinism. This works because:

- **Projections runs last in CI**, after the project's toolchain is installed,
  so the runtime is already there.
- **The lockfile pins the version**, as it pins every other development tool,
  and an upgrade is a reviewed change to the lockfile.
- **Nothing is downloaded silently.** The team's package manager fetches the
  extractor, as it fetches everything else; Projections never puts a package or
  a runtime on a machine.
- **A team's code is in its own language**, and composes the stages of the
  extractor it already depends on.

Such an extractor needs its runtime on every run, even for a team that never
writes a stage of its own, such as Node for Prisma and .NET 10 for `dotnet-di`.
That's an accepted, minor cost: the project already uses that runtime, CI
installs it before Projections runs, and the extractor is one more development
dependency for whoever, or whichever agent, sets the repository up.

The prototype ([#1312](https://github.com/githubnext/projections/pull/1312))
found three more requirements:

- **The SDK is the runtime contract.** An extractor declares the SDK range it
  needs, and core checks it, or provides that SDK. The runner preloads its own
  copy of the TypeScript SDK's `/extractor` entry, stage primitives included,
  for Node extractors. It used to resolve that copy ahead of the SDK the project
  installed, so an extractor ran against the CLI's SDK rather than the version
  its lockfile pins
  ([#1388](https://github.com/githubnext/projections/issues/1388)). Now the
  project's installed SDK comes first, and the CLI's copy is only a fallback
  when the project has none, which the extraction's limitations say.
- **Extractors version on their own.** The versions gate holds every workspace
  in this repository at the CLI's version; an extractor published from it needs
  its own version, and the gate has to exempt it.
- **Extractors run under `--trust`**, as every custom command does today, even a
  published extractor that only reads files. That's accepted ([trust](#trust)).

### Bundled extractors for language-neutral formats

Formats that belong to no programming language (Kubernetes manifests, OpenAPI
documents, GitHub Actions workflows, Terraform and the other
[configuration formats](#built-ins-that-read-configuration)) get extractors
written in Rust and bundled with the CLI. Each still has its own version, speaks
the same protocol and is a pipeline of named stages. They're written in Rust
because their formats belong to no ecosystem whose language a team would extend
them in, and Rust is Projections' own; they ship with the CLI because there's no
ecosystem package manager to install them with.

**What ships bundled, and how its versions move.** The CLI bundles the
extractors for language-neutral formats (Kubernetes, OpenAPI, GitHub Actions,
Terraform and the other configuration formats) and the dependency and lockfile
readers, in Rust:

- **Each has its own version**, recorded in each extraction's provenance.
- **The CLI carries two major versions of each**: the current one and the
  previous breaking one. A definition may pin the previous one, as Kubernetes
  lets a manifest name an older `apiVersion`: `kubernetes@2`, or, before 1.0,
  the previous `0.y`. A definition that doesn't pin gets the current one.
- **Minor and patch updates move with the CLI**, and a comparison across them
  shows the difference as a diff attributed to the version change, through the
  version in provenance.
- **No breaking-change discipline yet.** Before 1.0 every change counts as
  breaking, so there are no scheduled windows, deprecation warnings or migration
  commands. Breaking-change windows, as the Azure CLI has, are an option after
  1.0.

Two alternatives were set aside: pinning only the whole CLI, which couples
unrelated extractors, so a fix to one holds back a team that pinned for another;
and installing exact versions of a bundled extractor separately, as Terraform
installs providers, which can come later if two versions turn out not to be
enough.

**An allowed exception: one format in several languages.** By default a
language-neutral format has one extractor, in Rust. That stays open to
implementing one format in more languages, such as OpenAPI in Rust, TypeScript
and Python, when it's well warranted. It's an exception we allow, not a plan:

- **What justifies one.** Repeated, real demand from teams in that language to
  customize the format with code: issues, discussions and trials that options
  couldn't satisfy, not one request or a guess.
- **How the implementations stay in sync.** Each passes
  [the one conformance suite](#one-conformance-suite) for that format: the same
  fixtures and expected outputs, the same item IDs and the same stage names, so
  a team can switch from one language's extractor to another's with no diff in
  its projection.
- **What it costs.** Every stage is maintained once per language, every fix
  lands in each, and the suite has to cover the whole format, not only the cases
  one implementation happens to test.

### Comparisons pin each side

Each side of a comparison is extracted with the extractor version pinned at that
commit. The extractor's resolved version is part of the extraction cache's key
and of the extraction's provenance, so an upgrade never reuses an extraction the
old version made, and a reader can see which version made each side. A pull
request that upgrades an extractor shows that upgrade's effect as its own diff,
beside the code it changes, which is what a reviewer should see. In CI this
follows from [the invariant](../../../CONTRIBUTING.md#invariants): the CI job
that installed a commit's dependencies projects that commit, and the base side
comes from the base commit's own artifact.

A local comparison follows the same rules (decided by the owner on 2026-12-18):

1. **Pinned by default.** Each side runs its own revision's extractor, with that
   revision's definition and options, as CI does. `compare` already picks a
   source for each side, and the first that applies wins: the extraction cache,
   the working tree in place, the side's CI artifact, or a
   [workspace](../../runner/environments.md) prepared with that revision's own
   install and environment file. The extractor resolves from the examined side's
   install, never the working tree's. Holding the extractor fixed across both
   sides (the working tree's extractor on both, each over its own revision's
   project dependencies) is only an explicit mode, labelled in the comparison,
   and the extraction is `approximate` when the base pinned another version.
   This closes a hole in today's runner: a definition that runs an extractor
   from `node_modules` by path, compared with `--definition head`, runs the
   working tree's extractor on the base and labels the result `exact`.
2. **A side that can't be pinned fails the comparison**: no `--trust`, a failed
   install, a missing package manager or no lockfile. The failure names the
   side, the cause and the remedies. It never falls back silently. Interactive
   hosts (the viewer, VS Code and the Copilot canvas) offer a "Hold the
   extractor fixed" action instead.
3. **A local extractor's dependency on a published extractor** is pinned in the
   project's lockfile by default, so each side gets its own. A local extractor
   may instead resolve it from its definition folder's own ecosystem files, so
   it travels with the definition.
4. **One rule for pairing.** Two sides pair whenever their extraction formats
   match, and the comparison attributes the diff with a label naming what
   differs between the sides: the extractor's version, the local extractor's
   code, or its options. Only when the formats differ is the head shown alone.
   So an extractor's version and a local extractor's code stay out of what
   decides pairing.
5. **Reading CI artifacts by default** (provisional, final once the network
   proposal, [#1346](https://github.com/githubnext/projections/pull/1346), is
   decided). The viewer, VS Code and the Copilot canvas read CI artifacts by
   default when `gh` is signed in, with a visible label saying the base was
   downloaded ("Base: CI run #N, downloaded") and a setting to turn it off. The
   CLI stays opt-in, and its flag is renamed from `--ci` to `--remote`.

### Helpers stay inside the extractor

An extractor may run whatever it needs to read its source. The .NET extractors
still build the project and run a prebuilt helper that loads the application in
its own process and passes JSON to their C# code, so neither the extractor nor a
team's code compiles against the application's EF Core or Roslyn. That JSON is
the extractor's own, not a core concept: the [facts](../../contracts/facts.md)
document [#1289](https://github.com/githubnext/projections/pull/1289) specified
becomes the .NET extractors' internal format, and core neither reads nor
versions it.

### Extractors are self-contained

An extractor reads its own sources and returns its own extraction; it never
refers to another extraction's items.

Within one extractor, a team may compose any stages, utilities and primitives
from any published extractors, however it likes: one extractor's default
pipeline with a stage of its own, which is how a team customizes a built-in
([a pipeline of named stages](#an-extractor-is-a-pipeline-of-named-stages)), or
parts drawn from several extractors at once. Projections doesn't prevent mixing
parts, and doesn't particularly encourage it either; whether a mix makes sense
is the team's call. However many packages its parts come from, the result is one
extractor producing one extraction
([0037](../../../.decisions/0037-compose-parts-of-any-extractors.md)).

That is the only way extractions combine. No extractor runs downstream of
another, receives another's extraction or reads another's output. A team that
wants a built-in's items with conventions of its own, or two built-ins' items
linked, composes their stages in one extractor of its own. The earlier
`extractor.upstream`, which fed built-ins' finished extractions to a downstream
extractor, is removed
([0045](../../../.decisions/0045-extractions-combine-within-one-extractor.md),
[extractor composition](../extractor-composition.md)).

### Migration, with no big bang

1. **Every built-in through the protocol, in process.** Each built-in runs
   through the same protocol as an extractor, still inside the CLI, with a
   version of its own and its options schema declared. Extractions don't change
   ([the phase](#every-built-in-through-the-protocol)).
2. **Out, one at a time.** Each integration for a code ecosystem then moves out
   to an extractor in its ecosystem's language, in a release whose changelog
   says so, with a migration note. We're before 1.0, so a move may break an
   extractor's API.
3. **New built-ins start in their ecosystem.** A new built-in for a code
   ecosystem is written on that ecosystem's SDK; while the SDK isn't released,
   it starts with an issue, not a Rust source reader
   ([0018](../../../.decisions/0018-integrations-as-extractors.md)). Drizzle
   ([#1280](https://github.com/githubnext/projections/pull/1280)) landed
   bundled, and moves out to TypeScript
   ([#1842](https://github.com/githubnext/projections/pull/1842)).

[The problem](#the-problem)'s table lists where each built-in is today and where
it goes.

### Worked examples

- **Prisma** stays bundled, in Rust
  ([0062](../../../.decisions/0062-prisma-8-contract-in-prisma-schema.md)).
  Prisma 8 emits `contract.json` from its schema: deterministic, versioned
  (`formatVersion` 1) and documented for tools, and Prisma 8 projects commit it,
  so it's a language-neutral format like Kubernetes' or OpenAPI's.
  `prisma-schema` reads a Prisma 5–7 schema as before, and for a schema marked
  `// use prisma-8` reads its committed contract, statically: no Node, none of
  the project's code, no `--trust`. A Prisma 8 project's tables, columns and
  keys keep the IDs its Prisma 7 schema gave them.
  `@githubnext/projections-prisma`
  ([#1312](https://github.com/githubnext/projections/pull/1312)), in TypeScript,
  reads the same contract with the same IDs, for a team that writes its stages
  in TypeScript or has its own Prisma emit the contract (`emit`, with
  `--trust`).
- **Drizzle** landed bundled
  ([#1280](https://github.com/githubnext/projections/pull/1280)) and moves out
  to TypeScript ([#1842](https://github.com/githubnext/projections/pull/1842)).
  It reads drizzle-kit's migration snapshots, which are versioned but
  undocumented, and whose format changed three times in drizzle-kit's 1.0
  pre-releases. That's the churn an extractor's own version absorbs: each change
  is a release of the Drizzle extractor, never of core.
- **.NET**: `dotnet-di`, `efcore-schema` and `dotnet-public-api` become C#
  extractors on the .NET SDK, running their helper privately
  ([phase 1](#phase-1-the-net-sdk-and-its-libraries)).
- **Kubernetes** stays bundled, in Rust; a team's rare code is a local Rust
  extractor that composes its library's stages.

## The problem

A team that extends a built-in writes a custom extractor that composes the
built-in's public library with code of its own
([built-ins from public parts](../built-ins-from-public-parts.md)). Today that
library is almost always a Rust crate. Only two ecosystems have another choice:
TypeScript (`@githubnext/projections-sdk`, for `typescript-public-api`,
`effect-di` and `nestjs-di`) and Go (`sdk-go`, for `go-request-flows` and
`go-public-api`). And every built-in ships inside the CLI, at the CLI's version:
a change to how one ecosystem is read is a release of all of Projections.

| Built-in                                                               | Library today                                           | Language today                                     | Under this proposal            |
| ---------------------------------------------------------------------- | ------------------------------------------------------- | -------------------------------------------------- | ------------------------------ |
| `dotnet-di`                                                            | `dotnet-services`                                       | Rust, over a C# helper that loads the application  | a C# extractor, on NuGet       |
| `efcore-schema` (#1185, open)                                          | `efcore`                                                | Rust, over the same C# helper; held                | a C# extractor, on NuGet       |
| `dotnet-public-api` (pending)                                          | none: the C# helper builds it all                       | C#, private                                        | a C# extractor, on NuGet       |
| `aspire-app-model`                                                     | `aspire`                                                | Rust, reading the AppHost's C# source              | a C# extractor, on NuGet       |
| `spring-di`                                                            | `spring-beans`                                          | Rust, over a Java helper that starts the context   | a Java extractor, on Maven     |
| `jpa-schema`                                                           | `jpa`                                                   | Rust, reading Java and Kotlin source               | a Java extractor, on Maven     |
| `python-public-api`                                                    | `python-api`                                            | Rust, over a Python helper that reads `ast`        | a Python extractor, on PyPI    |
| `django-schema`                                                        | `django-models`                                         | Rust, over a Python helper that imports the models | a Python extractor, on PyPI    |
| `django-migrations`                                                    | `django`                                                | Rust, reading migrations                           | a Python extractor, on PyPI    |
| `rails-routes`, `rails-schema`                                         | `rails-routing`, `active-record`                        | Rust, reading Ruby                                 | Ruby extractors, on RubyGems   |
| `phoenix-routes`, `ecto-schema`                                        | `phoenix-routing`, `ecto`                               | Rust, reading Elixir                               | Elixir extractors, on Hex      |
| `nestjs-routes`                                                        | an export of `@githubnext/projections-sdk`              | TypeScript, reading controllers as files           | a TypeScript extractor, on npm |
| `laravel-routes`, `laravel-schema`, `php-public-api`                   | `laravel-routing`, `laravel-database`, `php-api`        | Rust, reading PHP                                  | PHP extractors, on Composer    |
| `swift-public-api`                                                     | `swift-api`                                             | Rust, reading Swift symbol graphs                  | a Swift extractor, on SwiftPM  |
| `drizzle-schema`                                                       | `drizzle`                                               | Rust, reading drizzle-kit's migration snapshots    | a TypeScript extractor, on npm |
| `prisma-schema`                                                        | `prisma`                                                | Rust, reading the schema                           | bundled, in Rust               |
| `go-orm-schema`                                                        | `go-orm`                                                | Rust, reading Go source                            | a Go extractor, a Go module    |
| `typescript-public-api`, `effect-di`, `nestjs-di`                      | exports of `@githubnext/projections-sdk`                | TypeScript, over the compiler                      | TypeScript extractors, on npm  |
| `go-request-flows`, `go-public-api`                                    | `requestflows`, `publicapi`                             | Go, through `go-support`                           | Go extractors, Go modules      |
| `rust-public-api`                                                      | `rust-api`                                              | Rust, reading rustdoc JSON                         | bundled, in Rust               |
| configuration built-ins, `graphql-schema`, `sql-schema`                | see [configuration](#built-ins-that-read-configuration) | Rust                                               | bundled, in Rust               |
| the `*-dependencies` built-ins                                         | one per ecosystem (`bundler`, `nuget`, …)               | Rust, reading manifests and lockfiles              | bundled, in Rust               |
| `code-statistics`, `repository-map` and the other repository built-ins | `code-counts`, `repository-layout`, …                   | Rust                                               | bundled, in Rust               |

The dependency built-ins read lockfiles without their ecosystem's runtime, so
they stay bundled
([what ships bundled](#bundled-extractors-for-language-neutral-formats)).

An all-C# repository that wants its own dependency injection conventions on top
of `dotnet-di` has to add a Cargo crate, a Rust toolchain and Rust code to its
build. The gate for built-ins allows nothing else: `npm run check:built-ins`
accepts a library only if it is a Go package, a Rust crate or an export of
`@githubnext/projections-sdk`
([`library.mjs`](../../../tools/scripts/check-built-ins/library.mjs)), and its
entry, conformance and library checks read only Go, Rust, TypeScript and
JavaScript.

The .NET case is the sharpest. The C# helper
([`dotnet-support/helper`](../../../packages/extractors/dotnet-support/helper))
already does the real work: it loads the application, reads its service
collection and EF Core model, and reads the public API with the SDK's own
Roslyn. Rust builds the project, starts the helper, parses its failures and adds
the items.

More SDKs are coming. Each one, written by hand from the others, would repeat
work that already drifts across the three we have: the protocol's types are
copied into Go and checked by a test that greps the other SDKs' sources, the
token weights are copied by a script, and each Rust library has its own copy of
the stage primitives.

## The contract, defined once

Everything an SDK does, grouped by concept. The concept names stay the
[SDK consistency table](../../contracts/extractors.md#sdk-consistency)'s.
`extractor-sdks.test.mjs` already checks that table.

### The request, the response and the entry point

An extractor reads one request on stdin
([`extractor-request/v0`](../../../packages/schemas/schemas/extractor-request/v0.json))
and writes one extraction on stdout
([`extraction/v0`](../../../packages/schemas/schemas/extraction/v0.json)), with
its items checked, normalized and sorted by ID in UTF-16 code-unit order, and
with `protocolVersion`, `schema`, `presence`, `missingInputs` and `warnings`
filled in. When it fails, it writes a failure report on stdout and exits
nonzero. The entry point does all of that around the extractor's own function.

### Failures and warnings

A `Diagnostic` is a message with an optional path (relative to the project),
line, column and tool code. Warnings travel beside the extraction, at most
`MAX_WARNINGS` (20). A failure report is
`{"protocolVersion": 0, "failure": {"summary", "first"}, "warnings"}`.

[#1179](https://github.com/githubnext/projections/pull/1179)'s phase 1 changes
the boundary. Every error becomes a failure report, not only one made with
`fail`, and a tool's own text stays out of it: the envelope carries a code, a
summary the extractor wrote, a validated location, counts and a remediation. The
runner no longer promotes stderr lines. Phase 1 is implemented for the Rust SDK
and held for review until 0.7.0 is out; #1179 lists the Go, TypeScript and
Python SDKs as follow-ups. Here the envelope becomes part of the contract every
SDK implements, with shared cases (see [the suite](#one-conformance-suite)), and
its codes become generated constants. #1179's shared `Redaction` utility and its
`redaction.json` cases are part of the contract too once they land.

### Repository paths, access and scope

- `files()`: the revision's own files, project-relative, `/`-separated, in byte
  order. They come from the runner's listing (`repository.files`), or else from
  Git, or from a walk of a materialized copy. They include declared build
  outputs and are filtered by `repository.scope` and the project.
- Reading: paths stay inside the repository, never traverse symlinks, and refuse
  files that aren't the revision's (ignored files in a checkout).
- Access mode: with `Access::Files`, the runner gives the revision as Git
  objects with nothing on disk, and the SDK reads blobs with one
  `git cat-file --batch` process.
- Subject anchors: `subjectExists`, `subjectMatches`; `presence` and
  `missingInputs` are derived from them. A path or a glob without a wildcard
  outside the scope is an error; a glob with one is matched within it.
- `checkout`, where the project's dependencies are installed; `trusted`.

### Source locations

Evidence locates an item at a path and, when known, a line. The Rust SDK's
`KeyLines` and `json_pointer` find where a JSON or YAML document writes each
key, so evidence points at the line, which lets a structural rule's violation
land on the right line of a diff.

### Typed extraction formats

The domain schemas (`graph`, `dag`, `treemap`, `metrics`, `api`, `database`,
`architecture` and the vocabularies) refine the extraction envelope: each one
says, with `allOf` and `if`/`then` on an entity's `kind`, what that kind's
`data` holds (a `database/v0` column's `type`, `databaseType`, `nullable`,
`list`, `primaryKey`). They are written in TypeBox
(`packages/schemas/src/typebox`) and published as JSON Schema 2020-12.

### Generated values

`basis(parts)` hashes what a value was generated from (each part SHA-256, the
`model` kept verbatim), `basisDigest` names it, and `generations` reads the
runner's store so the same declared path and basis reuse the stored value.
`MAX_BASIS_PARTS` is 16 and `MAX_BASIS_PART_BYTES` 256. Canonical JSON is
RFC 8785.

### Tokens

`estimateTokens(text, version, family)`, with every estimator version's weight
table. Rust uses the reference estimator itself
([`projections-tokens`](../../../packages/tokens/README.md)); TypeScript, Python
and Go port it, and `tools/scripts/token-weights.mjs` already generates their
weight tables from `packages/tokens/weights/*.json`. `token-estimates.json`
holds every port to the reference's answers.

### Subprocesses with bounded output

`run`/`execute` start a tool after checking trust, with the base environment
plus the variables the definition grants (`environment(names)`), keep it in the
runner's supervision, bound its stdout (`DEFAULT_STDOUT` 64 MiB, at most the
Engine's extraction limit) and keep the end of its stderr (`MAX_STDERR` 64 KiB,
with `[earlier output omitted]`). A tool that failed is a `Failure`.

### Stage primitives

From the [stage contract](../extractor-stages.md): a named `Stage` over a shared
`Context`; a `Pipeline` with `before`, `after`, `replace` and `without`, each
returning a new pipeline; `defaults()`, the built-in's pipeline; a `Graph` that
keeps items once by ID and sorts them; namespaces that extractors add items in,
and that the built-in reserves; and the conformance harness for a team's
extractor. In TypeScript they're exported from
`@githubnext/projections-sdk/extractor`, and the harness from
`/extractor/testing`. For an additive extractor, the harness runs the built-in
and the team's extractor on the same input and checks that every built-in item
is unchanged, apart from the built-in's documented exceptions, that the team's
extractor builds the same extraction twice, and that the result is well formed.
An extractor that replaces or drops a default stage, and so changes built-in
items on purpose, uses the contract's separate compatibility check instead: its
output stays well formed, each built-in item it leaves alone keeps its ID, and
it documents which defaults it changed.

### Testing helpers

A context for a directory without a runner (trusted or not, with tools
substituted), a golden-file comparison, and the conformance harness above.

## Where the SDKs differ today

| Concept                    | Rust (`packages/extractors/sdk`)                                                                                            | Go (`sdk-go/extractor`)                                                                                | TypeScript (`packages/sdk`)                                                     | Python (the runner's module)             |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- | ---------------------------------------- |
| Entry point                | `main(id, collect)`, `serve`                                                                                                | `Main(extract)`                                                                                        | none: a script reads `request` and calls `result()`                             | as TypeScript                            |
| An error that isn't `fail` | failure report (#1179 phase 1, held for review); before it, error text on stderr                                            | `error: …` on stderr, exit 1, no report                                                                | an uncaught exception's stack on stderr                                         | as TypeScript                            |
| Shared messages            | its own words; runs only the shared cases that write an extraction                                                          | the shared words, but skips 13 cases its types rule out (`notApplicable`)                              | the shared words                                                                | the shared words                         |
| Protocol types             | `serde_json::Value`                                                                                                         | hand-written structs, checked by `drift_test.go` (field names against the schemas, constants by regex) | TypeBox `Static` types from `@githubnext/projections-schemas`                   | dicts                                    |
| Domain data types          | `Value` with `json!`; `database::Emitter` for `database/v0`                                                                 | `map[string]any`                                                                                       | `ExtractionOf<'database/v0'>`, `EntityOf<S, kind>`                              | dicts                                    |
| Normalization              | the Engine's own (`projections-engine` dependency) and its strict parser                                                    | a port, `Normalize`                                                                                    | a port, `extraction()`                                                          | a port                                   |
| Safe paths and reads       | `path`, `read_source`, `read_json`, bounded `read_file`                                                                     | none: `os.ReadFile` under `Root()`                                                                     | none                                                                            | none                                     |
| Git objects (`files` mode) | yes                                                                                                                         | `Root()` fails                                                                                         | `root` fails                                                                    | `root` fails                             |
| Source locations           | `KeyLines`, `json_pointer`                                                                                                  | none                                                                                                   | none                                                                            | none                                     |
| Subprocesses               | `run`, `execute`, `spawn_bounded`, `Failure`, `environment(names)`, `require_trust`                                         | none (`os/exec` only for `git ls-files`)                                                               | none                                                                            | none                                     |
| Generated values           | `Basis`, `Generations`                                                                                                      | `NewBasis`, `LoadGenerations`, `Generate`                                                              | `basis()`, `generations()`                                                      | none                                     |
| Tokens                     | the reference crate                                                                                                         | a port, generated weights                                                                              | a port, generated weights                                                       | a port, generated weights                |
| Stages                     | none in the SDK: 17 library crates each define the same pipeline primitives (about 80 lines), differing in their state type | none in the module's core: `requestflows` and `publicapi` each define their own pipeline               | shared `Pipeline`, `Context`, `Graph`, `Namespace`                              | none                                     |
| Missing or duplicate names | both rejected before any stage runs (#1278)                                                                                 | both rejected before any stage runs (#1278)                                                            | both rejected when composed                                                     | —                                        |
| Conformance harness        | none: each `tests/extend.rs` asserts by hand                                                                                | `requestflows/flowstest` only                                                                          | `compose` in `/extractor/testing`                                               | none                                     |
| Testing helpers            | the `testing` feature: `context`, `trusted`, `Process`, `extract`, `golden`                                                 | none public                                                                                            | none for extractors                                                             | none                                     |
| YAML                       | `parse_yaml`, `parse_yaml_documents`                                                                                        | none (the standard library has none)                                                                   | none                                                                            | none                                     |
| Runner services            | `compare` (with `with_comparisons`)                                                                                         | none                                                                                                   | none                                                                            | none                                     |
| Distribution               | Git tag; `publish = false`                                                                                                  | the subdirectory tag `packages/extractors/sdk-go/vX.Y.Z`                                               | a release asset tarball; the runner preloads `/extractor` for `node` extractors | Git tag; the runner's copy as a fallback |
| Dependencies               | `anyhow`, `regex`, `serde_json`, `granit-parser`, and the Engine and token crates                                           | the standard library                                                                                   | `typebox` (and the renderer kit's)                                              | the standard library                     |

The C# helper speaks the protocol too, with its own private copy of it: it reads
the request with `System.Text.Json`, sorts items with `StringComparer.Ordinal`,
and writes relationship IDs as `edge:<kind>:<["from","to"]>`, where the stage
contract's are `kind:from->to`.

## Generated and hand-written

### The rule

**Generate what is data. Write by hand what is behavior and what is idiom.** A
generated file carries no logic a reader would need to step through.

Generated, from one source:

1. **Protocol messages**: the request, the extraction envelope, the failure
   report and its diagnostics envelope, the generation store's entries, as types
   with the language's own naming, documentation from the schema's
   `description`s, and lenient decoding (an unknown field is kept or ignored,
   never an error, so an SDK reads a newer runner's request).
2. **Domain types**: per domain schema, each kind's `data` as a record, and
   typed constructors (`database.Column(id, label, ColumnData{…})`), the way
   TypeScript's `EntityOf<S, kind>` already types them.
3. **Constants and limits**: `PROTOCOL_VERSION`, `DEFAULT_SCHEMA`,
   `MAX_WARNINGS`, the basis limits, `MAX_REQUEST_BYTES`, `DEFAULT_STDOUT`,
   `MAX_STDOUT`, `MAX_STDERR`, the entry point's error bound, and the
   diagnostics envelope's codes, each with its comment.
4. **Token weight tables**, as `token-weights.mjs` does now, folded in.
5. **Message templates** for the shared protocol messages
   (`A warning needs a message, a nonempty string, not %s`), so every SDK says
   the same words without copying them.
6. **The concept table** in the extractor contract, from the contract source's
   names per language, so the document, the test and the SDKs can't disagree.

Hand-written, idiomatic, in each SDK:

- the runtime: the entry point, reading stdin with its bound, exit codes;
- file listing (the listing file, Git, a walk), safe paths, reading Git objects;
- normalization and its checks, canonical JSON, UTF-16 ordering;
- the token estimator's algorithm (the weights are generated);
- subprocesses, environment grants and trust checks;
- the stage primitives and the conformance harness;
- every extractor: its stages, its context's types, its default pipeline and
  `main`.

Hand-written code is held to the contract by the
[conformance suite](#one-conformance-suite), not by generation.

### The source

The published JSON Schemas are the source for types, since they are what a third
party writing an SDK reads. Everything that isn't a schema (constants, limits,
codes, messages, the concept names) moves into one TypeBox module,
`packages/schemas/src/sdk.ts`, emitted beside the schemas as
`packages/schemas/fixtures/sdk/contract.json`, so a third-party SDK can read it
too. Today these values live in each SDK's source, and `drift_test.go` checks
them with regular expressions over the TypeScript and Rust files.

### Our generator or an off-the-shelf one

We measured [quicktype](https://quicktype.io) 26.0.0, the most widely used
multi-language JSON Schema generator, on `extraction/v0`, `definition/v0` and
`database/v0`:

- **C#, Go, Swift and Rust** produce code, but the `database/v0` refinements are
  gone: no column type carries `databaseType` or `primaryKey`, because the
  `if`/`then` refinements on `kind` are ignored. The refinement's
  `relationships` become `object[]`, `[]interface{}`, `[JSONAny]?` and
  `Vec<Option<serde_json::Value>>`, with a warning that it can't infer them.
- **Python and Java** fail with `Maximum call stack size exceeded`.
- Names come from titles and positions: `ProjectionsDomainSchemaDatabaseV0`,
  `EntityElement`, `ComparatorClass`, `KindValue`.

The other candidates are one tool per language: typify (Rust), go-jsonschema
(Go), datamodel-code-generator (Python), NJsonSchema or Corvus.JsonSchema (C#),
jsonschema2pojo (Java). Each would bring:

- **A toolchain per language into `tools fix`.** Generators here run offline,
  deterministically and without toolchains (`needs: []` in
  [`generated.ts`](../../../tools/cli/src/lib/generated.ts)), so any contributor
  can regenerate everything. Java, Python and .NET generators would make
  `tools fix` need every toolchain.
- **A naming and nullability convention per tool**, where the concept table asks
  for one set of names in each language's case.
- **Uneven support** for 2020-12, `$ref` to absolute `$id`s and `if`/`then`.
- **No answer for constants, messages, token weights or the concept table**, so
  we would still need our own generator for those.

**Recommendation: our own generator**, `tools/sdkgen/`, in Node, like the other
generators. It reads the schemas into a small intermediate model (records,
string enums, kind-discriminated refinements, maps, references, documentation)
and has one emitter per language, each a few hundred lines. The emitters write
formatted code themselves, so no formatter runs during generation; each
language's own lint (`gofmt -l`, `cargo fmt --check`,
`dotnet format --verify-no-changes`) checks the output in its CI job. The
generator rejects any schema construct its model doesn't map, naming it, so the
schemas stay inside the subset every SDK can type. It is registered in
`generated.ts` with `fix: true`, and replaces `token-weights.mjs`.

If its emitters grow beyond a few hundred lines each, phase 0 can measure typify
and one C# generator against the same three schemas before committing. Neither
changes the recommendation for constants, messages and weights.

## One conformance suite

### What exists

- [`extractor-helpers.json`](../../../packages/schemas/fixtures/sdk/protocol.json):
  49 cases of requests, accessors, subject checks, warnings, failures and
  extractions. TypeScript and Python run them through a driver process each
  (`packages/cli/test/extractor-helpers/driver.mjs`, `driver.py`), Go in process
  (`conformance_test.go`, skipping 13 it lists in `notApplicable`), and Rust
  only the `missingInputs` and `presence` that `finish` adds.
- [`token-estimates.json`](../../../packages/schemas/fixtures/token-estimates.json):
  every port against the reference estimator.
- `drift_test.go`: Go's constants against the TypeScript SDK's and the Engine's,
  and its types' fields against the schemas' properties.

### The design

**One runner, a driver per SDK.** Each SDK ships a small driver program (about
150 lines) that reads `{"family": "…", "case": {…}}` on stdin and writes
`{"value": …}` or `{"error": "…"}` on stdout. One runner,
`tools test sdk-conformance`, runs every case of the families each SDK's tiers
cover (see below) through its driver, so a new SDK proves conformance by adding
a driver, never by copying cases. This is the pattern
`extractor-helpers.test.mjs` already uses for TypeScript and Python, made
general. An SDK may also run the cases in process for a fast loop, as Go does.

**Families**, in `packages/schemas/fixtures/sdk/`, each with its expected
outputs:

| Family         | Seeded from                                                             | What a case gives and expects                                                                             |
| -------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `protocol`     | `extractor-helpers.json`, run as `conformance_test.go`'s `runCase` does | a request (or text), files, accessors, checks, warnings, a failure or a result; the values or the message |
| `round-trip`   | `drift_test.go`'s `TestTypesHaveTheSchemasFields`                       | a request or extraction using every property; decoded and encoded unchanged                               |
| `contract`     | `drift_test.go`'s `TestConstantsMatchTheOtherSDKsAndTheEngine`          | the constant's name; its value (the generated value, echoed, proving it is the one the SDK uses)          |
| `failures`     | #1179 phase 1                                                           | an extractor function that fails in a given way; the failure report and exit code                         |
| `paths`        | the Rust SDK's `path` and `windows_reason`                              | a path, a tree with symlinks; read or refused, with the reason                                            |
| `files`        | `tests/source.rs`                                                       | a listing file, scope, project, build outputs or Git objects; `files()`                                   |
| `processes`    | `process.rs`                                                            | a tool's output sizes and exit; what is kept and the `Failure`                                            |
| `generations`  | `tests/generation.rs`                                                   | basis parts and a store; digests and reuse                                                                |
| `canonical`    | the TypeScript and Go `canonicalJson` tests                             | a value; its RFC 8785 text, or an error for a non-finite number                                           |
| `tokens`       | `token-estimates.json`, unchanged                                       | text, version, family; the estimate                                                                       |
| `composition`  | the stage contract                                                      | stages and operations; the order, or the error naming the stages the pipeline has                         |
| `preservation` | `compose` and `flowstest`                                               | a built-in's and a team's extractor's extraction; accepted, or the item and field that changed            |
| `redaction`    | #1179's `redaction.json`, once it lands                                 | as #1179 defines                                                                                          |

**Gaps are declared in one place.** `packages/schemas/fixtures/sdk/gaps.json`
lists, per SDK, each case it doesn't run and why, as Go's `notApplicable` does
now ("Extraction.Entities is a slice"). A gap for a case that no longer exists
fails. A gap is visible next to the concept table's `—` cells and can only be
removed.

**Tiers.** The families group into tiers an SDK passes whole: **core**
(`protocol`, `round-trip`, `contract`, `failures`, `files`, `canonical`),
**paths and processes**, **generated values**, **tokens**, **pipeline**
(`composition`, `preservation`) and **redaction** (`redaction`). Redaction is
required, not optional: once #1179's `Redaction` utility ships in an SDK, as its
migration orders them (Rust, then TypeScript, Go and Python), that SDK declares
the tier and must pass it, and every new SDK passes it from its first release;
until then the tier is a declared gap. An SDK declares the tiers it implements
in `.sdks/<language>.yaml`, and the runner runs those tiers' families whole,
with core always required; a tier it doesn't declare is a gap in the concept
table, not a list of failing cases. An SDK ships when it passes core. A
built-in's library may live in an SDK only once that SDK passes the pipeline
tier, and paths and processes if the library runs tools.

**Messages are shared.** The Rust SDK's protocol errors move to the shared
messages too, so it runs the `protocol` family whole. An SDK's own errors beyond
the contract are its own.

## Packaging and distribution

### Versions

Every SDK package has the CLI's release version, in lockstep, as the TypeScript
SDK, the Go module and the crates do now. Extractors don't: each extractor,
bundled or published, has its own semantic version and declares the protocol
versions it speaks, and each extraction records the extractor and the version
that made it. `tools version` leaves extractors' manifests alone.
`tools version` writes it into every manifest (`Directory.Build.props`,
`pyproject.toml`, the gemspec, `mix.exs`, `composer.json`, `pom.xml`), and the
versions gate checks that they agree. Ecosystems spell prereleases differently,
so the gate compares normalized versions:

| Ecosystem                                     | `0.7.0-rc.4` is written | Note                                                 |
| --------------------------------------------- | ----------------------- | ---------------------------------------------------- |
| npm, Cargo, Go, NuGet, Hex, Composer, SwiftPM | `0.7.0-rc.4`            | Go's tag is `packages/extractors/sdk-go/v0.7.0-rc.4` |
| PyPI                                          | `0.7.0rc4`              | PEP 440 normalizes the hyphenated form               |
| RubyGems                                      | `0.7.0.pre.rc.4`        | RubyGems rewrites a hyphen as `.pre.`                |
| Maven                                         | `0.7.0-rc.4`            | an ordinary qualifier                                |

The protocol keeps its own version (`protocolVersion: 0`). The guidance stays
what it is: use the SDK of the Projections release that runs your extractor. A
request that a newer runner sends with a field an older SDK doesn't know is
still read (see [lenient decoding](#the-rule)).

### Per ecosystem

Registry ownership and approval are deferred: the owner is settling them, and
not this week. It isn't a design question: having an SDK per significant
ecosystem already meant publishing pipelines for each registry, and extractors
use the same ones. It's operational work to schedule, registry by registry:

- **The pipeline**: a `publish-<registry>.yml` per registry, with trusted
  publishing where the registry offers it.
- **Ownership**: the namespace for each registry
  ([extractor names](#extractor-names)), owned by accounts the project controls.
- **Security hardening**: provenance and attestations where the registry
  supports them, the release environment's protections, and who can approve a
  publish.

A built-in moves out once its extractor can be installed from its registry;
until then it stays bundled, running through the protocol in process with its
own version, so no team loses an integration it can't install. npm comes first,
since Prisma is the prototype, and NuGet next, for phase 1. Until then every SDK
ships through release assets and Git tags, npm included, and each
`publish-<registry>.yml` stays inert. NuGet and Maven have no workable
dependency-by-URL path, so their interim channel is a release asset that a team
adds as a local source: clumsier for CI caches and teams, and the reason they
move to their registries first once approval comes.

| Ecosystem | Package                                                                                                            | First channel                                                                                                                                                     | Registry                                                                                                                                                                 |
| --------- | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| npm       | `@githubnext/projections-sdk` (today)                                                                              | the release asset tarball, by URL (today)                                                                                                                         | npmjs.com: `publish-npm.yml` exists and awaits security approval                                                                                                         |
| Go        | `github.com/githubnext/projections/packages/extractors/sdk-go` (today)                                             | the subdirectory tag (today)                                                                                                                                      | proxy.golang.org, automatically; `tag-go-module.yml` records each version in the checksum database                                                                       |
| Cargo     | `projections-extractor-sdk` and the library crates (today)                                                         | `git` and `tag` (today)                                                                                                                                           | crates.io, with trusted publishing, once wanted: every dependency must be published first, the Engine and token crates included                                          |
| PyPI      | `githubnext-projections`, imported as `projections`                                                                | the wheels attached to the release, or `git+https://…@v<version>#subdirectory=packages/cli/python`, with the runner's copy as a fallback (today)                  | PyPI, with trusted publishing: `publish-pypi.yml` exists and awaits configuration                                                                                        |
| RubyGems  | `githubnext-projections`                                                                                           | Bundler's `git:` with `tag:` and `glob: "packages/extractors/sdk-ruby/*.gemspec"`                                                                                 | rubygems.org, with trusted publishing                                                                                                                                    |
| Hex       | `githubnext_projections`                                                                                           | Mix's `git:` with `tag:` and `sparse: "packages/extractors/sdk-elixir"`                                                                                           | hex.pm, with an API key in a release environment                                                                                                                         |
| Composer  | `githubnext/projections-php`                                                                                       | the mirror repository `githubnext/projections-php`, synced from the subdirectory by the Release workflow, by its tags                                             | Packagist, which reads `composer.json` at a repository's root, from the mirror                                                                                           |
| SwiftPM   | a library product `Projections`                                                                                    | the mirror repository `githubnext/projections-swift`, synced by the Release workflow, with `Package.swift` at its root; `.package(url:, from:)` resolves its tags | none: SwiftPM resolves Git; the Swift Package Index only indexes                                                                                                         |
| NuGet     | `GitHubNext.Projections.Extractor` and one package per library, under the reserved `GitHubNext.Projections` prefix | the `.nupkg` files attached to the release, added as a local folder source                                                                                        | nuget.org once approved, first, with trusted publishing (OIDC)                                                                                                           |
| Maven     | `com.githubnext.projections:extractor` and one artifact per library                                                | the artifacts attached to the release, as a file repository                                                                                                       | Maven Central once approved, first: the `com.githubnext` namespace verified by DNS TXT on githubnext.com, GPG-signed artifacts, sources and javadoc jars, a Portal token |

GitHub Packages isn't a channel: it needs authentication even to read public
packages, so a team couldn't add a dependency without a token.

### Extractor names

Extractors are named under the same GitHub-owned namespaces as the SDKs. We
don't assume we can get a general-sounding name such as an `@projections` scope
or a `projections` organization, so no package uses one. SwiftPM and Composer
version a whole repository by its Git tags, so each Swift or PHP extractor gets
a mirror repository of its own, tagged with the extractor's versions, apart from
the SDK's mirror, which follows the CLI's:

| Registry | An extractor's name                                                                                       | For example                                                  |
| -------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| npm      | `@githubnext/projections-<ecosystem>`                                                                     | `@githubnext/projections-prisma`                             |
| NuGet    | `GitHubNext.Projections.Extractors.<Name>`                                                                | `GitHubNext.Projections.Extractors.DotnetServices`           |
| Maven    | `com.githubnext.projections:<ecosystem>`                                                                  | `com.githubnext.projections:spring`                          |
| PyPI     | `githubnext-projections-<ecosystem>`                                                                      | `githubnext-projections-django`                              |
| RubyGems | `githubnext-projections-<ecosystem>`                                                                      | `githubnext-projections-rails`                               |
| Hex      | `githubnext_projections_<ecosystem>`                                                                      | `githubnext_projections_phoenix`                             |
| Composer | `githubnext/projections-<ecosystem>`, from a mirror repository of its own                                 | `githubnext/projections-laravel`                             |
| Go       | a module path under `github.com/githubnext/projections/packages/extractors`, tagged with its own versions | `github.com/githubnext/projections/packages/extractors/gorm` |
| SwiftPM  | a mirror repository of its own in the `githubnext` organization                                           | `githubnext/projections-swift-api`                           |

Each registry gets a `publish-<registry>.yml`, dispatched by the release at its
tag after approval and inert until configured, as `publish-npm.yml` is, so its
trusted publishing policy names one workflow. The mirror repositories are
created only when the Swift or PHP SDK starts; until then nothing syncs. Every
package is also attached to the GitHub release with a `.sha256`, so the
release's attestation covers it.

### Consumption in our own builds

Our builds install through packagefeedproxy.microsoft.io (`.npmrc`,
`nuget.config`, `PIP_INDEX_URL` in CI; Maven moves to
`https://packagefeedproxy.microsoft.io/maven/` once it is live, as
[CONTRIBUTING](../../../CONTRIBUTING.md#package-sources) plans). Two rules
follow:

- **We never consume our own SDK packages from a registry.** The proxy serves
  only versions about a week old, so a release could never test what it just
  published. Our tests, examples and the conformance suite use the SDKs from the
  workspace (project references, path dependencies, `replace`). The release
  proof installs each package from its release asset (a local NuGet or Maven
  folder, a wheel file), as it does the npm tarball today.
- **Each SDK's core depends on its language's standard library alone**, as the
  Go SDK does: `System.Text.Json` in .NET, `json` in Python, Ruby and PHP,
  Foundation in Swift. Java has no JSON parser in the JDK, so its core carries a
  small strict reader of its own, which it needs anyway to reject duplicate keys
  and unsafe numbers as the Engine does. Elixir's does too: its `JSON` arrived
  in 1.18, past the oldest Elixir still supported
  ([the Elixir SDK](../../../packages/extractors/sdk-elixir/README.md#why-it-is-built-this-way)).
  A team adding an SDK then fetches nothing new, and the ecosystems the proxy
  doesn't serve (Go, Cargo, RubyGems, Hex, Composer, SwiftPM) need nothing from
  it.

## Built from public parts: the rule and its gate

### A C# extractor

An invented example. Larkspur's services are registered in modules, each class
marked `[LarkspurModule("billing")]`; a review should show which module a
changed registration belongs to. The team writes a local extractor that adds a
stage of its own to `dotnet-di`'s default pipeline. This is a sketch of the API
phase 1 proposes:

```csharp
using GitHubNext.Projections.Extractors.DotnetServices;

return DotnetServices.Main(options =>
    DotnetServices.Defaults(options).After(DotnetServices.StageDependencies, LarkspurModules()));

static Stage<ServicesContext> LarkspurModules() => new("larkspur/modules", context =>
{
    foreach (var registration in context.Registrations)
    {
        if (context.Model.Type(registration.Implementation)?.Attribute("Larkspur.Composition.LarkspurModuleAttribute") is not { } module) continue;
        var name = module.Argument(0);
        var id = context.Graph.Add(new Node($"module:{name}", "module", name));
        context.Graph.Connect("contains", id, registration.Id);
    }
});
```

The default pipeline starts with the `ReadModel` stage, which builds the project
and runs the prebuilt helper (shipped inside the package) in its own process,
and reads its JSON into the typed `ServiceModel` in the context; the helper and
its JSON are the package's own. The team's project references
`GitHubNext.Projections.Extractors.DotnetServices` at a version its lock file
pins.

A prepare step in the repository's environment file builds it
(`{"id": "larkspur-projections", "run": ["dotnet", "build", "-c", "Release", "tools/Larkspur.Projections"], "key": ["tools/Larkspur.Projections/**"]}`),
since extractors run without the network and the protocol's stdout must hold
only the extraction: `dotnet run` would build first, and MSBuild's output could
reach stdout before the SDK's entry point controls it. The definition then runs
the built assembly directly, with the repository's own .NET:

```json
{
  "id": "services",
  "extractor": {
    "command": ["dotnet", "tools/Larkspur.Projections/bin/Release/net10.0/Larkspur.Projections.dll"],
    "sources": ["tools/Larkspur.Projections"]
  },
  "renderer": "dependency-injection",
  "inputs": {"project": "src/Billing.Api/Billing.Api.csproj"},
  "execution": {
    "environment": ["HOME", "DOTNET_ROOT", "NUGET_PACKAGES"],
    "prepare": ["larkspur-projections"]
  }
}
```

### Changes to the design doc

[The design for built-ins](../built-ins-from-public-parts.md) changes in five
places:

- **Built-ins become versioned extractors**, bundled or in their ecosystem's
  packages, and the rule applies inside each: its library is the stages it
  exports, and its default is a short pipeline a team composes with stages of
  its own anywhere
  ([a pipeline of named stages](#an-extractor-is-a-pipeline-of-named-stages)).
- **The library** may be a package of any SDK registered in `.sdks/` that passes
  the pipeline tier, not only a Go package, a Rust crate or an SDK export.
- **The entry**: a bundled extractor's entry is a Rust crate, as now; a
  published extractor's entry is its package's program, which runs its default
  pipeline, within the same 300 lines.
- **Moved libraries**: when an integration moves out, the Rust library it
  replaces is removed in the same release (see below).
- **Inputs** become the options schema an extractor declares, which core
  validates, and stay sugar over its stages. Whether one accepts an expression
  is the extractor's own design.

### The SDK registry

`.sdks/<language>.yaml` declares each SDK, as `.built-ins/` declares each
built-in: its root, packages and published names, manifest, how to build and
test it, its conformance driver, the tiers it passes and its gate adapter.
`tools map`, `tools test`, `tools check --only <language>`,
`extractor-sdks.test.mjs`, the conformance runner and the gate all read it, so
adding an SDK is one file plus its code, not edits across the tools.

### Teaching the gate new languages

`check-built-ins` reads each language with code of its own today: `go.mjs`,
`rust.mjs`, `conformance-go.mjs`, `conformance-rust.mjs` and the TypeScript
compiler for scripts. Phase 0 makes that an adapter interface,
`check-built-ins/languages/<language>.mjs`, with Go, Rust and TypeScript moved
into it without a change in what they report:

| Hook                  | Decides                                                                                      |
| --------------------- | -------------------------------------------------------------------------------------------- |
| `libraryKind`         | whether a path is this language's library (a `.csproj`, `pom.xml`, `pyproject.toml`, …)      |
| `libraryProblems`     | (a): published by a registered SDK, documented, exports something, not internal              |
| `entryProblems`       | (b): imports only the library, the SDKs and its runtime; at most 300 code lines              |
| `conformanceEvidence` | (c): a test case uses the composition through the library's import, in code a test case runs |

Each adapter reads source without the language's toolchain, so
`tools check --fast` stays fast and runs on machines without .NET or a JDK. That
makes it an approximation where the build evaluates more than the files say. For
C#, the adapter reads the project file's `ProjectReference` and
`PackageReference` items, and `using` directives and test attributes (`[Fact]`,
`[Theory]`, `[Test]`) with a small lexer that skips comments and strings, as the
Rust and Go adapters do. MSBuild can add references through
`Directory.Build.props`, targets and imports, under properties and conditions,
so the project file alone isn't the reference set. The .NET job therefore also
checks the references MSBuild evaluates for each entry project
(`dotnet msbuild -getItem:ProjectReference -getItem:PackageReference`) against
the same allowed list, and the gate checks that this test exists. Each later
language's job does the same with its build tool's evaluated dependencies.

### Built-ins that move out

Under [integrations as extractors](#integrations-as-extractors), every
integration for a code ecosystem moves out to an extractor in its ecosystem's
language, one at a time. The Rust libraries they leave behind include three that
shipped stable in 0.7.0 over a helper (`dotnet-services`, `spring-beans` and
`python-api`) and the Rust readers of source (`jpa`, `go-orm`, `django`,
`django-models`, `rails-routing`, `active-record`, `phoenix-routing`, `ecto`,
`laravel-routing`, `laravel-database`, `php-api`, `swift-api`, `nestjs-routing`,
`drizzle` and `aspire`). `efcore`
([#1185](https://github.com/githubnext/projections/pull/1185)) would join them
if it shipped first.

**Each stays only until its extractor ships, and is removed in that same
release.** There is no long-term support and no parallel maintenance:

- Most first ship stable in 0.7.0, so there are no real dependents yet.
- Projections is at 0.x, where a release may change an extractor's API.
- Keeping both would double the maintenance of every stage, and split where
  teams look for the library.

Until then:

- Each is **provisional**: its README and crate documentation say it will move
  to an extractor in its ecosystem, so a team that builds on it knows its code
  will be ported.
- `efcore-schema`'s Rust library (#1185) and the library for `dotnet-public-api`
  are **held**, so neither ships a Rust library that phase 1 would remove.
- New built-ins for a code ecosystem start on that ecosystem's SDK. For Ruby,
  Elixir, PHP and Swift, whose SDKs are in progress, and for any ecosystem whose
  SDK isn't released yet, they start with an issue, as
  [#1217](https://github.com/githubnext/projections/pull/1217)'s interim
  guidance says, never as a new Rust source reader
  ([0018](../../../.decisions/0018-integrations-as-extractors.md)).

The release that removes one says so as a behavior change, with a migration
note: the package that replaces it, its stage names beside the Rust ones, and
its README's Extending example ported, giving the same extraction. A definition
that names a built-in that moved out fails with a report that names the package
to add. The extractor's own extraction doesn't change.

How a moved extractor reads its source is its choice: the ecosystem's own tools
where they exist, or a port of today's Rust reader. The Ruby, Elixir and JPA
readers are thousands of lines each, so those moves are the largest.

**Bundled extractors keep their Rust libraries**: `kubernetes`, `terraform-*`,
`github-actions`, `openapi`, `arm`, `tetragon`, `graphql`, `sql-ddl`,
`rust-api`, the `*-dependencies` libraries and the repository built-ins'. That
is their home under this proposal, not a stopgap, and a team's code over one of
them is a local Rust extractor.

After phase 1, `dotnet-di` is a C# extractor. Until its package publishes to
NuGet, its Rust crate stays as a thin bridge that runs it and the CLI bundles
both
([0102](../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)).
Once it publishes, it has no Rust crate: its entry in `.built-ins/` names the C#
library
(`packages/extractors/sdk-dotnet/Projections.Extractors.DotnetServices`), its
entry (`packages/extractors/sdk-dotnet/cmd/DotnetDi/Program.cs`), its default
pipeline (`DotnetServices.Defaults`) and its conformance test
(`packages/extractors/sdk-dotnet/test/DotnetServices.Tests/ExtendTests.cs`), and
no runtime crate.

## Conventions: options, then code

Most conventions a team adds to a built-in don't need code: a custom kind that
behaves like a known one, a field path that holds a reference, an annotation
that names an owner, a macro that is an alias for a scope. Writing each of them
as a stage makes every team that has one write code, in the extractor's
language, and run it with `--trust`. So conventions come at two levels, and a
team uses the first that can say what it means:

1. **Options**, in the definition's `inputs`: no code, and no `--trust` beyond
   what the extractor itself needs. Each extractor declares its options' JSON
   Schema, and core validates a definition against it, so an editor completes
   and checks them, and a definition with an unknown option fails to load,
   naming it. Several built-ins already have options of this kind (see
   [every built-in by what it needs](#every-built-in-by-what-it-needs)). Inside
   the extractor, an option stays sugar over a stage a team could write.
2. **Code**: a local extractor, for a convention that joins across items, reads
   another file in the repository, follows calls, needs state, or needs facts
   the extraction doesn't hold. It is an extractor in the repository that
   composes a published extractor's stages with its own
   ([a pipeline of named stages](#an-extractor-is-a-pipeline-of-named-stages)).
   It needs `--trust`, and is written in that extractor's language.

**Options are data, with no expression language.** A computed name, a condition
or a value from two fields is a stage in the team's own language, not an
expression in an option: one way to customize beyond data, in a language the
team already uses
([0100](../../../.decisions/0100-how-a-built-in-is-customized.md), which removes
the CEL hooks `prisma-schema` and `go-orm-schema` once took, and the Rust SDK's
`hooks` feature, [#1256](https://github.com/githubnext/projections/pull/1256)).
CEL stays the expression language of
[comparators](../../contracts/comparisons.md) and
[structural rules](../../contracts/structural-rules.md).

A team that outgrows one option writes that one as a stage in its local
extractor and keeps the rest, since the extractor's stages take the same
options. Options are part of the definition, so its digest covers them.

Options can share a vocabulary where extractors share a model. Tetragon's
`WorkloadKind` and Kubernetes' workloads are the same convention (a kind and
where its pod template is), so both extractors declare the same `workloads`
schema, published as a fragment an extractor's options schema can reference; the
database schema extractors share `naming`, and the public API extractors share
`exclude` and `mark`. A shared fragment is an agreement between extractors, not
something core interprets. Today's built-ins share one `inputs.conventions`
shape ([conventions](../../contracts/conventions.md)); it's how those built-ins
agree, not a separate level.

## Built-ins that read configuration

Several built-ins read a configuration format, not a programming language:
`kubernetes-resources`
([#1157](https://github.com/githubnext/projections/pull/1157), open, with its
library in the Rust crate `projections-extractor-kubernetes`),
`github-actions-jobs`, `terraform-infrastructure`, `terraform-modules`,
`openapi-spec`, `azure-what-if` (its library `arm` in
[#1200](https://github.com/githubnext/projections/pull/1200), open),
`tetragon-policies` (its library `tetragon` in
[#1201](https://github.com/githubnext/projections/pull/1201), open) and
`aspire-app-model`. Under
[integrations as extractors](#integrations-as-extractors) they are bundled
extractors in Rust: their formats belong to no programming language, so there's
no ecosystem language to write them in, and no ecosystem package manager to
install them with. Their conventions are options, so a team's rare code is a
local Rust extractor that composes the bundled extractor's stages.
`aspire-app-model` is the exception: AppHosts are C#, so it moves out to a C#
extractor ([0018](../../../.decisions/0018-integrations-as-extractors.md)) and
stays bundled until then.

### What their conventions look like

Every one of these libraries' `## Extending` examples, read from the code, is a
declarative convention written as a Rust stage:

| Built-in (library)                              | Its Extending example                                                                               | What the stage really says                   |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `kubernetes-resources` (`kubernetes`)           | a `VaultSecret`'s `spec.target` refers to a Secret; the `example.com/owner` annotation is a field   | a field path is a reference; a field is data |
| `tetragon-policies` (`tetragon`)                | `Microservice` runs pods from `spec.pod` (`WorkloadKind::new`); an owner annotation is a field      | a custom kind is a workload; field is data   |
| `azure-what-if` (`arm`)                         | the `keyVault` tag names the vault a resource reads; property names with `pepper` hold secrets      | a tag is a reference; a word means secret    |
| `terraform-infrastructure` (`terraform-plan`)   | the `team` tag is the resource's owner                                                              | a field is data                              |
| `terraform-modules` (`terraform-configuration`) | names ending `_dsn` hold secrets (`database.secret`, over `sensitive_name`)                         | a name pattern means secret                  |
| `openapi-spec` (`openapi`)                      | operations marked `x-internal: true` are left out; `x-audience` is an attribute                     | a selector excludes; an extension is data    |
| `github-actions-jobs` (`github-actions`)        | a job calling `shop/platform/.github/workflows/deploy.yml@…` is "Deploy to" its `environment` input | a selector relabels; an input is data        |
| `aspire-app-model` (`aspire`)                   | `AddAcmeBus` is a `broker`, `AddAcmeLedger` a `database-server` (`model.kinds.define`)              | a method name maps to a kind                 |

None of them needs a loop the reader has to follow, and `openapi-spec` already
has the declarative form for one of them: `inputs.extensions` keeps named `x-`
extensions as attributes.

### An example of each

Invented examples for `kubernetes-resources`.

**Options.** The platform runs Argo Rollouts, so a `Rollout` is a workload whose
pod template is `spec.template`, like a Deployment's. A `VaultSecret` creates
the Secret its `spec.target` names. The `larkspur.dev/team` annotation is each
resource's owner, and `app.kubernetes.io/part-of` groups resources. These are
options the Kubernetes extractor declares:

```json
{
  "inputs": {
    "paths": ["deploy/**/*.yaml"],
    "conventions": {
      "workloads": [{"group": "argoproj.io", "kind": "Rollout", "podTemplate": "spec.template"}],
      "references": [{"kind": "VaultSecret", "path": "spec.target", "to": {"kind": "Secret"}}],
      "fields": {"owner": {"annotation": "larkspur.dev/team"}},
      "groups": {"label": "app.kubernetes.io/part-of"}
    }
  }
}
```

**Code.** Larkspur's service catalog, `catalog/services.yaml`, maps each service
to its on-call rotation. A review should show the rotation that owns a changed
Deployment. That joins manifests with a file that isn't a manifest, so it's a
local Rust extractor over the Kubernetes library. A sketch on the library's API,
with `Catalog` and its `parse` the team's own:

```rust
use projections_extractor_kubernetes::{STAGE_ACCESS, Stage, collect, defaults};

fn rotations(catalog: Catalog) -> Stage {
    Stage::new("larkspur/rotations", move |cluster| {
        for resource in &mut cluster.resources {
            let Some(object) = &resource.object else { continue };
            let service = object.value["metadata"]["labels"]["app.kubernetes.io/name"].as_str();
            if let Some(rotation) = service.and_then(|service| catalog.rotation(service)) {
                resource.entity["data"]["rotation"] = rotation.into();
            }
        }
        Ok(())
    })
}

fn main() -> std::process::ExitCode {
    projections_extractor_sdk::main("rotations", |cx| {
        let catalog = Catalog::parse(&cx.read_source("catalog/services.yaml")?)?;
        collect(cx, |options| defaults(options).after(STAGE_ACCESS, [rotations(catalog)]))
    })
}
```

It reads the catalog through the request's context, so each side of a comparison
reads its own revision's catalog.

### What would move, built-in by built-in

From the public state each library's stages change today. "Code" is what stays
code; "With an expression" is what an option could say only if the extractor
chose to accept an expression for it, and is code otherwise.

| Built-in                   | Options                                                                                                                                                                                        | With an expression                                     | Code (Rust)                                                                        |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| `kubernetes-resources`     | custom workload kinds and their pod template paths; references by field path (`Cluster::refer`); annotation or label fields; groups by label; excluded kinds (`Cluster::remove`); secret names | a computed reference target; an exclusion predicate    | joins across objects or with other files; new relationship kinds over many objects |
| `tetragon-policies`        | workload kinds (`WorkloadKind`), shared with Kubernetes; owner annotations                                                                                                                     | which workloads a selector covers, beyond labels       | rarely                                                                             |
| `azure-what-if`            | secret words (`secrets.words`); references from a tag to a resource type by name (`lookup`)                                                                                                    | a reference target computed from several tags          | rarely                                                                             |
| `terraform-infrastructure` | data fields from attribute paths (`values.tags.team`); references from attribute paths; grouping by tag or module                                                                              | an owner from several tags                             | rarely                                                                             |
| `terraform-modules`        | secret names (`database.secret`, as words and suffixes over `sensitive_name`); module source classes                                                                                           | a secret predicate over the name                       | rarely                                                                             |
| `openapi-spec`             | kept extensions (`inputs.extensions`, today); exclusion by extension value                                                                                                                     | an exclusion or attribute predicate over a declaration | rarely                                                                             |
| `github-actions-jobs`      | labels and data for jobs calling a reusable workflow (`uses()` prefix, `with()` inputs)                                                                                                        | a label built from inputs                              | rarely                                                                             |
| `aspire-app-model`         | method names to kinds (`model.kinds.define`)                                                                                                                                                   | rarely needed                                          | rarely: an integration whose resources depend on its code                          |

Secret names in every row become one entry in #1179's shared `Redaction` rules
rather than a convention per built-in.

### Where option B fits

[Option B](#option-b-post-processing-in-any-language) sees only the finished
extraction. For configuration that's enough to relabel, group and add data the
built-in already copied, but not to make a `Rollout` a workload: the built-in
never looked inside it, so its references to ConfigMaps and Secrets were never
added and aren't in the output. Options do that inside the extractor, without
code, so option B mattered less for configuration than for languages.

## Every built-in by what it needs

What each built-in's conventions need, read from its inputs, its library's
stages and its README's `## Extending` example, or, for a built-in still
`pending` or in an open pull request, from its model. "Existing" names the
inputs that are convention options today: inputs that change what is built, not
only which files or packages are read. "Code" names what only code can say, and
in which language.

"Options" includes conventions that need an expression: a naming strategy, a
statement whose effect depends on its arguments, a decorator or a macro whose
routes depend on its arguments. Whether an extractor offers an expression option
for one, or leaves it to code, is that extractor's design.

### Dependencies

All nine are `pending` on `main`, with pull requests open that build them from
public libraries ([#1169](https://github.com/githubnext/projections/pull/1169),
[#1191](https://github.com/githubnext/projections/pull/1191),
[#1194](https://github.com/githubnext/projections/pull/1194),
[#1202](https://github.com/githubnext/projections/pull/1202),
[#1206](https://github.com/githubnext/projections/pull/1206),
[#1207](https://github.com/githubnext/projections/pull/1207),
[#1208](https://github.com/githubnext/projections/pull/1208),
[#1210](https://github.com/githubnext/projections/pull/1210) and
[#1212](https://github.com/githubnext/projections/pull/1212)). Their conventions
are which packages are the team's own (a name prefix, a scope, a registry, a
source), how they group and who owns them.

| Built-in                     | Needs   | Existing | Conventions                                    |
| ---------------------------- | ------- | -------- | ---------------------------------------------- |
| `bundler-dependencies`       | options | none     | internal gems by source or name prefix; groups |
| `cargo-dependencies`         | options | none     | internal crates by registry or name prefix     |
| `composer-dependencies`      | options | none     | internal packages by vendor                    |
| `go-dependencies`            | options | none     | internal modules by path prefix                |
| `mix-dependencies`           | options | none     | internal packages by organization or source    |
| `nuget-dependencies`         | options | none     | internal packages by ID prefix or feed         |
| `python-dependencies`        | options | none     | internal packages by index or name prefix      |
| `swift-package-dependencies` | options | none     | internal packages by URL host                  |
| `workspace-dependencies`     | options | none     | internal packages by scope; workspace groups   |

### Repository and size

| Built-in                  | Needs   | Existing   | Conventions                                           |
| ------------------------- | ------- | ---------- | ----------------------------------------------------- |
| `code-statistics`         | options | none       | which files are tests, generated or vendored, by glob |
| `repository-map`          | options | none       | groups by path                                        |
| `scip-file-references`    | options | none       | groups of files; references to leave out              |
| `xcode-modules`           | options | none       | modules that are the team's own                       |
| `openrewrite-data-tables` | options | `detail`   | recipes to group                                      |
| `command-output`          | none    | `commands` | the commands are the team's own already               |
| `renderer-scenarios`      | none    | none       | development input                                     |

### Configuration

From [built-ins that read configuration](#built-ins-that-read-configuration).

| Built-in                             | Needs                | Existing            | Code (Rust)                                                             |
| ------------------------------------ | -------------------- | ------------------- | ----------------------------------------------------------------------- |
| `kubernetes-resources` (#1157, open) | options; rarely code | none                | joins across objects or with other files                                |
| `tetragon-policies`                  | options              | none                | rarely                                                                  |
| `azure-what-if`                      | options              | none                | rarely                                                                  |
| `terraform-infrastructure`           | options              | none                | rarely                                                                  |
| `terraform-modules`                  | options              | none                | rarely                                                                  |
| `openapi-spec`                       | options              | `extensions`        | rarely                                                                  |
| `github-actions-jobs`                | options              | none                | rarely                                                                  |
| `github-agentic-workflows`           | options              | `groups`, `classes` | none seen                                                               |
| `aspire-app-model`                   | options; rarely code | none                | an integration whose resources depend on its code; C# once it moves out |

### Database schemas

| Built-in                      | Needs                | Existing                           | Conventions, and what needs an expression or code                                                                                                                                                                                                     |
| ----------------------------- | -------------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prisma-schema`               | options              | none                               | documentation tags (`/// @pii`, `/// @audited`) as data, the Extending example                                                                                                                                                                        |
| `go-orm-schema`               | options              | `inferForeignKeys`                 | GORM's `NamingStrategy{TablePrefix}`, the Extending example, is a prefix                                                                                                                                                                              |
| `jpa-schema`                  | options              | `naming` (JPA or Spring Boot)      | a table prefix, the Extending example, is an option; a custom `PhysicalNamingStrategy`'s rule, such as join table names ([#1167](https://github.com/githubnext/projections/pull/1167)), needs an expression: a function from logical to physical name |
| `rails-schema`                | options              | `inflections`                      | a gem's statement such as `create_hypertable`, kept as data, and foreign keys a column name implies (`created_by_id`), both from the Extending example, are options; a statement whose effect depends on its arguments needs an expression            |
| `ecto-schema`                 | options              | none                               | `soft_delete()`, which adds a fixed `deleted_at`, is an option; `money :name`, two columns named from its argument, needs an expression                                                                                                               |
| `django-schema` (#1174, open) | options              | none                               | the helper imports the models, so Django has already resolved abstract bases and mixins; conventions are field classes and options as data                                                                                                            |
| `django-migrations`           | options; rarely code | `fields`, `userModel`, `swappable` | custom field classes are mapped today (`fields`); a custom operation, such as the Extending example's `CreateAuditTrigger`, needs an expression when its arguments say what it adds, and Python code when only running it would                       |
| `efcore-schema` (#1185, open) | options              | none                               | the facts #1185 gathers (value converters, attributes, shadow properties, query filters, annotation keys) as data or groups                                                                                                                           |

The rare cases for code the first review named don't apply where the built-in
reads the result rather than the source: `rails-schema` reads `db/schema.rb` or
`structure.sql`, in which concerns don't appear, and `django-schema` reads the
models Django built, abstract bases included.

### Public APIs

| Built-in                       | Needs   | Existing | Conventions                                                                                                                             |
| ------------------------------ | ------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `typescript-public-api`        | options | none     | JSDoc tags (`@internal`, `@beta`) and generated files, which the library's convention utilities already read                            |
| `python-public-api`            | options | none     | subpackages to leave out (the Extending example's `experimental`); decorators as marks, with an expression when it depends on arguments |
| `go-public-api`                | options | none     | the published packages; `exp/` as experimental, the Extending example                                                                   |
| `swift-public-api`             | options | none     | a leading underscore as not API, the Extending example                                                                                  |
| `rust-public-api`              | options | none     | `#[doc(hidden)]` and feature-gated items as marks                                                                                       |
| `dotnet-public-api` (pending)  | options | none     | attributes such as `[EditorBrowsable(Never)]` and `[Experimental]` as marks                                                             |
| `php-public-api` (#1177, open) | options | none     | `@internal` docblocks and namespaces                                                                                                    |

### Routes

| Built-in                       | Needs         | Existing      | Conventions                                                                                                                                                                                                           |
| ------------------------------ | ------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rails-routes`                 | options, code | `inflections` | `health_check`, a fixed route, is an option; `api_version N do … end`, a scope whose path, module and names come from its argument, needs an expression; routes a helper generates by looping over data are Ruby code |
| `phoenix-routes`               | options, code | none          | `health_check` and `admin_scope path do … end`, a scope with fixed pipelines, are options; a macro whose routes depend on its arguments needs an expression; a macro that generates routes from data is Elixir code   |
| `laravel-routes` (#1183, open) | options, code | none          | the same three kinds, in PHP                                                                                                                                                                                          |
| `laravel-schema` (#1183, open) | options       | none          | as `rails-schema`                                                                                                                                                                                                     |

### Dependency injection

For `dotnet-di`, `spring-di` and `nestjs-di`, the container has already run
every registration, so whatever a team's helpers register is in the facts, and
the common conventions (an attribute or annotation that puts a service in a
module, a factory known to depend on a service) are options. `effect-di` is
different: it reads the project's syntax and types with its compiler and runs
nothing, so wiring behind runtime branches or layers that functions build is
missing from its facts, as its README says, and conventions there are more often
code. What a team means by a decorator, a keyed resolution rule or a factory
that builds several services is code, so code is more common here than anywhere
else.

| Built-in    | Needs         | Existing                            | Code                                                                                |
| ----------- | ------------- | ----------------------------------- | ----------------------------------------------------------------------------------- |
| `dotnet-di` | options, code | none                                | factories and decorators; C#. The Extending example's modules are options           |
| `spring-di` | options, code | `profiles`, `properties`, `include` | custom conditions and factory beans; Java                                           |
| `nestjs-di` | options, code | none                                | dynamic modules; TypeScript, whose SDK exists                                       |
| `effect-di` | options, code | none                                | layers its static analysis can't see, built by the team's own functions; TypeScript |

### Request flows

| Built-in           | Needs         | Existing               | Code                                                                                                                                                                                                          |
| ------------------ | ------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `go-request-flows` | options, code | `flagChecks`, `detail` | entry points that aren't routes (tools dispatched by a `switch` on constants, as in [the motivating example](../built-ins-from-public-parts.md#why)), path dispatch, injected functions; Go, whose SDK exists |

### What it says about the order

Of the 46 built-ins (the 45 on `main` and `kubernetes-resources`), 37 need only
options, two need no conventions (`command-output`, `renderer-scenarios`), and
seven need code regularly: the four dependency injection built-ins,
`go-request-flows`, `rails-routes` and `phoenix-routes`. Among the 37, a few
name rare code: joins across objects in the configuration built-ins, an Aspire
integration's code, and a `django-migrations` operation only running it
explains. The first review's conclusion holds: code concentrates in dependency
injection, request flows and route DSLs. Two of its examples don't apply, as the
database section says.

What that means for the SDKs:

- **Options reach the most teams for the least work**, and need no new SDK,
  since each extractor declares its own. They can ship alongside phase 1,
  built-in by built-in.
- The languages code is needed in, excluding Go and TypeScript, whose SDKs
  exist: **C#** (`dotnet-di`), **Java** (`spring-di`), **Ruby**
  (`rails-routes`), **Elixir** (`phoenix-routes`), then **PHP**
  (`laravel-routes`) and, rarely, **Python** (`django-migrations`). That's where
  a team's code conventions concentrate, but it doesn't set the order: every
  ecosystem's built-ins move, and the Ruby, Elixir, PHP and Swift SDKs come
  beside Java.
- When an ecosystem's SDK arrives, its integrations move out to it one at a
  time, schemas and public APIs included, even where their conventions are only
  options: an extractor is written in its ecosystem's language. Configuration's
  rare code is a local Rust extractor, so it needs no SDK.

## Option B: post-processing in any language

Status: **withdrawn** (2026-12-20). It was held, to avoid too many ways to do
the same thing, and is now ruled out: no extractor runs downstream of another
([extractors are self-contained](#extractors-are-self-contained)).

It was an alternative, or a complement, to per-language libraries: a transform
that ran over a built-in's finished extraction, in any language, typed by our
schemas. A custom extractor would have named the built-in under
`extractor.upstream`, which is removed
([extractor composition](../extractor-composition.md)), received its extraction
and returned it changed, with an SDK helper (`Transform(name, func)`) and a
preservation check on top.

Its limits stand as reasons too:

- **It saw only the output.** Facts the built-in gathered and didn't build into
  items (an attribute's arguments, a `switch`'s constants, an unexported type)
  were gone, so a convention that needed them couldn't be written.
- **It couldn't change what the built-in found.** A new entry point that reach
  should follow, a custom kind whose references should be added, or a naming
  strategy that changes physical table names all happen inside the stages.

A convention that needs code is a stage in a local extractor that composes the
built-in's stages, in the built-in's language
([conventions](#conventions-options-then-code)).

## Order of work

Each phase is a series of pull requests. Every phase ends with the built-ins'
extractions unchanged on their fixtures (the extraction documents compared
before and after), `npm run check:built-ins` passing, and the full
`tools check`.

### Phase 0: one contract for the SDKs we have

Deliverables:

- `packages/schemas/src/sdk.ts` and
  `packages/schemas/fixtures/sdk/contract.json`: the constants, limits, codes,
  messages and concept names.
- `tools/sdkgen/`: the intermediate model and emitters for Rust, Go, Python and
  TypeScript, registered in `generated.ts` (`needs: []`, `fix: true`), replacing
  `token-weights.mjs`. Go's protocol types become generated, keeping their
  names; their methods stay hand-written in other files. The Rust SDK gains a
  generated, typed `schema` module beside its `Value` API, without breaking it,
  adopted incrementally: new or touched built-ins use it, with no migration of
  the rest at once. The concept table in the extractor contract is generated.
- The conformance suite: the families, `gaps.json`, the driver protocol, drivers
  for Rust, Go, TypeScript and Python, and `tools test sdk-conformance` in CI.
  `drift_test.go` is replaced by the `round-trip` and `contract` families;
  `conformance_test.go`'s cases move into the `protocol` family.
- Shared stage primitives
  ([a pipeline of named stages](#an-extractor-is-a-pipeline-of-named-stages)): a
  generic `Pipeline` in the Rust SDK (its shared state is named `State`, beside
  the extractor's `Context`), adopted by the 17 Rust libraries, and a Go package
  adopted by `requestflows` and `publicapi`. Both reject duplicate names, the
  tightening the stage contract proposes; a missing name keeps failing when it
  runs, as their users' code expects. A shared preservation harness in the Rust
  SDK's `testing` feature and in Go.
- The gate's language adapters (Go, Rust, TypeScript), with the same output, and
  `.sdks/` with four files: Rust, Go, TypeScript, and Python, whose entry names
  the runner's module (`packages/cli/python/projections`), its driver and its
  tiers (core and tokens) without publishing a package, so the conformance
  runner finds it.
- #1179's phase 1 follow-up for the other SDKs (every error a failure report),
  landing with its `failures` cases.

Checks:

- `tools generated` reports nothing stale, and `tools fix` regenerates
  everything without a toolchain.
- `tools test sdk-conformance` passes, for each of the four SDKs, the families
  of the tiers it declares: Rust, Go and TypeScript every tier they implement
  today, and Python core and tokens (it has no generated values, processes or
  stages, which phase 0 doesn't add). `gaps.json` has no more entries than
  `notApplicable` and the Rust exemptions have today.
- `extractor-sdks.test.mjs` passes against the generated table.
- `check-built-ins.test.mjs` passes unchanged.

### Every built-in through the protocol

The first step of the migration, beside phase 0. Deliverables:

- Every built-in runs through the extractor protocol in process: the CLI hands
  it the request a published extractor would get and reads back an extraction,
  with nothing else passing between them.
- Each built-in has a version of its own, starting at the CLI's, recorded in
  each extraction it returns.
- Each built-in declares its options' JSON Schema, and core validates a
  definition against it when it loads.
- The extractor contract documents the protocol's version, the extraction
  format's, and the rule that an extractor's major version, not core's, moves
  when its ecosystem breaks.

Checks: every built-in's extractions are unchanged on its fixtures, apart from
the version they record; a definition with an unknown or ill-typed option fails
to load, naming it.

### Phase 1: the .NET SDK and its libraries

The first integrations to move to their ecosystem's language, and out of the CLI
once their packages publish to NuGet. Deliverables:

- `packages/extractors/sdk-dotnet/`: `GitHubNext.Projections.Extractor` (core,
  paths and processes, generated values, tokens, pipeline) and
  `GitHubNext.Projections.Extractor.Testing`, targeting `net10.0`, with the BCL
  alone (the helper keeps whatever target it needs to load older applications);
  its C# emitter in `tools/sdkgen`; its conformance driver.
- `tools` support: a .NET unit in the package map, `tools test`,
  `tools check --only dotnet` (`dotnet format --verify-no-changes`, warnings as
  errors), a CI job with the pinned SDK restoring through the proxy.
- The C# extractors: `GitHubNext.Projections.Extractors.DotnetServices`,
  `.EfCore` and `.PublicApi`, each with its own version, public stages and the
  context's types (`ReadModel`, which builds the project, runs the prebuilt
  helper in its own process and reports their failures, ported from
  `dotnet-support`'s `toolchain.rs`, `failure.rs` and `output.rs`, and the
  stages that turn its model into items), a short default `Extract` and `Main`,
  its options schema, an `## Extending` README section and an xUnit conformance
  test.
- The helper's JSON: the [facts](../../contracts/facts.md) document
  [#1289](https://github.com/githubnext/projections/pull/1289) specified, kept
  as the extractors' private format. It moves out of the published schemas into
  the .NET SDK, and needs no compatibility gate.
- The three built-ins move to C#, one at a time, `efcore-schema` first. Until
  their packages publish to NuGet, the CLI keeps shipping them behind their
  existing Rust entries, which run the prebuilt C# extractor, so no definition
  changes
  ([0102](../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)).
  Once the packages publish, they move out: the CLI no longer ships them or the
  helper, and a definition names the extractor, whose package the team
  references. They require a .NET 10 runtime from this release, where the helper
  alone needed .NET SDK 8.0.100 or newer. Their READMEs and the changelog say
  so, and on a machine without it they fail with a report that names the
  requirement. `dotnet-public-api` leaves `pending`.
- `dotnet-services` removed in the same release, with its migration note and its
  Extending example ported to C#. `efcore-schema` and `dotnet-public-api` become
  composable for the first time, in C#.
- The gate's C# adapter and `.sdks/dotnet.yaml`.
- The `.nupkg` files attached to the release, and the release proof building an
  extractor from those assets offline; `publish-nuget.yml` with trusted
  publishing, inert until registry approval.
- A C# column in the concept table, a "Write an extractor in C#" guide and a
  `projections init` C# starter, beside the Go, Node, Python and Swift ones.

Checks:

- The .NET SDK passes every tier of the suite.
- The opt-in native .NET suite gives byte-identical extractions for every
  fixture of the three built-ins, before and after, apart from the version they
  record.
- The ported Extending example gives the extraction the Rust one gave.
- A comparison across a commit that upgrades an extractor extracts each side
  with its own pinned version.
- An example extractor in `examples/extractors/` builds from the release's
  `.nupkg` with no network.

### Conventions, beside the .NET phase

Options need no SDK, and [37 of 46 built-ins](#what-it-says-about-the-order)
need nothing more, so they ship alongside the .NET phase:

- each built-in's conventions as options in the schema it declares
  ([every built-in through the protocol](#every-built-in-through-the-protocol)),
  a built-in at a time, each building a stage inside it;
- shared option fragments first: Kubernetes and Tetragon `workloads`, database
  `naming`, public API `exclude` and `mark`;
- each built-in's README gains a "Conventions" section before `## Extending`, so
  a team reads options before code.

Checks: each option gives the extraction its documentation says, on the fixtures
of every built-in that reads it; a definition with an unknown or ill-typed
option fails to load, naming it; no option adds a `--trust` requirement beyond
what its extractor needs.

### Extractors on SDKs we have

`go-orm-schema` moves out to the Go SDK, which exists, so it needs no new SDK.
It comes after phase 1, beside Java:

- `go-orm-schema` becomes a Go extractor, reading Go source with Go's own
  packages, as `go-request-flows` does, where today a Rust lexer reads it. It
  removes its Rust library in the same release, with a migration note.
- `prisma-schema` doesn't move: it stays bundled, in Rust, reading Prisma 5–7
  schemas and a Prisma 8 project's committed `contract.json`
  ([0062](../../../.decisions/0062-prisma-8-contract-in-prisma-schema.md)).
  `@githubnext/projections-prisma` is a TypeScript extractor beside it, with
  [the example](#an-extractor-is-a-pipeline-of-named-stages)'s stages.
- Drizzle ([#1280](https://github.com/githubnext/projections/pull/1280)) landed
  bundled, and moves out to TypeScript the same way, in a release of its own
  ([#1842](https://github.com/githubnext/projections/pull/1842)).
  `nestjs-routes` moves out to TypeScript too.

### Then, every remaining ecosystem

Each later SDK repeats phase 1's list: the core and driver, `tools` support, a
CI job, its extractors, the gate adapter, `.sdks/<language>.yaml`, publishing
and documentation, with its integrations moving out one at a time. Java is next,
and the Ruby, Elixir, PHP and Swift SDKs come beside it. Every built-in that
reads an ecosystem's source or runs its toolchain moves to its ecosystem's SDK
([0018](../../../.decisions/0018-integrations-as-extractors.md)):

1. **Java**: `spring-di`'s helper is already Java, so `spring-beans` moves to a
   Java extractor, with the helper inside it, as `dotnet-services` does, and is
   removed in that release. `jpa-schema` follows. Release assets until Maven
   Central is approved.
2. **Ruby and Elixir**: `rails-routes`, `rails-schema`, `phoenix-routes` and
   `ecto-schema`. A team's routing helper is a `Method` (`rails-routing`) or a
   `Macro` (`phoenix-routing`, `laravel-routing`) inside today's Rust evaluator:
   called mid-evaluation, given the call, and read in its place. A route
   built-in (`rails-routes`, `phoenix-routes`, and `laravel-routes` in item 3)
   meets the staged evaluator boundary by moving its whole evaluator into the
   team's language with that hook kept there: the helper becomes code in the
   team's own language, called at the same point with the same arguments, its
   result used as before. It needs no separate staging change before the move.
   `laravel-routes` did so, its `Macros` now PHP callables
   (`GitHubNext\Projections\Laravel\Macros`). The schema built-ins don't wait
   for the route built-ins. Until a route built-in moves, its helpers stay on
   the Rust `Method` and `Macro` extension points.
3. **Python and PHP**. Python: the runner's module becomes the published SDK
   from the same source, and `python-public-api`, `django-schema` and
   `django-migrations` move to Python extractors, the first two with their
   helpers inside them. PHP, from its mirror repository: `laravel-routes`,
   `laravel-schema` and `php-public-api`.
4. **Swift**: `swift-public-api` moves to a Swift extractor; its conventions are
   options. The SDK also serves custom extractors, whose `projections init`
   starter speaks the protocol today, from its mirror repository.
5. **Aspire**: `aspire-app-model` moves to a C# extractor.

## Alternatives considered

- **Stay Rust-only, every integration bundled.** It's the status quo. Its gain
  is one binary with nothing else to install, which isn't a goal. Its costs are
  in what is: an all-C# repository needs a Rust toolchain to add a stage, and a
  change to one ecosystem's integration is a release of all of Projections.
- **A facts seam** (the previous revision): every built-in's reader writes a
  facts document, and core carries it, applies conventions to it and passes it
  to a library in the ecosystem's language. Facts became a second public
  contract, one per ecosystem, that core had to version and keep stable, so an
  ecosystem's change became core's; each integration was split across two
  languages; and a team could add its own facts in one place, after the reader.
  An extractor keeps its reading and its building together, as stages a team can
  compose anywhere, behind the one protocol core already has.
- **Fixed hook points**: named slots a team's code plugs into, such as "after
  the reader" or "before naming". Every convention we've seen needs a different
  slot, and each slot is an API to keep. Public, named stages and a default
  pipeline short enough to copy let a team put code anywhere.
- **An integration for a code ecosystem in two languages**, Rust for teams
  without the ecosystem's runtime and the ecosystem's language for teams that
  extend it. It doubles the maintenance of every stage, and the two drift. A
  language-neutral format is different, and may have more than one
  implementation as an
  [allowed exception](#bundled-extractors-for-language-neutral-formats).
- **Install extractors on demand**, as `gh` and `az` do. It would put packages
  on a machine without the team's package manager asking for them, and keep the
  version out of the lockfile.
- **Ship the Engine as WebAssembly or a C library inside every SDK**, so no SDK
  ports normalization. It would add a WebAssembly runtime or native binaries to
  SDKs that today need only their standard library. The ported surface is small,
  and the suite holds it to the Engine's answers.
- **A library server**: a Rust reader runs as a long-lived process that stages
  in any language call over JSON-RPC. It's chatty, adds a process lifecycle to
  every extractor, and puts the model behind calls rather than in typed values.
- **Keep shipped Rust libraries beside their extractors**, maintained but not
  extended. It would double the work on every stage for libraries nobody depends
  on yet, at 0.x.
- **Hooks inside the helpers**: rejected by #1185 and the design for built-ins,
  and kept rejected. A helper never runs a team's code; a team's code is a local
  extractor.
- **Off-the-shelf generators**: see
  [our generator or an off-the-shelf one](#our-generator-or-an-off-the-shelf-one).
- **GitHub Packages for NuGet and Maven**: it needs authentication to read.

## Decided

The owner's decisions:

1. **Integrations are extractors** (2026-12-17). Core has one seam, the
   versioned extractor protocol: an extractor takes the repository and its
   options and returns an extraction. Core versions the protocol and the
   extraction format; each extractor has its own semantic version. Extractors
   for code ecosystems are written in their ecosystem's language and pinned by
   its package manager; language-neutral formats are bundled Rust extractors.
   Comparisons pin each side's extractor version. It replaces the facts seam
   ([integrations as extractors](#integrations-as-extractors)).
2. **An extractor is a pipeline of named stages** (2026-12-17; the words decided
   2026-12-18). Small, typed, public stages with stable, namespaced names,
   sharing a typed context; a default pipeline short enough to copy; a team
   inserts, replaces or drops a stage anywhere with `before`, `after`, `replace`
   and `without`. No fixed hook points
   ([a pipeline of named stages](#an-extractor-is-a-pipeline-of-named-stages)).
3. **No facts layer in core.** A .NET extractor still runs a helper that loads
   the application and passes JSON to its C# code, in the flat, tagged shape
   #1289 specified, but that JSON is the extractor's own. No in-process hooks
   over live Roslyn or EF Core objects.
4. **Conventions: options, then code.** An extractor's options, whose schema it
   declares and core validates, then a local extractor that composes a published
   extractor's stages ([conventions](#conventions-options-then-code); see
   decision 19 for expressions).
5. **Migration with no big bang.** Every built-in first runs through the
   protocol in process, with its own version; then they move out, one at a time.
   Before 1.0, a move may break. A new built-in for a code ecosystem starts on
   that ecosystem's SDK, with an issue first while the SDK isn't released.
6. **Rust libraries that move** are removed in the release that ships their
   extractor ([built-ins that move out](#built-ins-that-move-out)).
7. **The held libraries** (`efcore-schema`,
   [#1185](https://github.com/githubnext/projections/pull/1185), and
   `dotnet-public-api`) stay held until phase 1, with no provisional merge.
8. **Names.** Every package, SDK or extractor, is named under a GitHub-owned
   namespace, never a general one such as `@projections/*`
   ([extractor names](#extractor-names)). npm:
   `@githubnext/projections-<ecosystem>`. NuGet: reserve the
   `GitHubNext.Projections` prefix. Maven: `com.githubnext`, verified by DNS TXT
   on githubnext.com, so artifacts are `com.githubnext.projections:<artifact>`.
   PyPI and RubyGems: `githubnext-projections`. Hex: `githubnext_projections`.
9. **The .NET floor.** The SDK targets `net10.0`. The helper keeps whatever
   target it needs to load older applications.
10. **Registry ownership and approval: deferred.** Packages ship through release
    assets and Git tags until then, and npm waits too.
11. **Option B: withdrawn** (2026-12-20). It was held, to avoid too many ways to
    do the same thing; it ran downstream of a built-in's extraction, which no
    extractor does now ([option B](#option-b-post-processing-in-any-language)).
12. **SwiftPM and Composer: mirror repositories**,
    `githubnext/projections-swift` and `githubnext/projections-php`, synced by
    the Release workflow, built only when each SDK starts.
13. **Typed Rust.** Generate the typed `schema` module and adopt it
    incrementally: new or touched built-ins use it; no migration all at once.
14. **The order after .NET.** Java is next, with the Ruby, Elixir, PHP and Swift
    SDKs beside it; every built-in that reads an ecosystem's source or runs its
    toolchain moves to its ecosystem's SDK. Options ship alongside the .NET
    phase.
15. **A .NET 10 runtime for the .NET extractors.** `dotnet-di`, `efcore-schema`
    and `dotnet-public-api` require a .NET 10 runtime from phase 1, since they
    are `net10.0` extractors; their READMEs and the changelog say so. The SDK
    doesn't also target `net8.0`: that would keep today's reach (the helper
    alone needs .NET SDK 8.0.100 or newer) at the cost of a second target to
    build and test.
16. **Trust: today's conservative model** (2026-12-18). Projections runs code,
    as a test runner does. Extractors run under `--trust`, a documented, minor
    regression from built-ins; trust by declared access is at most a later
    refinement ([trust](#trust)).
17. **Extraction runs only on the owner's compute** (2026-12-18). Extractors run
    on the repository owner's machine or CI, never on anything Projections
    operates: hosted views, the website and any service only read artifacts the
    repository's CI published. A fork's pull request needs nothing new: its
    extractors run in the job that runs its tests, and the commenting step only
    reads artifacts ([trust](#trust)).
18. **Extractors are self-contained** (2026-12-18, revised 2026-12-20). An
    extractor never refers to another extraction's items. Within one extractor,
    a team may compose any stages, utilities and primitives from any published
    extractors however it likes; Projections doesn't prevent it and doesn't
    particularly encourage it. Extractions combine only that way: no extractor
    runs downstream of another, receives another's extraction or reads another's
    output, and `extractor.upstream` is removed
    ([0045](../../../.decisions/0045-extractions-combine-within-one-extractor.md),
    [extractors are self-contained](#extractors-are-self-contained)).
19. **CEL isn't a central tier** (2026-12-18; superseded 2026-12-26). Whether an
    extractor's options accept an expression language was that extractor's own
    design. Superseded by 0068, itself superseded by
    [0100](../../../.decisions/0100-how-a-built-in-is-customized.md): extractors
    take conventions as data, with no expression hooks, and the CEL hooks of
    `prisma-schema` and `go-orm-schema` and the Rust SDK's `hooks` feature are
    removed. CEL in structural rules and custom comparators is unchanged
    ([conventions](#conventions-options-then-code)).

20. **What ships bundled** (2026-12-18). The CLI bundles the extractors for
    language-neutral formats and the dependency and lockfile readers, in Rust.
    Each has its own version, recorded in provenance. The CLI carries the
    current and the previous breaking version of each, and a definition may pin
    the previous one (`kubernetes@2`, or the previous `0.y` before 1.0); minor
    and patch updates move with the CLI and show as attributed diffs. Pinning
    only the whole CLI and installing exact versions separately were set aside.
    No breaking-change discipline before 1.0
    ([what ships bundled](#bundled-extractors-for-language-neutral-formats)).

21. **Local comparisons** (2026-12-18). Pinned by default: each side runs its
    own revision's extractor, with its definition and options, and holding the
    extractor fixed is only an explicit, labelled mode. A side that can't be
    pinned fails the comparison, naming the side, the cause and the remedies,
    and interactive hosts offer "Hold the extractor fixed". A local extractor's
    dependency on a published extractor is pinned in the project's lockfile by
    default, or in its definition folder's own ecosystem files. Sides pair
    whenever their extraction formats match, with the diff attributed to what
    differs. Local hosts reading CI artifacts by default, labelled and with a
    setting to turn it off, and the CLI's `--ci` becoming `--remote`, are
    provisional until
    [#1346](https://github.com/githubnext/projections/pull/1346)
    ([comparisons pin each side](#comparisons-pin-each-side)).

## Open questions

The model is decided; these details aren't. They're ordered by
[the principles](#what-it-optimizes-for): correctness first, then ergonomics,
then the rest.

- **Reading CI artifacts by default in local hosts.** Decided provisionally
  ([comparisons pin each side](#comparisons-pin-each-side), item 5); its final
  form waits for the network proposal,
  [#1346](https://github.com/githubnext/projections/pull/1346).
- **The protocol's transport.** A process with JSON on stdin and stdout, as
  custom extractors use today, in process for bundled extractors, or both.
- **Renderers.** Probably not the same treatment: renderers are generic over the
  extraction formats core versions, so they don't need a package per ecosystem.
  To be confirmed.
