# Effect dependency injection

`effect-di` reads an Effect 3 or Effect 4 TypeScript project and maps services,
Layer registrations, and each implementation's typed requirements. The
[dependency-injection renderer](../renderers/dependency-injection.md) shows
changes in wiring and lifetime across revisions.

<!-- generated: facts -->

- ID: `effect-di`
- Extraction schema:
  [`architecture/v0`](../../reference/schemas/architecture.md)
- Drawn by default with:
  [`dependency-injection`](../renderers/dependency-injection.md)
- Needs `--trust`: No (`none`)
- Default timeout: 3 minutes (`execution.timeoutMs` 180000)
- Suggested when the repository has: `package.json`, `**/package.json`

<!-- end generated: facts -->

Run your package manager's install first. The extractor uses the project's
installed TypeScript 5 or 6 compiler and Effect declarations. It reads source
and types without importing the application or running a Layer.

```sh
projections explore
projections init effects --extractor effect-di
```

Explore looks for a direct `effect` dependency in `package.json`. The extractor
uses the root TypeScript configuration by default. Set `inputs.tsconfig` to the
repository-relative configuration for a workspace package or to narrow the files
under analysis. Options that make the compiler report on its own work
(`traceResolution`, `diagnostics`, `extendedDiagnostics`, `explainFiles`,
`listFiles` and `listEmittedFiles`) are ignored, so a configuration that turns
them on for local builds still extracts.

## Effect versions

The extractor reads the Effect major each TypeScript project resolves: it
resolves `effect` as that project's compiler does and reads the `version` in the
installed package's `package.json`. It never guesses the major from how the code
is written, so a solution whose projects resolve different majors reads each
with its own rules. A project that resolves a major other than 3 or 4 (Effect 2,
for example) fails with an error naming the version it resolved.

Equivalent wiring has the same identities in either major: a service is keyed by
its tag's identifier, and a registration by its provision site and service. A
class declared with `Context.Tag('orders/Database')` in Effect 3 and with
`Context.Service<Database, Shape>()('orders/Database')` in Effect 4 is the same
service, and the same Layers provided at the same site are the same
registrations and implementations.

## What it reads

- Layer output types identify services. A service is keyed by its tag's
  identifier (`Context.Tag('orders/Database')` is `orders/Database`). In Effect
  3 that's `Context.Tag`, `Effect.Tag`, `Context.Reference`, `Effect.Service`
  and `Context.GenericTag`. In Effect 4 it's a `Context.Service` class or value
  (`Context.Service<Mailer>('orders/Mailer')`). A tag the project declares is a
  service even when no Layer provides it, and two tags for one type are two
  services. Input types become dependency edges. An Effect 4 `Context.Reference`
  has a default value and never appears in a Layer's types, so it isn't a
  service in the graph. A service is labeled by its type's name; a type without
  one, such as a tuple or a module's namespace, is labeled by its text as
  `typescript-public-api` writes it (`typeof import("schemas")`), never by a
  path on disk.
- `Layer.merge`, `mergeAll`, `provide`, and `provideMerge` reveal the
  participating Layers and retain their individual requirements after
  composition. Layers held in variables and static class properties are
  followed, including a static Layer that reads another
  (`this.layerNoDeps.pipe(…)`); an instance property is a Layer of its own for
  each instance. An Effect 3 `Effect.Service` class's `Default` is named for its
  class (`Orders.Default`) and brings the `dependencies` the class lists. In
  Effect 4, a Layer is named for the declaration that holds it (`Orders.layer`),
  or for its constructor when it's written inline (`Layer.effect`).
- Explicit `Effect.provide` calls identify provision sites. Separate sites get
  separate registrations even when they reuse the same Layer. A registration is
  identified by its site and service, not its implementation, so providing a
  different Layer at the same site reads as the same registration with a new
  implementation.
- Within a site, Effect builds a Layer once however often the composition
  reaches it (`Orders.Default` twice is one Layer). `Layer.fresh` builds what it
  wraps in a memo map of its own each time it is reached, so its Layers are
  transient and shared only with each other within that build. Effect 4's
  `Effect.provide(…, {local: true})` builds the provision's Layers apart from
  any its program already built, so they're transient too, with the scope
  `Effect.provide local`.

The lifetime comes from where and how a Layer is provided. A provision at module
top level runs once, as does one in a function the project calls exactly once,
directly from such code (a `main` bootstrap), so its Layers are singletons. A
named module-level export that holds an Effect value is the exception: it builds
its Layers each time it runs, so the graph marks them as scoped and memoized per
run. A provision in any other function, such as a request handler passed to a
server, an exported function the project never calls itself, or a method, runs
on every call, so its Layers are scoped to that call. A Layer that acquires a
resource with a finalizer keeps its lifetime, and the registration records how
as `resourceScope`: in Effect 3 that's `Layer.scoped` or an `Effect.Service`
with `scoped`, and in Effect 4, which has no `Layer.scoped`, it's a
`Layer.effect` whose effect requires `Scope` (`Layer.effect scoped`).

The graph describes statically visible wiring. Where a factory or an expression
hides the internal graph, the extractor shows its typed Layer boundary. Runtime
branches and calls that construct Layers dynamically may add wiring outside what
the compiler can resolve. A program that an HTTP router runs per request reads
as provided once when its provision is outside any function. Effect 4 reuses a
Layer that an enclosing `Effect.provide` or runtime already built, which the
graph doesn't follow across provisions: each provision is its own registration.

When a Layer's services don't resolve (`any`, `unknown` or a type parameter only
its callers resolve, for example because a tag's import is missing), or a value
given to `Effect.provide` or composed into a Layer doesn't resolve at all, the
extraction warns at the first TypeScript error that explains it rather than
leaving it out silently.

## Inputs

<!-- generated: inputs -->

| Input      | Meaning                                                                 |
| ---------- | ----------------------------------------------------------------------- |
| `tsconfig` | TypeScript configuration path; defaults to the project's tsconfig.json. |

<!-- end generated: inputs -->

## Start from this definition

<!-- generated: definition -->

```json
{
  "extractor": "effect-di",
  "id": "effect-di",
  "renderer": "dependency-injection",
  "title": "Effect dependency injection"
}
```

<!-- end generated: definition -->
