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

The built-in is composable: it is the default composition of the stages of its
public, typed TypeScript library,
`@githubnext/projections-sdk/extractors/nestjs-routes`, which the TypeScript
helper runs in Node.js. A team's own controller decorators are a stage it adds
in a small custom extractor; see [Extending](#extending).

## Why it reads the source

NestJS has no committed artifact that lists routes, and computes them only while
an application starts: its `RoutesResolver` reads the same decorator metadata
this extractor reads and registers each route with the HTTP adapter. Booting the
application needs each revision's dependencies installed and built, and often a
database or configuration a CI job doesn't have, which history comparisons can't
afford. So, like `rails-routes`, `phoenix-routes` and `laravel-routes`, this
built-in reads the controllers' source itself, with a small TypeScript scanner
run in Node.js: no TypeScript compiler, no `node_modules`, nothing of the
application loaded and no `--trust`. It reads files alone, so it reads a commit
from Git objects without checking it out. It evaluates nothing: a controller's
or handler's path built from static values (string enum members, `const` strings
and template literals of them, followed through the repository's own modules) is
read, and any other argument that isn't a literal is listed as unresolved rather
than guessed. The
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
`@Controller`, so the built-in doesn't read its class. Teach it with a stage of
your own, composed on the built-in's from its public library,
`@githubnext/projections-sdk/extractors/nestjs-routes`, with the SDK's
[stage primitives](../../sdk/README.md#composing-extractor-libraries). The
built-in is `defaults(options)` run by `extract`: its entry,
[`src/routes.ts`](src/routes.ts), which the TypeScript helper runs, imports only
that library and the SDK's request.

- **Options.** `options(definition)` reads the definition's inputs once into
  `Options` (`sources`, `globalPrefix`), rejecting what the built-in rejects;
  `run` and `extract` give them to `compose`.
- **Stages.** `defaults(options)` is `nestjs-routes/files`, `scan`,
  `controllers`, `values`, `applications`, `routes` and `entities`
  (`NESTJS_ROUTES.FILES` to `NESTJS_ROUTES.ENTITIES`), each made by its factory:
  `files(sources)`, `scanStage()`, `controllersStage(packages)`,
  `valuesStage()`, `applications(globalPrefix, packages)`, `routesStage()` and
  `entitiesStage()`. Put a stage of your own before or after one of them, or
  replace or remove one, with `before`, `after`, `replace` and `without`.
- **Facts.** Each stage reads and adds to the analysis (`Routing`): the files
  read with what the scanner found in each (`files[].scanned`: imports, classes
  with their decorators and members, and the calls that configure an
  application), the controllers and modules, the applications, and the routes
  and unresolved handlers built from them.
- **Helpers.** `Nest.of(imports, packages)` tells which names in a file are
  NestJS's, `controllerWith(path, class, nest, decorator)` reads a class as a
  controller with a decorator's arguments read as `@Controller`'s, and
  `inherit(analysis, packages)` adds the handlers each controller inherits from
  the classes it extends, once per controller, so a stage that adds controllers
  after the `controllers` stage calls it for its own.

Here the extension reads each class `@ApiController` decorates as a controller
behind the API key guard. It draws every route the built-in draws, under the
same IDs, plus your controllers' routes:

```ts
import {
  controllerWith,
  defaults,
  inherit,
  Nest,
  NESTJS_ROUTES,
  nestPackages,
  type RoutesStage,
  run,
} from '@githubnext/projections-sdk/extractors/nestjs-routes'

const apiControllers: RoutesStage = {
  name: 'shop/api-controllers',
  run({analysis}) {
    const packages = nestPackages()
    for (const file of analysis.files) {
      const nest = Nest.of(file.scanned.imports, packages)
      for (const declared of file.scanned.classes) {
        const decorator = declared.decorators.find(found => found.name === 'ApiController')
        if (!decorator) continue
        const controller = controllerWith(file.path, declared, nest, decorator)
        controller.enhancers.guards.unshift('ApiKeyGuard')
        analysis.controllers.push(controller)
      }
    }
    // The handlers they inherit, as the controllers stage adds the built-in's: theirs alone, once.
    inherit(analysis, packages)
  },
}

await run(options => defaults(options).after(NESTJS_ROUTES.CONTROLLERS, apiControllers))
```

```json
{
  "id": "routes",
  "extractor": {
    "command": ["node", "tools/routes.ts"],
    "sources": ["tools/routes.ts"],
    "access": "files",
    "linkFree": ["windows"]
  },
  "renderer": "api"
}
```

Declare the script as a custom extractor run with `node`, with the SDK
installed. Running a `.ts` file directly needs Node.js 22.18 or newer, which
strips its types; on Node.js 20, compile it to JavaScript first, or write it in
JavaScript. Like the built-in, it reads the source as files
(`"access": "files"`), and it takes the same inputs. Unlike the built-in, it
needs `--trust`, as every custom command does: Projections runs a command it
doesn't know. It declares `"linkFree": ["windows"]`, as the built-in does: on
Windows Node can't open a file relative to its folder, so without the runner's
copy with no links in it, a junction another process swaps in while a file is
opened can't be ruled out
([a copy with no links in it](../../../docs/runner/link-free.md)). `run` reports
the subject's presence as the built-in does: a revision without a controller it
discovers is absent.
[`nestjs-routes.test.ts`](../../sdk/test/nestjs-routes.test.ts) composes the
same stage with the conformance harness: it keeps the built-in's extraction and
adds only its own routes.

## Requirements

Node.js 20 or newer on `PATH`, which runs the library. It reads the TypeScript
source as files: it needs no TypeScript compiler, no installed packages and no
`--trust`. On Windows it reads the runner's copy of those files with no links in
it ([a copy with no links in it](../../../docs/runner/link-free.md)), since Node
can't refuse a link at every folder of a path there itself.

## Tests

```sh
npm test --workspace @githubnext/projections-sdk
cargo test -p projections-extractor-nestjs-routes
```

[`nestjs-routes.test.ts`](../../sdk/test/nestjs-routes.test.ts) pins the
extraction (or failure) and the diagnostics the built-in writes for each fixture
and input in `tests/fixtures/goldens`, byte for byte: `orders/v1` and `v2`, an
orders service a few changes apart (v2 adds `GET /api/orders/:id`), and
`monorepo`, two applications and a shared library with the edge cases (array
paths, header and URI versioning, a global prefix's exclusions, `RouterModule`
children, computed paths, versions and prefixes, and decorators in comments,
strings and regular expressions). The SDK's other `nestjs-routes-*` tests check
the scanner, the factories and the route tables against NestJS's own path
building. The Rust tests check what the crate decides before Node runs: the
inputs it rejects, and a revision without TypeScript source.
