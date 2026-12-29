// Pipeline: the steps that turn a revision's TypeScript files into the extraction. `defaults` is the `nestjs-routes`
// built-in; an extension is the defaults with stages of its own put before or after a named one, or one replaced.
import {Context, log, Pipeline, stageNames, warn, type Diagnostic, type Json, type Stage} from '@githubnext/projections-sdk/extractor'
import type {Entity} from './build.ts'
import {configure} from './configuration.ts'
import {nestPackages} from './controllers.ts'
import {options, type Definition, type Options} from './options.ts'
import {draw, readControllers, readFiles, readValues, scanFiles} from './read.ts'
import {describe, resolve} from './resolve.ts'
import {routing as start, type Revision, type Routing} from './routing.ts'
import {DISCOVERED} from './sources.ts'

/** nestjs-routes' stage names, each `nestjs-routes/` and the stage's own name. */
export const NESTJS_ROUTES = stageNames('nestjs-routes', {
  /** Finds each TypeScript file to read and reads it. */
  FILES: 'files',
  /** Scans each file for its imports, classes and the calls that configure an application. */
  SCAN: 'scan',
  /** Reads the controllers and modules NestJS's decorators declare (the packages its stage is made with name where they come from). */
  CONTROLLERS: 'controllers',
  /**
   * Reads each controller's and handler's path built from static values: string enum members, `const` strings and
   * template literals of them, in the repository's own modules.
   */
  VALUES: 'values',
  /** Finds each application, its global prefix and versioning, and the paths `RouterModule.register` gives modules. */
  APPLICATIONS: 'applications',
  /** Resolves each controller's handlers to their routes, or lists them as unresolved. */
  ROUTES: 'routes',
  /** Draws the routes and unresolved declarations as entities. */
  ENTITIES: 'entities',
})

/** The built-in's name, which `run` reports its failures under. */
export const EXTRACTOR = 'nestjs-routes'

/** The extraction's schema. */
export const SCHEMA = 'api/v0' as const

/** A named step of nestjs-routes' composition, over the `Routing` its stages share. */
export type RoutesStage = Stage<Routing>

/** The files stage (`NESTJS_ROUTES.FILES`): each TypeScript file `sources` selects, or discovery finds. */
export function files(sources?: readonly string[]): RoutesStage {
  return {name: NESTJS_ROUTES.FILES, run: context => readFiles(context.analysis, sources)}
}

/** The scan stage (`NESTJS_ROUTES.SCAN`): each file scanned. */
export function scanStage(): RoutesStage {
  return {name: NESTJS_ROUTES.SCAN, run: context => scanFiles(context.analysis)}
}

/**
 * The controllers stage (`NESTJS_ROUTES.CONTROLLERS`): each file's controllers and modules, NestJS's decorators those
 * imported from `packages` (`nestPackages()`, with a team's own package that re-exports them).
 */
export function controllersStage(packages: readonly string[] = nestPackages()): RoutesStage {
  return {name: NESTJS_ROUTES.CONTROLLERS, run: context => readControllers(context.analysis, packages)}
}

/** The values stage (`NESTJS_ROUTES.VALUES`): each path built from static values, read. */
export function valuesStage(): RoutesStage {
  return {name: NESTJS_ROUTES.VALUES, run: context => readValues(context.analysis)}
}

/**
 * The applications stage (`NESTJS_ROUTES.APPLICATIONS`): each application's configuration, with the global prefix
 * `globalPrefix` sets in place of the code's (`Options.globalPrefix`), NestJS's calls those imported from `packages`
 * (`nestPackages()`, with a team's own) or `@nestjs/core`.
 */
export function applications(globalPrefix?: string, packages: readonly string[] = nestPackages()): RoutesStage {
  return {name: NESTJS_ROUTES.APPLICATIONS, run: context => configure(context.analysis, globalPrefix, packages)}
}

/** The routes stage (`NESTJS_ROUTES.ROUTES`): each route, resolved. */
export function routesStage(): RoutesStage {
  return {name: NESTJS_ROUTES.ROUTES, run: context => resolve(context.analysis)}
}

/** The entities stage (`NESTJS_ROUTES.ENTITIES`): each route and what couldn't be resolved, drawn. */
export function entitiesStage(): RoutesStage {
  return {name: NESTJS_ROUTES.ENTITIES, run: context => draw(context.analysis)}
}

/**
 * The `nestjs-routes` built-in: its stages, in order, the files and applications stages given `options`, and the
 * controllers and applications stages `nestPackages()`.
 */
