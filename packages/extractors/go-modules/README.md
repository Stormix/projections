---
description: "The core of go-dependencies, public so a team composes its own conventions on top"
---

# Go modules

`projections-extractor-go-modules` is the core of the
[`go-dependencies`](../go-dependencies/README.md) built-in, public so a team can
encode its own conventions on top of it rather than fork it. The built-in is
this crate's default composition:

```rust
projections_extractor_go_modules::extract(cx, projections_extractor_go_modules::defaults)
```

An extension is a custom extractor in Rust: the same composition with stages of
its own, run as an extractor process by `run`:

```rust
fn main() -> std::process::ExitCode {
    projections_extractor_go_modules::run(|options| defaults(options).after(STAGE_REQUIREMENTS, [ours()]))
}
```

It uses the [Rust extractor SDK](../sdk/README.md). Add it from this repository
at the release of the Projections that runs it:

```toml
[dependencies]
projections-extractor-go-modules = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
projections-extractor-sdk = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
```

## The core

- `parse(text)` reads a `go.mod` as the go command does, its directives alone or
  in blocks, with quoted or bare tokens and comments, into a `GoMod`: its
  `module`, `go` and `toolchain` versions, each `Require` (path, version,
  whether `// indirect` marks it, and its line), each `Replace`, its `excludes`
  and `tools`. A directive it can't read is an error naming its line.
- `replacement(replaces, require)` is the replacement that applies to a
  requirement: one for its version, else one for every version.
- A `Requirement` is one module the `go.mod` requires, once (of a module listed
  twice, indirect only when both are), with its `replace` and more `data` for
  its package entity, which a stage of a team's own adds to.

## Stages

A `Stage` is a named step over the `Modules` stages share: the extractor's
context (`cx`), the module's `directory`, its `manifest` path, whether the
revision lacks it (`absent`), the `gomod`, its `requirements`, the `entities`,
`relationships` and more `metadata`. `defaults(options)` is, in order:

| Stage                          | What it does                                                                                    |
| ------------------------------ | ----------------------------------------------------------------------------------------------- |
| `go-dependencies/manifest`     | Reads `inputs.module`'s `go.mod` (default the project's root); a revision without it is absent. |
| `go-dependencies/requirements` | Lists each module the `go.mod` requires once, in path order, with its replacement.              |
| `go-dependencies/graph`        | Draws the module, a package for each module it requires, and each requirement.                  |

Each stage has a factory that makes it: `manifest(module)`, `requirements()` and
`graph()`. `defaults(options)` builds the pipeline from them, giving a stage its
part of `Options`, the module's directory (`module`), which
`options(definition)` reads once from the definition's inputs; no stage reads
the inputs while it runs. The manifest stage checks and normalizes the directory
as `inputs.module`'s is.

Compose with `before`, `after`, `replace` and `without`, by stage name. A
composition that names a stage it doesn't have, or has two stages with one name,
fails, naming the stages it has. Change the requirements after `requirements`
(leave some out, or add to what their packages show with `Requirement::data`);
change or add to entities after `graph`. Items an extension adds use an ID
prefix of its own, never the built-in's (`project-root`, `package:`,
`depends-on:`).

## Extending

A team's conventions are stages of its own after `requirements`. This one marks
the team's own modules, of any major version, internal, and leaves out sibling
modules of the repository, required through a directory replacement, which
projections of their own draw:

```rust
use projections_extractor_go_modules::{STAGE_REQUIREMENTS, Stage, defaults};

fn ours() -> Stage {
    Stage::new("ours", |modules| {
        for requirement in &mut modules.requirements {
            if requirement.require.path.starts_with("github.com/acme/") {
                requirement.data.insert("internal".into(), true.into());
            }
        }
        Ok(())
    })
}

fn without_siblings() -> Stage {
    Stage::new("without-siblings", |modules| {
        modules
            .requirements
            .retain(|requirement| requirement.replace.as_ref().is_none_or(|replace| replace.new_version.is_some()));
        Ok(())
    })
}

fn main() -> std::process::ExitCode {
    projections_extractor_go_modules::run(|options| defaults(options).after(STAGE_REQUIREMENTS, [ours(), without_siblings()]))
}
```

[`tests/extend.rs`](tests/extend.rs) is the built-in's extension conformance
test: it composes these stages on top of the default and checks that every
module and requirement the built-in draws is there, unchanged but for the mark,
and that the sibling module is left out.

## Tests

```sh
cargo test -p projections-extractor-go-modules
```

The built-in's output, pinned on its fixtures, and its `go.mod` tests are
[`go-dependencies`](../go-dependencies/README.md#tests)' tests.
