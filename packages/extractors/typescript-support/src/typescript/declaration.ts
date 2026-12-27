import ts from 'typescript'
import type {Json} from '../types.js'
import {apiKind, facts, literalValue, type Renderer} from './contracts.js'
import {authoredValueMember, declares, privateMember} from './symbols.js'
import {enumDeclaration} from './enums.js'
import {privateNames, textOrder} from './printing.js'
import {native} from './model.js'
import {unresolvedType} from './errors.js'
import {signatureDeclaration} from './text.js'

type GenericDeclaration = ts.ClassDeclaration | ts.InterfaceDeclaration | ts.TypeAliasDeclaration

/** What an exported symbol declares: its text, contract facts and the surface conflicting exports compare. */
export interface ExportDescription {
  isType: boolean
  structured: boolean
  declared: ts.Type
  signature: string
  contract: Json
  surface: string
}

/** `extends`/`implements` clauses as text, each clause's types sorted. */
function heritageText(checker: ts.TypeChecker, render: Renderer, declaration: GenericDeclaration | undefined): string {
  return declaration && !ts.isTypeAliasDeclaration(declaration)
    ? (declaration.heritageClauses ?? [])
        .map(
          clause =>
            `${clause.token === ts.SyntaxKind.ExtendsKeyword ? 'extends' : 'implements'} ${clause.types
              .map(type => render.type(checker.getTypeAtLocation(type)))
              .toSorted()
              .join(', ')}`,
        )
        .toSorted()
        .join(' ')
    : ''
}

/** The supertypes a class or interface names, as contract facts. */
function supertypes(checker: ts.TypeChecker, render: Renderer, declaration: GenericDeclaration | undefined) {
  return declaration && !ts.isTypeAliasDeclaration(declaration)
    ? (declaration.heritageClauses ?? [])
        .flatMap(clause =>
          clause.types.map(type => ({
            relation: clause.token === ts.SyntaxKind.ExtendsKeyword ? 'extends' : 'implements',
            type: render.type(checker.getTypeAtLocation(type)),
          })),
        )
        .toSorted((a, b) => {
          const [left, right] = [`${a.relation} ${a.type}`, `${b.relation} ${b.type}`]
          return textOrder(left, right)
        })
    : []
}

/**
 * A namespace that declares types alone (`export namespace JSX { export interface IntrinsicElements {} }`) has no value,
 * so it is its exports: each described as an export of its own is, in name order, a class's or an interface's with its
 * shape. Unexported members are expanded where an exported one uses them. Every file declaring it or its members (an
 * augmentation elsewhere too) is the API's own, and its members' text is a contract fact, so changing one is a contract
 * change. `keep` says which of its exports, resolved, are its API: all of them unless given.
 */
export function describeNamespace(
  checker: ts.TypeChecker,
  render: Renderer,
  symbol: ts.Symbol,
  name: string,
  sources: ReadonlySet<string>,
  keep: (member: ts.Symbol) => boolean = () => true,
): ExportDescription {
  for (const declaration of symbol.declarations ?? []) render.named().add(declaration.getSourceFile().fileName)
  const members = checker
    .getExportsOfModule(symbol)
    .map(member => ({member, resolved: member.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(member) : member}))
    .filter(({resolved}) => keep(resolved))
    .toSorted((a, b) => textOrder(a.member.name, b.member.name))
    .map(({member, resolved}) => {
      for (const item of resolved.declarations ?? []) render.named().add(item.getSourceFile().fileName)
      const declaration = resolved.valueDeclaration ?? resolved.declarations?.[0]
      if (!declaration) return member.name
      const described = render.within(declaration, () =>
        describeExport(checker, render, resolved, member.name, declaration, false, sources),
      )
      return described.structured
        ? `${described.signature} ${render.within(declaration, () => render.type(described.declared, new Set(), resolved))}`
        : described.signature
    })
  const signature = `namespace ${name} { ${members.join('; ')} }`
  return {
    isType: true,
    structured: false,
    declared: checker.getDeclaredTypeOfSymbol(symbol),
    signature,
    contract: {...apiKind('namespace'), native: {members: members.join('; ')}},
    surface: signature,
  }
}

/**
 * Whether a symbol is an enum alone, which is written as it is declared (see `enumDeclaration`). One merged with a
 * namespace is written as its value's type, which holds the namespace's members too.
 */
function enumOnly(symbol: ts.Symbol): boolean {
  return Boolean(symbol.flags & ts.SymbolFlags.Enum) && (symbol.declarations ?? []).every(ts.isEnumDeclaration)
}

