import {
  classOrigins,
  linksOf,
  moduleKeys,
  registrationsOf,
  requireTrust,
  tokenIdentities,
  withContainer,
  withRegisteredClasses,
  type ClassOrigins,
  type Container,
  type ExtractorContext,
  type Link,
  type NestModule,
  type Registration,
  type Registrations,
  type TokenIdentities,
  type Wrapper,
} from '@githubnext/projections-typescript-support/nestjs'
import {inTurn} from '../turns.ts'
import {checkOptions, options as optionsOf, withOptions, type Include, type Options} from './options.ts'

/** What nestjs-di keeps of the container. */
export interface Kept {
  /** The application's modules, and each module a kept registration belongs to. */
  readonly modules: ReadonlySet<NestModule>
  /** The registrations it draws: the application's and the framework's they inject, or, with `include: all`, every one. */
  readonly registrations: ReadonlySet<Registration>
}

/**
 * What nestjs-di reads from the container Nest composed, once per run, before any stage draws it. The application stays
 * loaded: its classes, wrappers and the metadata its decorators set (`getMetadata`) are the application's own values.
 */
export interface Analysis {
  /** The project root the definition's paths are relative to. */
  readonly root: string
  /** The root module's class name. */
  readonly rootModule: string
  /** The bootstrap file the root module was found from, unless `inputs.module` named it. */
  readonly entry: string | undefined
  readonly include: Include
  /** The repository's `@nestjs/core` version. */
  readonly nestVersion: string
  /** Every module of the container, in the order Nest scanned them. */
  readonly modules: readonly NestModule[]
  /** Each module's key: its class name, told apart when one module class is configured several times. */
  readonly moduleKeys: ReadonlyMap<NestModule, string>
  /** Every provider and controller of every module, with its IDs, by its wrapper and by the wrapper's Nest ID. */
  readonly registrations: Registrations
  /** The injections Nest resolved between registrations, then those it left out, by its own lookup. */
  readonly links: readonly Link[]
  readonly kept: Kept
  /** Where each class comes from: the application's source files (`origins.application`), or packages. */
  readonly origins: ClassOrigins
  /** Each token's ID, label and kind, as the kept registrations decide them. */
  readonly tokens: TokenIdentities
}

/**
 * The registrations an extraction keeps, by their wrappers: every one with `include: all`; otherwise the
 * application's, and the framework registrations they inject. Only the application's own injections count, never
 * those of a framework registration kept along the way: following those would reach as far down a framework's chain
 * (a queue, its options, their holder, the shared configuration) as the links' order happened to allow.
 */
function keptWrappers(registrations: Registrations, links: Link[], include: Include): Set<Wrapper> {
  const own = new Set<Registration>()
  for (const registration of registrations.byWrapper.values()) {
    if (include === 'all' || registration.application) own.add(registration)
  }
  const kept = new Set(own)
  for (const link of links) if (own.has(link.from)) kept.add(link.to)
  return new Set([...kept].map(registration => registration.wrapper))
}

/** The analysis of a loaded container. */
function analysisOf(container: Container, include: Include): Analysis {
  const {root, modules, coreProviders, graph} = container
  const origins = withRegisteredClasses(classOrigins(root, container.esModules), modules)
  const unkept = tokenIdentities(modules, origins)
  const keys = moduleKeys(modules, coreProviders, unkept.tokenLabel)
  const applicationModule = (module: NestModule): boolean => origins.application.has(module.metatype)
  // Which registrations are kept doesn't depend on their IDs, but their class tokens' IDs depend on which are kept: a
  // class the extraction drops never renames one it keeps.
  const provisional = registrationsOf(modules, keys, unkept.tokenId, coreProviders, applicationModule)
  const wrappers = keptWrappers(provisional, linksOf(graph, provisional), include)
  const tokens = tokenIdentities(
    modules,
    origins,
    [...wrappers].map(wrapper => wrapper.token),
  )
  const registrations = registrationsOf(modules, keys, tokens.tokenId, coreProviders, applicationModule)
  const links = linksOf(graph, registrations)
  const kept = new Set([...wrappers].flatMap(wrapper => registrations.byWrapper.get(wrapper) ?? []))
  const keptModules = new Set([...modules.filter(applicationModule), ...[...kept].map(registration => registration.module)])
  return {
    root,
    rootModule: container.rootName,
    entry: container.entry,
    include,
    nestVersion: container.nestVersion,
    modules,
    moduleKeys: keys,
    registrations,
    links,
    kept: {modules: keptModules, registrations: kept},
    origins,
    tokens,
  }
}

/**
 * Load the application the options name (by default, the definition's; options given are checked as their inputs are,
 * after the trust loading needs and before anything is read). Its code runs, so the run must be trusted. Compose its container in NestJS
 * preview mode with the repository's own `@nestjs/core`, read it, and give `use` the analysis while the application is
 * still loaded: its sources compile as Node loads them, the working directory is the project's and what it prints goes
 * to stderr, so stages `use` runs (`build(analysis, pipeline)`) may call the application's code, such as a `forwardRef()`
 * callback, as the built-in's do. Analyses take turns: don't start one from a stage.
 */
export async function withAnalysis<T>(
  context: ExtractorContext,
  options: Options | undefined,
  use: (analysis: Analysis) => T | Promise<T>,
): Promise<T> {
  // Loading runs the application's code, so an untrusted run stops before anything else, its inputs included.
  requireTrust(context)
  const chosen = options === undefined ? optionsOf(context.input.projection.definition) : checkOptions(options)
  const include = chosen.include ?? 'application'
  return inTurn(() => withContainer(withOptions(context, chosen), container => use(analysisOf(container, include))))
}

/**
 * The analysis alone, for stages run later: the application's classes and metadata stay readable, but its working
 * directory and quiet stdout are gone, so `withAnalysis` (or `extract`) is the way to run stages that call its code.
 */
export function analyze(context: ExtractorContext, options?: Options): Promise<Analysis> {
  return withAnalysis(context, options, analysis => analysis)
}
