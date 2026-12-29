// What nestjs-routes' stages share: the revision they read, its files, the controllers, modules and applications they
// declare, and the routes, unresolved declarations, entities and metadata drawn from them.
import type {Diagnostic, Json} from '@githubnext/projections-sdk/extractor'
import type {Application} from './application.ts'
import type {Entity} from './build.ts'
import type {Controller} from './controllers.ts'
import type {Module, ModulePath} from './modules.ts'
import type {Route, Unresolved} from './routes.ts'
import type {Scanned} from './scan.ts'
import type {Listed} from './sources.ts'

/** One TypeScript file, as the files stage reads it and the scan stage scans it. */
export interface SourceFile {
  readonly path: string
  readonly source: string
  /** What it declares, by the scan stage: nothing until then, and for a file that can't be tokenized. */
  scanned: Scanned
}

/**
 * The revision the stages read, as the SDK's request gives it: its files, their bytes and text, and the anchors of the
 * subject the files stage checks.
 */
export interface Revision extends Listed {
  /** The bytes of a file of the project, at most `maxBytes`; throws when it can't be read. */
  readBytes: (path: string, maxBytes?: number) => Uint8Array
  /** A UTF-8 file of the project; throws when it can't be read. */
  readText: (path: string) => string
  /** `subjectMatches()` for alternative globs, among `files`. */
  subjectMatchesAny: (patterns: readonly string[], files?: readonly string[]) => boolean
}

/** The analysis nestjs-routes' stages share, `context.analysis` in each. */
export interface Routing {
  /** The revision: its files and the definition's anchors. */
  readonly revision: Revision
  /** Reports a warning about the revision, beside the extraction. */
  readonly warn: (warning: Diagnostic) => void
  /** Each TypeScript file read, by the files stage, and what it declares, by the scan stage. */
  readonly files: SourceFile[]
  /**
   * Whether the files stage found the files by discovery, given no selection: the subject is then the files that declare
   * a controller, and a revision without one is absent. A selection decides presence as it's read.
   */
  discovered: boolean
  /** The controllers the files declare, by the controllers stage. */
  readonly controllers: Controller[]
  /** The modules the files declare, by the controllers stage. */
  readonly modules: Module[]
  /** Each application and its configuration, by the applications stage. */
  applications: Application[]
  /** The paths `RouterModule.register` gives modules, by the applications stage. */
  readonly modulePaths: ModulePath[]
  /** Each controller's routes, by the routes stage. */
  readonly routes: Route[]
  /** What couldn't be read, by the applications and routes stages. */
  readonly unresolved: Unresolved[]
  /** The extraction's entities, by the entities stage. */
  entities: Entity[]
  /** More metadata of the extraction, beside its framework, applications, controllers, unresolved count and limitations. */
  readonly metadata: Record<string, Json>
}

/** What the stages start from for `revision`, reporting warnings with `warn`. */
export function routing(revision: Revision, warn: (warning: Diagnostic) => void): Routing {
  return {
    revision,
    warn,
    files: [],
    discovered: false,
    controllers: [],
    modules: [],
    applications: [],
    modulePaths: [],
    routes: [],
    unresolved: [],
    entities: [],
    metadata: {},
  }
}
