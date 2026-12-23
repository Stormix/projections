// What the `printed` stage follows a type-only export's types to: the value a node reaches, as a dotted path, by scope
// or in the module a `typeof import("…")` names, and the imports of a declaration file that bind a name.
import type * as TypeScript from 'typescript'

type Node = TypeScript.Node

/** A value a node reaches: a dotted path, in the module `module` names (`typeof import("./impl.js")`) or by scope. */
export interface Reference {
  readonly path: readonly string[]
  readonly module?: string
  /** Whether it is the base of a class kept for its type side, which only a variable it extends adds to. */
  readonly typeBase?: boolean
}

/** An import binding a name: the module it names and the path in it, `[]` for the whole module. */
export interface Import {
  readonly path: readonly string[]
  readonly module: string
}

/**
 * The value a node reaches, as a dotted path: a `typeof` query's (`typeof Inner.k`), `typeof import("…")`'s in the
 * module it names (`typeof import("./impl.js").Option.k`), a computed member name's (`[key]`) or the class a class
 * extends: kept whole, its statics inherited, for a class kept whole; for its type side, `typeBase`.
 */
export function referenceOf(ts: typeof TypeScript, node: Node, typeSide: boolean): Reference | undefined {
  let path: string[] | undefined
  if (ts.isTypeQueryNode(node)) path = dottedPath(ts, node.exprName)
  else if (ts.isComputedPropertyName(node)) path = dottedPath(ts, node.expression)
  else if (ts.isClassDeclaration(node)) {
    const base = baseOf(ts, node)
    return base && {path: base, typeBase: typeSide}
  } else if (ts.isImportTypeNode(node) && node.isTypeOf) return importTypeReference(ts, node)
  return path && {path}
}

/** The dotted path of the class a class extends (`extends Inner.Base`), or none. */
export function baseOf(ts: typeof TypeScript, declaration: TypeScript.ClassDeclaration): string[] | undefined {
  const extended = declaration.heritageClauses?.find(clause => clause.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]
  return extended && dottedPath(ts, extended.expression)
}

/** `typeof import("./impl.js").Option.k`'s reference: its qualifier in the module it names; none for a computed one. */
function importTypeReference(ts: typeof TypeScript, node: TypeScript.ImportTypeNode): Reference | undefined {
  const argument = node.argument
  if (!ts.isLiteralTypeNode(argument) || !ts.isStringLiteral(argument.literal)) return undefined
  const path = node.qualifier ? dottedPath(ts, node.qualifier) : []
  return path && {path, module: argument.literal.text}
}

/**
 * A file's imports binding `name`: `import {Option as O}` is `Option`, `import D` is `default`, and `import * as M` and
 * `import M = require("…")` are the whole module.
 */
export function importsOf(ts: typeof TypeScript, file: TypeScript.SourceFile, name: string): Import[] {
  return file.statements.flatMap(statement => {
    if (ts.isImportEqualsDeclaration(statement)) {
      const reference = statement.moduleReference
      const external = ts.isExternalModuleReference(reference) && ts.isStringLiteral(reference.expression)
      return external && statement.name.text === name ? [{path: [], module: reference.expression.text}] : []
    }
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) return []
    const module = statement.moduleSpecifier.text
    return importedPaths(ts, statement.importClause, name).map(path => ({path, module}))
  })
}

function importedPaths(ts: typeof TypeScript, clause: TypeScript.ImportClause | undefined, name: string): string[][] {
  const bindings = clause?.namedBindings
  if (clause?.name?.text === name) return [['default']]
  else if (bindings && ts.isNamespaceImport(bindings)) return bindings.name.text === name ? [[]] : []
  else if (bindings) {
    return bindings.elements.filter(item => item.name.text === name).map(item => [(item.propertyName ?? item.name).text])
  } else return []
}

/**
 * The local names a module's export `name` binds: its own, any `export {Option as name}` renames, and, for `default`,
 * `export default Option` and a declaration exported as default under a name of its own.
 */
export function exportedLocals(ts: typeof TypeScript, file: TypeScript.SourceFile, name: string): string[] {
  return [name, ...file.statements.flatMap(statement => renamedLocals(ts, statement, name))]
}

function renamedLocals(ts: typeof TypeScript, statement: TypeScript.Statement, name: string): string[] {
  const clause = ts.isExportDeclaration(statement) && !statement.moduleSpecifier ? statement.exportClause : undefined
  if (clause && ts.isNamedExports(clause)) {
    return clause.elements.filter(item => item.name.text === name).map(item => (item.propertyName ?? item.name).text)
  } else if (name !== 'default') return []
  else if (ts.isExportAssignment(statement) && !statement.isExportEquals && ts.isIdentifier(statement.expression)) {
    return [statement.expression.text]
  } else return defaultDeclarationName(ts, statement)
}

function defaultDeclarationName(ts: typeof TypeScript, statement: TypeScript.Statement): string[] {
  const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined
  const named = ts.isClassDeclaration(statement) || ts.isFunctionDeclaration(statement) ? statement.name : undefined
  return named && modifiers?.some(item => item.kind === ts.SyntaxKind.DefaultKeyword) ? [named.text] : []
}

/** A name's dotted path (`Inner.k`, `A.B.c`), or none for anything else. */
export function dottedPath(ts: typeof TypeScript, node: Node): string[] | undefined {
  if (ts.isIdentifier(node)) return [node.text]
  if (ts.isQualifiedName(node)) return withName(dottedPath(ts, node.left), node.right)
  if (ts.isPropertyAccessExpression(node)) return withName(dottedPath(ts, node.expression), node.name)
  return undefined
}

function withName(path: string[] | undefined, name: TypeScript.MemberName): string[] | undefined {
  return path && [...path, name.text]
}
