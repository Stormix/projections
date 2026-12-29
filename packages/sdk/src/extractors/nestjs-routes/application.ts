// The applications a repository bootstraps and what configures their routes: each file that calls `NestFactory.create`
// is an application's bootstrap file, and the `setGlobalPrefix` and `enableVersioning` calls in its directory give every
// route of its controllers its global prefix and versioning, except the calls `notOnAnApplication` proves configure none.
import {CONFIGURES} from './constants.ts'
import type {Nest} from './controllers.ts'
import {method, receiver, type Call, type Scanned} from './scan.ts'
import type {GlobalPrefix} from './application/prefix.ts'
import type {Versioning} from './application/versioning.ts'

export {excluded, exclusions, globalPrefix} from './application/prefix.ts'
export type {Exclusion, GlobalPrefix} from './application/prefix.ts'
export {inPath, versioning} from './application/versioning.ts'
export type {Versioning} from './application/versioning.ts'

/** Why some configuration can't be told, and what in the source says so, as written. */
export interface Unread {
  readonly reason: string
  readonly text: string
}

/**
 * A setting of an application: absent (NestJS's default), read, or set by something the source doesn't show, which a
 * route depending on it can't be told without.
 */
export type Setting<T> = {readonly absent: true} | {readonly known: T} | {readonly unknown: Unread}

/** An absent setting. */
export const ABSENT: Setting<never> = Object.freeze({absent: true})

/** The setting, when it is read. */
export function known<T>(setting: Setting<T>): T | undefined {
  return 'known' in setting ? setting.known : undefined
}

/** Why the setting can't be told, when it can't. */
export function unknown<T>(setting: Setting<T>): Unread | undefined {
  return 'unknown' in setting ? setting.unknown : undefined
}

/**
 * An application: its directory, its bootstrap files, the global prefix and versioning they set, and whether the paths
 * `RouterModule` gives its modules can all be told.
 */
export interface Application {
  /** Its directory: its bootstrap file's `src` folder's parent, else the file's own (empty at the project's root). */
  readonly root: string
  /** The files that call `NestFactory.create` in it; none for the one application of a project without any. */
  readonly bootstraps: string[]
  prefix: Setting<GlobalPrefix>
  versioning: Setting<Versioning>
  /** Why the paths `RouterModule.register` gives its modules can't all be told, when they can't. */
  modules: Unread | undefined
}

/** An application at `directory`, without configuration. */
export function application(directory: string): Application {
  return {root: directory, bootstraps: [], prefix: ABSENT, versioning: ABSENT, modules: undefined}
}

/** Why `of`'s routes can't be told, when its global prefix, versioning or module paths can't. */
export function applicationUnknown(of: Application): Unread | undefined {
  return unknown(of.prefix) ?? unknown(of.versioning) ?? of.modules
}

/** Whether `file` is in `of`'s directory. */
export function holds(of: Application, file: string): boolean {
  return !of.root || (file.startsWith(of.root) && file.slice(of.root.length).startsWith('/'))
}

/** The directory of `file`, `""` at the root. */
function parent(file: string): string {
  const slash = file.lastIndexOf('/')
  return slash < 0 ? '' : file.slice(0, slash)
}

/**
 * The directory of the application whose bootstrap file is `file`: the parent of the last `src` directory on its path
 * (`server` for `server/src/workers/api.ts`), as a NestJS application keeps its sources in `src`; else the file's own.
 */
export function root(file: string): string {
  const directory = parent(file)
  const directories = directory.split('/')
  const at = directories.lastIndexOf('src')
  return at < 0 ? directory : directories.slice(0, at).join('/')
}

/** The index of the application `file` belongs to: the one with the deepest directory that holds it, the last of those. */
export function owner(applications: readonly Application[], file: string): number | undefined {
  let found: number | undefined
  let deepest = -1
  for (const [index, candidate] of applications.entries()) {
    const depth = Buffer.byteLength(candidate.root)
    if (holds(candidate, file) && depth >= deepest) {
      found = index
      deepest = depth
    }
  }
  return found
}

/**
 * Whether `call` bootstraps an application: `create` on what `core`, its file's names for `@nestjs/core`'s exports, says
 * is `NestFactory`.
 */
export function bootstraps(call: Call, core: Nest): boolean {
  return method(call) === 'create' && core.export(receiver(call)) === 'NestFactory'
}

/**
 * Whether `call`, one of `file`'s, is a `setGlobalPrefix` or `enableVersioning` call proven to configure no
 * application: inside an implementation of the method it calls, on that implementation's own object (`this.…` or
 * `super`), forwarding it, as NestJS's own `setGlobalPrefix(prefix) { this.config.setGlobalPrefix(prefix) }` does. A
 * same-named helper's call on anything else (`function setGlobalPrefix(app) { app.setGlobalPrefix('api') }`) may be on
 * an application.
 */
export function notOnAnApplication(file: Scanned, call: Call): boolean {
  const on = receiver(call)
  const own = ['this', 'super'].some(object => on === object || on.startsWith(`${object}.`))
  const name = method(call)
  return (
    own &&
    CONFIGURES.includes(name) &&
    file.functions.some(declared => declared.name === name && declared.body.start <= call.at && call.at < declared.body.end)
  )
}
