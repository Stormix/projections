// The paths `RouterModule.register` gives modules, and the controllers each `@Module` declares, so a controller's routes
// are under its module's path, as NestJS's router puts them. Modules and controllers are matched by class name.
import type {Nest} from './controllers.ts'
import {identifier, method, receiver, type Call, type Scanned} from './scan.ts'
import {type Expr, property, written} from './syntax.ts'
import {trimSlashes} from './text.ts'

/** The controllers a `@Module` declares: their class names, and the entries that aren't a class name, as written. */
export interface Module {
  readonly class: string
  readonly file: string
  readonly line: number
  readonly controllers: string[]
  readonly unread: string[]
}

/** The path `RouterModule.register` gives a module. */
export interface ModulePath {
  readonly module: string
  readonly path: string
  /** The file of the `RouterModule.register` call. */
  readonly file: string
  /** The line of the `RouterModule.register` call. */
  readonly line: number
}

/** The modules `scanned`, the file at `file`, declares with NestJS's `@Module`. */
export function modules(file: string, scanned: Scanned, nest: Nest): Module[] {
  const found: Module[] = []
  for (const declared of scanned.classes) {
    const decorator = declared.decorators.find(each => nest.is(each, 'Module'))
    if (!decorator) continue
    const module: Module = {class: declared.name, file, line: declared.line, controllers: [], unread: []}
    const metadata = decorator.arguments?.[0]
    const controllers = metadata === undefined ? {found: undefined} : property(metadata, 'controllers')
    if ('unknown' in controllers) module.unread.push(controllers.unknown)
    else if (controllers.found?.kind === 'array') {
      for (const item of controllers.found.items) {
        if (item.kind === 'other' && identifier(item.text)) module.controllers.push(item.text)
        else module.unread.push(written(item))
      }
    } else if (controllers.found !== undefined) module.unread.push(written(controllers.found))
    found.push(module)
  }
  return found
}

/**
 * Whether `call` registers routes for modules: `register` on what `core`, its file's names for `@nestjs/core`'s exports,
 * says is `RouterModule` (`RouterModule.register`, `R.register` after `RouterModule as R`, `core.RouterModule.register`).
 */
export function registers(call: Call, core: Nest): boolean {
  return method(call) === 'register' && core.export(receiver(call)) === 'RouterModule'
}

/** Why a `RouterModule.register` call's routes can't be read. */
class Unreadable extends Error {}

/**
 * The paths a `RouterModule.register` call gives modules, as NestJS flattens its routes: a route's children are under
 * its path, and a module listed as a child has its parent's path. Either the paths, or what can't be read.
 */
export function modulePaths(file: string, call: Call): {readonly paths: ModulePath[]} | {readonly unread: string} {
  const routes = call.arguments[0]
  if (routes?.kind !== 'array') return {unread: 'the routes are computed'}
  const paths: [string, string][] = []
  try {
    flatten(routes.items, '', paths)
  } catch (error) {
    if (error instanceof Unreadable) return {unread: error.message}
    throw error
  }
  return {paths: paths.map(([module, path]) => ({module, path, file, line: call.line}))}
}

/** `parent` and `path` joined, each without its slashes at either end, empty ones left out. */
function join(parent: string, path: string): string {
  return [parent, path].map(trimSlashes).filter(Boolean).join('/')
}

/** A route's own path: under `parent`, or `parent`'s without one. */
function routePath(route: Expr, parent: string): string {
  const path = property(route, 'path')
  if ('unknown' in path) throw new Unreadable(`a route's path is computed: ${path.unknown}`)
  else if (path.found?.kind === 'str') return join(parent, path.found.value)
  else if (path.found !== undefined) throw new Unreadable(`a route's path is computed: ${written(path.found)}`)
  else return parent
}

function flatten(routes: readonly Expr[], parent: string, paths: [string, string][]): void {
  for (const route of routes) {
    if (route.kind !== 'object') throw new Unreadable(`a route isn't an object literal: ${written(route)}`)
    const path = routePath(route, parent)
    const module = property(route, 'module')
    if ('unknown' in module) throw new Unreadable(`a route's module is computed: ${module.unknown}`)
    else if (module.found?.kind === 'other' && identifier(module.found.text)) paths.push([module.found.text, path])
    else if (module.found !== undefined) throw new Unreadable(`a route's module isn't a class name: ${written(module.found)}`)
    const children = property(route, 'children')
    if ('unknown' in children) throw new Unreadable(`a route's children are computed: ${children.unknown}`)
    else if (children.found?.kind === 'array') {
      for (const child of children.found.items) {
        if (child.kind === 'other' && identifier(child.text)) paths.push([child.text, path])
        else flatten([child], path, paths)
      }
    } else if (children.found !== undefined) throw new Unreadable(`a route's children are computed: ${written(children.found)}`)
  }
}
