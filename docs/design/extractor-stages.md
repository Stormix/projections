# Extractor stage contract

Status: **proposed API**, with owner decisions recorded below. This contract
generalizes the
[`go-request-flows` pilot](../../packages/extractors/sdk-go/requestflows/README.md).
The Go and TypeScript APIs below use existing SDK surfaces; signatures for the
other families describe intended additions to their existing support libraries.

## Decisions

- Add pipeline APIs to existing language SDK/support surfaces, not new packages.
- Additive extensions use preservation conformance: every built-in item remains
  unchanged and extensions may add items.
- An extension that replaces or removes a default stage uses a separate, lighter
  documented compatibility check. Its output must remain valid, and each
  untouched built-in item must retain its ID so bookmarks, saved comparisons and
  comment links survive.
- A shared renderer harness checks deterministic output for the same input and
  that an empty model renders without error. Visual and accessibility checks
  remain renderer-specific.

## Common model

An **analysis** is a typed view of a subject, including reusable **facts** about
its syntax, symbols and references. `Analyze` loads it once per run. Facts
expose enough information to express conventions without reparsing. They are
read-only unless a built-in explicitly documents a mutation; as in the Go pilot,
an analysis that stages mutate serves only one run. Repeat analysis for a second
run.

An extractor is a **pipeline** of named **stages** sharing a **context**. Each
stage either succeeds or fails. The context carries the data being processed
(the analysis, graph, entry points and metadata, plus built-in-specific state),
never settings. An extractor parses its options once, typed, before any stage
runs, and a stage that needs them gets them from the factory that makes it
(`tables({naming})`). `Default(options)` returns the built-in pipeline, made by
those factories. `Before`, `After`, `Replace`, and `Without` produce a new
pipeline; they never modify the original. A missing target fails with the target
and available stage names, no later than execution. Stage names are stable
extension points, public API under the extractor's version, and namespaced: the
extractor's namespace, a slash and the stage's own name (`prisma/tables`), so
two extractors composed together can't collide. An extractor exports each name
as a constant rather than relying on a function's identity, which doesn't carry
across languages. The set of names stays open, never a closed enum. The rule
holds in every language, in its own idiom: TypeScript checks a name's form when
it compiles (`StageName`) and makes an extractor's constants with
`stageNames()`; a Rust built-in's library exports `STAGE_*` constants and Go's
exports `Stage*` constants, each the built-in's name, a slash and the stage's
own name (`prisma-schema/tables`, `go-request-flows/reach`). The SDKs'
composition itself accepts any name, so only the built-ins' exported names are
held to the rule there. Duplicated names are rejected, so a target is
unambiguous. Run stages in order and stop at the first failure, identifying the
failing stage; do not return a partial extraction as success. The SDKs share
these primitives and their words (the SDK contract's `stageMissing` and
`stageDuplicate` messages): Rust's `projections_extractor_sdk::pipeline` and
Go's `extractor/pipeline` record a missing target or a second stage with one
name where the operation meets it and fail the pipeline with the first, when it
is checked or run, before any stage runs; TypeScript's `Pipeline` throws when it
is composed.

An **entry** is a named starting point and the steps it runs. A stage adds it
before the stage that reaches it; a late addition is an error. A **graph**
accumulates entities and relationships. Typed `Node<T>` and `Edge<T>` carry
JSON-object data (or no data), not untyped serialized strings. Edges name their
kind and endpoints; their ID is `kind:from->to`, as in the pilot. Items are kept
once by ID, first writer wins; callers must not depend on accidental collisions.
Output sorts entities and relationships by ID and preserves meaningful ordered
arrays. Equal input, options, library version and pipeline must produce the same
extraction; avoid clocks, randomness, machine paths and unspecified map or
filesystem iteration order.

An extension uses a namespace of its own for added entity IDs:
`<namespace>:<nonempty-key>`. Namespaces match `^[a-z][a-z0-9]*(-[a-z0-9]+)*$`.
Each built-in publishes its reserved prefixes; extension APIs reject those
prefixes and invalid or empty keys. The Go pilot reserves `route`, `routes`,
`func`, `package`, `sink`, `flag` and `boundary`. Distinct conventions
coordinate their own prefixes. Built-in stages may use their reserved IDs. An
extension does not alter the IDs or schema of the items it shares with the
built-in.

Analysis, composition and serialization errors are surfaced with context;
invalid data, missing stages and invalid namespaces never become empty,
successful output. Absent subject and failed analysis are distinct, following
the [extractor contract](../contracts/extractors.md). Custom extensions run
under its trust and cache rules: declare their source and pinned dependencies in
the extractor definition, and require `--trust` when executing repository code.

## Conformance

