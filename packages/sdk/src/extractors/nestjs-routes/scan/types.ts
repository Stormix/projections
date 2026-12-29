// What a source file declares that routes come from, as the scanner finds it: the facts as written. Deciding what they
// mean to NestJS is the controllers' and applications' modules'.
import type {Expr} from '../syntax.ts'

/** A decorator: `@Get(':id')`. */
export interface Decorator {
  /** Its name as written: `Get`, or `common.Get` through a namespace import. */
  readonly name: string
  /** Its arguments when it is called (`@Get()` has none), `undefined` when it isn't (`@Get`). */
  readonly arguments: readonly Expr[] | undefined
  /** It as written, `@Get(':id')`. */
  readonly text: string
  readonly line: number
}

/** A method's parameter: its decorators and the rest of it as written. */
export interface Parameter {
  readonly decorators: readonly Decorator[]
  /** The parameter after its decorators, as written: `id: string`. */
  readonly text: string
}

/** A parameter as written, its decorators included: `@Param('id') id: string`. */
export function parameterWritten(parameter: Parameter): string {
  return [...parameter.decorators.map(decorator => decorator.text), parameter.text].join(' ')
}

/** A method of a class. */
export interface Method {
  /** Its name as written (a computed name in its brackets). */
  readonly name: string
  /** The line of its name. */
  readonly line: number
  readonly decorators: readonly Decorator[]
  readonly parameters: readonly Parameter[]
  /** Its declared return type, as written. */
  readonly returns: string | undefined
  readonly isStatic: boolean
}

/** A class, its decorators and its methods. */
export interface Class {
  /** Its name; empty for an anonymous class expression. */
  readonly name: string
  /** The line of its `class` keyword. */
  readonly line: number
  readonly decorators: readonly Decorator[]
  methods: Method[]
  /** The class it extends, as written (`BaseController<Order>`), when it extends one. */
  extends: string | undefined
  /**
   * Whether it is declared at its module's top level, where a name its decorators use is the module's own; inside a
   * function, a parameter or local may shadow it.
   */
  moduleScope: boolean
}

const IDENTIFIER = /^[\p{Alphabetic}\p{N}_$]+$/u

/** Whether `text` is a name: letters, digits, `_` and `$`. */
export function identifier(text: string): boolean {
  return IDENTIFIER.test(text)
}

const LEADING_SPACE = /^\p{White_Space}+/u
const TRAILING_SPACE = /\p{White_Space}+$/u

/** `text` without the white space Unicode names at either end. */
export function trimmed(text: string): string {
  return text.replace(LEADING_SPACE, '').replace(TRAILING_SPACE, '')
}

/** The name of the class `of` extends, when its `extends` clause is a name, with type arguments or not. */
export function base(of: Class): string | undefined {
  const extended = of.extends
  if (extended === undefined) return undefined
  const end = extended.indexOf('<')
  const name = trimmed(end < 0 ? extended : extended.slice(0, end))
  if (identifier(name)) return name
  else return undefined
}

/** One name an `import` declaration binds. */
export interface Import {
  /** The name it binds in the file. */
  readonly local: string
  /** The name the module exports: `*` for a namespace import, `default` for a default one. */
  readonly imported: string
  /** The module it is imported from. */
  readonly source: string
}

/** A call to one of the methods `CALLS` names. */
export interface Call {
  /** What it calls, its receiver's names joined with `.`: `app.setGlobalPrefix`, `RouterModule.register`. */
  readonly callee: string
  readonly arguments: readonly Expr[]
  /** It as written. */
  readonly text: string
  readonly line: number
  /** The index of its method's name among the file's tokens. */
  readonly at: number
}

/** The method `call` calls: the callee's last name. */
export function method(call: Call): string {
  return call.callee.slice(call.callee.lastIndexOf('.') + 1)
}

/** What `call` is called on: the callee without its last name (`app`, `core.RouterModule`). */
export function receiver(call: Call): string {
  const dot = call.callee.lastIndexOf('.')
  return dot < 0 ? '' : call.callee.slice(0, dot)
}

/**
 * A function a file declares by name: `function setGlobalPrefix(prefix) {…}`, a method, or a function expression or
 * arrow function assigned to a name or property (`const configure = (app) => …`).
 */
export interface FunctionDeclaration {
  readonly name: string
  /** The indexes of its body's tokens among the file's: from `start`, before `end`. */
  readonly body: {readonly start: number; readonly end: number}
}

/**
 * A `const` declared at a module's top level, `export const PREFIX = 'api'`, or an exported `let`, `var`, function,
 * class or namespace, whose value is never read.
 */
export interface Constant {
  readonly name: string
  /**
   * Its value as written, when it is a string, a template literal or a name or member (`ApiPath.Rest`), an `as`
   * assertion after it left out; `undefined` for any other value, or none.
   */
  value: string | undefined
  /** Whether `export` declares it, so another module may import it by its name. */
  readonly exported: boolean
  readonly line: number
}

/** An enum declared at a module's top level, `enum ApiPath { Rest = 'rest' }`, `const` or not. */
export interface Enum {
  readonly name: string
  /** Each member and its initializer as written; `undefined` for a member without one. */
  readonly members: readonly (readonly [string, string | undefined])[]
  /** Whether `export` declares it, so another module may import it by its name. */
  readonly exported: boolean
  readonly line: number
}

/**
 * One name an `export` list or re-export exports: `export { a as b }`, `export { a } from './a'`,
 * `export * from './a'`.
 */
export interface Export {
  /** The name it exports: `*` for every export of `source` (`export * from`). */
  readonly exported: string
  /**
   * The name it stands for: the module's own (or one it imports), or, with `source`, that module's export; `*` for the
   * whole module (`export * as a from`).
   */
  readonly local: string
  /** The module it re-exports from. */
  readonly source: string | undefined
}

/** Something in a file the scanner couldn't read, at its line. */
export interface Problem {
  readonly line: number
  readonly message: string
}

/** What a file declares, and what in it couldn't be read. */
export interface Scanned {
  readonly imports: readonly Import[]
  readonly classes: readonly Class[]
  readonly calls: readonly Call[]
  /** The functions it declares by name, which tell an implementation of a method from a use of it. */
  readonly functions: readonly FunctionDeclaration[]
  /**
   * The `const` declarations (and exported `let`, `var`, functions, classes and namespaces), enums and exports at its
   * top level, which a path may be built from.
   */
  readonly constants: readonly Constant[]
  readonly enums: readonly Enum[]
  readonly exports: readonly Export[]
  readonly problems: readonly Problem[]
}

/** What a file that wasn't scanned declares: nothing. */
export function nothingScanned(): Scanned {
  return {imports: [], classes: [], calls: [], functions: [], constants: [], enums: [], exports: [], problems: []}
}