export function defaults(given: Options = {}): Pipeline<Routing> {
  return new Pipeline([
    files(given.sources),
    scanStage(),
    controllersStage(nestPackages()),
    valuesStage(),
    applications(given.globalPrefix, nestPackages()),
    routesStage(),
    entitiesStage(),
  ])
}

/** What the reader always leaves out, listed in `metadata.limitations`. */
export const LIMITATIONS: readonly string[] = [
  "The routes the controllers' decorators declare, read statically: a controller's or handler's path built from string enum members, const strings and template literals of them is read through the repository's own modules (relative imports, re-exports and the nearest tsconfig.json's paths and baseUrl), to a bounded depth.",
  "Any other computed path (an object's property, a concatenation, a call, a package's export) and a version or option given as a constant aren't evaluated: a handler whose path depends on one is listed as unresolved, with its method, the rest of its path and its guards.",
  "Every route of an application whose global prefix, versioning or RouterModule paths the source doesn't show (a computed argument, calls that disagree, a call outside every application's directory) is unresolved, never given NestJS's default; inputs.globalPrefix supplies a prefix.",
  'A controller is a class decorated with @Controller imported from @nestjs/common, with the handlers of the classes it extends, found by name among the files read (a base class elsewhere, or a mixin, is a warning); a handler a nearer class overrides without a decorator is unresolved.',
  'Every controller read is listed, whether or not a module the application boots imports it; RouterModule.register paths apply to the controllers of the modules they name, matched by class name.',
  "Each application is a file that calls NestFactory.create; the setGlobalPrefix and enableVersioning calls in its directory configure its controllers' routes, except one inside an implementation of the same method on its own object, as NestJS's own forwards it. A global prefix's exclusions match `:param` segments and a trailing wildcard, as path-to-regexp does, and no other patterns.",
  'Controllers are read from TypeScript (.ts, .mts, .cts); one in .tsx or JavaScript is a warning, not read. A file nesting brackets or template literals deeper than 256 is skipped, with a warning.',
  "Routes added outside controllers (middleware, the HTTP adapter's own routes, a document @nestjs/swagger serves) and GraphQL resolvers, microservice message patterns and WebSocket gateways aren't listed.",
  'Routes are listed by path, not in the order NestJS registers them; of several request method decorators on one method, the first (outermost) is read, as NestJS applies it last.',
]

/** What an extraction of nestjs-routes holds, before the subject's presence: its entities and metadata. */
export interface Fields {
  readonly schema: typeof SCHEMA
  readonly entities: Entity[]
  readonly relationships: []
  readonly metadata: Record<string, Json>
}

/**
 * The extraction's fields: the entities, and metadata naming the framework, each application and its configuration,
 * each controller, how many declarations weren't read (with a diagnostic when any weren't) and the limitations.
 */
function fields(routing: Routing): Fields {
  const unresolved = routing.unresolved.length
  if (unresolved > 0) log(`${unresolved} routing declarations weren't read; they are listed as unresolved entities`)
  const metadata: Record<string, Json> = {
    ...routing.metadata,
    framework: 'nestjs',
    authority: "NestJS controllers' decorators, read statically by Projections",
    applications: routing.applications.map(describe),
    controllers: routing.controllers.map(controller => ({file: controller.file, class: controller.class})),
    unresolved,
    limitations: [...LIMITATIONS],
  }
  return {schema: SCHEMA, entities: routing.entities, relationships: [], metadata}
}

/** How `extract` reports what it finds besides the extraction: its warnings, the SDK's `warn` by default. */
export interface Reporting {
  readonly warn?: (warning: Diagnostic) => void
}

/**
 * The extraction fields `compose(options)` makes of `revision` (the SDK's `request`), the definition's inputs read into
 * `Options` first: the built-in's, for `defaults`. The subject's anchors are checked through `revision`, so the SDK's
 * `extraction()` and `result()` report its presence. A failure the built-in understands is a `RoutesFailure`.
 */
export async function extract(
  revision: Revision & {readonly definition: Definition},
  compose: (given: Options) => Pipeline<Routing> = defaults,
  {warn: report = warn}: Reporting = {},
): Promise<Fields> {
  const pipeline = compose(options(revision.definition))
  const shared = start(revision, report)
  await pipeline.run(new Context<Routing>(shared, ['route', 'unresolved']))
  if (shared.discovered) {
    // Discovered, the subject is the files that declare a controller: a revision without one (before the application
    // had any) is absent.
    revision.subjectMatchesAny(
      DISCOVERED,
      shared.controllers.map(controller => controller.file),
    )
  }
  return fields(shared)
}