Each public library supplies a harness that runs a fresh default analysis and
pipeline, then a fresh additive extension twice on the same fixture. The SDKs
share its checks and words: `compose()` in TypeScript's `/extractor/testing`,
`testing::compose` in the Rust SDK's `testing` feature and `pipeline.Preserve`
in Go, which a library's harness wraps with its fixture and documented
exceptions. It normalizes and validates each extraction, checks unique IDs and
that every relationship endpoint exists, and compares repeated extension output
for determinism. Every default item must remain unchanged, including its kind,
label, evidence, data, confidence, previous IDs and relationship endpoints. A
built-in may document narrowly scoped, justified exceptions: the pilot allows a
function's role and folds to change when a new entry makes it independently
reachable. The harness returns both extractions and added IDs for the caller's
own assertions. Tests should assert the house convention's behavior, not just
invoke the harness.

`Replace` and `Without` are supported composition operations, but their
intentional changes may not pass additive preservation conformance. Their
authors use the separate compatibility check above and document which defaults
they changed; the conformance harness must not silently waive missing or changed
items.

## Shared versus language-specific

The extraction schema and host normalization are the shared authority for wire
format, item identity, uniqueness and well-formedness; use the existing SDK
protocol and host validation instead of defining another format. The host cannot
enforce a stage's namespace ownership or detect a nondeterministic run from one
output. Each language's public composition library therefore checks namespaces
and stage operations locally, and its harness repeats and compares extractions.
Family-specific loaders, facts, built-in reserved prefixes and stage
implementations live beside their family. Keep the compatibility tests and
examples aligned with this contract, rather than porting an entire parser or
host into every language.

## Family APIs

Signatures below omit family-specific options, fact fields and error context for
brevity. Go, TypeScript and .NET have extractor SDKs to extend; the Rust and
Python APIs describe additions to existing SDK/support surfaces. Each library
documents concrete facts, entry steps, reserved prefixes and default stage
names. Examples are sketches where the described API is not yet available.

### Rust-native readers

Add common `Stage`, `Pipeline`, `Context`, `Graph`, `Node<T>`, `Edge<T>` and
conformance support to the existing `projections-extractor-sdk` crate at
`packages/extractors/sdk`; do not add another crate. Each reader keeps its typed
analysis and default stages beside its thin built-in entry. Use the extractor
SDK's existing extraction types.

```rust
fn analyze(subject: &Subject, options: &Options) -> Result<Analysis>;
fn default(options: &Options) -> Pipeline<Analysis>;
fn build(analysis: Analysis, options: &Options, pipeline: Pipeline<Analysis>) -> Result<Extraction>;
// Stage<Analysis>::new(name, |state: &mut State<Analysis>| -> Result<()> { ... })
// pipeline.before(name, stage), .after(name, stage), .replace(name, stage), .without(name)
```

A team adds `projections-extractor-sdk` and the reader's existing library
dependencies to its `Cargo.toml`, builds a custom extractor binary, and declares
that command and its sources in its projection. For example, a `classifyWidgets`
stage reads typed registration facts and adds `widget:<key>` entries before
reach:

```rust
let pipeline = reader::default(&options).before(reader::STAGE_REACH, classify_widgets())?;
reader::run(pipeline)
```

### Go helpers

Put common `Stage`, `Pipeline`, `Context`, `Graph`, `Node[T]`, `Edge[T]` and
conformance support in the existing `extractor` package at
`packages/extractors/sdk-go/extractor`. Family analysis and default stages stay
in their existing packages in the same Go module, such as `requestflows`.

```go
type Stage[A any] struct {
	Name string
	Run  func(*Context[A]) error
}
type Pipeline[A any] []Stage[A]
func (stages Pipeline[A]) Before(name string, add ...Stage[A]) (Pipeline[A], error)
func (stages Pipeline[A]) After(name string, add ...Stage[A]) (Pipeline[A], error)
func (stages Pipeline[A]) Replace(name string, stage Stage[A]) (Pipeline[A], error)
func (stages Pipeline[A]) Without(name string) (Pipeline[A], error)
func Analyze(request *Request, options Options) (*Analysis, error) // family library
func Build(analysis *Analysis, options Options, stages Pipeline[*Analysis]) (Extraction, error)
```

A team imports the SDK module, composes its typed stage with the family
library's defaults, builds its custom extractor and declares the command and
source files. For example, `classifyWidgets` reads registration facts and adds
`widget:<key>` entries before reach:

```go
func main() {
	reader.Run(func(options reader.Options) reader.Pipeline {
		return reader.Default(options).Before(reader.StageReach, classifyWidgets())
	})
}
```

### TypeScript / Node helpers