/** Whether a symbol is a namespace of types alone: not merged with a value, an interface, class or type alias. */
export function typesOnlyNamespace(symbol: ts.Symbol): boolean {
  return Boolean(symbol.flags & ts.SymbolFlags.NamespaceModule) && !(symbol.flags & (ts.SymbolFlags.Value | ts.SymbolFlags.Type))
}

/** What a value export is: an enum, a namespace, or else a variable. */
function valueKindOf(symbol: ts.Symbol): 'enum' | 'namespace' | 'variable' {
  if (symbol.flags & ts.SymbolFlags.Enum) return 'enum'
  return symbol.flags & ts.SymbolFlags.Module ? 'namespace' : 'variable'
}

/** What an export is, as its signature and contract describe it: a class or an interface, a type alias, a function, or else a value. */
type ExportForm = 'class' | 'interface' | 'alias' | 'function' | 'value'

/** An export's form: structured (a class's or an interface's), a type alias, callable, or else a value. */
function exportForm(structured: boolean, isClass: boolean, isType: boolean, calls: number): ExportForm {
  if (structured) return isClass ? 'class' : 'interface'
  if (isType) return 'alias'
  return calls > 0 ? 'function' : 'value'
}

/**
 * The type an alias or variable export writes, when the checker's type for it is its error type: an alias's right-hand
 * side or a variable's annotation, which a reference the compiler accepts unresolved is written by (`accepted` in
 * `typeText`); nothing otherwise, so every other export is written from its type as before.
 */
function unresolvedWritten(symbol: ts.Symbol, declaration: ts.Declaration, declared: ts.Type): ts.TypeNode | undefined {
  const alias = symbol.declarations?.find(ts.isTypeAliasDeclaration)
  if (!unresolvedType(declared)) return undefined
  else if (alias) return alias.type
  else if (ts.isVariableDeclaration(declaration)) return declaration.type
  else return undefined
}

/**
 * What an exported symbol declares, as `name`: its signature, contract facts and the surface conflicting exports compare.
 * `sources` holds normalized filenames of the project's own sources, or just this declaration's file for standalone use.
 */
