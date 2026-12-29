// NestJS controllers as their decorators declare them: a class decorated with `@nestjs/common`'s `@Controller`, its path,
// version and host, and each handler method's request method and path, with the guards, interceptors, pipes, filters and
// other decorators on the class and the method. Arguments are read only when they are literals; anything else is kept
// as written, for the routes stage to list as unresolved where it decides a path.
import {handler, type Handler} from './controllers/handlers.ts'
import {Enhancers, type Nest} from './controllers/nest.ts'
import type {Class, Decorator} from './scan.ts'
import {pathsOf, versionsOf, type Paths, type Versions} from './controllers/paths.ts'
import {asStr, type Expr, property, written} from './syntax.ts'

export {handler, METHODS} from './controllers/handlers.ts'
export type {Handler, Redirect, Status} from './controllers/handlers.ts'
export {Enhancers, Nest, NEST_COMMON, NEST_CORE, nestPackages} from './controllers/nest.ts'
export {pathsOf, versionName, versionsOf} from './controllers/paths.ts'
export type {Paths, Version, Versions} from './controllers/paths.ts'

/** A controller: a class `@Controller` decorates, with its handlers. */
export interface Controller {
  readonly class: string
  /** Its file, relative to the project. */
  readonly file: string
  /** The line of its `class` keyword. */
  readonly line: number
  paths: Paths
  /** Its `version` option, when it has one. */
  versions: Versions | undefined
  /** Its `host` option's hosts, as written when they aren't strings. */
  hosts: string[]
  readonly enhancers: Enhancers
  readonly handlers: Handler[]
}

/** The controller `declared` is, when NestJS's `@Controller` decorates it. */
export function readController(file: string, declared: Class, nest: Nest): Controller | undefined {
  const decorator = declared.decorators.find(found => nest.is(found, 'Controller'))
  return decorator ? controllerWith(file, declared, nest, decorator) : undefined
}

/** A `host` option's host: the string, or the argument as written. */
const host = (expr: Expr) => asStr(expr) ?? written(expr)

/**
 * The controller `declared` is with `decorator` read as its `@Controller`: a team's own controller decorator that takes
 * the same arguments reads as NestJS's. Its other decorators are the class's enhancers.
 */
export function controllerWith(file: string, declared: Class, nest: Nest, decorator: Decorator): Controller {
  const argument = decorator.arguments?.[0]
  const controller: Controller = {
    class: declared.name,
    file,
    line: declared.line,
    paths: pathsOf(argument),
    versions: undefined,
    hosts: [],
    enhancers: new Enhancers(),
    handlers: [],
  }
  // A spread may set any option, so an option a spread may set is computed, never its default.
  if (argument?.kind === 'object') {
    const path = property(argument, 'path')
    controller.paths = 'unknown' in path ? {computed: path.unknown} : pathsOf(path.found)
    const version = property(argument, 'version')
    if ('unknown' in version) controller.versions = {computed: version.unknown}
    else controller.versions = version.found === undefined ? undefined : versionsOf(version.found)
    const hosts = property(argument, 'host')
    if ('unknown' in hosts) controller.hosts = [hosts.unknown]
    else if (hosts.found?.kind === 'array') controller.hosts = hosts.found.items.map(host)
    else controller.hosts = hosts.found === undefined ? [] : [host(hosts.found)]
  }
  for (const other of declared.decorators) {
    if (other === decorator) continue
    if (!controller.enhancers.add(other, nest.export(other.name))) controller.enhancers.decorators.push(other.text)
  }
  for (const method of declared.methods) {
    const found = handler(method, nest)
    if (found) controller.handlers.push(found)
  }
  return controller
}
