---
description: A NestJS application's controllers as their routes (api/v0)
---

# NestJS routes — `api/v0`

`nestjs-routes` describes the routes a NestJS application's controllers declare:
one `route` entity per route a handler serves, and an `unresolved` entity for
each handler or configuration call it can't read without running the
application. The [`api`](../../renderers/api/README.md) renderer lists them by
path, each with its signature: the controller and handler, and the versions,
host, guards, interceptors, pipes, filters and response decorators it has.

```json
{
  "id": "routes",
  "extractor": "nestjs-routes",
  "inputs": {"sources": ["apps/api/src"]}
}
```

- `inputs.sources`: TypeScript files, folders or globs to read. Without it,
  every `.ts`, `.mts` and `.cts` file outside `node_modules/`, build output
  (`dist/`, `build/`, `out/`), tests (`test/`, `__tests__/`, `*.spec.ts`,
  `*.e2e-spec.ts`), fixtures and examples. A revision without a controller is
  absent. A `.ts` file that isn't UTF-8 text (a video segment, `seg_000.ts`)
  isn't read, and `metadata.skipped` lists it with why.
- `inputs.globalPrefix`: the global prefix every route has (`"api"`), in place
  of what the applications' `setGlobalPrefix` calls set; `""` for none. Set it
  when the prefix comes from configuration the source doesn't show. The
  exclusions the code declares still apply.