Export common types and runtime from the existing
`@githubnext/projections-sdk/extractor` entry and its harness from
`@githubnext/projections-sdk/extractor/testing`. The existing `/testing` entry
is for renderer Playwright checks, so the extractor harness has its own
test-only subpath. Family loaders and built-in stages are separate typed exports
of the SDK. Keep Node-only loader code out of browser renderer entry points.

```ts
interface Stage<A> { readonly name: string; run(context: Context<A>): void | Promise<void> }
class Pipeline<A> {
  before(name: string, ...add: Stage<A>[]): Pipeline<A>
  after(name: string, ...add: Stage<A>[]): Pipeline<A>
  replace(name: string, stage: Stage<A>): Pipeline<A>
  without(name: string): Pipeline<A>
}
function analyze(subject: Subject, options: Options): Promise<Analysis>
function defaults(options: Options): Pipeline<Analysis>
function build(analysis: Analysis, options: Options, pipeline: Pipeline<Analysis>): Promise<Extraction>
```

`Context<A>` owns `analysis`, `graph`, entries and metadata; `Graph` accepts
`Node<T>` and `Edge<T>` with JSON-object data. `compose` in the testing export
accepts fresh-run callbacks and returns the default and extended extractions and
added IDs, throwing assertion errors on conformance failures. A team installs
the SDK, compiles its custom extractor and declares its command and sources. A
`classifyWidgets` stage reads typed facts and adds entry points before reach:

```ts
await run(options => defaults(options).before(STAGE_REACH, classifyWidgets()))
```

### .NET

The .NET extractor SDK (`packages/extractors/sdk-dotnet`,
`GitHubNext.Projections.Extractor`) holds the pipeline primitives every C#
library composes: a named `Stage<TContext>`, an immutable `Pipeline<TContext>`
with `Before`, `After`, `Replace` and `Without`, and a `Graph` that keeps items
once by ID. Its testing package holds the extension conformance harness
(`Preservation.Compose`). A built-in's library reads the typed
[facts](../contracts/facts.md) its prebuilt helper gathers, in its own process,
and composes stages over them; the helper never runs an extension's code
([helpers stay inside the extractor](proposals/extractor-sdks.md#helpers-stay-inside-the-extractor)).

```csharp
return DotnetServices.Run(DotnetServices.Defaults().After(DotnetServices.StageDependencies, ClassifyWidgets()));

static Stage<Collection> ClassifyWidgets() => new("classify-widgets", collection => { /* … */ });
```

The libraries (`DotnetServices`, `EfCore`, `PublicApi`) land with phase 1 of
[the SDK plan](proposals/extractor-sdks.md#phase-1-the-net-sdk-and-its-libraries).

### Python helpers

Use the existing Python SDK module, `projections`, supplied by the runner to
custom extractors; there is no separate Python SDK package. Typed family
libraries live beside their family and use the protocol types from that module.

```python
def analyze(subject: Subject, options: Options) -> Analysis: ...
def default(options: Options) -> Pipeline[Analysis]: ...
def build(analysis: Analysis, options: Options, pipeline: Pipeline[Analysis]) -> Extraction: ...
# Stage(name: str, run: Callable[[Context[A]], None])
# pipeline.before(name, stage), .after(...), .replace(...), .without(...)
```

A team installs pinned family dependencies in its Python environment and
declares its script and sources as a custom extractor. A `classify_widgets`
stage uses typed facts to add entries before reach:

```python
run(lambda options: default(options).before(STAGE_REACH, classify_widgets()))
```

### Renderers

Renderer authors use the existing browser-safe `@githubnext/projections-sdk/kit`
and `@githubnext/projections-sdk/schemas` surfaces, never the Node extractor
entry. A renderer context carries the immutable input document and typed view
model rather than pretending that a view is an extraction; where a renderer uses
a graph, its typed nodes, edges and stable IDs follow the same ownership and
determinism principles. The signatures below are the proposed model-pipeline
surface in the existing kit, not a new package.

```ts
interface ModelStage<Analysis> { readonly name: string; run(context: ModelContext<Analysis>): void | Promise<void> }
function analyze(document: Document, options: Options): Analysis
function defaults(options: Options): ModelPipeline<Analysis>
function renderModel(analysis: Analysis, options: Options, pipeline: ModelPipeline<Analysis>): Promise<ViewModel>
```

A team installs the SDK, builds its renderer with the public Vite integration,
and declares the resulting renderer in its projection. An `annotateWidgets`
stage reads the model and adds its own widget annotations before layout:

```ts
const model = await renderModel(analyze(document, options), options,
  defaults(options).before(STAGE_LAYOUT, annotateWidgets()))
```

The existing renderer testing entry checks browser scenarios. A future model
harness belongs in the kit testing surface and checks deterministic output for
the same input and that an empty model renders without error. Renderer-specific
tests still cover visual behavior, accessibility and display of changed fields.
