---
description: "The core of nestjs-routes, public so a team composes its own conventions on top"
---

# NestJS routing

`projections-extractor-nestjs-routing` is the core of the
[`nestjs-routes`](../nestjs-routes/README.md) built-in, public so a team can
encode its own controller conventions on top of it rather than fork it. The
built-in is this crate's default composition:

```rust
projections_extractor_nestjs_routing::extract(cx, projections_extractor_nestjs_routing::defaults)
```

An extension is a custom extractor in Rust: the same composition with stages of
its own, run as an extractor process by `run`:

```rust
fn main() -> std::process::ExitCode {
    projections_extractor_nestjs_routing::run(|options| defaults(options).after(STAGE_CONTROLLERS, [api_controllers()]))
}
```

It reads TypeScript with a scanner of its own, and uses the
[Rust extractor SDK](../sdk/README.md). Add it from this repository at the
release of the Projections that runs it:

```toml
[dependencies]
projections-extractor-nestjs-routing = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
projections-extractor-sdk = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
```

## The core

Each layer returns typed facts and never decides what the extraction includes:

- `lexer::tokenize(source)` is a TypeScript tokenizer, enough to find
  decorators: it skips comments and reads strings, template literals (with their
  `${…}` substitutions) and regular expression literals as one `Token` each.
- `scan(source)` returns a file's `Scanned` facts: its `Import`s, each `Class`
  with its `Decorator`s and `Method`s (their decorators, `Parameter`s and return
  type as written), the `Call`s that configure an application
  (`NestFactory.create`, `setGlobalPrefix`, `enableVersioning`,
  `RouterModule.register`), and the `Constant`s, `Enum`s and `Export`s at its
  top level. A decorator's or call's arguments are `Expr`s: strings, numbers,
  booleans, arrays and object literals are read, and anything else is kept as
  written (`Expr::Other`), never evaluated. `lexer::template(text)` splits a
  template literal into its texts and its substitutions as written.
- `Values::new(cx, files)` reads static values: `value(file, text)` is the
  string an expression as written in a file is, and `paths(file, text)` the
  paths a path argument gives, when they are built from string enum members,
  `const` strings and template literals of them, followed through relative
  imports, re-exports and the nearest `tsconfig.json`'s `paths` and `baseUrl`,
  at most `constants::MAX_REFERENCES` references deep and
  `constants::MAX_VALUE_CHARS` characters long. The values stage reads only the
  paths of classes declared at a module's top level (`Class::module_scope`).
- `Nest::of(imports, packages)` says which of a file's names are NestJS's
  exports; `Controller::read(file, class, nest)` reads a class `@Controller`
  decorates into a `Controller` and its `Handler`s, and
  `Controller::with(file, class, nest, decorator)` reads one with another
  decorator taken as its `@Controller`. `Paths` and `Versions` are `Listed`, or
  `Computed` when their argument isn't a literal.
- `application::global_prefix(call)`, `application::versioning(call)` and
  `modules::module_paths(file, call)` read the configuration calls;
  `routes::routes(controller, application, module_paths)` builds a controller's
  `Route`s as NestJS's router does, or the `Unresolved` handlers whose paths
  can't be told, each with its `paths` as far as they are known and its
  `enhancers`.
- `entities(routes, unresolved, applications)` draws them as `api/v0` entities,
  and `signature(route)` writes a route's.

## Stages

A `Stage` is a named step over the `Routing` stages share: the extractor's
context (`cx`), each `SourceFile` (`files`, with its `scanned` facts), the
`controllers` and `modules`, the `applications` and `module_paths`, the `routes`
and `unresolved` declarations, the `entities` and more `metadata`.
`defaults(options)` is, in order:

| Stage                        | What it does                                                                                                |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `nestjs-routes/files`        | Reads each TypeScript file (`inputs.sources`, else every one outside dependencies, build output and tests). |
| `nestjs-routes/scan`         | Scans each file for its imports, classes and the calls that configure an application.                       |
| `nestjs-routes/controllers`  | Reads the controllers and modules NestJS's decorators declare, from the packages it was made with.          |
| `nestjs-routes/values`       | Reads each controller's and handler's path built from static values, through the repository's modules.      |
| `nestjs-routes/applications` | Finds each application, its global prefix and versioning, and the paths `RouterModule` gives modules.       |
| `nestjs-routes/routes`       | Builds each controller's routes, or lists its handlers as unresolved.                                       |
| `nestjs-routes/entities`     | Draws the routes and unresolved declarations.                                                               |

Each stage has a factory that makes it: `files(sources)`, `scan_stage()`,
`controllers_stage(packages)`, `values_stage()`,
`applications(global_prefix, packages)`, `routes_stage()` and
`entities_stage()`. `defaults(options)` builds the pipeline from them, giving
the files stage the selections (`sources`) and the applications stage the global
prefix (`global_prefix`, read as `global_prefix` says) of `Options`, which
`options(definition)` reads once from the definition's inputs, and the
controllers and applications stages the packages whose exports are NestJS's
decorators, `nest_packages()` (`@nestjs/common`); no stage reads the inputs
while it runs. The files stage and `sources::select` check the selections as
`inputs.sources` is checked, and the files stage records whether it discovered
the files (`Routing::discovered`), which decides presence as a definition
without `inputs.sources` does.

Compose with `before`, `after`, `replace` and `without`, by stage name. A
composition that names a stage it doesn't have, or has two stages with one name,
fails, naming the stages it has. Make the controllers and applications stages
with a package of your own that re-exports NestJS's decorators; add controllers
after `controllers` (the `values` stage then reads their paths too); change or
add to entities after `entities`. Items an extension adds use an ID prefix of
its own, never the built-in's (`route:`, `unresolved:`).

## Extending

A team's own controller decorator, `@ApiController('reports')`, built with
`applyDecorators(Controller(path), UseGuards(ApiKeyGuard))`, isn't NestJS's
`@Controller`, so the built-in doesn't read its classes. This stage reads them
as controllers, with their arguments, behind the API key guard:

```rust
use projections_extractor_nestjs_routing::{Controller, Nest, STAGE_CONTROLLERS, Stage, defaults, nest_packages};

fn api_controllers() -> Stage {
    Stage::new("api-controllers", |routing| {
        let packages = nest_packages();
        for file in &routing.files {
            let nest = Nest::of(&file.scanned.imports, &packages);
            for class in &file.scanned.classes {
                if let Some(decorator) = class.decorators.iter().find(|decorator| decorator.name == "ApiController") {
                    let mut controller = Controller::with(&file.path, class, &nest, decorator);
                    controller.enhancers.guards.insert(0, "ApiKeyGuard".to_owned());
                    routing.controllers.push(controller);
                }
            }
        }
        Ok(())
    })
}

fn main() -> std::process::ExitCode {
    projections_extractor_nestjs_routing::run(|options| defaults(options).after(STAGE_CONTROLLERS, [api_controllers()]))
}
```

A project that re-exports NestJS's decorators from a package of its own
(`import {Controller, Get} from '@acme/nest'`) makes the controllers and
applications stages with it: `nest_packages()` with `"@acme/nest"` added, given
to `controllers_stage(packages)` and `applications(global_prefix, packages)` in
place of the built-in's.

[`tests/extend.rs`](tests/extend.rs) is the built-in's extension conformance
test: it composes this stage on top of the default and checks that every route
the built-in draws is there, unchanged, beside the team's controllers' routes.

## Tests

```sh
cargo test -p projections-extractor-nestjs-routing
```

The scanner's and the path builder's rules are this crate's unit tests; the
built-in's output, pinned on its fixtures, and its route tables are
[`nestjs-routes`](../nestjs-routes/README.md#tests)' tests.
