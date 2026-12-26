// What TypeScript keeps on a member it synthesizes, a mapped type's or an intersection's or union's, which no public
// API reaches, and how to tell two annotations write the same reference.
import ts from 'typescript'

/** Whether a value is a symbol. */
const isSymbol = (value: unknown): value is ts.Symbol =>
  typeof value === 'object' &&
  value !== null &&
  typeof Reflect.get(value, 'flags') === 'number' &&
  typeof Reflect.get(value, 'escapedName') === 'string'

/** The checker attaches the binding to a generated type name, which has no source location to resolve. */
export function printedParameter(name: ts.Identifier): ts.Symbol | undefined {
  const symbol: unknown = Reflect.get(name, 'symbol')
  return isSymbol(symbol) && symbol.flags & ts.SymbolFlags.TypeParameter ? symbol : undefined
}

/** Bindings introduced by the generated type itself, absent from the enclosing source scopes. */
export function printedBindings(node: ts.Node): ts.Symbol[] {
  const symbols: ts.Symbol[] = []
  const add = (parameter: ts.TypeParameterDeclaration) => {
    const symbol = printedParameter(parameter.name)
    if (symbol) symbols.push(symbol)
  }
  if (ts.isMappedTypeNode(node)) add(node.typeParameter)
  if (ts.isFunctionLike(node)) node.typeParameters?.forEach(add)
  if (ts.isConditionalTypeNode(node)) {
    const collect = (part: ts.Node): void => {
      if (ts.isInferTypeNode(part)) add(part.typeParameter)
      // Only a nested conditional's extends clause binds its own inferred parameters.
      ts.forEachChild(part, child => {
        if (!ts.isConditionalTypeNode(part) || child !== part.extendsType) collect(child)
      })
    }
    collect(node.extendsType)
  }
  return symbols
}

/** Whether a value is a type. */
const isType = (value: unknown): value is ts.Type =>
  typeof value === 'object' &&
  value !== null &&
  typeof Reflect.get(value, 'flags') === 'number' &&
  typeof Reflect.get(value, 'isUnionOrIntersection') === 'function'

/** Whether a value is a syntax node. */
const isNode = (value: unknown): value is ts.Node =>
  typeof value === 'object' &&
  value !== null &&
  typeof Reflect.get(value, 'kind') === 'number' &&
  typeof Reflect.get(value, 'pos') === 'number'

/** The mapped type a member is made by, and the property it maps: TypeScript keeps both on its symbol, which no public API reaches. */
export function mappedFrom(symbol: ts.Symbol): {declaration: ts.MappedTypeNode; origin: ts.Symbol} | undefined {
  const links: unknown = Reflect.get(symbol, 'links')
  if (typeof links !== 'object' || links === null) return undefined
  const mapped: unknown = Reflect.get(links, 'mappedType')
  const origin: unknown = Reflect.get(links, 'syntheticOrigin')
  const declaration: unknown = typeof mapped === 'object' && mapped !== null ? Reflect.get(mapped, 'declaration') : undefined
  if (!isNode(declaration) || !ts.isMappedTypeNode(declaration) || !isSymbol(origin)) return undefined
  return {declaration, origin}
}

/** The properties an intersection or union merges into a member: TypeScript keeps the type it merges them from on its symbol. */
export function mergedFrom(checker: ts.TypeChecker, symbol: ts.Symbol): ts.Symbol[] {
  const links: unknown = Reflect.get(symbol, 'links')
  const containing: unknown = typeof links === 'object' && links !== null ? Reflect.get(links, 'containingType') : undefined
  if (!isType(containing) || !containing.isUnionOrIntersection()) return []
  return containing.types.flatMap(part => checker.getPropertyOfType(part, symbol.name) ?? [])
}

/** The names a type annotation writes, each as the symbol it resolves to (none for one that doesn't resolve). */
function namesIn(checker: ts.TypeChecker, node: ts.Node): (ts.Symbol | undefined)[] {
  const names: (ts.Symbol | undefined)[] = ts.isTypeReferenceNode(node) ? [checker.getSymbolAtLocation(node.typeName)] : []
  ts.forEachChild(node, child => {
    names.push(...namesIn(checker, child))
  })
  return names
}

/** Whether two annotations write the same reference: the same text in the same file, each name the same symbol. */
export function sameReference(checker: ts.TypeChecker, left: ts.TypeNode, right: ts.TypeNode): boolean {
  if (left.getSourceFile() !== right.getSourceFile() || left.getText() !== right.getText()) return false
  const others = namesIn(checker, right)
  return namesIn(checker, left).every((name, index) => name === others[index])
}
