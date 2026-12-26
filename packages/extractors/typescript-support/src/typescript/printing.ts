import path from 'node:path'
import ts from 'typescript'
import {memberName} from './symbols.js'
import {printedBindings, printedParameter} from './synthetic.js'
import type {typeParameterScopes} from './type-parameters.js'
import {MAX_SINGLE_UNIT_CODE_POINT} from '../constants.js'

/** Text in code-unit order: the order union constituents and object members are written in. */
export function textOrder(a: string, b: string): number {
  if (a < b) return -1
  return a > b ? 1 : 0
}

/** Nodes in the order of their keys' text; nodes with the same key keep their order. */
const byKey = <T>(nodes: readonly T[], key: (node: T) => string): T[] =>
  nodes
    .map(node => ({node, key: key(node)}))
    .toSorted((a, b) => textOrder(a.key, b.key))
    .map(({node}) => node)

/** A printer as `typeToString` uses one: given no source file, it spells nodes by their own text, never a file's. */
interface TypePrinter {
  // eslint-disable-next-line @typescript-eslint/method-signature-style -- a method's parameters are bivariant, so `ts.Printer` is one
  printNode(hint: ts.EmitHint, node: ts.Node, sourceFile: ts.SourceFile | undefined): string
}
let typePrinter: TypePrinter | undefined
/** A node as the checker's `typeToString` prints one, without a declaration to print it in. */
function printNode(node: ts.Node): string {
  typePrinter ??= ts.createPrinter({removeComments: true})
  return typePrinter.printNode(ts.EmitHint.Unspecified, node, undefined)
}

/**
 * A module an import type names, as the API writes it: a file the checker names by its absolute path (one the
 * importing code can't name otherwise) by its file's name alone, without its extension, so no host path is written; a
 * package's specifier as it is.
 */
export function importedModule(specifier: string): string {
  return path.isAbsolute(specifier) ? path.basename(specifier).replace(/\.[cm]?[jt]sx?$/u, '') : specifier
}

/**
 * An import type naming a file by its absolute path, written with `importedModule` instead and without the attributes
 * the checker adds for the importing file's module format (`{ with: { "resolution-mode": "import" } }`), which say how
 * the host path resolves, not what the type is; any other import type as it is.
 */
function hostFreeImport(node: ts.ImportTypeNode): ts.ImportTypeNode {
  const {argument} = node
  if (!ts.isLiteralTypeNode(argument) || !ts.isStringLiteral(argument.literal)) return node
  const specifier = argument.literal.text
  if (!path.isAbsolute(specifier)) return node
  const module = ts.factory.createLiteralTypeNode(ts.factory.createStringLiteral(importedModule(specifier)))
  return ts.factory.updateImportTypeNode(node, module, undefined, node.qualifier, node.typeArguments, node.isTypeOf)
}

/**
 * An import type in the checker's text: its quoted module, then any attributes the checker adds for the importing
 * file's module format. Its quotes are written `\x22`, since line counters read a quote in a regular expression as
 * opening a string.
 */
const IMPORT_TYPE = /import\(\x22([^\x22]+)\x22(?:, \{ (?:with|assert): \{ \x22resolution-mode\x22: \x22(?:import|require)\x22 \} \})?\)/gu

/** The checker's text for a type it gave no node for, its import types written as `hostFreeImport` writes them. */
function hostFreeText(text: string): string {
  return text.replaceAll(IMPORT_TYPE, (whole, specifier: string) =>
    path.isAbsolute(specifier) ? `import(${JSON.stringify(importedModule(specifier))})` : whole,
  )
}

interface PrintingScope {
  scopes: ReturnType<typeof typeParameterScopes>
  outermost: ts.Node | undefined
}

/**
 * A printed type node with what the checker orders by type ID in text order: a union's constituents, and an object
 * type's properties and methods, which follow its keys' union when the type is a mapped one resolved (`Pick<T, K>`).
 * Type IDs follow the order the checker first meets types in, so unrelated code shifts them. Intersection operands,
 * overloads and call, construct and index signatures keep their order, which overload resolution depends on. An import
 * type naming a host path names its module instead (`hostFreeImport`).
 */
function canonicalNode(node: ts.Node, scope: PrintingScope | undefined): ts.Node {
  const bindings = scope ? printedBindings(node) : []
  const visit = (child: ts.Node): ts.Node => {
    if (!scope || bindings.length === 0) return canonicalNode(child, scope)
    if (ts.isConditionalTypeNode(node) && child !== node.trueType) return canonicalNode(child, scope)
    return scope.scopes.withParameters(bindings, () => canonicalNode(child, scope))
  }
  const visited = ts.visitEachChild(node, visit, undefined)
  if (scope && ts.isTypeReferenceNode(visited) && ts.isIdentifier(visited.typeName)) {
    const symbol = printedParameter(visited.typeName)
    if (symbol) {
      const name = scope.scopes.nameOf(symbol, scope.outermost)
      if (name !== symbol.name) {
        return ts.factory.updateTypeReferenceNode(visited, ts.factory.createIdentifier(name), visited.typeArguments)
      }
    }
  }
  if (ts.isImportTypeNode(visited)) return hostFreeImport(visited)
  if (ts.isUnionTypeNode(visited)) {
    return ts.factory.updateUnionTypeNode(visited, ts.factory.createNodeArray(byKey(visited.types, printNode)))
  }
  if (ts.isTypeLiteralNode(visited)) {
    const signatures = visited.members.filter(member => member.name === undefined)
    const named = visited.members.filter(member => member.name !== undefined)
    const ordered = byKey(named, member => (member.name ? printNode(member.name) : ''))
    return ts.factory.updateTypeLiteralNode(visited, ts.factory.createNodeArray([...signatures, ...ordered]))
  }
  return visited
}

