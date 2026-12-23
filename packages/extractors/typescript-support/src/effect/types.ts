import ts from 'typescript'
import {canonicalTypeText} from '../typescript/printing.js'
import {effectModule, releaseOf, type Release} from './release.js'

/** Whether `node` is declared by Effect itself: its `module` (`Layer`, `Context`), or any module when none is given. */
export function effectFile(node: ts.Node, module?: string): boolean {
  const declared = effectModule(node)
  return declared !== undefined && (module === undefined || declared.module === module)
}

/** Resolve an expression's symbol, following imports to the original declaration. */
export function symbolAt(checker: ts.TypeChecker, expression: ts.Expression): ts.Symbol | undefined {
  const symbol = checker.getSymbolAtLocation(expression)
  return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
}

export function operation(checker: ts.TypeChecker, expression: ts.Expression, module: string): string | undefined {
  return effectOperation(checker, expression, module)?.name
}

/** An Effect function (`Layer.effect`) and the release that declares it. */
export interface EffectOperation {
  name: string
  release: Release
}

/** The Effect function `expression` names in `module`, with the release that declares it. */
export function effectOperation(checker: ts.TypeChecker, expression: ts.Expression, module: string): EffectOperation | undefined {
  const symbol = symbolAt(checker, expression)
  const declaration = symbol?.declarations?.find(node => effectFile(node, module))
  const release = declaration && releaseOf(declaration)
  return symbol && release ? {name: symbol.getName(), release} : undefined
}

/** A type the compiler couldn't pin down: `any`, `unknown` or a type parameter only a caller resolves. */
const unresolvedType = (type: ts.Type): boolean =>
  Boolean(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter))

/**
 * The services a Layer type argument names. `never` names none; a type that didn't resolve names an unknown set, so it
 * is collected in `unresolved` to be reported rather than read as none.
 */
function members(type: ts.Type | undefined, unresolved: ts.Type[]): ts.Type[] {
  if (!type || type.flags & ts.TypeFlags.Never) return []
  if (unresolvedType(type)) {
    unresolved.push(type)
    return []
  }
  return type.isUnion() ? type.types.flatMap(member => members(member, unresolved)) : [type]
}

function isTypeReference(type: ts.Type): type is ts.TypeReference {
  return (
    'objectFlags' in type &&
    typeof type.objectFlags === 'number' &&
    Boolean(type.objectFlags & ts.ObjectFlags.Reference) &&
    'target' in type
  )
}

/** Whether a type is a reference to Effect's own `name` type (`Layer`, `Effect`), as declared in its module. */
function effectReference(type: ts.Type, name: string): type is ts.TypeReference {
  if (!isTypeReference(type)) return false
  const symbol = type.target.getSymbol()
  return symbol?.getName() === name && (symbol.declarations?.some(node => effectFile(node, name)) ?? false)
}

/** Whether evaluating `expression` produces an Effect program. */
export function isEffect(checker: ts.TypeChecker, expression: ts.Expression): boolean {
  return effectReference(checker.getTypeAtLocation(expression), 'Effect')
}

/** Whether `expression` is an effect that requires Effect's `Scope`: one that acquires a resource with a finalizer. */
export function requiresScope(checker: ts.TypeChecker, expression: ts.Expression): boolean {
  const type = checker.getTypeAtLocation(expression)
  if (!effectReference(type, 'Effect')) return false
  const [, , requirements] = checker.getTypeArguments(type)
  return members(requirements, []).some(member => {
    const symbol = member.aliasSymbol ?? member.getSymbol()
    return symbol?.getName() === 'Scope' && (symbol.declarations?.some(node => effectFile(node, 'Scope')) ?? false)
  })
}

/** The service types an Effect Layer outputs, requires, or could not resolve. */
export interface LayerTypes {
  outputs: ts.Type[]
  requirements: ts.Type[]
  /** Output or requirement types that didn't resolve. */
  unresolved: ts.Type[]
}

