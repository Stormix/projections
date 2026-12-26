---
description: "The core of phoenix-routes, public so a team composes its own routing macros on top"
---

# Phoenix routing

`projections-extractor-phoenix-routing` is the core of the
[`phoenix-routes`](../phoenix-routes/README.md) built-in, public so a team can
encode its own routing conventions on top of it rather than fork it. The
built-in is this crate's default composition:

```rust
projections_extractor_phoenix_routing::extract(cx, projections_extractor_phoenix_routing::defaults)
```

An extension is a custom extractor in Rust: the same composition with stages of
its own, run as an extractor process by `run`:

```rust
fn main() -> std::process::ExitCode {
    projections_extractor_phoenix_routing::run(|options| defaults(options).replace(STAGE_EVALUATE, evaluate(macros())))
}
```

It reads Elixir with [`elixir-support`](../elixir-support/README.md)'s reader
(whose syntax types it re-exports: `Arg`, `Block`, `Expr`, `Kind`, `parse`) and
uses the [Rust extractor SDK](../sdk/README.md). Add it from this repository at
the release of the Projections that runs it:

```toml
[dependencies]
projections-extractor-phoenix-routing = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
projections-extractor-sdk = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
```

## The core

- `Evaluator` evaluates a router module's body as `Phoenix.Router` builds it,
  with a router DSL: each `Router`'s routes, pipelines, live sessions and
  unresolved declarations. `read_with(path, source, dsl)` reads a file's
  routers, `read(path, source)` with Phoenix's DSL.
- `Dsl` is the router DSL, each `Macro` by name. `Dsl::phoenix()` is
  `Phoenix.Router`'s own (`pipeline`, `pipe_through`, `scope`, `live_session`,
  `resources`, `live`, `forward`, `match` and the verbs) with `if`, `unless`,
  `for` over literals and the module-level declarations that add no routes. A
  macro the DSL lacks is another library's (`Evaluator::unknown`): with a block,
  its routes are listed under it as a condition; without one, it is unresolved.
- `entities(prefix, router)` draws a router's routes as `api/v0` entities, and
  `signature(route)` writes a route's.

A `Macro` evaluates an `Invocation` (the statement, its name, arguments and
block) with the `Evaluator`, in the `Scope` it is in, which a `pipe_through`
adds to. The evaluator's utilities are what Phoenix's own macros are built from:

| Utility                                                 | What it does                                                                |
| ------------------------------------------------------- | --------------------------------------------------------------------------- |
| `expand(statement, elixir, scope)`                      | Evaluates router DSL the macro stands for, in `scope`, at the macro's line. |
| `scope(statement, args, block, scope)`                  | `scope "/path", Alias, options do … end`: its block, in the scope it opens. |
| `route`, `live`, `forward`, `resources`, `live_session` | Phoenix's macros of those names, given their arguments.                     |
| `body(statements, scope)`, `statement(expr, scope)`     | Evaluates a block's statements, or one, as the DSL does.                    |
| `unknown(invocation, scope)`                            | Evaluates a macro as another library's.                                     |
| `unresolved(expr, reason, scope)`                       | Lists a declaration whose routes aren't expanded, with why.                 |

`arguments("\"/admin\", ShopWeb.Admin, as: :admin")` reads a macro's arguments
written in Elixir.

## Stages

A `Stage` is a named step over the `Routing` stages share: the extractor's
context (`cx`), each router file (`files`), the router modules they define with
their files (`routers`), the `entities` and more `metadata`. `defaults(options)`
is, in order:

| Stage                     | What it does                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------ |
| `phoenix-routes/files`    | Finds each router file (`inputs.router`, else every `lib/*_web/router.ex` outside test folders). |
| `phoenix-routes/evaluate` | Evaluates the router modules each file defines with the router DSL it was made with.             |
| `phoenix-routes/entities` | Draws each router's routes, pipelines, live sessions and unresolved declarations.                |

Each stage has a factory that makes it: `files(router)`, `evaluate(dsl)` and
`entities_stage()`. `defaults(options)` builds the pipeline from them, giving
the files stage its part of `Options`, the router files to read (`router`),
which `options(definition)` reads once from the definition's inputs, and the
evaluate stage Phoenix's DSL, `Dsl::phoenix()`; no stage reads the inputs while
it runs. The files stage checks each router file as `inputs.router`'s are
checked.

Compose with `before`, `after`, `replace` and `without`, by stage name. A
composition that names a stage it doesn't have, or has two stages with one name,
fails, naming the stages it has. Make the evaluate stage with a DSL that defines
your routing macros; change or add to entities after `entities`. Items an
extension adds use an ID prefix of its own, never the built-in's (`route:`,
`forward:`, `pipeline:`, `live_session:`, `unresolved:`).

## Extending

A team's routing macros are macros of its own in the DSL. This DSL, Phoenix's
own with two more, makes the evaluate stage that teaches the reader them:
`health_check` draws the health route every service has, in the scope it is in,
and `admin_scope path do … end` is a scope of the admin area's controllers that
goes through the browser and admin pipelines. Without them the first is
unresolved and the second's routes are listed at the wrong path:

```rust
use projections_extractor_phoenix_routing::{Dsl, Macro, STAGE_EVALUATE, arguments, defaults, evaluate};

fn macros() -> Dsl {
    let mut dsl = Dsl::phoenix();
    dsl.define(
        "health_check",
        Macro::new(|evaluator, call, scope| {
            if let Err(error) = evaluator.expand(call.statement, r#"get "/up", HealthController, :show"#, scope) {
                evaluator.unresolved(call.statement, error.to_string(), scope);
            }
        }),
    );
    dsl.define(
        "admin_scope",
        Macro::new(|evaluator, call, scope| {
            let path = call.args.first().cloned();
            let (Some(path), Ok(mut args)) = (path, arguments("ShopWeb.Admin, as: :admin")) else {
                evaluator.unresolved(call.statement, "admin_scope takes a path and a block", scope);
                return;
            };
            args.insert(0, path);
            let mut admin = scope.clone();
            if let Err(error) = evaluator.expand(call.statement, "pipe_through [:browser, :admin]", &mut admin) {
                evaluator.unresolved(call.statement, error.to_string(), scope);
                return;
            }
            evaluator.scope(call.statement, &args, call.block, &admin);
        }),
    );
    dsl
}

fn main() -> std::process::ExitCode {
    projections_extractor_phoenix_routing::run(|options| defaults(options).replace(STAGE_EVALUATE, evaluate(macros())))
}
```

[`tests/extend.rs`](tests/extend.rs) is the built-in's extension conformance
test: it composes these macros on top of the default and checks that every route
the built-in draws is there, unchanged, beside the macros' routes.

## Tests

```sh
cargo test -p projections-extractor-phoenix-routing
```

The built-in's output, pinned on its fixtures, and its route tables are
[`phoenix-routes`](../phoenix-routes/README.md#tests)' tests.
