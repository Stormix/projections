import ts from 'typescript'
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
}

export {unresolvedType}

/** Whether an identifier names what its parent declares or accesses, rather than referring to something by itself. */
function naming(identifier: ts.Identifier): boolean {
  const parent = identifier.parent
  return (
    ('name' in parent && parent.name === identifier) ||
    (ts.isPropertyAccessExpression(parent) && parent.name === identifier) ||
    (ts.isQualifiedName(parent) && parent.right === identifier)
  )
}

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
 * Whether an identifier names something declared, through any import alias: a namespace that declares types alone
 * (`BaseJSX` in `BaseJSX.IntrinsicElements`) has no value, so its type is the checker's error type, yet it resolves.
 */
function resolves(checker: ts.TypeChecker, identifier: ts.Identifier): boolean {
  const symbol = checker.getSymbolAtLocation(identifier)
  if (!symbol) return false
  const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
  return (target.declarations?.length ?? 0) > 0
}

/** Whether a node is a class member the API leaves out: `private`, or named `#private`. */
function hidden(node: ts.Node): boolean {
  if (!ts.isClassElement(node)) return false
  const isPrivate = ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some(item => item.kind === ts.SyntaxKind.PrivateKeyword)
  return isPrivate || (node.name !== undefined && ts.isPrivateIdentifier(node.name))
}

/**
 * The type references and names in `node` that don't resolve, outside function bodies, which aren't the API's. Where
 * none does (a type inferred from another module's), the declaration itself, so the failure still says where to look.
 * Without `noImplicitAny`, one imported from a module that resolved to JavaScript without declarations (`untyped`) is
 * marked `implicit`: TypeScript types it as `any`.
 */
export function unresolvedIn(checker: ts.TypeChecker, node: ts.Node, untyped?: UntypedModule): Unresolved[] {
  const source = node.getSourceFile()
  const found: Unresolved[] = []
  const at = (child: ts.Node, name: string): void => {
    const line = source.getLineAndCharacterOfPosition(child.getStart(source)).line + 1
    found.push({name, file: source.fileName, line, ...(untyped && implicitAny(checker, child, untyped) ? {implicit: true} : {})})
  }
  const visit = (child: ts.Node): void => {
    const reference =
      ts.isTypeReferenceNode(child) || ts.isExpressionWithTypeArguments(child) || ts.isImportTypeNode(child) || ts.isTypeQueryNode(child)
    if (ts.isBlock(child) || hidden(child)) {
      // A function body or a private member isn't the API.
    } else if (ts.isArrowFunction(child)) {
      // Nor is an arrow function's expression body.
      ts.forEachChild(child, part => (part === child.body ? undefined : visit(part)))
    } else if (reference && unresolvedType(checker.getTypeFromTypeNode(child))) {
      at(child, written(child, source))
    } else if (
      !reference &&
      ts.isIdentifier(child) &&
      !naming(child) &&
      !resolves(checker, child) &&
      unresolvedType(checker.getTypeAtLocation(child))
    ) {
      at(child, child.text)
    } else {
      ts.forEachChild(child, visit)
    }
  }
  visit(node)
  return found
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