/**
 * A type as the compiler's type printer writes it, with union constituents and object members in text order, so the
 * text is the same however unrelated code shifts the checker's type IDs, and a declaration it names by its file's host
 * path named by its module instead (see `importedModule`).
 */
export function canonicalTypeText(checker: ts.TypeChecker, value: ts.Type, scope?: PrintingScope): {text: string; bare: boolean} {
  const node = checker.typeToTypeNode(
    value,
    undefined,
    ts.NodeBuilderFlags.NoTruncation | ts.NodeBuilderFlags.InTypeAlias | ts.NodeBuilderFlags.IgnoreErrors,
  )
  if (!node) {
    const text = checker.typeToString(value, undefined, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.InTypeAlias)
    return {text: hostFreeText(text), bare: true}
  }
  // A function or conditional type is written in parentheses inside a union or intersection.
  const bare = !(ts.isFunctionTypeNode(node) || ts.isConstructorTypeNode(node) || ts.isConditionalTypeNode(node))
  return {text: printNode(canonicalNode(node, scope)), bare}
}

/**
 * A member's key as code writes it: an identifier or a symbol key as it is, any other name quoted. A method named
 * `new` is quoted too: unquoted, it would read as a construct signature.
 */
export function propertyKey(symbol: ts.Symbol): string {
  const name = memberName(symbol)
  if (String(symbol.escapedName).startsWith('__@')) return name
  const construct = name === 'new' && Boolean(symbol.flags & ts.SymbolFlags.Method)
  return isIdentifier(name) && !construct ? name : JSON.stringify(name)
}

/** Whether a name is an identifier, which a key needn't quote. */
function isIdentifier(name: string): boolean {
  for (let index = 0; index < name.length;) {
    const code = name.codePointAt(index) ?? 0
    const valid = index ? ts.isIdentifierPart(code, ts.ScriptTarget.Latest) : ts.isIdentifierStart(code, ts.ScriptTarget.Latest)
    if (!valid) return false
    index += code > MAX_SINGLE_UNIT_CODE_POINT ? 2 : 1
  }
  return name.length > 0
}

/**
 * An optional member's or parameter's union type without the `undefined` its optionality adds (none left for one
 * declared `never`), or nothing when its
 * annotation writes no type, writes `undefined` itself, or depends on a type parameter, which could be `undefined`. A
 * mapped type's member that it gives a type of its own is annotated by the mapped type's template.
 */
export function withoutOptionality(checker: ts.TypeChecker, value: ts.Type, at: ts.Node | undefined): ts.Type[] | undefined {
  const annotation =
    at && (ts.isPropertySignature(at) || ts.isPropertyDeclaration(at) || ts.isParameter(at) || ts.isMappedTypeNode(at))
      ? at.type
      : undefined
  if (!annotation || value.aliasSymbol) return undefined
  const declared = checker.getTypeFromTypeNode(annotation)
  // `never` with the `undefined` optionality adds is `undefined` alone: without it, nothing is left.
  if (declared.flags & ts.TypeFlags.Never) return value.flags & ts.TypeFlags.Undefined ? [] : undefined
  if (!value.isUnion()) return undefined
  // A union or intersection may hold either in any constituent (`T & U` is generic).
  const undefinedOrGeneric = (item: ts.Type): boolean =>
    Boolean(item.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Instantiable)) ||
    (item.isUnionOrIntersection() && item.types.some(undefinedOrGeneric))
  if (undefinedOrGeneric(declared)) return undefined
  const rest = value.types.filter(item => !(item.flags & ts.TypeFlags.Undefined))
  return rest.length < value.types.length ? rest : undefined
}

/**
 * A parameter's name as a declaration file writes it: an identifier, or a destructuring pattern (`{ id, name }`,
 * `[first, ...rest]`) without its default values, which are its implementation's.
 */
export function parameterName(name: ts.BindingName): string {
  if (ts.isIdentifier(name)) return name.text
  const element = (item: ts.ArrayBindingElement): string => {
    if (ts.isOmittedExpression(item)) return ''
    const property = item.propertyName ? `${printNode(item.propertyName)}: ` : ''
    return `${item.dotDotDotToken ? '...' : ''}${property}${parameterName(item.name)}`
  }
  const elements = name.elements.map(element)
  // A trailing hole needs its comma: `[first, ,]` takes two elements, `[first, ]` one.
  const last = name.elements.at(-1)
  const hole = last !== undefined && ts.isOmittedExpression(last)
  if (ts.isArrayBindingPattern(name)) return `[${elements.join(', ')}${hole ? ',' : ''}]`
  return elements.length ? `{ ${elements.join(', ')} }` : '{}'
}

/** An enum member's own value, as its enum's declaration is written: never spelled by the enum's name. */
export function enumValue(symbol: ts.Symbol, value: ts.Type): string | undefined {
  if (!(symbol.flags & ts.SymbolFlags.EnumMember)) return undefined
  if (value.isStringLiteral()) return JSON.stringify(value.value)
  return value.isNumberLiteral() ? String(value.value) : undefined
}
