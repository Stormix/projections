// Where the compiler reports why a type the API uses didn't resolve, following aliases and type aliases into the files
// that declare them, and whether every such place is under a directive telling it to ignore the error, as a
// dependency's declarations import an optional peer it may not have installed.
import ts from 'typescript'
import {ignoredAt} from './directives.js'
import {unresolvedNodes} from './unresolved-nodes.js'

/** Whether a symbol has a declaration: the compiler's unknown symbol, which an import that doesn't resolve gives, has none. */
function declared(symbol: ts.Symbol | undefined): symbol is ts.Symbol {
  return (symbol?.declarations?.length ?? 0) > 0
}

/** A symbol the checker found for a name, unless it is its unknown symbol, which a name that doesn't resolve gets. */
function known(symbol: ts.Symbol | undefined): ts.Symbol | undefined {
  if (symbol && (symbol.flags & ts.SymbolFlags.Alias || declared(symbol))) return symbol
  return undefined
}

/** What a symbol names once its aliases are followed, unless that is nothing: an import whose target doesn't resolve. */
function declaredTarget(checker: ts.TypeChecker, symbol: ts.Symbol | undefined): ts.Symbol | undefined {
  const resolved = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
  return declared(resolved) ? resolved : undefined
}

/** The import or export declaration an alias declaration is part of: its module specifier, if it is written as one. */
function specifierOf(declaration: ts.Node): ts.Expression | undefined {
  for (let node: ts.Node = declaration; !ts.isSourceFile(node); node = node.parent) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier
    if (ts.isImportEqualsDeclaration(node)) {
      return ts.isExternalModuleReference(node.moduleReference) ? node.moduleReference.expression : undefined
    }
  }
  return undefined
}

/**
 * Where the compiler reports that an alias's import doesn't resolve: its module specifier when the module doesn't
 * (TS2307), else the name it imports (TS2305).
 */
function aliasCause(checker: ts.TypeChecker, declaration: ts.Declaration): ts.Node {
  const specifier = specifierOf(declaration)
  if (specifier && !checker.getSymbolAtLocation(specifier)) return specifier
  if (ts.isImportSpecifier(declaration) || ts.isExportSpecifier(declaration)) return declaration.propertyName ?? declaration.name
  return declaration
}

/** Where the compiler reports why each declaration followed didn't resolve; `undefined` while one is followed. */
type Followed = Map<ts.Node, ts.Node[] | undefined>

/** Where the compiler reports why a declaration's type didn't resolve: what it writes that doesn't, once each. */
function declarationCauses(checker: ts.TypeChecker, declaration: ts.Declaration, followed: Followed): ts.Node[] | undefined {
  // One that recurs while followed is unknown.
  if (followed.has(declaration)) return followed.get(declaration)
  followed.set(declaration, undefined)
  const causes: ts.Node[] = []
  for (const node of unresolvedNodes(checker, declaration)) {
    const found = causesOf(checker, node, followed)
    if (!found) return undefined
    causes.push(...found)
  }
  const result = causes.length ? causes : undefined
  followed.set(declaration, result)
  return result
}

/**
 * Where the compiler reports why a symbol's type didn't resolve: the alias in its chain whose target doesn't, else
 * what its declarations write that doesn't resolve.
 */
function symbolCauses(checker: ts.TypeChecker, symbol: ts.Symbol, followed: Followed): ts.Node[] | undefined {
  let current = symbol
  const chain = new Set<ts.Symbol>()
  while (current.flags & ts.SymbolFlags.Alias) {
    const [declaration] = current.declarations ?? []
    if (!declaration || chain.has(current)) return undefined
    chain.add(current)
    const next = checker.getImmediateAliasedSymbol(current)
    if (!declared(next)) return [aliasCause(checker, declaration)]
    current = next
  }
  const causes: ts.Node[] = []
  for (const declaration of current.declarations ?? []) {
    const found = declarationCauses(checker, declaration, followed)
    if (!found) return undefined
    causes.push(...found)
  }
  return causes.length ? causes : undefined
}

/** Where the compiler reports why a name (`Missing`, `ns.Missing`) didn't resolve. */
function nameCauses(checker: ts.TypeChecker, name: ts.Node, followed: Followed): ts.Node[] | undefined {
  if (ts.isQualifiedName(name) || ts.isPropertyAccessExpression(name)) {
    const [left, right] = ts.isQualifiedName(name) ? [name.left, name.right] : [name.expression, name.name]
    const symbol = known(checker.getSymbolAtLocation(right))
    if (symbol) return symbolCauses(checker, symbol, followed)
    // A namespace that doesn't resolve explains its members; one that does lacks the member.
    if (!declaredTarget(checker, checker.getSymbolAtLocation(left))) return nameCauses(checker, left, followed)
    return [right]
  }
  if (!ts.isIdentifier(name)) return undefined
  const symbol = known(checker.getSymbolAtLocation(name))
  if (!symbol) return [name]
  return symbolCauses(checker, symbol, followed)
}

/** Where the compiler reports why a type reference or name that didn't resolve doesn't, or `undefined` when unknown. */
function causesOf(checker: ts.TypeChecker, node: ts.Node, followed: Followed): ts.Node[] | undefined {
  if (ts.isTypeReferenceNode(node)) return nameCauses(checker, node.typeName, followed)
  if (ts.isExpressionWithTypeArguments(node)) return nameCauses(checker, node.expression, followed)
  if (ts.isTypeQueryNode(node)) return nameCauses(checker, node.exprName, followed)
  if (ts.isImportTypeNode(node)) {
    const argument = ts.isLiteralTypeNode(node.argument) ? node.argument.literal : node.argument
    if (!checker.getSymbolAtLocation(argument)) return [argument]
    if (node.qualifier) return nameCauses(checker, node.qualifier, followed)
    return undefined
  }
  return nameCauses(checker, node, followed)
}

/** Whether every place the compiler reports why `node` didn't resolve is under a directive to ignore it. */
export function ignoredError(checker: ts.TypeChecker, node: ts.Node): boolean {
  const causes = causesOf(checker, node, new Map())
  return causes?.every(ignoredAt) === true
}
