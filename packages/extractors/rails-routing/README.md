---
description: "The core of rails-routes, public so a team composes its own routing helpers on top"
---

# Rails routing

`projections-extractor-rails-routing` is the core of the
[`rails-routes`](../rails-routes/README.md) built-in, public so a team can
encode its own routing conventions on top of it rather than fork it. The
built-in is this crate's default composition:

```rust
projections_extractor_rails_routing::extract(cx, projections_extractor_rails_routing::defaults)
```

An extension is a custom extractor in Rust: the same composition with stages of
its own, run as an extractor process by `run`:

```rust
fn main() -> std::process::ExitCode {
    projections_extractor_rails_routing::run(|options| defaults(options).replace(STAGE_EVALUATE, evaluate_stage(helpers())))
}
```

It reads Ruby with [`ruby-support`](../ruby-support/README.md)'s reader (whose
syntax types it re-exports: `Call`, `Expr`, `Kind`, `Stmt`, `parse`) and uses
the [Rust extractor SDK](../sdk/README.md). Add it from this repository at the
release of the Projections that runs it:

```toml
[dependencies]
projections-extractor-rails-routing = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
projections-extractor-sdk = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
```

## The core

- `Mapper` evaluates a routes file's statements as ActionDispatch's `Mapper`
  does, with a routing DSL: its routes, unresolved declarations and constrained
  scopes. `evaluate_scoped(application, dsl)` runs it over one application's
  routes file, `evaluate(application)` with Rails' DSL.
- `Dsl` is the routing DSL, each `Method` by name. `Dsl::rails()` is Rails' own
  (the verbs, `match`, `root`, `resources`, `namespace`, `scope`, `constraints`,
  `concern`, `mount`, `draw`, `with_options` and the rest). A call of a method
  the DSL lacks is listed as unresolved; so is a call whose arguments are
  computed where the method needs them literal.
- `route_entities(app, routes, unresolved, scopes)` draws an application's
  routes as `api/v0` entities, and `signature(route)` writes a route's.

A `Method` evaluates a call with the `Mapper`, the call and its literal keyword
options (with those `with_options` blocks give it). The mapper's utilities are
what Rails' own methods are built from:

| Utility                                  | What it does                                                                                         |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `expand(expr, ruby)`                     | Evaluates routing DSL the helper stands for, in the scope in effect, at the helper's line.           |
| `scope_block(expr, options, path, body)` | `scope(path, options) { body }`: a path, `module:`, `as:`, `controller:`, requirements and the rest. |
| `constraints_block(expr, value, body)`   | `constraints(value) { body }`: requirements or a constraint object, recorded once on the scope.      |
| `run(statements)`                        | Evaluates a block's statements.                                                                      |
| `evaluate(expr, call)`                   | Evaluates one call as the DSL's method of its name does.                                             |
| `unresolved(text, line, reason)`         | Lists a declaration whose routes aren't expanded, with why.                                          |

`Options::from_ruby("path: \"v2\", module: \"v2\"")` reads keyword options
written in Ruby. The definition's inputs are another type, `options::Options`,
which `options(definition)` reads once: the routes files (`inputs.routes`) and
the inflections file (`inputs.inflections`).

## Stages

A `Stage` is a named step over the `Routing` stages share: the extractor's
context (`cx`), each application's routes file (`files`), what each evaluates to
(`evaluated`), the `entities` and more `metadata`. `defaults(options)` is, in
order:

| Stage                   | What it does                                                                                                |
| ----------------------- | ----------------------------------------------------------------------------------------------------------- |
| `rails-routes/files`    | Finds each application's routes file (`inputs.routes`, else every `config/routes.rb` outside test folders). |
| `rails-routes/evaluate` | Evaluates each with the routing DSL it was made with, reading the files it draws.                           |
| `rails-routes/entities` | Draws each application's constrained scopes, routes and unresolved declarations.                            |

Each stage has a factory that makes it: `files(routes, inflections)`,
`evaluate_stage(dsl)` and `entities_stage()`. `defaults(options)` builds the
pipeline from them, giving the files stage the routes and inflections of
`options::Options`, and the evaluate stage `Dsl::rails()`; no stage reads the
inputs while it runs. The files stage checks what it's given as the inputs are
checked, before it reads anything.

Compose with `before`, `after`, `replace` and `without`, by stage name. A
composition that names a stage it doesn't have, or has two stages with one name,
fails, naming the stages it has. Make the evaluate stage with a DSL that defines
your routing helpers; change or add to entities after `entities`. Items an
extension adds use an ID prefix of its own, never the built-in's (`route:`,
`mount:`, `scope:`, `unresolved:`).

## Extending

A team's routing helpers are methods of its own in the DSL. This DSL, Rails' own
with two more, makes the evaluate stage that teaches the reader them:
`api_version N do … end` scopes its routes under `vN` (path, controller module
and route names), and `health_check` draws the health route every service has.
Without them both are listed as unresolved:

```rust
use projections_extractor_rails_routing::{Dsl, Method, Options, STAGE_EVALUATE, defaults, evaluate_stage};

fn helpers() -> Dsl {
    let mut dsl = Dsl::rails();
    dsl.define(
        "api_version",
        Method::new(|mapper, expr, call, _| {
            let version = call.positional().next().map(|v| v.text.clone()).unwrap_or_default();
            let body = call.block.as_ref().map_or(&[][..], |block| &block.body[..]);
            let options = Options::from_ruby(&format!("path: \"v{version}\", module: \"v{version}\", as: \"v{version}\""))?;
            mapper.scope_block(expr, &options, None, body)
        }),
    );
    dsl.define(
        "health_check",
        Method::new(|mapper, expr, _, _| mapper.expand(expr, r#"get "/up", to: "rails/health#show", as: :rails_health_check"#)),
    );
    dsl
}

fn main() -> std::process::ExitCode {
    projections_extractor_rails_routing::run(|options| defaults(options).replace(STAGE_EVALUATE, evaluate_stage(helpers())))
}
```

[`tests/extend.rs`](tests/extend.rs) is the built-in's extension conformance
test: it composes these helpers on top of the default and checks that every
route the built-in draws is there, unchanged, beside the helpers' routes.

## Tests

```sh
cargo test -p projections-extractor-rails-routing
```

The route tables Rails' own router builds, and the built-in's output pinned on
its fixtures, are [`rails-routes`](../rails-routes/README.md#tests)' tests.
