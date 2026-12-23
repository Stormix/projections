// What an export exported only as a type keeps of the values it otherwise leaves out of its text: those its kept types
// reach (`type K = typeof k`, a computed member name `[key]`), whose types they're made of. A change to such a value's
// type changes the types that name it, so its declaration stays, as declaration emit prints it, and the change shows.
import type * as TypeScript from 'typescript'
import {baseOf, dottedPath, exportedLocals, importsOf, referenceOf, type Reference} from './printed-references.ts'
import {boundBySignature, declaring, enclosingNamespace, exported, fileOf, visible} from './printed-scopes.ts'
import {constantOf, resolvedName} from './printed-names.ts'
import {valueSide} from './printed-syntax.ts'

type Node = TypeScript.Node

/** Whether a module specifier used at a node names a module declaring the export, whose statements are its text. */
export type OwnModule = (specifier: string, at: Node) => boolean

/**
 * The value declarations a type-only export's text keeps: each one its kept declarations reach through a `typeof`
 * query, `typeof import("…")`, a computed member name or a class's `extends`, then each one those values reach in turn.
 * A name is followed as the compiler binds it in a declaration file: by scope among the export's emitted `statements`
 * (a namespace block's own statements and what the blocks merged with it export, past a signature's parameters),
 * through an alias (`import A = Inner`) and through an import of a module declaring the export (`ownModule`), to the
 * value it names. A variable is its declarator, a function its declaration and a class's static its member, named
 * literally or by a constant (`[key]`), found in the class that declares it or one it extends; a class or namespace
 * named as a whole is kept whole, a class with the class it extends. A class kept for its type side keeps a variable it
 * extends (`extends Base` for `const Base: new () => …`), whose type its instances have.
 */
export function typeDependencies(ts: typeof TypeScript, statements: readonly Node[], ownModule: OwnModule): ReadonlySet<Node> {
  return new Dependencies(ts, statements, ownModule).found()
}

class Dependencies {
  readonly #ts: typeof TypeScript
  /** The export's emitted statements: its top-level scope. */
  readonly #statements: readonly Node[]
  readonly #ownModule: OwnModule
  readonly #needed = new Set<Node>()
  /** Needed declarations whose own names are yet to be followed. */
  readonly #pending: Node[] = []

  constructor(ts: typeof TypeScript, statements: readonly Node[], ownModule: OwnModule) {
    this.#ts = ts
    this.#statements = statements
    this.#ownModule = ownModule
  }