export function describeExport(
  checker: ts.TypeChecker,
  render: Renderer,
  symbol: ts.Symbol,
  name: string,
  declaration: ts.Declaration,
  typeOnly = false,
  sources: ReadonlySet<string> = new Set([native(declaration.getSourceFile().fileName)]),
): ExportDescription {
  // A namespace merged with an interface, class or type alias is described by that declaration, as before.
  if (typesOnlyNamespace(symbol)) {
    return describeNamespace(checker, render, symbol, name, sources)
  }
  const isClass = Boolean(symbol.flags & ts.SymbolFlags.Class)
  const isInterface = Boolean(symbol.flags & ts.SymbolFlags.Interface)
  const isAlias = Boolean(symbol.flags & ts.SymbolFlags.TypeAlias)
  const rawHasValue = Boolean(symbol.flags & ts.SymbolFlags.Value)
  const hasValue = rawHasValue && !typeOnly
  const typeOnlyValue = typeOnly && rawHasValue
  const isType = typeOnlyValue || (!hasValue && (isInterface || isAlias))
  const declared =
    isInterface || isAlias || isClass ? checker.getDeclaredTypeOfSymbol(symbol) : checker.getTypeOfSymbolAtLocation(symbol, declaration)
  const genericDeclaration = symbol.declarations!.find(
    (item): item is GenericDeclaration => ts.isClassDeclaration(item) || ts.isInterfaceDeclaration(item) || ts.isTypeAliasDeclaration(item),
  )
  const generics = render.typeParameters(genericDeclaration?.typeParameters, new Set())
  const writes = unresolvedWritten(symbol, declaration, declared)
  const typeText = (): string => render.written(writes, new Set()) ?? render.type(declared, new Set(), symbol)
  const structuredType = isClass || isInterface
  const heritage = heritageText(checker, render, genericDeclaration)
  const calls = declared.getCallSignatures()
  const properties = declared.getProperties()
  const mergedFunctionNamespace =
    Boolean(symbol.flags & ts.SymbolFlags.Function) && Boolean(symbol.flags & ts.SymbolFlags.ValueModule) && properties.length > 0
  const writtenProperties = properties.some(member => member.declarations?.some(at => authoredValueMember(at, sources)))
  const writtenConstructors = declared.getConstructSignatures().some(call => authoredValueMember(signatureDeclaration(call), sources))
  const writtenIndexes = checker.getIndexInfosOfType(declared).some(index => authoredValueMember(index.declaration, sources))
  const callableValue =
    !typeOnly &&
    !structuredType &&
    !isAlias &&
    calls.length > 0 &&
    (mergedFunctionNamespace || writtenProperties || writtenConstructors || writtenIndexes)
  const mergedAliasValue = isAlias && hasValue
  const structured = structuredType || callableValue || mergedAliasValue
  const abstract = genericDeclaration && declares(genericDeclaration, ts.SyntaxKind.AbstractKeyword)
  const form = exportForm(structuredType, isClass, isInterface || isAlias, calls.length)
  const structuredSignature = () => {
    const kindWord = isClass ? 'class' : 'interface'
    const prefix = typeOnlyValue && isClass ? 'type ' : ''
    const abstractWord = abstract ? 'abstract ' : ''
    return `${prefix}${abstractWord}${kindWord} ${name}${generics}${heritage ? ` ${heritage}` : ''}`
  }
  const valuePrefix = typeOnlyValue ? 'type ' : ''
  const signatures: Record<ExportForm, () => string> = {
    class: structuredSignature,
    interface: structuredSignature,
    alias: () => `type ${name}${generics} = ${typeText()}`,
    function: () => `${valuePrefix}${calls.map(call => `${name}${render.signature(call)}`).join('; ')}`,
    value: () => `${valuePrefix}${enumOnly(symbol) ? enumDeclaration(checker, symbol, name) : `${name}: ${typeText()}`}`,
  }
  const signature = signatures[form]()
  // Private members make a class nominal: only its instances are assignable to it, and a subclass can't declare a member
  // with one's name, so their names are listed as its declaration file lists them (never their types or values),
  // whenever it is nominal, even when that is only by inherited `#private` members.
  const instanceMembers = isClass ? declared.getProperties() : []
  const staticMembers = isClass && !typeOnlyValue ? checker.getTypeOfSymbolAtLocation(symbol, declaration).getProperties() : []
  const owners = symbol.declarations ?? []
  const nominal = instanceMembers.some(privateMember)
  const staticNominal = staticMembers.some(privateMember)
  const branding: Record<string, Json> = isClass
    ? {
        ...(nominal ? {nominalBrand: true, privateMembers: privateNames(instanceMembers, owners)} : {}),
        ...(staticNominal ? {staticNominalBrand: true, staticPrivateMembers: privateNames(staticMembers, owners)} : {}),
      }
    : {}
  const supers = supertypes(checker, render, genericDeclaration)
  // A class's, interface's or alias's own generic parameters, with the defaults code that leaves one out gets.
  const typeParameters = render.typeParameterFacts(genericDeclaration?.typeParameters)
  // A variable whose type is a literal is a constant with that value.
  const value = symbol.flags & ts.SymbolFlags.Variable ? literalValue(declared) : undefined
  const constantValue: {value?: string} = value === undefined ? {} : {value}
  const termFor = (base: string): string => (typeOnlyValue ? `type-only ${base}` : base)
  // What compatibility compares, by what the export is: a class's or interface's shape, an alias's type, a function's
  // signatures, or else a value's (an enum's, a namespace's or a variable's) type and constant value.
  const contracts: Record<ExportForm, () => Json> = {
    class: () =>
      facts({
        ...apiKind('class'),
        term: termFor('class'),
        abstract: Boolean(abstract),
        supertypes: supers,
        typeParameters,
        native: Object.keys(branding).length ? branding : undefined,
      }),
    interface: () => facts({...apiKind('interface'), supertypes: supers, typeParameters}),
    alias: () => facts({...apiKind('alias'), type: render.fact(declared, symbol, writes), typeParameters}),
    function: () => ({
      ...apiKind('function'),
      term: termFor('function'),
      signatures: calls.map(call => render.signatureFact(call)),
    }),
    value: () => {
      const kind = valueKindOf(symbol)
      return {...apiKind(kind), term: termFor(kind), type: render.fact(declared, symbol, writes), ...constantValue}
    },
  }
  const contract = contracts[form]()
  const valueSide = !typeOnly && (isClass || ((isInterface || isAlias) && hasValue))
  const staticSurface = valueSide ? render.type(checker.getTypeOfSymbolAtLocation(symbol, declaration), new Set(), symbol) : ''
  const surface = structured
    ? `${signature}\n${JSON.stringify(branding)}\n${render.type(declared, new Set(), symbol)}\n${staticSurface}`
    : signature
  return {isType, structured, declared, signature, contract, surface}
}
