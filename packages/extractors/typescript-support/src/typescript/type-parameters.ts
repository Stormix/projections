import ts from 'typescript'

/** The type parameters declared directly on a declaration node (class, interface, alias, signature, or mapped type). */
function ownTypeParameters(checker: ts.TypeChecker, node: ts.Node): readonly ts.Symbol[] {
  const symbols: ts.Symbol[] = []
  if ('typeParameters' in node && Array.isArray(node.typeParameters)) {
    for (const parameter of node.typeParameters as readonly ts.TypeParameterDeclaration[]) {
      const symbol = checker.getSymbolAtLocation(parameter.name)
      if (symbol) symbols.push(symbol)
    }
  } else if (ts.isMappedTypeNode(node)) {
    const symbol = checker.getSymbolAtLocation(node.typeParameter.name)
    if (symbol) symbols.push(symbol)
  }
  return symbols
}

/**
 * Tracks lexically active generic type-parameter scopes while rendering declarations and signatures.
 * When a type parameter is shadowed by one or more inner scopes declaring the same name, its rendered
 * name is disambiguated with `#<depth>` (for example `T#1` for one enclosing shadowing scope, `T#2` for two),
 * leaving unshadowed and innermost type parameters unchanged (`T`).
 */
export function typeParameterScopes(checker: ts.TypeChecker) {
  const scopes: (readonly ts.Symbol[])[] = []
  const withParameters = <T>(declared: readonly ts.Symbol[], render: () => T): T => {
    if (!declared.length) return render()
    scopes.push(declared)
    try {
      return render()
    } finally {
      scopes.pop()
    }
  }
  const withScope = <T>(node: ts.Node | undefined, render: () => T): T =>
    withParameters(node ? ownTypeParameters(checker, node) : [], render)
  /** Active type-parameter scopes from innermost pushed signature outward through `outermost`'s enclosing AST. */
  const activeScopes = (outermost: ts.Node | undefined): readonly (readonly ts.Symbol[])[] => {
    const result: (readonly ts.Symbol[])[] = []
    const seen = new Set<ts.Symbol>()
    const addScope = (symbols: readonly ts.Symbol[]): void => {
      const fresh = symbols.filter(symbol => !seen.has(symbol))
      if (!fresh.length) return
      for (const symbol of fresh) seen.add(symbol)
      result.push(fresh)
    }
    for (let index = scopes.length - 1; index >= 0; index -= 1) {
      addScope(scopes[index] ?? [])
    }
    for (let current = outermost; current; current = current.parent) {
      addScope(ownTypeParameters(checker, current))
    }
    return result
  }
  /** A type parameter's name, disambiguated when a closer active scope declares another parameter with the same name. */
  const nameOf = (symbol: ts.Symbol | undefined, outermost: ts.Node | undefined): string => {
    if (!symbol) return 'unknown'
    let shadowDepth = 0
    for (const scope of activeScopes(outermost)) {
      if (scope.includes(symbol)) {
        return shadowDepth > 0 ? `${symbol.name}#${shadowDepth}` : symbol.name
      }
      if (scope.some(candidate => candidate.name === symbol.name)) {
        shadowDepth += 1
      }
    }
    return symbol.name
  }
  /** The type-parameter scopes pushed while rendering, outermost first, which `nameOf` reads besides `outermost`'s. */
  const pushed = (): readonly (readonly ts.Symbol[])[] => scopes
  return {withScope, withParameters, nameOf, pushed}
}
