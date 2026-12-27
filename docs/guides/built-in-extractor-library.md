# A built-in extractor's library and descriptor

Part of [contribute a built-in extractor](contribute-a-built-in-extractor.md):
what a built-in's public library has to offer, which `npm run check:built-ins`
checks, and the descriptor that tells the CLI about it. Where each part lives is
in
[language and layout](contribute-a-built-in-extractor.md#language-and-layout).

## The library and its stages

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

## The descriptor

`descriptor()` in `src/lib.rs` tells the CLI, `explore` and the docs about the
built-in ([`descriptor.rs`](../../packages/extractors/sdk/src/descriptor.rs)):

<!-- prettier-ignore -->
| Field | Set it to |
|---|---|
| `id` | A kebab-case name for what it reads: `<framework>-<thing>`, such as `prisma-schema` or `laravel-routes` |
| `schema`, `renderer` | The domain schema the extraction follows, and the built-in renderer that displays that extraction (see [schema](contribute-a-built-in-extractor.md#schema-and-identity)) |
| `trust` | `Trust::None` when it only reads files; `Trust::WhenExecutingTools` when it can run a tool or project code |
| `access` | `Access::Files` when it reads files only through the SDK context (`files`, `entry`, `read_source`), so the runner can serve them from Git objects; `Access::Checkout` when a tool needs a directory |
| `determinism` | `Pure` when the files alone decide the output; `Environmental` when the toolchain or installed packages matter; `Observed` when each run is a live observation |
| `inputs` | Each input's name and a description that says its default |
| `detects` | Globs whose files mean it may apply, so `projections explore` can propose it |

Beside the descriptor, `requires_trust(inputs)` answers whether these inputs run
anything, `relevance(inputs)` names the files whose changes may change the
output, and `programs(inputs)` names the tools it runs, so `projections doctor`
and `explore` can say when one is missing.
