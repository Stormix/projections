// Which annotation writes a member's type. A member a mapped type makes has no declaration of its own, only the
// property it maps, whose annotation writes it only while the mapped type keeps that property's type.
import ts from 'typescript'
import {unresolvedType} from './errors.js'
import {annotation, unwrap} from './written.js'
import {mappedFrom, mergedFrom, sameReference} from './synthetic.js'

/**
 * A type's constituents, without `undefined` for an optional member, whose optionality already says it may be
 * `undefined` (and adds or keeps it in its type): the same types for the same written type. Only a mapping that keeps
 * each property's type, or an intersection or union, gets here, and none of those drops an `undefined` and keeps the
 * member optional.
 */
const constituents = (value: ts.Type, optional: boolean): readonly ts.Type[] =>
  (value.isUnion() ? value.types : [value]).filter(item => !optional || !(item.flags & ts.TypeFlags.Undefined))

/** Whether a type node writes a type parameter anywhere, as a mapped type's template does with its key or its alias's. */
const generic = (checker: ts.TypeChecker, node: ts.Node): boolean =>
  (ts.isTypeNode(node) && Boolean(checker.getTypeFromTypeNode(node).flags & ts.TypeFlags.Instantiable)) ||
  (ts.forEachChild(node, child => generic(checker, child) || undefined) ?? false)

/** The type a mapped type's keys come from, as written: `T` in `keyof T`, or in a key constrained to it as `Pick`'s is. */
function keysOf(checker: ts.TypeChecker, node: ts.TypeNode): ts.TypeNode | undefined {
  const keys = unwrap(node)
  if (ts.isTypeOperatorNode(keys) && keys.operator === ts.SyntaxKind.KeyOfKeyword) return keys.type
  if (!ts.isTypeReferenceNode(keys)) return undefined
  const parameter = checker.getSymbolAtLocation(keys.typeName)?.declarations?.find(ts.isTypeParameterDeclaration)
  return parameter?.constraint && keysOf(checker, parameter.constraint)
}

/** Whether a mapped type gives each property its own type: it indexes the type its keys come from by its key (`T[P]`). */
function indexesItsSource(checker: ts.TypeChecker, mapped: ts.MappedTypeNode): boolean {
  const template = mapped.type && unwrap(mapped.type)
  if (!template || !ts.isIndexedAccessTypeNode(template)) return false
  const index = unwrap(template.indexType)
  const source = mapped.typeParameter.constraint && keysOf(checker, mapped.typeParameter.constraint)
  return (
    ts.isTypeReferenceNode(index) &&
    ts.isIdentifier(index.typeName) &&
    index.typeName.text === mapped.typeParameter.name.text &&
    source !== undefined &&
    checker.getTypeFromTypeNode(source) === checker.getTypeFromTypeNode(template.objectType)
  )
}

/**
 * Where a member's type comes from: a declaration, its own or one mapped types give each property the type of
 * (`Pick`, `Omit`, `Partial`, `Readonly`), all the way back (`declared`); a mapped type that gives it a type of its own
 * (`mapped`: `{[K in keyof Base]: string}`, or `Other[K]`, another type's); or the properties an intersection or union
 * merges into the member, or into the property it maps (`merged`).
 */
type Source = {kind: 'declared'} | {kind: 'merged'; symbol: ts.Symbol} | {kind: 'mapped'; declaration: ts.MappedTypeNode}

function sourceOf(checker: ts.TypeChecker, symbol: ts.Symbol): Source {
  if (symbol.valueDeclaration) return {kind: 'declared'}
  const mapped = mappedFrom(symbol)
  if (!mapped) return {kind: 'merged', symbol}
  if (!indexesItsSource(checker, mapped.declaration)) return {kind: 'mapped', declaration: mapped.declaration}
  return sourceOf(checker, mapped.origin)
}

/**
 * How a member's type (`value`) is written: the annotation that writes it, if any, and the declaration that writes it,
 * where a name in it that didn't resolve is judged first (`within`, inside the property it maps, whose names explain
 * one a mapped type indexes from another type) and whose annotation says whether an optional member writes the
 * `undefined` its optionality adds (see `withoutOptionality`).
 */
export interface MemberWriting {
  annotation: ts.TypeNode | undefined
  declaration: ts.Node | undefined
}

/**
 * Whether an annotation writes a member's type (`value`): the same types, without the `undefined` an optional member's
 * optionality implies. A modifier can change the type (`Required` drops the `undefined` an annotation writes). The
 * checker gives every reference that didn't resolve an error type, which can't be compared, so those count as written
 * when `unresolved` says they do.
 */
function writes(checker: ts.TypeChecker, symbol: ts.Symbol, value: ts.Type, node: ts.TypeNode, unresolved: boolean): boolean {
  const optional = (symbol.flags & ts.SymbolFlags.Optional) !== 0
  const own = constituents(value, optional)
  const written = constituents(checker.getTypeFromTypeNode(node), optional)
  if ([...own, ...written].some(unresolvedType)) return unresolved
  return own.length === written.length && own.every((item, index) => item === written[index])
}

/**
 * How a member's type (`value`) is written. A member with a declaration of its own is written as it annotates it. One
 * a mapped type makes has none of its own, only the property it maps, whose annotation writes it only when mapped types
 * give it that property's type (`declared`). A mapped type that gives it a type of its own writes it, even one that
 * happens to be the property's: its template is its annotation while that gives its type (not a type parameter's,
 * whatever substitutes it), and its names are judged there. One an intersection or union merges keeps the first
 * declaration's annotation when that is its type, or, when it didn't resolve, when every property it merges writes the
 * same reference (`declaredAs`).
 */
export function memberWriting(checker: ts.TypeChecker, symbol: ts.Symbol, value: ts.Type): MemberWriting {
  const at = symbol.valueDeclaration ?? symbol.declarations?.[0]
  if (symbol.valueDeclaration) return {annotation: annotation(at), declaration: at}
  const source = sourceOf(checker, symbol)
  if (source.kind === 'mapped') {
    const template = source.declaration.type
    const kept = template !== undefined && !generic(checker, template) && writes(checker, symbol, value, template, true)
    return {annotation: kept ? template : undefined, declaration: source.declaration}
  }
  const declared = annotation(at)
  const kept = declared !== undefined && writes(checker, symbol, value, declared, declaredAs(checker, symbol) !== undefined)
  return {annotation: kept ? declared : undefined, declaration: at}
}

/**
 * The annotation that writes a member's type as its property declares it, whatever that type is, which a type that
 * didn't resolve can only be judged by: its own, one mapped types give it (`declared`), or one every property an
 * intersection or union merges into it writes alike (the same name from the same import).
 */
function declaredAs(checker: ts.TypeChecker, symbol: ts.Symbol): ts.TypeNode | undefined {
  const at = symbol.valueDeclaration ?? symbol.declarations?.[0]
  const source = sourceOf(checker, symbol)
  if (source.kind === 'declared') return annotation(at)
  if (source.kind === 'mapped') return undefined
  const [first, ...rest] = mergedFrom(checker, source.symbol).map(part => declaredAs(checker, part))
  if (!first || !rest.every(other => other !== undefined && sameReference(checker, first, other))) return undefined
  return first
}