  found(): ReadonlySet<Node> {
    for (const statement of this.#statements) this.#visit(statement, true)
    for (let node = this.#pending.pop(); node; node = this.#pending.pop()) this.#visit(node, false)
    return this.#needed
  }

  #need(node: Node): void {
    if (this.#needed.has(node)) return
    this.#needed.add(node)
    this.#pending.push(node)
  }

  /** Every value a node reaches (`typeof k`, `[key]`, a class's base), kept. */
  #visit(node: Node, typeSide: boolean): void {
    const ts = this.#ts
    if (typeSide && leftOut(ts, node)) return
    const reference = referenceOf(ts, node, typeSide)
    if (reference) {
      const found = this.#reached(reference, node)
      // A class's type side has its base's instance side already; only a variable it extends adds to it.
      for (const item of reference.typeBase ? found.filter(each => ts.isVariableDeclaration(each)) : found) this.#need(item)
    }
    ts.forEachChild(node, child => this.#visit(child, typeSide))
  }

  #reached(reference: Reference, at: Node): Node[] {
    if (reference.module === undefined) return this.#find(reference.path, at, new Set())
    if (!this.#ownModule(reference.module, at)) return []
    return this.#inModule(reference.path, new Set())
  }

  /**
   * The declarations a dotted name used at `at` binds: found in the nearest scope declaring its first part, or else
   * through the file's import of a module declaring the export; none for a signature's parameter. `followed` are the
   * aliases and classes followed to get here, which aren't followed again.
   */
  #find(path: readonly string[], at: Node, followed: ReadonlySet<Node>): Node[] {
    const ts = this.#ts
    const [first] = path
    if (first === undefined || boundBySignature(ts, at, first)) return []
    for (let scope = enclosingNamespace(ts, at); ; scope = enclosingNamespace(ts, scope)) {
      const found = (scope ? visible(ts, scope) : this.#statements).flatMap(item => declaring(ts, item, first))
      if (found.length) return found.flatMap(declaration => this.#within(declaration, path.slice(1), followed))
      if (!scope) break
    }
    return importsOf(ts, fileOf(ts, at), first)
      .filter(imported => this.#ownModule(imported.module, at))
      .flatMap(imported => this.#inModule([...imported.path, ...path.slice(1)], followed))
  }

  /**
   * The declarations a dotted name binds in a module declaring the export, among the export's statements, its first
   * part an export's name bound to the local declarations it exports; the whole module for none.
   */
  #inModule(path: readonly string[], followed: ReadonlySet<Node>): Node[] {
    const ts = this.#ts
    const [first] = path
    if (first === undefined) return [...this.#statements]
    const files = new Set(this.#statements.map(statement => fileOf(ts, statement)))
    const locals = [...files].flatMap(file => exportedLocals(ts, file, first))
    const found = this.#statements.flatMap(item => locals.flatMap(local => declaring(ts, item, local)))
    return found.flatMap(declaration => this.#within(declaration, path.slice(1), followed))
  }

  /** The rest of a dotted name in a declaration it starts at: an alias's target, a namespace's export or a class's static. */
  #within(declaration: Node, rest: readonly string[], followed: ReadonlySet<Node>): Node[] {
    const ts = this.#ts
    const [next] = rest
    if (ts.isImportEqualsDeclaration(declaration)) return this.#alias(declaration, rest, followed)
    else if (next === undefined) return [declaration]
    else if (ts.isModuleDeclaration(declaration)) {
      return exported(ts, declaration)
        .flatMap(item => declaring(ts, item, next))
        .flatMap(found => this.#within(found, rest.slice(1), followed))
    } else if (ts.isClassDeclaration(declaration)) return this.#static(declaration, rest, followed)
    else return [declaration]
  }

  /** An alias's target (`import A = Inner`, `import M = require("./impl.js")`), with the rest of the name in it. */
  #alias(declaration: TypeScript.ImportEqualsDeclaration, rest: readonly string[], followed: ReadonlySet<Node>): Node[] {
    const ts = this.#ts
    if (followed.has(declaration)) return []
    const seen = new Set([...followed, declaration])
    const reference = declaration.moduleReference
    if (!ts.isExternalModuleReference(reference)) {
      const target = dottedPath(ts, reference)
      return target ? this.#find([...target, ...rest], declaration, seen) : []
    } else if (ts.isStringLiteral(reference.expression) && this.#ownModule(reference.expression.text, declaration)) {
      return this.#inModule(rest, seen)
    } else return []
  }

  /** A class's static named by the rest of a name: its own, or else one it inherits from the class it extends. */
  #static(declaration: TypeScript.ClassDeclaration, rest: readonly string[], followed: ReadonlySet<Node>): Node[] {
    const ts = this.#ts
    if (followed.has(declaration)) return []
    const seen = new Set([...followed, declaration])
    const [next] = rest
    const own = declaration.members.filter(member => isStatic(ts, member) && this.#memberName(member, seen) === next)
    const base = baseOf(ts, declaration)
    if (own.length || !base) return own
    return this.#find([...base, ...rest], declaration, seen)
  }

  /** A member's name: a literal one (`k`, `["k"]`), or the literal value of a constant a computed one names (`[key]`). */
  #memberName(member: TypeScript.ClassElement, followed: ReadonlySet<Node>): string | undefined {
    const ts = this.#ts
    const name = member.name
    const literal = resolvedName(ts, name)
    if (literal !== undefined || !name || !ts.isComputedPropertyName(name)) return literal
    const path = dottedPath(ts, name.expression)
    const constants = path ? this.#find(path, member, followed).map(found => constantOf(ts, found)) : []
    return constants.find(value => value !== undefined)
  }
}

/** Whether a type-only export's text keeps a value declaration: one its types name, or a member of a class named whole. */
export function isNeeded(ts: typeof TypeScript, needed: ReadonlySet<Node>, node: Node): boolean {
  return needed.has(node) || (ts.isClassElement(node) && needed.has(node.parent))
}

/** Whether a type-only export's text leaves a declaration out: a variable, a function, or a class's constructor or static. */
function leftOut(ts: typeof TypeScript, node: Node): boolean {
  return ts.isVariableStatement(node) || ts.isFunctionDeclaration(node) || (ts.isClassElement(node) && valueSide(ts, node))
}

function isStatic(ts: typeof TypeScript, member: TypeScript.ClassElement): boolean {
  return valueSide(ts, member) && !ts.isConstructorDeclaration(member)
}
