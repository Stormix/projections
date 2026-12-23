import ts from 'typescript'
import {ignoredError} from './causes.js'
import {unresolvedNodes} from './unresolved-nodes.js'
import {implicitAny, implicitDeclaration, unresolvedType} from './implicit.js'
import type {UntypedModule} from './untyped.js'
import {importedModule} from './printing.js'

/** A type the public API uses that didn't resolve: its name as the source writes it, and where (a compiler file name). */
export interface Unresolved {
  name: string
  file: string
  line: number
  /**
   * Whether it is a name imported from a module that resolved to JavaScript without declarations, which TypeScript
   * types as `any` unless `noImplicitAny` says so (TS7016): an implicit `any`, rather than a type that didn't resolve.
   */
  implicit?: boolean
  /**
   * Whether every place the compiler reports why it didn't resolve is under a `@ts-ignore` or `@ts-expect-error`, as a
   * dependency's declarations import an optional peer it may not have installed: the compiler accepts it.
   */
  ignored?: boolean
}

export {unresolvedType}

/**
 * A type node's name as written: `Missing`, `ns.Missing`, `import("pkg").Missing`, `typeof missing`. An absolute module
 * path in an import type is its file's name alone, as the type printer writes it, so no host path is reported.
 */
function written(node: ts.TypeNode, source: ts.SourceFile): string {
  if (ts.isTypeReferenceNode(node)) return node.typeName.getText(source)
  if (ts.isExpressionWithTypeArguments(node)) return node.expression.getText(source)
  if (ts.isImportTypeNode(node)) {
    const argument = ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal) ? node.argument.literal.text : ''
    return `${node.isTypeOf ? 'typeof ' : ''}import(${JSON.stringify(importedModule(argument))})${node.qualifier ? `.${node.qualifier.getText(source)}` : ''}`
  }
  return node.getText(source)
}

/**
 * The type references and names in `node` that don't resolve, outside function bodies, which aren't the API's. Where
 * none does (a type inferred from another module's), the declaration itself, so the failure still says where to look.
 * Without `noImplicitAny`, one imported from a module that resolved to JavaScript without declarations (`untyped`) is
 * marked `implicit`: TypeScript types it as `any`. One whose error the compiler is told to ignore is marked `ignored`.
 */
export function unresolvedIn(checker: ts.TypeChecker, node: ts.Node, untyped?: UntypedModule): Unresolved[] {
  const source = node.getSourceFile()
  return unresolvedNodes(checker, node).map(child => {
    const line = source.getLineAndCharacterOfPosition(child.getStart(source)).line + 1
    const name = ts.isIdentifier(child) ? child.text : written(child, source)
    if (untyped && implicitAny(checker, child, untyped)) return {name, file: source.fileName, line, implicit: true}
    if (ignoredError(checker, child)) return {name, file: source.fileName, line, ignored: true}
    return {name, file: source.fileName, line}
  })
}

/**
 * A type reference (`DevToolsConfig`, `import("pkg").Config`, `typeof value`) that didn't resolve as a whole, whose error
 * the compiler is told to ignore, as written with its type arguments (each as `write` writes it), handing where it is
 * to `accept`; nothing for any other type node.
 */
export function acceptedReference(
  checker: ts.TypeChecker,
  node: ts.TypeNode,
  untyped: UntypedModule | undefined,
  write: (argument: ts.TypeNode) => string,
  accept: (place: Unresolved) => void,
): string | undefined {
  const reference = ts.isTypeReferenceNode(node) || ts.isImportTypeNode(node) || ts.isTypeQueryNode(node)
  if (!reference || !unresolvedType(checker.getTypeFromTypeNode(node))) return undefined
  const [item, ...more] = unresolvedIn(checker, node, untyped)
  if (!item?.ignored || more.length > 0) return undefined
  const {ignored: _, ...place} = item
  accept(place)
  const typeArguments = node.typeArguments ?? []
  if (typeArguments.length === 0) return place.name
  // A query's name as written holds its arguments (`typeof make<string>`); a reference's doesn't.
  const base = ts.isTypeQueryNode(node) ? `typeof ${node.exprName.getText(node.getSourceFile())}` : place.name
  return `${base}<${typeArguments.map(write).join(', ')}>`
}

/** Record each unresolved type by where it is and its name, once. */
export function recordUnresolved(into: Map<string, Unresolved>, items: readonly Unresolved[]): void {
  for (const item of items) into.set(`${item.file}:${item.line}:${item.name}`, item)
}

/**
 * The names an unresolved type's declaration writes, judged: those whose errors the compiler is told to ignore are
 * `accepted`; the rest fail the extraction, and with no names at all, `fallback` (the declaration) does. Neither keeps
 * its marks.
 */
export function judgedNames(names: readonly Unresolved[], fallback: () => Unresolved): {failing: Unresolved[]; accepted: Unresolved[]} {
  const plain = ({implicit: _implicit, ignored: _ignored, ...place}: Unresolved): Unresolved => place
  const accepted = names.filter(item => item.ignored).map(plain)
  const failing = names.filter(item => !item.ignored).map(plain)
  if (names.length === 0) failing.push(fallback())
  return {failing, accepted}
}

/** A declaration's name, for a failure that can't name the type itself. */
export function declarationName(node: ts.Node): string {
  const name = ts.forEachChild(node, child => ('name' in node && node.name === child ? child : undefined))
  return name ? name.getText(node.getSourceFile()) : ts.SyntaxKind[node.kind]
}

/**
 * Whether the type of a declaration that writes no unresolved name is an implicit `any`: one inferred from a value
 * (`implicitDeclaration`), never one it annotates, whose error type then comes from elsewhere.
 */
export function implicitInference(checker: ts.TypeChecker, frame: ts.Node, untyped: UntypedModule): boolean {
  if (ts.isTypeNode(frame) || ts.isTypeAliasDeclaration(frame) || ts.isInterfaceDeclaration(frame) || ts.isTypeElement(frame)) return false
  const annotated =
    (ts.isFunctionLike(frame) || ts.isVariableDeclaration(frame) || ts.isPropertyDeclaration(frame) || ts.isParameter(frame)) &&
    frame.type !== undefined
  return !annotated && implicitDeclaration(checker, frame, untyped)
}
