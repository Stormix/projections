# NestJS routes

This extractor reads a NestJS application's controllers and lists every route
they declare: its HTTP method, full path, the controller class and handler
method that serve it, and the version, guards, interceptors, pipes and other
decorators it has. When you compare two revisions in a pull request, it answers
a simple question: which endpoints does this change add, remove, move, or put
behind different guards?

<!-- generated: facts -->

- ID: `nestjs-routes`
- Extraction schema: [`api/v0`](../../reference/schemas/api.md)
- Drawn by default with: [`api`](../renderers/api.md)
- Needs `--trust`: No (`none`)
- Default timeout: 30 seconds (`execution.timeoutMs` 30000)
- Suggested when the repository has: `*.controller.ts`, `**/*.controller.ts`,
  `*.controller.mts`, `**/*.controller.mts`, `*.controller.cts`,
  `**/*.controller.cts`

<!-- end generated: facts -->

## When to use it

Use this extractor in any NestJS application when you want to review routing
changes as the routes they produce rather than as decorator diffs. A handler
gaining `@Get(':id')`, a controller's path changing, a `@Version` or
`RouterModule` path moving routes, or a handler gaining a guard all show up as
concrete routes.

Projections reads the controllers' TypeScript source itself, the way NestJS's
router builds paths from their decorators: no TypeScript compiler, no
`node_modules`, no build and no `--trust`. It needs only Node.js 20 or newer on
`PATH`, which runs its reader. It runs quickly on any revision in your history,
even old commits whose dependencies you no longer have.

