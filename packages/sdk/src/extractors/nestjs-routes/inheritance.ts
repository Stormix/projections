// Handlers a controller inherits: NestJS registers the handlers of the classes a controller extends, under the
// controller's path, reading each method as the nearest class declares it. A handler that a nearer class (the controller
// or one between) overrides without a request method decorator is kept, marked as shadowed, so it is listed as
// unresolved. A base class is found by name among the files read.
import {handler, Nest, type Controller} from './controllers.ts'
import type {Routing, SourceFile} from './routing.ts'
import {base, type Class} from './scan.ts'

/** Every class read, by name: the file it is in and the class. */
type Index = ReadonlyMap<string, readonly (readonly [SourceFile, Class])[]>

/** The controllers whose inherited handlers have been added, so adding them again adds none twice. */
const alreadyInherited = new WeakSet<Controller>()

/**
 * Adds to each controller the handlers of the classes it extends, the nearest first, those it overrides left out; a base
 * class that isn't among the files read, or that several share the name of, is a warning. A base class's decorators are
 * NestJS's when imported from one of `packages` (`nestPackages()` and a team's own). The controllers stage calls it; a
 * stage of your own that adds controllers after it (with `controllerWith`) calls it again, and only those it added gain
 * their inherited handlers: a controller's are added once.
 */
export function inherit(routing: Routing, packages: readonly string[]): void {
  // Every class by name, once, so finding a controller's class and each ancestor never searches every file.
  const index = new Map<string, (readonly [SourceFile, Class])[]>()
  for (const file of routing.files) {
    for (const declared of file.scanned.classes) {
      const named = index.get(declared.name) ?? []
      named.push([file, declared])
      index.set(declared.name, named)
    }
  }
  for (const controller of routing.controllers) {
    if (alreadyInherited.has(controller)) continue
    alreadyInherited.add(controller)
    const own = index.get(controller.class)?.find(([file]) => file.path === controller.file)
    if (own) extend(routing, controller, own[1], index, packages)
  }
}

/** The methods of `declared` that aren't static. */
const instance = (declared: Class) => declared.methods.filter(method => !method.isStatic)

function extend(routing: Routing, controller: Controller, declared: Class, index: Index, packages: readonly string[]): void {
  // Each member name met so far, nearest class first: `null` once a handler decides it, else the undecorated method that
  // overrides whatever an ancestor declares under it, which NestJS reads and finds no route on.
  const members = new Map<string, string | null>()
  const handlers = new Set(controller.handlers.map(found => found.name))
  for (const method of instance(declared)) {
    if (!members.has(method.name)) members.set(method.name, handlers.has(method.name) ? null : `${declared.name}.${method.name}`)
  }
  const seen = [declared.name]
  let extended = declared.extends
  let name = base(declared)
  const warn = (message: string) => routing.warn({message, path: controller.file, line: controller.line})
  while (extended !== undefined) {
    if (name === undefined) {
      warn(`${controller.class} extends ${extended}, whose handlers aren't read`)
      return
    }
    const found = index.get(name) ?? []
    const [only] = found
    if (found.length !== 1 || only === undefined) {
      const reason = found.length ? 'names several classes' : "isn't among the files read"
      warn(`${controller.class} extends ${name}, which ${reason}, so its inherited handlers aren't listed`)
      return
    }
    const [file, ancestor] = only
    if (seen.includes(ancestor.name)) return
    seen.push(ancestor.name)
    const nest = Nest.of(file.scanned.imports, packages)
    for (const method of instance(ancestor)) {
      const shadow = members.get(method.name)
      if (shadow === null) continue
      const inherited = handler(method, nest)
      if (!inherited) {
        if (!members.has(method.name)) members.set(method.name, `${ancestor.name}.${method.name}`)
        continue
      }
      inherited.inherited = [ancestor.name, file.path]
      inherited.shadowed = shadow
      controller.handlers.push(inherited)
      members.set(method.name, null)
    }
    extended = ancestor.extends
    name = base(ancestor)
  }
}
