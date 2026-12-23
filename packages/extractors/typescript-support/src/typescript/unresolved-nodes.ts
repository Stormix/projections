// The type references and names a declaration writes that don't resolve, outside what isn't its API: function bodies
// and private members.
import ts from 'typescript'
import {unresolvedType} from './errors.js'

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

/** The type references and names in `node` that don't resolve, outside function bodies and private members. */
export function unresolvedNodes(checker: ts.TypeChecker, node: ts.Node): (ts.TypeNode | ts.Identifier)[] {
  const found: (ts.TypeNode | ts.Identifier)[] = []
  const visit = (child: ts.Node): void => {
    const reference =
      ts.isTypeReferenceNode(child) || ts.isExpressionWithTypeArguments(child) || ts.isImportTypeNode(child) || ts.isTypeQueryNode(child)
    if (ts.isBlock(child) || hidden(child)) {
      // A function body or a private member isn't the API.
    } else if (ts.isArrowFunction(child)) {
      // Nor is an arrow function's expression body.
      ts.forEachChild(child, part => (part === child.body ? undefined : visit(part)))
    } else if (reference && unresolvedType(checker.getTypeFromTypeNode(child))) {
      found.push(child)
    } else if (
      !reference &&
      ts.isIdentifier(child) &&
      !naming(child) &&
      !resolves(checker, child) &&
      unresolvedType(checker.getTypeAtLocation(child))
    ) {
      found.push(child)
    } else {
      ts.forEachChild(child, visit)
    }
  }
  visit(node)
  return found
}
