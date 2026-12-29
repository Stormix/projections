// The routes stage: each controller's routes under its application's configuration and its modules' paths; and each
// application as the extraction's metadata describes it.
import type {Json} from '@githubnext/projections-sdk/extractor'
import {application, owner, type Application, type Setting, type Unread, type Versioning} from './application.ts'
import {Enhancers, versionName, type Controller, type Versions} from './controllers.ts'
import {itemAt} from './items.ts'
import {routes} from './routes.ts'
import type {Routing} from './routing.ts'

/**
 * The paths of the modules that declare `controller`: each its `RouterModule` path, the last one given it, as NestJS
 * keeps; the empty path when no module with one declares it. Unknown when its application's module paths can't all be
 * told, or when no module lists it and a module with a path lists controllers that can't be read, one of which it may be.
 */
export function modulePathsOf(routing: Routing, controller: Controller): {readonly paths: string[]} | {readonly unknown: Unread} {
  const found = owner(routing.applications, controller.file)
  const unknown = found === undefined ? undefined : itemAt(routing.applications, found).modules
  if (unknown) return {unknown}
  const routed = (name: string) => routing.modulePaths.findLast(path => path.module === name)
  const paths: string[] = []
  for (const module of routing.modules) {
    if (!module.controllers.includes(controller.class)) continue
    const path = routed(module.class)?.path ?? ''
    if (!paths.includes(path)) paths.push(path)
  }
  if (paths.length) return {paths}
  const unread = routing.modules.find(
    module => owner(routing.applications, module.file) === found && routed(module.class) !== undefined && module.unread.length > 0,
  )
  if (unread === undefined) return {paths: ['']}
  return {
    unknown: {
      reason: `${unread.class} lists controllers that can't be read, and RouterModule gives it a path`,
      text: itemAt(unread.unread, 0),
    },
  }
}

/**
 * The routes stage: each controller's routes in the application whose directory holds it, under its modules' paths, and
 * the handlers whose paths can't be told; a module with a path whose controllers can't be read is unresolved.
 */
export function resolve(routing: Routing): void {
  // A controller outside every application's directory (a shared library's) is mounted by an application the source
  // doesn't name, so when any application has a global prefix or versioning, which apply can't be told.
  const configured = routing.applications.some(each => !('absent' in each.prefix) || !('absent' in each.versioning))
  for (const controller of routing.controllers) {
    const outside: Application = {
      ...application(''),
      prefix: {
        unknown: {
          reason: "it is outside every application's directory, so which application's global prefix and versioning apply can't be told",
          text: controller.file,
        },
      },
    }
    const found = owner(routing.applications, controller.file)
    let in_: Application | undefined
    if (found !== undefined) in_ = routing.applications[found]
    else if (configured) in_ = outside
    const [served, unresolved] = routes(controller, in_, modulePathsOf(routing, controller))
    routing.routes.push(...served)
    routing.unresolved.push(...unresolved)
    for (const handler of controller.handlers) {
      if (!handler.overridden.length) continue
      const message = `${controller.class}.${handler.name}: NestJS applies only its first request method decorator, so ${handler.overridden.join(', ')} is left out`
      routing.warn({message, path: controller.file, line: handler.line})
    }
  }
  for (const module of routing.modules) {
    if (!routing.modulePaths.some(path => path.module === module.class)) continue
    const found = owner(routing.applications, module.file)
    const root = found === undefined ? '' : itemAt(routing.applications, found).root
    for (const text of module.unread) {
      routing.unresolved.push({
        application: root,
        file: module.file,
        line: module.line,
        text,
        reason: `a controller of ${module.class}, which RouterModule gives a path, isn't a class name`,
        controller: undefined,
        handler: undefined,
        method: undefined,
        paths: [],
        enhancers: new Enhancers(),
      })
    }
  }
}

/** A setting as metadata describes it: `null` when absent, and `{unknown: reason, text}` when it can't be read. */
function setting<T>(of: Setting<T>, known: (value: T) => Json): Json {
  if ('known' in of) return known(of.known)
  else if ('unknown' in of) return {unknown: of.unknown.reason, text: of.unknown.text}
  else return null
}

/** Versions as metadata says them: each one's name, or the argument as written. */
const versions = (of: Versions): Json => ('listed' in of ? of.listed.map(versionName) : of.computed)

/** An application as metadata describes it. */
export function describe(described: Application): Json {
  const versioning = setting(described.versioning, (read: Versioning) => ({
    type: read.kind,
    prefix: read.prefix,
    defaultVersion: read.default === undefined ? null : versions(read.default),
    carrier: read.carrier ?? null,
  }))
  const prefix = setting(described.prefix, read => ({
    prefix: read.prefix,
    exclude: read.exclude.map(exclusion => ({path: exclusion.path, method: exclusion.method ?? null})),
  }))
  return {
    root: described.root,
    bootstraps: [...described.bootstraps],
    globalPrefix: prefix,
    versioning,
    modulePaths: described.modules === undefined ? null : {unknown: described.modules.reason, text: described.modules.text},
  }
}
