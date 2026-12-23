// How the `printed` stage finds a name a type-only export's types use, as the compiler binds it in a declaration file:
// by scope, in the export's emitted statements, through the namespaces around it and every declaration merged with them,
// past a signature's parameters, to the declarations a name binds, aliases (`import A = Inner`) among them.
import type * as TypeScript from 'typescript'
import {namespaceStatements} from './printed-companions.ts'
import {nameOf} from './printed-names.ts'

type Node = TypeScript.Node

/**
 * Whether a name at `at` is a parameter of a signature around it (`f(x: string): typeof x`), not a namespace's value.
 * A signature's own computed name (`[key](key: string)`) is outside its parameters' scope.
 */
export function boundBySignature(ts: typeof TypeScript, at: Node, name: string): boolean {
  let child = at
  for (let cursor = at.parent as Node | undefined; cursor && !ts.isModuleDeclaration(cursor) && !ts.isSourceFile(cursor);) {
    if (ts.isFunctionLike(cursor) && child !== cursor.name && cursor.parameters.some(parameter => binds(ts, parameter.name, name))) {
      return true
    }
    child = cursor
    cursor = cursor.parent
  }
  return false
}

function binds(ts: typeof TypeScript, binding: TypeScript.BindingName, name: string): boolean {
  if (ts.isIdentifier(binding)) return binding.text === name
  return binding.elements.some(element => !ts.isOmittedExpression(element) && binds(ts, element.name, name))
}

/** The namespace a node is declared in, or none at a file's top level. */
export function enclosingNamespace(ts: typeof TypeScript, node: Node): TypeScript.ModuleDeclaration | undefined {
  for (let cursor = node.parent as Node | undefined; cursor && !ts.isSourceFile(cursor); cursor = cursor.parent) {
    if (ts.isModuleDeclaration(cursor)) return cursor
  }
  return undefined
}

/**
 * The statements a name used in a namespace block sees: the block's own, and those the blocks merged with it export.
 */
export function visible(ts: typeof TypeScript, namespace: TypeScript.ModuleDeclaration): TypeScript.Statement[] {
  return mergedDeclarations(ts, namespace).flatMap(item =>
    item === namespace ? [...namespaceStatements(ts, item)] : exportedStatements(ts, item),
  )
}

/** The statements a namespace's dotted name reaches (`Inner.k`): those each block merged with it exports. */
export function exported(ts: typeof TypeScript, namespace: TypeScript.ModuleDeclaration): TypeScript.Statement[] {
  return mergedDeclarations(ts, namespace).flatMap(item => exportedStatements(ts, item))
}

/**
 * A namespace block's exported statements: in a declaration file every one, unless the block has emit's `export {}`
 * marker, when only those written `export`.
 */
function exportedStatements(ts: typeof TypeScript, namespace: TypeScript.ModuleDeclaration): TypeScript.Statement[] {
  const statements = namespaceStatements(ts, namespace)
  if (!statements.some(statement => isExportMarker(ts, statement))) return [...statements]
  return statements.filter(statement => ts.canHaveModifiers(statement) && hasExport(ts, statement))
}

function isExportMarker(ts: typeof TypeScript, statement: TypeScript.Statement): boolean {
  if (!ts.isExportDeclaration(statement) || statement.moduleSpecifier) return false
  const clause = statement.exportClause
  return clause !== undefined && ts.isNamedExports(clause) && !clause.elements.length
}

function hasExport(ts: typeof TypeScript, statement: TypeScript.HasModifiers): boolean {
  return (ts.getModifiers(statement) ?? []).some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)
}

/**
 * The declarations of a namespace merged with it: those of its name the block around it sees, or, at a file's top
 * level, in the file.
 */
function mergedDeclarations(ts: typeof TypeScript, namespace: TypeScript.ModuleDeclaration): TypeScript.ModuleDeclaration[] {
  const outer = enclosingNamespace(ts, namespace)
  const parent = namespace.parent
  let siblings: readonly Node[] = [namespace]
  if (outer) siblings = visible(ts, outer)
  else if (ts.isSourceFile(parent)) siblings = parent.statements
  return siblings.filter(
    (item): item is TypeScript.ModuleDeclaration => ts.isModuleDeclaration(item) && item.name.text === namespace.name.text,
  )
}

/** The file a node was parsed from, read through a factory-updated node to the node it was made from. */
export function fileOf(ts: typeof TypeScript, node: Node): TypeScript.SourceFile {
  return ts.getOriginalNode(node).getSourceFile()
}

/**
 * A statement's declarations named `name` that a value's name can bind to: a variable's declarators, a function, class,
 * enum or namespace, or an alias (`import A = Inner`).
 */
export function declaring(ts: typeof TypeScript, statement: Node, name: string): Node[] {
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.filter(item => ts.isIdentifier(item.name) && item.name.text === name)
  } else if (ts.isImportEqualsDeclaration(statement) && statement.name.text === name) {
    return [statement]
  } else if (isValueDeclaration(ts, statement) && nameOf(ts, statement) === name) {
    return [statement]
  } else {
    return []
  }
}

/** Whether a statement declares a value that isn't a variable: a function, class, enum or namespace. */
function isValueDeclaration(ts: typeof TypeScript, statement: Node): boolean {
  return (
    ts.isFunctionDeclaration(statement) ||
    ts.isClassDeclaration(statement) ||
    ts.isEnumDeclaration(statement) ||
    ts.isModuleDeclaration(statement)
  )
}
