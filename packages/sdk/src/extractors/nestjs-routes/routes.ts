// A controller's routes, as NestJS's router builds each path: the global prefix (unless an exclusion matches), a URI
// version, the module's `RouterModule` path, the controller's path and the handler's, joined with single slashes. A
// path, or a URI version, that isn't a literal makes the handler unresolved rather than guessed, with its request
// method, its path as far as it is known and its enhancers kept.
import {applicationUnknown, excluded, inPath, known, type Application, type Unread} from './application.ts'
import {Enhancers, versionName, type Controller, type Handler, type Paths} from './controllers.ts'
import {trimEnd, trimSlashes} from './text.ts'

/** A route a handler serves. */
export interface Route {
  /** Its application's directory. */
  readonly application: string
  /** Its request method: `GET`, `POST`, … (`ALL` for `@All`). */
  readonly method: string
  /** Its full path, from `/`. */
  readonly path: string
  /** The versions it serves (`VERSION_NEUTRAL` for every one); none when the application doesn't version routes. */
  readonly versions: readonly string[]
  /** How the application versions routes: `URI`, `HEADER`, `MEDIA_TYPE` or `CUSTOM`. */
  readonly versioning: string | undefined
  readonly controller: string
  /** The controller's file. */
  readonly file: string
  readonly hosts: readonly string[]
  /** The controller's enhancers and decorators, then the handler's. */
  readonly enhancers: Enhancers
  readonly handler: Handler
}

/** A route's path's parameters: `id` for `/orders/:id`, `path` for `*path`. */
export function params(route: Route): string[] {
  return route.path
    .split('/')
    .filter(segment => segment.startsWith(':') || segment.startsWith('*'))
    .map(segment => {
      const [name = ''] = trimEnd(segment.slice(1), '?').split('(', 1)
      return name
    })
    .filter(Boolean)
}

/** A declaration that couldn't be read: a handler whose path can't be told, or a call configuring routes. */
export interface Unresolved {
  /** Its application's directory. */
  readonly application: string
  readonly file: string
  readonly line: number
  /** What couldn't be read, as written. */
  text: string
  readonly reason: string
  /** The controller it is, when it is a handler. */
  readonly controller: string | undefined
  /** The handler it is, when it is one. */
  readonly handler: string | undefined
  /** A handler's request method. */
  readonly method: string | undefined
  /**
   * A handler's paths as far as they are known: the controller's path and the handler's joined, each computed one as
   * written in `${…}` (`/${ApiPath.Rest}/:id`), without the global prefix, version or module path. None for a handler
   * that serves no route, or a declaration that isn't a handler.
   */
  readonly paths: readonly string[]
  /** A handler's enhancers, the controller's then its own, as a route lists them; none when `paths` has none. */
  readonly enhancers: Enhancers
}

/** A path's parts as far as they are known: each listed one, or the computed argument as written in `${…}`. */
function knownPaths(paths: Paths): readonly string[] {
  return 'listed' in paths ? paths.listed : [`\${${paths.computed}}`]
}

/** A handler's paths as far as they are known: each of the controller's joined to each of the handler's. */
function partial(controller: Controller, handler: Handler): string[] {
  const handlers = knownPaths(handler.paths)
  return knownPaths(controller.paths).flatMap(base => handlers.map(path => join([base, path])))
}

/**
 * `parts` joined as NestJS joins a route's path: each without its leading and trailing slashes, the empty ones left out,
 * after a leading slash.
 */
export function join(parts: readonly string[]): string {
  return `/${parts.map(trimSlashes).filter(Boolean).join('/')}`
}

/** The version a route serves: its path segment when the version is in the path, and the versions recorded. */
type Served = readonly [string | undefined, readonly string[]]

/**
 * The versions a handler's routes serve, each one route when the version is in the path; `{computed}` is the version as
 * written, when it is computed and in the path.
 */
