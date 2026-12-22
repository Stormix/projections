import {createRequire} from 'node:module'
import path from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import type {ResolvedPackage} from '../toolchain.js'
import type {Format} from './loader.js'
import {ExtractorFailure} from '../report.js'
import {describe, slash, type Graph, type NestModule, type SerializedGraph} from './model.js'
import {thrownAt, withRealPaths, type Place} from './thrown.js'

const LIMITATIONS = 'https://github.com/githubnext/projections/blob/main/docs/builtins/extractors/nestjs-di.md#limitations'

interface ApplicationContext {
  get: (token: unknown, options?: unknown) => unknown
  container?: {getModules: () => Map<string, NestModule>}
}
interface NestCore {
  NestFactory: {createApplicationContext: (module: unknown, options: Record<string, unknown>) => Promise<ApplicationContext>}
  SerializedGraph: unknown
  ModuleRef: unknown
  ApplicationConfig: unknown
}

export interface Application {
  root: string
  /** The repository checkout the application's packages are installed in. */
  checkout: string
  core: ResolvedPackage
  moduleFile: string
  moduleName: string
  entry: string | undefined
  include: string
  /** How Node runs the root module: an ES module is imported, anything else required. */
  format: Format
  /** The URLs of the repository sources the module hooks compiled, filled in as the root module loads. */
  loaded: string[]
}

/** The container Nest composed for the application, as the library reads it. */
export interface Container {
  /** The project root the definition's paths are relative to. */
  root: string
  /** The root module's class name. */
  rootName: string
  /** The bootstrap file the root module was found from, when it wasn't named. */
  entry: string | undefined
  /** `application` or `all`, as `inputs.include` says. */
  include: string
  /** The repository's `@nestjs/core` version. */
  nestVersion: string
  /** The serialized graph Nest's devtools read: the injections it resolved. */
  graph: Graph
  /** Every module of the container, in the order Nest scanned them. */
  modules: NestModule[]
  /** Nest's own providers every module has (`ModuleRef`, `ApplicationConfig`). */
  coreProviders: Set<unknown>
  /**
   * The exports of each repository source, and each package file, loaded as an ES module, which CommonJS's module cache
   * doesn't hold.
   */
  esModules: Map<string, unknown>
}

/** Whether loading failed because Node ran code as a native ES module, not for an unrelated reason such as a missing package. */
function esModuleFailure(error: unknown): boolean {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  return (
    code === 'ERR_REQUIRE_ESM' ||
    code === 'ERR_REQUIRE_ASYNC_MODULE' ||
    /is not defined in ES module scope|Cannot use import statement outside a module/u.test(describe(error))
  )
}

/**
 * Why an ES module source failed to link: TypeScript, compiling one file at a time, keeps an import of a type that a
 * decorated signature names, and the module that declares it has no such export at run time.
 */
function typeImport(error: unknown): string {
  return error instanceof SyntaxError && error.message.includes('does not provide an export named')
    ? ". If that export is a type (an interface or type alias) that a decorated constructor or property names, import it with `import type`: compiled one file at a time, as Nest's own isolatedModules builds are, TypeScript can't tell it isn't a value"
    : ''
}

/**
 * The failure `summary` names, where the application threw `error`: what the application said is the failure's first
 * error, which the run's log shows and shared diagnostics leave out, since it can quote what the application read from
 * its configuration, located at `place`, where the repository threw it, when known. `explained` adds what else the log
 * says, which the summary can't quote either.
 */
function applicationFailure(summary: string, error: unknown, explained = '', place: Place = {}): ExtractorFailure {
  const said = describe(error)
  return new ExtractorFailure(summary, {message: said, ...place}, `${summary}: ${said}${explained}`, {cause: error})
}

/** Loads the root module, composes it in preview mode with the repository's `@nestjs/core`, and reads its container. */
export async function composeApplication<T>(
  {root, checkout, core, moduleFile, moduleName, entry, include, format, loaded}: Application,
  read: (container: Container) => T | Promise<T>,
): Promise<T> {
  const load = createRequire(path.join(core.directory, 'package.json'))
  const nest = load(core.directory) as NestCore
  const relative = slash(path.relative(root, moduleFile))
  const repository = withRealPaths([root, checkout])
  let exported: unknown
  if (format.kind === 'module') {
    try {
      exported = await import(pathToFileURL(moduleFile).href)
    } catch (error) {
      throw applicationFailure(
        `Cannot load the root module ${relative} as a native ES module (${format.reason})${typeImport(error)}`,
        error,
        '',
        thrownAt(error, repository),
      )
    }
  } else {
    try {
      exported = createRequire(moduleFile)(moduleFile)
    } catch (error) {
      // The summary names a manifest it can't read; why, which can quote what the manifest holds, is for the log.
      const unread = format.kind === 'unread' ? ` (${format.manifest} can't be read, so Node runs it as CommonJS)` : ''
      const problem = format.kind === 'unread' ? `. ${format.problem}` : ''
      // The application runs as CommonJS, so the ES module is a package it requires, or a source Node took for one.
      const esModule = esModuleFailure(error)
        ? `. ${relative} runs as CommonJS, and Node loaded an ES module it requires as one: requiring an ES module package needs Node.js 20.19, 22.12 or newer, and one with top-level await can't be required at all; see ${LIMITATIONS}`
        : ''
      throw applicationFailure(`Cannot load the root module ${relative}${unread}${esModule}`, error, problem, thrownAt(error, repository))
    }
  }
  const rootClass: unknown = typeof exported === 'object' && exported !== null ? Reflect.get(exported, moduleName) : undefined
  if (typeof rootClass !== 'function') {
    throw new TypeError(`${relative} does not export the module class ${moduleName}.`)
  }
  let application: ApplicationContext
  try {
    application = await nest.NestFactory.createApplicationContext(rootClass, {
      preview: true,
      snapshot: true,
      logger: false,
      abortOnError: false,
    })
  } catch (error) {
    throw applicationFailure(`NestJS could not compose ${moduleName} in preview mode`, error)
  }
  const graph = (application.get(nest.SerializedGraph, {strict: false}) as SerializedGraph).toJSON()
  if (graph.status === 'partial') throw new Error(`NestJS composed only part of ${moduleName}: ${JSON.stringify(graph.metadata ?? {})}`)
  const container = application.container
  if (!container) throw new Error('This @nestjs/core does not expose its container to the application context.')
  const coreProviders = new Set([nest.ModuleRef, nest.ApplicationConfig])
  // Importing a source already loaded returns its namespace without running it again; one that failed, which the
  // application caught (an optional import), exports nothing.
  const esModules = new Map<string, unknown>()
  for (const url of loaded) {
    try {
      esModules.set(fileURLToPath(url), await import(url))
    } catch {
      continue
    }
  }
  return read({
    root,
    rootName: moduleName,
    entry,
    include,
    nestVersion: core.version,
    graph,
    modules: [...container.getModules().values()],
    coreProviders,
    esModules,
  })
}
