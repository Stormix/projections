---
description: "The core of aspire-app-model, public so a team composes its own integrations' conventions on top"
---

# Aspire

`projections-extractor-aspire` is the core of the
[`aspire-app-model`](../aspire-app-model/README.md) built-in, public so a team
can encode its own conventions on top of it rather than fork it. The built-in is
this crate's default composition:

```rust
projections_extractor_aspire::extract(cx, projections_extractor_aspire::defaults)
```

An extension is a custom extractor in Rust: the same composition with stages of
its own, run as an extractor process by `run`:

```rust
fn main() -> std::process::ExitCode {
    projections_extractor_aspire::run(|options| defaults(options).before(STAGE_EVALUATE, [integrations()]))
}
```

It reads C# itself, with no .NET SDK, and uses the
[Rust extractor SDK](../sdk/README.md). Add it from this repository at the
release of the Projections that runs it:

```toml
[dependencies]
projections-extractor-aspire = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
projections-extractor-sdk = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
```

## The core

The
[`aspire-app-model` README](../aspire-app-model/README.md#how-the-source-is-read)
describes how the source is read: the lexer, the reader, the evaluator, the
MSBuild reader and the graph, each a module of this crate. What a stage works
with is public:

- `AppModel` is what the stages build: the `kinds`, the `hosts`, then the
  `extraction`.
- A `Host` is one AppHost: its `app` (an `AppHost`), the files that declare it
  with their `sources`, and the `helpers`, the other files of its project whose
  helper methods its calls are followed into.
- An `AppHost` has its `directory`, `label`, `project` and `files`, and once
  evaluated its `resources` by key (each a `Resource` with its `kind`, `data`,
  `endpoints`, `calls`, whether it is `conditional`, and where it is added), its
  `edges` (`references`, `waits-for` and `parent`, each an `Edge` with the calls
  that make it) and its `unresolved` calls.
- `Kinds` is what kind of resource each `Add*` method adds: `Kinds::aspire()`
  names Aspire's integrations' methods by name and suffix, and
  `define(method, kind)` names a team's own, which come first. An `Add*` method
  it doesn't name adds a `resource`, with its method in `data.method`. A kind
  defined names the resource's kind only: its arguments are read, and a secret
  parameter's value redacted, as the method's own kind says.
- `declares_app_host(source)` tells whether C# source declares an AppHost, and
  `scope` what an AppHost reads, as `projections explore` uses them.

## Stages

`defaults(options)` runs these stages over an `AppModel`, in order:

| Stage                                          | What it does                                                                                                                                                                                                  |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `aspire-app-model/hosts` (`STAGE_HOSTS`)       | Reads `inputs.include`, `inputs.exclude` and `inputs.includeTests`, and finds the AppHosts among the C# files they select, with their projects, the `const` fields their names may be, and their helper files |
| `aspire-app-model/evaluate` (`STAGE_EVALUATE`) | Evaluates each AppHost's files with the resource kinds it was made with into its resources, their relationships and the calls it can't resolve                                                                |
| `aspire-app-model/graph` (`STAGE_GRAPH`)       | Draws each AppHost as a boundary around its resources and relationships; a revision without one is absent                                                                                                     |

Each stage has a factory that makes it:
`hosts(include, exclude, include_tests)`, `evaluate(kinds)` and `graph()`.
`defaults(options)` builds the pipeline from them, giving the hosts stage its
part of `Options`, the files to read and whether test projects count (`include`,
`exclude`, `include_tests`), which `options(definition)` reads once from the
definition's inputs, and the evaluate stage Aspire's kinds (`Kinds::aspire()`);
no stage reads the inputs while it runs.

`Pipeline` puts a stage of a team's own `before` or `after` a named one,
`replace`s one or runs `without` one; a composition naming a stage it lacks, or
with two stages of one name, fails, listing the stages it has.
`extract(cx, compose)` reads the options, runs the pipeline `compose(options)`
makes and writes the extraction; `run(compose)` runs it as an extractor process.

## Extending

A team's integration packages add resources with methods of their own, which the
built-in draws as plain `resource`s. The evaluate stage made with their kinds
names them; a stage after it can change what was read (a resource's `kind` or
`data`, an `AppHost`'s `edges`):

```rust
use projections_extractor_aspire::{Kinds, STAGE_EVALUATE, defaults, evaluate};

fn main() -> std::process::ExitCode {
    let mut integrations = Kinds::aspire();
    integrations.define("AddAcmeBus", "broker").define("AddAcmeLedger", "database-server");
    projections_extractor_aspire::run(|options| defaults(options).replace(STAGE_EVALUATE, evaluate(integrations)))
}
```

Every resource keeps its ID and what the built-in reads of it, so a comparison
with the built-in's extraction lines up. `tests/extend.rs` is this extension's
conformance test: it runs it through `extract`, checks the kinds it names and
that the rest is unchanged, and that a composition naming a stage it lacks
fails.

## Tests

`cargo test -p projections-extractor-aspire` runs the lexer, reader and
evaluator's unit tests on focused snippets (`src/tests.rs`) and the conformance
test (`tests/extend.rs`). The built-in's own tests, with its fixtures and golden
outputs, are in [`aspire-app-model`](../aspire-app-model/README.md#tests).
