import ts from 'typescript'
import {native} from './model.js'

/** What `symbol` is, through re-exports and import aliases. */
export function resolve(checker: ts.TypeChecker, symbol: ts.Symbol | undefined): ts.Symbol | undefined {
  const visited = new Set<ts.Symbol>()
  let target = symbol
  while (target && target.flags & ts.SymbolFlags.Alias && !visited.has(target)) {
    visited.add(target)
    target = checker.getAliasedSymbol(target)
  }
  return target
}

/** Whether a declaration (or modifier-bearing node) carries a modifier of `kind`. */
export function declares(declaration: ts.Node, kind: ts.SyntaxKind): boolean {
  return Boolean(ts.canHaveModifiers(declaration) && ts.getModifiers(declaration)?.some(modifier => modifier.kind === kind))
}

export function privateMember(symbol: ts.Symbol): boolean {
  return (symbol.declarations ?? []).some(declaration => {
    const name = (declaration as ts.NamedDeclaration).name
    return (name !== undefined && ts.isPrivateIdentifier(name)) || declares(declaration, ts.SyntaxKind.PrivateKeyword)
  })
}

/** Whether a member is named by a `#private` identifier. */
export function hashPrivate(symbol: ts.Symbol): boolean {
  return (symbol.declarations ?? []).some(declaration => {
    const name = (declaration as ts.NamedDeclaration).name
    return name !== undefined && ts.isPrivateIdentifier(name)
  })
}

export function hasModifier(symbol: ts.Symbol, kind: ts.SyntaxKind): boolean {
  return (symbol.declarations ?? []).some(declaration => declares(declaration, kind))
}

/** A member written on a value or its literal type, not inherited from a callable interface. */
export function writtenValueMember(declaration: ts.Declaration): boolean {
  return (
    ts.isTypeLiteralNode(declaration.parent) ||
    ts.isObjectLiteralExpression(declaration.parent) ||
    ts.isPropertyAccessExpression(declaration) ||
    ts.isElementAccessExpression(declaration)
  )
}

/** A written value member belongs to the project's sources rather than an installed library. */
export function authoredValueMember(declaration: ts.Declaration | undefined, sources: ReadonlySet<string>): boolean {
  return declaration !== undefined && writtenValueMember(declaration) && sources.has(native(declaration.getSourceFile().fileName))
}

/** A member with a getter and no setter is read-only. */
export function getterOnly(symbol: ts.Symbol): boolean | undefined {
  return symbol.declarations?.some(ts.isGetAccessorDeclaration) && !symbol.declarations.some(ts.isSetAccessorDeclaration)
}

/** A `const` variable declaration (such as a namespace's `export const`) is read-only. */
export function constVariable(symbol: ts.Symbol): boolean {
  return (symbol.declarations ?? []).some(
    declaration =>
      ts.isVariableDeclaration(declaration) &&
      ts.isVariableDeclarationList(declaration.parent) &&
      Boolean(declaration.parent.flags & ts.NodeFlags.Const),
  )
}

export function modifiers(symbol: ts.Symbol): string {
  const kinds = new Set(
    (symbol.declarations ?? []).flatMap(declaration =>
      ts.canHaveModifiers(declaration) ? (ts.getModifiers(declaration) ?? []).map(modifier => modifier.kind) : [],
    ),
  )
  return [
    kinds.has(ts.SyntaxKind.ProtectedKeyword) ? 'protected' : '',
    kinds.has(ts.SyntaxKind.AbstractKeyword) ? 'abstract' : '',
    kinds.has(ts.SyntaxKind.ReadonlyKeyword) || getterOnly(symbol) ? 'readonly' : '',
  ]
    .filter(Boolean)
    .join(' ')
}

/**
 * How code names the unique symbol `symbol` (a `unique symbol` variable or property): `Symbol.iterator` for a
 * well-known symbol, `Emitter.captureRejection` for a class or interface property, else its own name. Never the
 * compiler's internal symbol id, which shifts whenever anything else in the program changes.
 */
export function uniqueSymbolName(symbol: ts.Symbol): string {
  const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0]
  const owner = declaration?.parent
  if (owner && (ts.isInterfaceDeclaration(owner) || ts.isClassDeclaration(owner)) && owner.name) {
    return `${owner.name.text === 'SymbolConstructor' ? 'Symbol' : owner.name.text}.${symbol.name}`
  }
  return symbol.name
}

/** Symbols the language defines (`Symbol.iterator`), which a key's text alone may name when nothing else does. */
const WELL_KNOWN = new Set([
  'asyncDispose',
  'asyncIterator',
  'dispose',
  'hasInstance',
  'isConcatSpreadable',
  'iterator',
  'match',
  'matchAll',
  'metadata',
  'replace',
  'search',
  'species',
  'split',
  'toPrimitive',
  'toStringTag',
  'unscopables',
])

const isType = (value: unknown): value is ts.Type =>
  typeof value === 'object' && value !== null && typeof Reflect.get(value, 'flags') === 'number'

/** The key type the compiler keeps for a synthesized member (a mapped type's), outside its public API. */
function keyType(symbol: ts.Symbol): ts.Type | undefined {
  const links: unknown = Reflect.get(symbol, 'links')
  const key: unknown = typeof links === 'object' && links !== null ? Reflect.get(links, 'nameType') : undefined
  return isType(key) ? key : undefined
}

/** A computed key's tokens, spaced the same however the source spaces them. */
function spaced(text: string): string {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, text)
  const tokens: string[] = []
  while (scanner.scan() !== ts.SyntaxKind.EndOfFileToken) tokens.push(scanner.getTokenText())
  return tokens.join(' ')
}

/**
 * A member's name. A member keyed by a unique symbol is named by its key as written (`[ Symbol . iterator ]`), or, when
 * no declaration writes it (a mapped type's member), by the symbol the key is; the compiler's own name for it
 * (`__@iterator@123`) holds an id that changes with unrelated edits.
 */
export function memberName(symbol: ts.Symbol): string {
  // The compiler escapes a written key that starts `__` (`"__@foo@1"` is `___@foo@1`), so only a symbol key starts `__@`.
  const escaped = String(symbol.escapedName)
  if (!escaped.startsWith('__@')) return symbol.name
  const name = ts.getNameOfDeclaration(symbol.declarations?.[0])
  if (name && ts.isComputedPropertyName(name)) {
    return spaced(ts.createPrinter({removeComments: true}).printNode(ts.EmitHint.Unspecified, name, name.getSourceFile()))
  }
  const key = keyType(symbol)
  const unique: ts.Symbol | undefined = key && key.flags & ts.TypeFlags.UniqueESSymbol ? key.symbol : undefined
  if (unique) return spaced(`[${uniqueSymbolName(unique)}]`)
  const written = /^__@(.+)@\d+$/u.exec(symbol.name)?.[1] ?? symbol.name
  return spaced(`[${WELL_KNOWN.has(written) ? `Symbol.${written}` : written}]`)
}