It only sees what the controllers' decorators declare with literal arguments, or
with paths built from static values (see
[paths from constants](#paths-from-constants) and
[what it can't see](#what-it-cant-see)). Pair it with
[`nestjs-di`](nestjs-di.md) to review the modules and providers behind those
routes.

### Routes in the code, or in the OpenAPI document

`nestjs-routes` and [`openapi-spec`](openapi-spec.md) answer different
questions. `nestjs-routes` shows the routes the controllers' code declares.
`openapi-spec` shows what an OpenAPI document says the API is. They can
disagree: a handler added without updating a hand-written `openapi.yaml`, or a
document that `@nestjs/swagger` generates when the application runs and that
isn't committed, so `openapi-spec` has nothing to read. A repository with both
can keep both projections, and a pull request that changes one without the other
shows the drift.

## What it reads

By default, the extractor reads every `.ts`, `.mts` and `.cts` file outside
`node_modules/`, build output (`dist/`, `build/`, `out/`), tests (`test/`,
`*.spec.ts`, `*.e2e-spec.ts`) and the like. You can point it at specific files,
folders or globs with `sources`. A controller in a `.tsx` or JavaScript file
(`orders.controller.js`) isn't read; the extraction warns about each one. A
`.ts` file that isn't UTF-8 text isn't TypeScript source (an MPEG transport
stream video segment such as `public/videos/seg_000.ts`, say): it isn't read,
and `metadata.skipped` lists it with why. One that isn't a video is a warning
too, in case it is a controller saved in another encoding.

A **controller** is a class decorated with `@Controller` imported from
`@nestjs/common` (by name, under another name, or through a namespace import).
Each method decorated with `@Get`, `@Post`, `@Put`, `@Patch`, `@Delete`,
`@Options`, `@Head`, `@All`, `@Search`, `@Sse` or one of the WebDAV decorators
is a **handler**, and so is each handler a controller inherits from a class it
extends (found by name among the files read). Decorators in comments, strings,
template literals and regular expressions are skipped, and so are classes
another framework's `@Controller` decorates and methods of classes that aren't
controllers.

Each handler's routes are built the way NestJS's router builds them, joining:

1. The **global prefix** the application's `app.setGlobalPrefix('api')` sets,
   unless one of its `exclude` entries matches the route (a path, or
   `{path, method: RequestMethod.GET}`).
2. The **URI version** (`/v1`), when `app.enableVersioning()` uses URI
   versioning: the handler's `@Version`, else the controller's `version` option,
   else the `defaultVersion`. Each version is its own route, and
   `VERSION_NEUTRAL` adds none. With header, media type or custom versioning,
   the versions are recorded beside the path instead.
3. The **module's path**, when `RouterModule.register([...])` gives the module
   that declares the controller one, its `children` included.
4. The **controller's path**: `@Controller('orders')`, an array of paths, or
   `@Controller({path, version, host})`.
5. The **handler's path**: `@Get(':id')`, an array of paths, or none.

An application is a file that calls `NestFactory.create`; the `setGlobalPrefix`
and `enableVersioning` calls in its directory (its `src` folder's parent)
configure its controllers, including calls in a helper such as `configure(app)`.
NestJS's own implementation of `setGlobalPrefix`, which forwards it with
`this.config.setGlobalPrefix(prefix)`, configures no application. `NestFactory`
and `RouterModule` are found through each file's imports, under any name. In a
monorepo with several applications, each route's ID names its application's
directory.

### Paths from constants

A controller's or handler's path doesn't have to be a literal. The extractor
reads, without running anything:

- a string enum member: `@Controller(ApiPath.Rest)`, with
  `enum ApiPath { Rest = 'rest' }`;
- a `const` string: `@Get(ORDERS)`, with `export const ORDERS = 'orders'`
  (`as const` included);
- a template literal made only of those:
  ``@Get(`${ApiPath.Rest}/${ORDERS}/:id`)``, an enum member's own initializer
  included.

It follows them through the repository's own modules: relative imports, barrel
files (`export * from './paths'`, `export { a as b } from './paths'`), namespace
imports, and the `compilerOptions.paths` and `baseUrl` of the nearest
`tsconfig.json` (and the files it extends within the repository), reading a
module outside `sources` when a path's value is there. It follows at most 16
references (imports, re-exports and constants that name another), and a cycle of
references ends. Only what a module exports is imported from it, as TypeScript
reads it: a private `const` never hides a name the module re-exports. A
package's exports, a `let`, a numeric enum member, an object's property, a
concatenation (`'a' + b`), a call, a value longer than 2,048 characters, and a
path in a class declared inside a function (where a parameter may shadow the
module's name) stay computed.

Each route becomes a `route` entity labeled with its method and path
(`GET /api/orders/:id`). Its signature names the controller and handler, then
its header versions, host, guards, interceptors, pipes, filters, `@HttpCode`,
`@Redirect`, `@Header`, `@Render` and whether it streams server-sent events,
such as `OrdersController.findOne guards [JwtAuthGuard]`. Its data also records
the path's parameters, the handler's parameters and return type as written, and
the other decorators on the class and the method (`@Roles('admin')`).

### What it can't see

Some routes only exist once the application runs. Rather than guessing, the
extractor lists them as `unresolved` entities with their source location and a
reason. An unresolved handler, unless an override is why, keeps what is known of
its route: its method, its `paths` (the controller's and handler's paths joined,
the computed part as written in `${…}`, such as `/${ROUTES.featured}/:id`), and
its guards, interceptors, pipes, filters and other decorators, also in its
signature:

- **Computed paths**: a path the extractor can't read from static values, such
  as an object's property (`@Get(ROUTES.featured)`), a value from configuration
  or a call. The handler is listed as unresolved; the extractor never evaluates
  the expression.
- **Computed options**: a controller option a spread may set
  (`@Controller({ path: 'safe', ...options })`), or a computed version under URI
  versioning. Each affected handler is unresolved.
- **Configuration the source doesn't show**: a global prefix from an environment
  variable or configuration service, versioning options in a variable, a
  `RouterModule.register(routes)` whose routes are a variable, an exclusion that
  can't be read, two calls that disagree, or a call in a shared library outside
  every application's directory. It isn't treated as absent: every route that
  depends on it is unresolved, with the call that couldn't be read. Set
  `globalPrefix` when the prefix comes from configuration.
- **Overridden handlers**: a handler that a class between it and the controller
  (or the controller itself) overrides without a request method decorator. The
  reason names the override, such as
  `Middle.foo overrides it without a request method decorator`.
- **Routes outside controllers**: middleware, the HTTP adapter's own routes, and
  a document `@nestjs/swagger` serves. GraphQL resolvers, microservice message
  patterns and WebSocket gateways aren't HTTP routes and aren't listed.

## Options

<!-- generated: inputs -->
<!-- prettier-ignore -->
| Input | Meaning |
|---|---|
| `globalPrefix` | The global prefix every route has, in place of what setGlobalPrefix sets ("" for none); otherwise read from each application's setGlobalPrefix call. |
| `sources` | TypeScript files, folders or globs to read; otherwise every .ts file outside node_modules, build output and tests. |

<!-- end generated: inputs -->

## Extending it with your conventions

The built-in is composable: it is composed from the public TypeScript library
`@githubnext/projections-sdk/extractors/nestjs-routes`. When your controllers
use a decorator of your own, such as an `@ApiController('reports')` built with
`applyDecorators` that adds a guard, or your project re-exports NestJS's
decorators from a package of its own, add a small stage that reads it. You write
this in a small typed program, run as a custom extractor, without forking the
built-in; it keeps every route the built-in draws, under the same IDs. See
[Extending](../../../packages/extractors/nestjs-routes/README.md#extending).

## What a comparison shows

The [`api`](../renderers/api.md) renderer sorts routes by path so all routes for
a resource stay grouped together.

- **Added or removed routes**, such as a new handler, or a route moved to a new
  path. Because a route's identity is its method and path, changing either one
  shows up as a removal and an addition.
- **Modified routes**, where the same method and path now reach a different
  handler, or gain or lose a guard, interceptor, pipe, filter, status code or
  decorator. Changed portions of the signature are struck through and underlined
  in place.
- **Added or removed unresolved declarations**, so a new handler with a computed
  path is still visible even though its route isn't.

## Start from this definition

<!-- generated: definition -->

```json
{
  "extractor": "nestjs-routes",
  "id": "nestjs-routes",
  "renderer": "api",
  "title": "NestJS routes"
}
```

<!-- end generated: definition -->

## Limitations

- The source is read statically, so arguments that aren't literals, or paths
  built from static values, aren't evaluated (see
  [what it can't see](#what-it-cant-see)). A global prefix, version or other
  option given as a constant stays computed.
- Every controller read is listed, whether or not a module the application boots
  imports it. `RouterModule` paths apply to the controllers of the modules they
  name, matched by class name, so two modules sharing a name in one repository
  are confused.
- A controller in a shared library, outside every application's directory, is
  unresolved when any application sets a global prefix or versioning, since
  which application mounts it can't be told.
- A base class is found by name among the files read. One in a package, several
  sharing its name, or a mixin (`extends Auditable(Base)`) is reported as a
  warning, and the handlers it would add aren't listed.
- A global prefix's exclusions match `:param` segments and a trailing wildcard,
  as path-to-regexp matches them, and no other patterns.
- Routes are ordered by path rather than NestJS's registration order. Of several
  request method decorators on one method, the first (outermost) is read, as
  NestJS applies it last, and the others are reported as warnings.
- The `api` renderer displays up to 500 routes (putting changed routes first in
  a comparison); the host's table view shows all of them.

## Related

- [`api`](../renderers/api.md) — the renderer that displays the routes.
- [`openapi-spec`](openapi-spec.md) — what an OpenAPI document says the API is.
- [`nestjs-di`](nestjs-di.md) — the modules, providers and dependency graph
  NestJS resolves.
- [The default comparator](../comparators/default.md) — determines what changed
  between revisions.

## How it works

See the [package README](../../../packages/extractors/nestjs-routes/README.md)
for how the controllers are read and how the extraction is shaped.

## Build your own

Consider writing a custom extractor if the controllers' source doesn't capture
what you need:

- **The registered route table**, including routes from computed paths, by
  starting the application with `--trust` and reading what its HTTP adapter
  registered. Comparing history then requires an environment that installs and
  builds each revision.
- **Routes grouped by what protects them**, as an architecture graph of guards
  and the routes behind each.

**In VS Code**, open the Projections view, select **+ New Projection…**, choose
**Write a custom extractor, renderer or comparator** › **Custom extractor**, and
pick a language. You can also choose **Ask an agent to write it** and describe
what you want to see.

**With the CLI**:

```sh
projections init <id> --language node --renderer api
```

An extractor can be any program that prints an extraction. Test your changes as
you go with `projections show -p <id> --trust`.
[Write your first extractor](../../guides/first-extractor.md) walks through a
complete example, and the [`api/v0` schema](../../reference/schemas/api.md)
documents the fields the `api` renderer expects.