The built-in is composable: it is the default composition of the public
[`nestjs-routing`](../nestjs-routing/README.md) library's stages, and this crate
only describes it. A team's own controller decorators are a stage it adds in a
small custom extractor; see [Extending](#extending).

## Why it reads the source

NestJS has no committed artifact that lists routes, and computes them only while
an application starts: its `RoutesResolver` reads the same decorator metadata
this extractor reads and registers each route with the HTTP adapter. Booting the
application needs each revision's dependencies installed and built, and often a
database or configuration a CI job doesn't have, which history comparisons can't
afford. So, like `rails-routes`, `phoenix-routes` and `laravel-routes`, this
built-in reads the controllers' source itself, with a small TypeScript scanner:
no Node, no TypeScript compiler, no `node_modules` and no `--trust`. It
evaluates nothing: a controller's or handler's path built from static values
(string enum members, `const` strings and template literals of them, followed
through the repository's own modules) is read, and any other argument that isn't
a literal is listed as unresolved rather than guessed. The
[docs page](../../../docs/builtins/extractors/nestjs-routes.md#limitations)
lists what that misses.

## Routes in the code, or in the OpenAPI document

`nestjs-routes` shows the routes the controllers' code declares;
[`openapi-spec`](../openapi-spec/README.md) shows what an OpenAPI document says.
They can disagree: a handler added without updating a hand-written
`openapi.yaml`, or a document `@nestjs/swagger` generates at run time that isn't
in the repository. A repository with both can keep both projections and see the
drift in a pull request that changes one without the other.

## How routes are read

- A controller is a class decorated with `@Controller` imported from
  `@nestjs/common` (named, renamed or through a namespace import), with a path,
  an array of paths, or `{path, version, host}`. Another framework's
  `@Controller`, and decorators on classes that aren't controllers, are ignored.
- A handler is a method decorated with `@Get`, `@Post`, `@Put`, `@Patch`,
  `@Delete`, `@Options`, `@Head`, `@All`, `@Search`, `@Sse`, `@Propfind`,
  `@Proppatch`, `@Mkcol`, `@Copy`, `@Move`, `@Lock` or `@Unlock`, with a path,
  an array of paths, or none. Static methods aren't handlers. Of several such
  decorators on a method, the first is read, as NestJS applies it last, and a
  warning names the others.
- A controller inherits the handlers of the classes it extends, as NestJS
  registers them. A handler that the controller, or a class between it and the
  base, overrides without a request method decorator is unresolved, its reason
  naming the override
  (`Middle.foo overrides it without a request method decorator`). A base class
  is found by name among the files read; one that isn't there, several that
  share its name, or a mixin (`extends Auditable(Base)`) is a warning, and its
  handlers aren't listed.
- An option a spread may set is computed: `@Controller({ ...options })` and
  `@Controller({ path: 'safe', ...options })` have unknown paths, as a later
  property overwrites an earlier one in JavaScript.
- `@Version`, `@HttpCode`, `@Redirect`, `@Header`, `@Render`, `@UseGuards`,
  `@UseInterceptors`, `@UsePipes` and `@UseFilters` on the handler (and the last
  four on the class) are recorded; every other decorator is recorded as written.
- An application is a file that calls `NestFactory.create`, rooted at its
  directory (its `src` folder's parent). Its
  `setGlobalPrefix(prefix, {exclude})` and
  `enableVersioning({type, prefix, defaultVersion})` calls, in its directory,
  give its controllers' routes their prefix and versions, whichever file makes
  them (a `configure(app)` helper needn't import NestJS), except a call that
  forwards the method from its own implementation (NestJS's own
  `setGlobalPrefix(prefix)`, which calls `this.config.setGlobalPrefix(prefix)`):
  inside a method of the same name, on `this` or `super`. `NestFactory` and
  `RouterModule` are resolved through each file's imports, so
  `import {NestFactory as Factory}` and `core.RouterModule.register` read too.
- `RouterModule.register([...])` gives each module it names a path (its
  `children` nested, a module listed as a child at its parent's path), and a
  `@Module({controllers: [...]})` puts those controllers' routes under it.
- A setting the source doesn't show is unknown, never absent: a computed global
  prefix, versioning or `RouterModule` routes, an exclusion that can't be read,
  calls that disagree, a call outside every application's directory (which may
  configure any of them), or a routed module whose controllers can't all be
  read. Every route that depends on it is unresolved, with the reason and the
  call, rather than listed at NestJS's default. `inputs.globalPrefix` supplies a
  prefix the source doesn't show. A controller outside every application's
  directory is unresolved too when any application has a prefix or versioning,
  since which one mounts it can't be told.
- Paths join as NestJS's `RoutePathFactory` joins them: global prefix (unless an
  exclusion matches), URI version, module path, controller path, handler path.

The scanner skips comments, and reads strings, template literals and regular
expression literals as one token each, so a `@Get(` inside any of them is never
a decorator. A substitution's code is read as code, its regular expressions
included, and a `/` after a control statement's head (`if (…) /}/.test(x)`)
starts a regular expression. A reserved word after `.` or `?.` is a property's
name, never a keyword: `obj.if(4) / 2` and `obj.return / 2` are divisions. A `/`
whose regular expression wouldn't close on its line is a division, and a later
`/` on the line can still start one; where each body would close is remembered
per position, so a long line is read in linear time. Each bracket knows its
closing bracket from tokenizing, so scanning stays linear. A file it can't
tokenize (a string that never ends, or brackets and template literals nested
deeper than 256) is skipped with a warning, and an `import` it can't read is
left out with one. Controllers are read from `.ts`, `.mts` and `.cts` files; one
named `*.controller.tsx` or `*.controller.js` (and the like) is reported as a
warning rather than read. A class may have `const`, `in` and `out` type
parameters.

## What the extraction contains

- `route`: identified by path and method, `route:/api/orders/:id GET`, so IDs
  order routes by path; with several applications, by application directory
  first (`route:apps/api:/orders GET`). With header, media type or custom
  versioning, the versions follow (`route:/orders GET version 2`). A second
  route at the same key is `… #2`. Its label is `GET /api/orders/:id`. Data:
  `signature`, `verbs`, `path`, `params` (the path's parameters), `versions`,
  `versioning`, `controller`, `handler`, `decorator`, `hosts`, `guards`,
  `interceptors`, `pipes`, `filters`, `decorators` (the others, class first),
  `status` (`@HttpCode`), `redirect`, `headers`, `render`, `parameters` and
  `returns` (the handler's, as written), `inheritedFrom` (the base class an
  inherited handler is declared in, whose file its evidence names) and
  `application`.
- `unresolved`: a handler whose path or URI version is computed, whose
  application's configuration can't be told, or that a nearer class overrides
  without a decorator, identified by file and handler
  (`unresolved:src/orders/orders.controller.ts:OrdersController.featured`), or a
  configuration call, identified by file and text. Data: `signature` (the reason
  and the text, then a handler's method, paths and enhancers), `text`, `reason`,
  `controller`, `handler`, `verbs` and `application`. A handler, unless an
  override is why, also has `paths` (the controller's and handler's paths
  joined, each computed one as written in `${…}`: `/${ROUTES.featured}/:id`),
  `guards`, `interceptors`, `pipes`, `filters` and `decorators`, as a route
  does.

Each item's evidence names its file and line. Metadata records each application
(its directory, bootstrap files, global prefix with its exclusions, versioning,
and `modulePaths`; a setting that can't be told is
`{"unknown": reason, "text": …}`), each controller read, the number unresolved
and the extraction's limitations.

## Extending

A team's own controller decorator, such as `@ApiController('reports')` built
with `applyDecorators(Controller(path), UseGuards(ApiKeyGuard))`, isn't NestJS's
`@Controller`, so the built-in doesn't read its class. Teach it with a stage
after `controllers` that reads those classes with the library's
`Controller::with`, which reads a decorator's arguments as `@Controller`'s. The
extension is a custom extractor: a small Rust program that runs the library's
`run` with the default composition and your stage. It draws every route the
built-in draws, under the same IDs, plus your controllers' routes:

```rust
use projections_extractor_nestjs_routing::{Controller, Nest, STAGE_CONTROLLERS, Stage, defaults, nest_packages};

fn main() -> std::process::ExitCode {
    let api_controllers = Stage::new("api-controllers", |routing| {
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
    });
    projections_extractor_nestjs_routing::run(|options| defaults(options).after(STAGE_CONTROLLERS, [api_controllers]))
}
```

```json
{
  "id": "routes",
  "extractor": {
    "command": ["cargo", "run", "--quiet", "--manifest-path", "tools/routes/Cargo.toml"],
    "sources": ["tools/routes"]
  },
  "renderer": "api"
}
```

The [`nestjs-routing` README](../nestjs-routing/README.md) describes the core
(the scanner, the controller model and the route builder), the stages, and the
complete example its extension conformance test runs.

## Tests

```sh
cargo test -p projections-extractor-nestjs-routes
```

`tests/output.rs` pins the extraction (or failure) and the diagnostics the
built-in writes for each fixture and input in `tests/fixtures/goldens`, byte for
byte: `orders/v1` and `v2`, an orders service a few changes apart (v2 adds
`GET /api/orders/:id`), and `monorepo`, two applications and a shared library
with the edge cases (array paths, header and URI versioning, a global prefix's
exclusions, `RouterModule` children, computed paths, versions and prefixes, and
decorators in comments, strings and regular expressions).

`tests/routes.rs` checks the route tables against NestJS's own path building,
and keeps the `api` renderer's NestJS scenario
(`packages/renderers/api/fixtures/nestjs-{before,after}.json`) equal to this
extractor's output; `PROJECTIONS_UPDATE_GOLDEN=1` regenerates the golden files.
