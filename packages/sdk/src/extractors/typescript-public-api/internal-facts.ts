// A kept export's facts as a program with `stripInternal` emits it: what its declaration file leaves out of a class or
// a namespace of types doesn't describe it either (see `internal.ts`).
import type * as TypeScript from 'typescript'
import {
  describeNamespace,
  native as nativeName,
  privateNames,
  typesOnlyNamespace,
  type Json,
} from '@githubnext/projections-typescript-support/api'
import type {Api, Declaration} from './api.ts'
import {allInternal, strippedInternal, stripsInternal} from './internal.ts'

/**
 * A drawn export's facts as a program with `stripInternal` emits it: a class is nominal (`native.nominalBrand`,
 * `native.staticNominalBrand`) only by the private members its declaration file keeps, which are the ones it lists
 * (`native.privateMembers`, `native.staticPrivateMembers`), and a namespace of types is the
 * exports it keeps. A program without the option leaves it as it is.
 */
export function withoutInternal(api: Api, declaration: Declaration): void {
  const {checker, symbol, declaration: node} = declaration.exported
  if (!stripsInternal(api, checker)) return
  const ts = api.analysis.compiler
  const {entity} = declaration
  const contract = objectOf(entity.data?.contract)
  const native = objectOf(contract.native)
  const kept = (property: TypeScript.Symbol) => keptPrivate(api, checker, property)
  // The private members its declaration file keeps; a brand and its list are left out when none are, as the extractor
  // leaves out a brand that doesn't hold.
  const privates: Record<string, Json> = {}
  const lost = new Set<string>()
  const sides = [
    {brand: 'nominalBrand', list: 'privateMembers', properties: () => declaration.description.declared.getProperties()},
    {
      brand: 'staticNominalBrand',
      list: 'staticPrivateMembers',
      properties: () => checker.getTypeOfSymbolAtLocation(symbol, node).getProperties(),
    },
  ]
  const owners = symbol.declarations ?? []
  for (const {brand, list, properties} of sides) {
    if (native[brand] !== true) continue
    const members = properties()
    if (members.some(kept)) privates[list] = privateNames(members, owners, kept)
    else {
      lost.add(brand)
      lost.add(list)
    }
  }
  if (lost.size || Object.keys(privates).length) {
    const {native: _, ...rest} = contract
    const left = Object.fromEntries(Object.entries({...native, ...privates}).filter(([name]) => !lost.has(name)))
    entity.data = {...entity.data, contract: Object.keys(left).length ? {...rest, native: left} : rest}
  }
  if (!typesOnlyNamespace(symbol)) return
  const internal = (member: TypeScript.Symbol) => allInternal(api, checker, member.declarations ?? [])
  const members = checker
    .getExportsOfModule(symbol)
    .map(member => (member.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(member) : member))
  if (!members.some(internal)) return
  const render = api.renderer(declaration.exported.entry)
  const described = render.within(node, () =>
    describeNamespace(checker, render, symbol, declaration.exported.name, ownSources(api), member => !internal(member)),
  )
  entity.data = {...entity.data, signature: described.signature, contract: described.contract}
}

/** Whether a class's property makes it nominal in its declaration file: private, and kept there (`#private` always is). */
function keptPrivate(api: Api, checker: TypeScript.TypeChecker, property: TypeScript.Symbol): boolean {
  const ts = api.analysis.compiler
  const declarations = property.declarations ?? []
  if (declarations.some(declaration => ts.isPrivateIdentifier(ts.getNameOfDeclaration(declaration) ?? declaration))) return true
  const isPrivate = declarations.some(declaration => (ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Private) !== 0)
  return isPrivate && !strippedInternal(api, checker, property)
}

/** `value` as an object of facts, or an empty one. */
function objectOf(value: Json | undefined): Record<string, Json> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {}
}

/** The project's own sources, by normalized filename, as the declarations stage describes exports with them. */
function ownSources(api: Api): ReadonlySet<string> {
  return new Set(api.analysis.project.sources.map(({source}) => nativeName(source.fileName)))
}