function served(controller: Controller, handler: Handler, in_: Application | undefined): readonly Served[] | {computed: string} {
  const versioning = in_ === undefined ? undefined : known(in_.versioning)
  if (!versioning) return [[undefined, []]]
  const declared = handler.versions ?? controller.versions ?? versioning.default
  if (declared === undefined) return [[undefined, []]]
  else if ('computed' in declared && inPath(versioning)) return {computed: declared.computed}
  else if ('computed' in declared) return [[undefined, [declared.computed]]]
  else if (!inPath(versioning)) return [[undefined, declared.listed.map(versionName)]]
  return declared.listed.map(version =>
    'named' in version ? [`${versioning.prefix}${version.named}`, [version.named]] : [undefined, [versionName(version)]],
  )
}

/**
 * The routes `controller` declares in `in_` (none when it is in none), under each of `modulePaths`, and the handlers whose
 * paths can't be told: a handler an ancestor class overrides without a request method decorator, every handler when the
 * application's configuration or the controller's module paths can't be told, and a handler whose path or URI version
 * is computed.
 */
export function routes(
  controller: Controller,
  in_: Application | undefined,
  modulePaths: {readonly paths: readonly string[]} | {readonly unknown: Unread},
): [Route[], Unresolved[]] {
  const root = in_?.root ?? ''
  const found: Route[] = []
  const unresolved: Unresolved[] = []
  const unread = (handler: Handler, text: string, reason: string): Unresolved => ({
    application: root,
    file: handler.inherited?.[1] ?? controller.file,
    line: handler.line,
    text,
    reason,
    controller: controller.class,
    handler: handler.name,
    method: handler.method,
    paths: partial(controller, handler),
    enhancers: controller.enhancers.then(handler.enhancers),
  })
  const blocked = 'unknown' in modulePaths ? modulePaths.unknown : in_ && applicationUnknown(in_)
  const modules = 'paths' in modulePaths ? modulePaths.paths : []
  for (const handler of controller.handlers) {
    if (handler.shadowed !== undefined) {
      // NestJS reads the overriding method, which serves no route: there is no path or enhancer to keep.
      const reason = `${handler.shadowed} overrides it without a request method decorator`
      unresolved.push({...unread(handler, `${handler.shadowed}()`, reason), paths: [], enhancers: new Enhancers()})
    } else if (blocked) unresolved.push(unread(handler, blocked.text, blocked.reason))
    else if ('computed' in controller.paths) {
      unresolved.push(unread(handler, controller.paths.computed, "the controller's path is computed"))
    } else if ('computed' in handler.paths) unresolved.push(unread(handler, handler.paths.computed, 'the path is computed'))
    else {
      const versions = served(controller, handler, in_)
      if ('computed' in versions) unresolved.push(unread(handler, versions.computed, 'the version is computed'))
      else found.push(...handlerRoutes(controller, handler, in_, modules, versions))
    }
  }
  return [found, unresolved]
}

/** The routes `handler` serves, under each of `modules`' paths, for each of `versions`. */
function handlerRoutes(
  controller: Controller,
  handler: Handler,
  in_: Application | undefined,
  modules: readonly string[],
  versions: readonly Served[],
): Route[] {
  const found: Route[] = []
  const versioning = in_ === undefined ? undefined : known(in_.versioning)
  const prefix = in_ === undefined ? undefined : known(in_.prefix)
  const bases = 'listed' in controller.paths ? controller.paths.listed : []
  const paths = 'listed' in handler.paths ? handler.paths.listed : []
  for (const module of modules) {
    for (const base of bases) {
      for (const path of paths) {
        const unversioned = join([module, base, path])
        for (const [segment, recorded] of versions) {
          const versioned = join([segment ?? '', unversioned])
          const full = prefix && !excluded(prefix.exclude, unversioned, handler.method) ? join([prefix.prefix, versioned]) : versioned
          found.push({
            application: in_?.root ?? '',
            method: handler.method,
            path: full,
            versions: recorded,
            versioning: versioning?.kind,
            controller: controller.class,
            file: controller.file,
            hosts: controller.hosts,
            enhancers: controller.enhancers.then(handler.enhancers),
            handler,
          })
        }
      }
    }
  }
  return found
}