/** Verify the type is Effect's Layer, then read its resolved type arguments. */
export function layerTypesOf(checker: ts.TypeChecker, reference: ts.Type): LayerTypes | undefined {
  if (!effectReference(reference, 'Layer')) return undefined
  const [output, , input] = checker.getTypeArguments(reference)
  const unresolved: ts.Type[] = []
  return {
    outputs: members(output, unresolved),
    requirements: members(input, unresolved),
    unresolved,
  }
}

/** Read the service types from an Effect Layer expression, if its type is a Layer. */
export function layerTypes(checker: ts.TypeChecker, expression: ts.Expression): LayerTypes | undefined {
  return layerTypesOf(checker, checker.getTypeAtLocation(expression))
}

/** Whether an expression's type didn't resolve at all, as an expression naming a missing import's value is `any`. */
export function unresolvedValue(checker: ts.TypeChecker, expression: ts.Expression): boolean {
  return Boolean(checker.getTypeAtLocation(expression).flags & ts.TypeFlags.Any)
}

const stringArgument = (call: ts.CallExpression): string | undefined => {
  const [first] = call.arguments
  return first && ts.isStringLiteralLike(first) ? first.text : undefined
}

/**
 * The identifier Effect keys a class's service by: the literal a `Context.Tag`, `Effect.Tag`, `Context.Reference` or
 * `Effect.Service` class (Effect 3) or a `Context.Service` class (Effect 4) declares, as typed on its static `key`.
 */
export function classKey(checker: ts.TypeChecker, service: ts.Type): string | undefined {
  const symbol = service.getSymbol()
  const declaration = symbol?.valueDeclaration
  if (!symbol || !declaration || !(symbol.flags & ts.SymbolFlags.Class)) return undefined
  const key = checker.getPropertyOfType(checker.getTypeOfSymbolAtLocation(symbol, declaration), 'key')
  if (!key?.declarations?.some(node => effectFile(node))) return undefined
  const type = checker.getTypeOfSymbolAtLocation(key, declaration)
  return type.isStringLiteral() ? type.value : undefined
}

/**
 * A service type's name, as effect-di labels it: its alias's or symbol's name, else its text as the TypeScript API
 * extractor writes it (`canonicalTypeText`). That covers a type without a symbol (a tuple, an intersection) and a
 * module's namespace (`typeof import("schemas")`), whose symbol's name is its file's path, so a label never names a
 * host path.
 */
export function serviceLabel(checker: ts.TypeChecker, service: ts.Type): string {
  const symbol = service.aliasSymbol ?? service.getSymbol()
  const file = symbol?.declarations?.some(ts.isSourceFile) ?? false
  if (symbol && !file) return symbol.getName()
  return canonicalTypeText(checker, service).text
}

/** A tag declared on its own, as a class or a value (`Context.GenericTag` in Effect 3, `Context.Service` in 4): the service type it stands for and its key. */
export function declaredTag(checker: ts.TypeChecker, node: ts.Node): {service: ts.Type; key: string; node: ts.Node} | undefined {
  if (ts.isClassDeclaration(node) && node.name) {
    const symbol = checker.getSymbolAtLocation(node.name)
    const service = symbol && checker.getDeclaredTypeOfSymbol(symbol)
    const key = service && classKey(checker, service)
    return service && key !== undefined ? {service, key, node} : undefined
  }
  if (!ts.isVariableDeclaration(node) || !node.initializer || !ts.isCallExpression(node.initializer)) return undefined
  const call = node.initializer
  const [identifier] = call.typeArguments ?? []
  const key = stringArgument(call)
  const constructor = effectOperation(checker, call.expression, 'Context')
  if (!identifier || key === undefined || !constructor?.release.valueTags.has(constructor.name)) return undefined
  return {service: checker.getTypeFromTypeNode(identifier), key, node}
}
