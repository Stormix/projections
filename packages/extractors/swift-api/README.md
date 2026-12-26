---
description: "The core of swift-public-api, public so a team composes its own API conventions on top"
---

# Swift API

`projections-extractor-swift-api` is the core of the
[`swift-public-api`](../swift-public-api/README.md) built-in, public so a team
can encode its own API conventions on top of it rather than fork it. The
built-in is this crate's default composition:

```rust
projections_extractor_swift_api::extract(cx, projections_extractor_swift_api::defaults)
```

An extension is a custom extractor in Rust: the same composition with stages of
its own, run as an extractor process by `run`:

```rust
fn main() -> std::process::ExitCode {
    projections_extractor_swift_api::run(|options| defaults(options).before(STAGE_DECLARATIONS, [underscored()]))
}
```

It uses [`swift-support`](../swift-support/README.md) to read the package
manifest and the [Rust extractor SDK](../sdk/README.md). Add it from this
repository at the release of the Projections that runs it:

```toml
[dependencies]
projections-extractor-swift-api = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
projections-extractor-sdk = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
```

## The core

- The symbol graphs are the compiler's own JSON (`*.symbols.json`, format 0.x),
  one per module and one per module it extends: each symbol with its identifier,
  path, names, declaration fragments, access level and location, and the
  relationships between them (`memberOf`, `conformsTo`, `inheritsFrom`,
  `defaultImplementationOf`, ...).
- `api(graphs, modules, sources)` converts the public symbols of `modules` in
  `graphs` into `api/v0`: a module entity each, and a declaration for each
  symbol, contained by its module or the type it is a member of, with the
  [contract facts](../../../docs/reference/schemas/api.md#contract). `Sources`
  says where the package's files are, for evidence.
- `retain_symbols(graphs, keep)` leaves out the symbols `keep` rejects, in any
  graph, and what can't be part of the API without them (their members,
  extensions and requirements, and the default implementations of a rejected
  requirement, which would otherwise stand in its place), with every
  relationship from or to them. A stage leaves declarations out of the API with
  it. `declared_name(symbol)` is the name a symbol declares, its path's last
  component: a symbol's title can be qualified (`Box.Element`).
- `declaring_module(symbol)` is the module that declares a symbol, read from its
  precise identifier as Swift demangles it: the module of the innermost
  extension it's in (`Facade` in
  `s:20FoundationNetworking10URLSessionC6FacadeE…`, word substitutions and
  Punycode identifiers included, and a constrained extension's module before its
  generic signature), else the module the identifier starts in; none when the
  identifier doesn't say (C and Objective-C declarations, extension blocks of
  conformances alone, an identifier Swift's demangler wouldn't read).
- `leave_out_reexported(graphs, package, located)` leaves out the symbols
  declared outside the `package`'s modules (where the identifier doesn't say,
  those at a location `located` doesn't accept), keeping members of the
  package's own whose identifiers don't name another module. It moves the
  package's members and conformances of the types it leaves out to extension
  blocks and returns the modules each module re-exports from outside the
  package. The re-exports stage runs it with the project's files; a team that
  wants the re-exported declarations as the package's drops the stage
  (`without(STAGE_REEXPORTS)`).

## Stages

A `Stage` is a named step over the `Database` stages share: the extractor's
context (`cx`), the symbol `graphs`, the `modules` whose declarations are the
API, the `sources`, and the `entities`, `relationships` and more `metadata`.
`defaults(options)` is, in order:

| Stage                           | What it does                                                                                                          |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `swift-public-api/graphs`       | Reads `inputs.symbolGraphPath`'s graphs, or runs `swift package dump-symbol-graph` (with trust); chooses the modules. |
| `swift-public-api/re-exports`   | Leaves out what the modules re-export from outside the package, a `re-export` declaration each.                       |
| `swift-public-api/declarations` | Converts the modules' public symbols into declarations with their contract facts.                                     |

Each stage has a factory that makes it:
`graphs_stage(package, graphs, modules)`, `reexports()` and `declarations()`.
`defaults(options)` builds the pipeline from them, giving the graphs stage its
part of `Options`, the package's directory (`package`), where the symbol graphs
come from (`graphs`, a `Graphs`: imported, or dumped with a Swift executable and
scratch directory) and the modules (`modules`), which `options(definition)`
reads once from the definition's inputs; no stage reads the inputs while it
runs. The graphs stage checks them as the inputs are.

Compose with `before`, `after`, `replace` and `without`, by stage name. A
composition that names a stage it doesn't have, or has two stages with one name,
fails, naming the stages it has. Leave symbols out of the API, or change them,
before `declarations`; annotate the declarations after it. A revision without
the package (or the graphs) has no graphs, and its extraction is absent.

## Extending

Swift has no access level between `public` and `package` for code its clients
shouldn't use, so packages mark such declarations by convention: a leading
underscore, as the standard library does. The built-in shows them as API. This
stage leaves them out, with every relationship to them:

```rust
use projections_extractor_swift_api::{STAGE_DECLARATIONS, Stage, declared_name, defaults, retain_symbols};

fn underscored() -> Stage {
    Stage::new("underscored", |database| {
        retain_symbols(&mut database.graphs, |symbol| !declared_name(symbol).starts_with('_'));
        Ok(())
    })
}

fn main() -> std::process::ExitCode {
    projections_extractor_swift_api::run(|options| defaults(options).before(STAGE_DECLARATIONS, [underscored()]))
}
```

[`tests/extend.rs`](tests/extend.rs) is the built-in's extension conformance
test: it composes this stage on top of the default and checks that the
extraction is the built-in's without the underscored declaration and what refers
to it.

## Tests

```sh
cargo test -p projections-extractor-swift-api
```

The built-in's output, pinned on its fixtures, is
[`swift-public-api`](../swift-public-api/README.md#tests)' test.
