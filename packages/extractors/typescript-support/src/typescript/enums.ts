// Enums as code writes them: the checker spreads an enum into its members' literal types inside a union
// (`order?: AssetOrder` is `AssetOrder.Asc | AssetOrder.Desc | undefined`), and writes a member by its value.
import ts from 'typescript'
import {propertyKey} from './printing.js'
import {declares} from './symbols.js'

/** An enum: its type, which is its one member's literal type when it has one, its members' types, and its symbol. */
export interface Enum {
  owner: ts.Type
  members: readonly ts.Type[]
  symbol: ts.Symbol
}

/** The enum an enum member's literal type belongs to. */
export function enumOf(checker: ts.TypeChecker, value: ts.Type): Enum | undefined {
  if (!(value.flags & ts.TypeFlags.EnumLiteral) || value.isUnion()) return undefined
  const base = checker.getBaseTypeOfLiteralType(value)
  if (base !== value && base.isUnion()) {
    const symbol = base.symbol as ts.Symbol | undefined
    return symbol && {owner: base, members: base.types, symbol}
  }
  // An enum of one member is that member's type: the checker reduces a union of one.
  const declaration: ts.Node | undefined = (value.symbol as ts.Symbol | undefined)?.valueDeclaration
  const enumeration = declaration && ts.isEnumMember(declaration) ? declaration.parent : undefined
  const symbol = enumeration && checker.getSymbolAtLocation(enumeration.name)
  return symbol && checker.getDeclaredTypeOfSymbol(symbol) === value ? {owner: value, members: [value], symbol} : undefined
}

/**
 * The enums among types, for an enum spelled by name (`spelled`: exported, say). An unexported enum's members keep
 * their values, which are its only record in the API.
 */
export function enumsOf(checker: ts.TypeChecker, spelled: (symbol: ts.Symbol) => boolean) {
  /** The enum a member's type belongs to, when it is spelled by name. */
  const named = (value: ts.Type): Enum | undefined => {
    const found = enumOf(checker, value)
    return found && spelled(found.symbol) ? found : undefined
  }
  return {
    /** A union's constituents with all the members of an enum spelled by name written as that enum. */
    constituents(types: readonly ts.Type[]): ts.Type[] {
      const owners = new Map<ts.Type, Enum>()
      for (const item of types) {
        const found = named(item)
        if (found) owners.set(item, found)
      }
      const complete = new Set<ts.Type>(
        [...owners.values()].filter(found => found.members.every(item => owners.has(item))).map(found => found.owner),
      )
      return [
        ...complete,
        ...types.filter(item => {
          const owner = owners.get(item)?.owner
          return !owner || !complete.has(owner)
        }),
      ]
    },
    /**
     * A member of an enum spelled by name: the enum, its symbol, and the member's key as code writes it, which is
     * `indexed` (`(typeof E)["a-b"]`) when it isn't an identifier. The one member of an enum of one is the enum
     * itself (`whole`), which its type can't tell apart.
     */
    member(value: ts.Type): (Enum & {key: string; indexed: boolean; whole: boolean}) | undefined {
      const found = named(value)
      const own = found && (value.symbol as ts.Symbol | undefined)
      if (!found || !own) return undefined
      const key = propertyKey(own)
      return {...found, key, indexed: key !== own.name, whole: found.owner === value}
    },
  }
}

/**
 * An enum's signature as its declaration writes it: `enum Level { Low = 0, High = 1 }`, with `const` and `declare` when
 * the source has them, and its members in source order (across merged declarations) with their values as the compiler
 * evaluates them, as a declaration file writes them. A member whose value isn't constant has none, as in a declaration
 * file. That numeric members map back to their names is what `enum` says, so no index signature is written for it.
 * `keep` says which members are its API: all of them unless given.
 */
export function enumDeclaration(
  checker: ts.TypeChecker,
  symbol: ts.Symbol,
  name: string,
  keep: (member: ts.EnumMember) => boolean = () => true,
): string {
  const declarations = (symbol.declarations ?? []).filter(ts.isEnumDeclaration)
  const [first] = declarations
  const keywords = [
    ...(first && declares(first, ts.SyntaxKind.DeclareKeyword) ? ['declare'] : []),
    ...(first && declares(first, ts.SyntaxKind.ConstKeyword) ? ['const'] : []),
  ]
  const members = declarations.flatMap(declaration => declaration.members.filter(keep).map(member => enumMemberText(checker, member)))
  const body = members.length ? ` { ${members.join(', ')} }` : ' {}'
  return `${[...keywords, 'enum', name].join(' ')}${body}`
}

/** An enum member as a declaration file writes it: its key, and its constant value when it has one. */
function enumMemberText(checker: ts.TypeChecker, member: ts.EnumMember): string {
  const symbol = checker.getSymbolAtLocation(member.name)
  const key = symbol ? propertyKey(symbol) : member.name.getText()
  const value = checker.getConstantValue(member)
  if (typeof value === 'string') return `${key} = ${JSON.stringify(value)}`
  return value === undefined ? key : `${key} = ${String(value)}`
}
