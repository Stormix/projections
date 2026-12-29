// The applications stage: each application, and its global prefix, versioning and module paths, read from the calls in
// its directory. A setting the source doesn't show (a computed argument, calls that disagree, a call outside every
// application's directory that may configure any of them) is unknown, never absent: every route that depends on it is
// unresolved rather than given the default.
import {
  ABSENT,
  application,
  bootstraps,
  exclusions,
  globalPrefix as readGlobalPrefix,
  notOnAnApplication,
  owner,
  root as applicationRoot,
  versioning as readVersioning,
  type Application,
  type GlobalPrefix,
  type Setting,
  type Unread,
} from './application.ts'
import {Enhancers, NEST_CORE, Nest} from './controllers.ts'
import {itemAt} from './items.ts'
import {modulePaths, registers} from './modules.ts'
import {globalPrefix} from './options.ts'
import type {Unresolved} from './routes.ts'
import type {Routing, SourceFile} from './routing.ts'
import {method, type Call} from './scan.ts'

/** A call that configures an application, and the file it is in. */
type Located = readonly [SourceFile, Call]

function unresolved(root: string, [file, call]: Located, reason: string): Unresolved {
  return {
    application: root,
    file: file.path,
    line: call.line,
    text: call.text,
    reason,
    controller: undefined,
    handler: undefined,
    method: undefined,
    paths: [],
    enhancers: new Enhancers(),
  }
}

/** A setting's identity, which tells two calls that set the same one from two that disagree. */
const identity = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => (item === undefined ? null : item))

/**
 * What the calls `read` reads give (`what`, in the plural, names it): absent without calls, and unknown when one can't be
 * read or they disagree, each such call listed as unresolved.
 */
function agreed<T>(
  root: string,
  calls: readonly Located[],
  read: (call: Call) => {readonly read: T} | {readonly unread: string},
  what: string,
  unread: Unresolved[],
): Setting<T> {
  const values = new Map<string, T>()
  let failure: Unread | undefined
  for (const located of calls) {
    const found = read(located[1])
    if ('read' in found) {
      if (!values.has(identity(found.read))) values.set(identity(found.read), found.read)
    } else {
      unread.push(unresolved(root, located, found.unread))
      failure ??= {reason: found.unread, text: located[1].text}
    }
  }
  if (values.size > 1) {
    const reason = `the application's calls set different ${what}`
    for (const located of calls) unread.push(unresolved(root, located, reason))
    return {unknown: {reason, text: calls.map(([, call]) => call.text).join('; ')}}
  }
  const value = [...values.values()].at(-1)
  if (failure) return {unknown: failure}
  else if (value !== undefined) return {known: value}
  else return ABSENT
}

/**
 * The applications `files` bootstrap (the files that call `NestFactory.create`, through the names `core` gives each
 * file's imports), one at the project's root when none does.
 */
function bootstrapped(files: readonly SourceFile[], core: readonly Nest[]): Application[] {
  const applications: Application[] = []
  for (const [index, file] of files.entries()) {
    if (!file.scanned.calls.some(call => bootstraps(call, itemAt(core, index)))) continue
    const root = applicationRoot(file.path)
    const existing = applications.find(each => each.root === root)
    if (existing) existing.bootstraps.push(file.path)
    else applications.push({...application(root), bootstraps: [file.path]})
  }
  if (!applications.length) applications.push(application(''))
  return applications
}

/**
 * The global prefix `prefixes`, an application's `setGlobalPrefix` calls, set, or `inputs.globalPrefix` (`overridden`)
 * with the exclusions the calls read; unknown while an exclusion can't be read, since it may leave out any route.
 */
function prefixOf(
  root: string,
  prefixes: readonly Located[],
  overridden: string | null | undefined,
  unread: Unresolved[],
): Setting<GlobalPrefix> {
  let setting: Setting<GlobalPrefix>
  if (overridden === null) return ABSENT
  else if (overridden === undefined) setting = agreed(root, prefixes, readGlobalPrefix, 'global prefixes', unread)
  else {
    // The input says the prefix; each call's exclusions still apply, read whether or not its prefix is computed.
    const read = prefixes.map(([, call]) => exclusions(call))
    setting = {known: {prefix: overridden, exclude: read.flatMap(([exclude]) => exclude), unread: read.flatMap(([, unknown]) => unknown)}}
  }
  const first = prefixes[0]
  if (!('known' in setting) || !first) return setting
  const reason = 'an exclusion from the global prefix is computed'
  for (const exclusion of setting.known.unread) unread.push({...unresolved(root, first, reason), text: exclusion})
  const text = setting.known.unread[0]
  if (text === undefined) return setting
  else return {unknown: {reason, text}}
}

/**
 * The applications stage: each application the files bootstrap (one at the project's root when none does), the global
 * prefix and versioning the calls in its directory set (the prefix `prefix` sets in place of the code's, as
 * `globalPrefix` reads it), and the paths `RouterModule.register` gives modules, NestJS's calls read from `packages`
 * (`nestPackages()` and a team's own) and `NEST_CORE`.
 */
export function configure(routing: Routing, prefix: string | undefined, packages: readonly string[]): void {
  const overridden = globalPrefix(prefix)
  const core = routing.files.map(file => Nest.of(file.scanned.imports, [...packages, NEST_CORE]))
  const applications = bootstrapped(routing.files, core)
  // NestJS's own `this.config.setGlobalPrefix(prefix)`, inside its `setGlobalPrefix`, configures no application.
  const calls = routing.files.flatMap((file, index) =>
    file.scanned.calls
      .filter(call => !notOnAnApplication(file.scanned, call))
      .map(call => ({located: [file, call] as const, core: itemAt(core, index)})),
  )
  const owners = calls.map(({located: [file]}) => owner(applications, file.path))
  const unread: Unresolved[] = []
  for (const [index, configured] of applications.entries()) {
    const mine = (name: string) =>
      calls.filter(({located}, at) => method(located[1]) === name && owners[at] === index).map(({located}) => located)
    configured.prefix = prefixOf(configured.root, mine('setGlobalPrefix'), overridden, unread)
    configured.versioning = agreed(configured.root, mine('enableVersioning'), readVersioning, 'versionings', unread)
  }
  for (const [at, {located, core: names}] of calls.entries()) {
    const [file, call] = located
    const found = owners[at]
    // A call outside every application's directory (a shared helper's) may configure any of them.
    const affected = found === undefined ? applications : [itemAt(applications, found)]
    const name = method(call)
    if ((name === 'setGlobalPrefix' || name === 'enableVersioning') && found === undefined) {
      unread.push(unresolved('', located, "it is outside every application's directory"))
      const outside: Unread = {reason: `a call to ${name} outside every application's directory may set it`, text: call.text}
      for (const each of affected) {
        if (name === 'setGlobalPrefix' && overridden === undefined) each.prefix = {unknown: outside}
        else if (name === 'enableVersioning') each.versioning = {unknown: outside}
      }
    } else if (registers(call, names)) {
      const read = modulePaths(file.path, call)
      if ('paths' in read) routing.modulePaths.push(...read.paths)
      else {
        unread.push(unresolved(found === undefined ? '' : itemAt(applications, found).root, located, read.unread))
        for (const each of affected) {
          each.modules ??= {reason: `a RouterModule.register call can't be read: ${read.unread}`, text: call.text}
        }
      }
    }
  }
  routing.unresolved.push(...unread)
  routing.applications = applications
}
