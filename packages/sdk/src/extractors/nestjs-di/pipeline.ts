import {
  extraction,
  requireTrust,
  type Entity,
  type Extraction,
  type ExtractorContext,
  type Json,
  type Registration,
  type Relationship,
} from '@githubnext/projections-typescript-support/nestjs'
import {Context, Pipeline, type Stage, type Relationship as GraphRelationship, stageNames} from '../../extractor/pipeline.ts'
import {withAnalysis, type Analysis} from './analysis.ts'
import {options, type Options} from './options.ts'
import {dependencyOf, drawModule, register, RESERVED, type NestContext} from './registry.ts'

/** A named step of nestjs-di's composition. */
export type NestStage = Stage<Analysis>

/** nestjs-di's stage names, each `nestjs-di/` and the stage's own name. */
export const NESTJS_DI = stageNames('nestjs-di', {
  /** Draws each module the extraction keeps, and its declared imports of the others. */
  MODULES: 'modules',
  /** Draws each kept registration: its service, the registration and its implementation. */
  REGISTRATIONS: 'registrations',
  /** Draws the injections between kept registrations: what each implementation depends on, and what each alias aliases. */
  DEPENDENCIES: 'dependencies',
})

/** The extraction's schema. */
export const SCHEMA = 'architecture/v0'
/** The vocabulary of nestjs-di's extractions, which the built-in declares beside them. */
export const VOCABULARY = 'dependency-injection/v0'

/** The modules stage (`NESTJS_DI.MODULES`): each module the extraction keeps, and its declared imports of the others. */
export function modules(): NestStage {
  return {
    name: NESTJS_DI.MODULES,
    run(context: NestContext) {
      for (const module of context.analysis.modules) if (context.analysis.kept.modules.has(module)) drawModule(context, module)
    },
  }
}

/** The registrations stage (`NESTJS_DI.REGISTRATIONS`): each kept registration's service, registration and implementation. */
export function registrations(): NestStage {
  return {
    name: NESTJS_DI.REGISTRATIONS,
    run(context: NestContext) {
      for (const registration of drawnRegistrations(context.analysis)) register(context, registration)
    },
  }
}

/**
 * The kept registrations, one for each registration ID: the last. A class a module lists as a controller and a provider
 * is two registrations with one ID, and the controller's, which Nest registers after its providers, is the one drawn.
 */
function drawnRegistrations(analysis: Analysis): Iterable<Registration> {
  const byId = new Map<string, Registration>()
  for (const registration of analysis.kept.registrations) byId.set(registration.registration, registration)
  return byId.values()
}

/** The dependencies stage (`NESTJS_DI.DEPENDENCIES`): the injections between kept registrations. */
export function dependencies(): NestStage {
  return {
    name: NESTJS_DI.DEPENDENCIES,
    run(context: NestContext) {
      for (const relationship of drawnDependencies(context.analysis)) context.graph.connect(relationship)
    },
  }
}

/**
 * The relationships of the injections between kept registrations, one for each ID: the last. A class a module lists as
 * a controller, and provides under the same token as another class, is two registrations with one implementation ID,
 * so a property each injects under one name is one dependency, the controller's.
 */
function drawnDependencies(analysis: Analysis): Iterable<GraphRelationship> {
  const {kept} = analysis
  const byId = new Map<string, GraphRelationship>()
  for (const link of analysis.links) {
    if (!kept.registrations.has(link.from) || !kept.registrations.has(link.to)) continue
    const relationship = dependencyOf(analysis, link)
    if (relationship) byId.set(relationship.id, relationship)
  }
  return byId.values()
}

/**
 * nestjs-di's default composition, made of its stages' factories. No option changes its stages: the options (what to
 * load, and which registrations to keep) are the analysis's, and `options` keeps the shape a composition takes.
 */
export function defaults(_options: Options = {}): Pipeline<Analysis> {
  return new Pipeline([modules(), registrations(), dependencies()])
}

/** What the extraction says about how it was read: Nest's version, the root module, what it keeps and its limits. */
function metadataOf(analysis: Analysis): Record<string, Json> {
  const metadata: Record<string, Json> = {
    nestjs: analysis.nestVersion,
    rootModule: analysis.rootModule,
    include: analysis.include,
    limitations: [
      "Composed in NestJS preview mode: no provider is instantiated and factories are not invoked, so a value provider's implementation is its value's class only when that class is known.",
      'Enhancers (guards, interceptors, pipes and filters bound with decorators) and middleware are not registrations; providers bound to APP_GUARD and similar tokens are.',
      analysis.include === 'all'
        ? "Every module and provider, including Nest's internal core module."
        : "Application modules' providers and controllers, plus the framework providers they inject.",
    ],
  }
  if (analysis.entry) metadata.entry = analysis.entry
  // Loaded modules whose exports couldn't be listed: their classes are named as the application's would be.
  if (analysis.origins.unread.length) metadata.unreadModules = analysis.origins.unread
  return metadata
}

/** Build a composition over one analysis: the extraction, its metadata followed by what the stages added to it. */
export async function build(analysis: Analysis, pipeline: Pipeline<Analysis>): Promise<Extraction> {
  const context = new Context<Analysis>(analysis, RESERVED)
  await pipeline.run(context)
  const entities: Entity[] = context.graph.entities()
  const relationships: Relationship[] = context.graph.relationships()
  return extraction(SCHEMA, entities, relationships, {...metadataOf(analysis), ...context.metadata})
}

/**
 * Analyze and run while the application is loaded, as the built-in does: the definition's inputs are read once
 * (`options`), after the trust loading needs, and `compose` gets them and returns the composition, the default one
 * unless given.
 */
export async function extract(
  context: ExtractorContext,
  compose: (options: Options) => Pipeline<Analysis> = defaults,
): Promise<Extraction> {
  // Loading runs the application's code, so an untrusted run stops before anything else, its inputs included.
  requireTrust(context)
  const given = options(context.input.projection.definition)
  return withAnalysis(context, given, analysis => build(analysis, compose(given)))
}
