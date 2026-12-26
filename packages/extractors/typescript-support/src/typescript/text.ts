import ts from 'typescript'
import {memberName, modifiers, privateMember, uniqueSymbolName} from './symbols.js'
import {
  acceptedReference,
  declarationName,
  implicitInference,
  judgedNames,
  recordUnresolved,
  unresolvedIn,
  unresolvedType,
  type Unresolved,
} from './unresolved.js'
import {implicitDeclaration} from './implicit.js'
import {annotation, writtenOf} from './written.js'
import {memberWriting} from './mapped.js'
import {canonicalTypeText, enumValue, parameterName, propertyKey, textOrder, withoutOptionality} from './printing.js'
import {enumsOf} from './enums.js'
import {namedConstituents, parametersOf, withoutDefaults} from './aliases.js'
import {ARRAY_NAMES, arrayKind} from './arrays.js'
import {typeParameterScopes} from './type-parameters.js'
import type {UntypedModule} from './untyped.js'
import {MAX_TYPE_DEPTH} from '../constants.js'
import {Budgets} from './budgets.js'

/** What a type's text is being rendered inside: the types and the declared symbols around it, outermost first. */
export type Trail = ReadonlySet<ts.Type | ts.Symbol>

/**
 * The type arguments a type spelled by `named` gives: an alias's own (never those of the type it stands for, `type
 * Names = Array<string>`), else a generic reference's, else none.
 */
function givenArguments(checker: ts.TypeChecker, value: ts.Type, named: ts.Symbol): readonly ts.Type[] {
  if (named === value.aliasSymbol) return value.aliasTypeArguments ?? []
  return value.flags & ts.TypeFlags.Object && (value as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference
    ? checker.getTypeArguments(value as ts.TypeReference)
    : []
}

/**
 * Renders types, signatures and members as stable declaration text. A type is spelled by name when it is exported,
 * comes from a declaration file, or is a type alias, interface, class or enum another package declares. One its own
 * package declares without exporting has no public name, so it is expanded, unless that would take more than
 * `EXPANSION_BUDGET` characters or it recurs inside its own expansion. Anonymous object types are expanded.
 * `local` says whether a source file belongs to the package whose API this is, `qualified` names the exported
 * members of namespaces by their namespace (`API.Left`), and `untyped` says whether a module specifier resolved to
 * JavaScript the compiler types as an implicit `any`.
 */
export function typeText(
  checker: ts.TypeChecker,
  exported: Set<ts.Symbol>,
  local: (file: string) => boolean = () => true,
  qualified: ReadonlyMap<ts.Symbol, string> = new Map(),
  untyped?: UntypedModule,
) {
  /** Unresolved types met, by name and place. */
  const unresolved = new Map<string, Unresolved>()
  /** Unresolved types met whose errors the compiler is told to ignore (`Unresolved.ignored`), by name and place. */
  const ignored = new Map<string, Unresolved>()
  /** The declarations being rendered, outermost first: where an unresolved type met while rendering them is written. */
  const frames: ts.Node[] = []
  /** Expansions known to run past the budget, so they're written by name without expanding again (see `Budgets`). */
  const budgets = new Budgets()
  const scopes = typeParameterScopes(checker)
  const scanned = new Map<ts.Node, Unresolved[]>()
  const within = <T>(node: ts.Node | undefined, render: () => T): T => {
    if (!node) return render()
    frames.push(node)
    try {
      return render()
    } finally {
      frames.pop()
    }
  }
  /** An unresolved type no name explains, by the declaration whose type it is. */
  const whole = (node: ts.Node | undefined): Unresolved => {
    const source = node?.getSourceFile()
    return {
      name: node ? `the type of ${declarationName(node)}` : 'a type',
      file: source?.fileName ?? '',
      line: node && source ? source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 : 0,
    }
  }
  /** The names `frame` writes that didn't resolve, read once. */
  const namesIn = (frame: ts.Node): Unresolved[] => {
    const names = scanned.get(frame) ?? unresolvedIn(checker, frame, untyped)
    scanned.set(frame, names)
    return names
  }
  /**
   * Records an unresolved type by what the innermost declaration around it that names one writes, else by that
   * declaration. One whose names all come from untyped modules is an implicit `any`, as the compiler types it, where
   * nothing else can give its type (`implicitDeclaration`); otherwise it is recorded by the declaration. Names whose
   * errors the compiler is told to ignore are recorded apart, as accepted, when they are all the declaration names.
   */
  const unresolvedHere = (): void => {
    const index = frames.findLastIndex(frame => namesIn(frame).length > 0)
    // The expansions under way depend on every declaration read, the outermost too (see `Budgets.reached`).
    budgets.reached(Math.max(index, 0))
    const frame = frames[index]
    if (frame) {
      const genuine = namesIn(frame).filter(item => !item.implicit)
      // Only the innermost declaration's own names explain it: one around a declaration that names nothing doesn't.
      const innermost = frames.at(-1)
      if (!genuine.length && frame === innermost && untyped && implicitDeclaration(checker, frame, untyped)) return
      const {failing, accepted: allowed} = judgedNames(genuine, () => whole(innermost))
      recordUnresolved(unresolved, failing)
      recordUnresolved(ignored, allowed)
      return
    }
    // A type inferred from a value that writes no unresolved name may be an implicit `any` (an index the type lacks).
    const innermost = frames.at(-1)
    if (untyped && innermost && implicitInference(checker, innermost, untyped)) return
    const item = whole(innermost)
    unresolved.set(`${item.file}:${item.line}:${item.name}`, item)
  }
  const namedFiles = new Set<string>()
  const DECLARED = ts.SymbolFlags.Interface | ts.SymbolFlags.Class | ts.SymbolFlags.TypeAlias | ts.SymbolFlags.Enum
  /** A type a declaration writes (`node`), by reference where the checker would resolve it away, else as `value` is. */
  const asNamed = (node: ts.TypeNode | undefined, value: () => ts.Type, seen: Trail): string => written(node, seen) ?? type(value(), seen)
  const typeParameters = (parameters: readonly ts.TypeParameterDeclaration[] | undefined, seen: Trail): string =>
    parameters?.length !== undefined && parameters.length > 0
      ? `<${parameters
          .map(parameter => {
            const {constraint, default: fallback} = parameter
            const bound = constraint ? ` extends ${asNamed(constraint, () => checker.getTypeFromTypeNode(constraint), seen)}` : ''
            const initial = fallback ? ` = ${asNamed(fallback, () => checker.getTypeFromTypeNode(fallback), seen)}` : ''
            return `${parameter.name.text}${bound}${initial}`
          })
          .join(', ')}>`
      : ''
  const returns = (value: ts.Signature, seen: Trail = new Set()): string => {
    const predicate = checker.getTypePredicateOfSignature(value)
    return predicate
      ? `${predicate.kind === ts.TypePredicateKind.AssertsIdentifier || predicate.kind === ts.TypePredicateKind.AssertsThis ? 'asserts ' : ''}${predicate.kind === ts.TypePredicateKind.This || predicate.kind === ts.TypePredicateKind.AssertsThis ? 'this' : predicate.parameterName}${predicate.type ? ` is ${type(predicate.type, seen)}` : ''}`
      : asNamed(annotation(signatureDeclaration(value)), () => checker.getReturnTypeOfSignature(value), seen)
  }
  /** Texts of function and conditional types, which a union or intersection writes in parentheses. */
  const ungrouped = new Set<string>()
  const grouped = (text: string): string => {
    ungrouped.add(text)
    return text
  }
  const operand = (text: string): string => (ungrouped.has(text) ? `(${text})` : text)
  /**
   * A union's text. The checker orders its constituents by type IDs, which unrelated code shifts, so they are written
   * in text order; `true` and `false` together are `boolean`, as code writes it.
   */
  const union = (types: readonly ts.Type[], next: Trail): string => {
    const booleans = types.filter(item => item.flags & ts.TypeFlags.BooleanLiteral).length === 2
    return [
      ...(booleans ? ['boolean'] : []),
      ...constituents(types)
        .filter(item => !booleans || !(item.flags & ts.TypeFlags.BooleanLiteral))
        .map(item => operand(type(item, next))),
    ]
      .toSorted(textOrder)
      .join(' | ')
  }
  /**
   * An optional member's or parameter's type as its annotation writes it: without the `undefined` its optionality
   * adds, unless the annotation writes one, or its type depends on a type parameter, which could be `undefined`.
   */
  const asWritten = (value: ts.Type, at: ts.Node | undefined, seen: Trail): string => {
    const flat = budgets.has(seen, value) || seen.size > MAX_TYPE_DEPTH ? undefined : withoutOptionality(checker, value, at)
    if (!flat) return type(value, seen)
    // The constituents as written, named unions whole (see `namedConstituents`).
    const rest = value.isUnion() && flat.length ? writtenConstituents(value).filter(item => !(item.flags & ts.TypeFlags.Undefined)) : flat
    const [only] = rest
    if (!only) return 'never'
    return rest.length === 1 ? type(only, seen) : union(rest, new Set(seen).add(value))
  }
  /** A signature's text, its return type after `separator`: `: ` as a member writes it, ` => ` as a function type does. */
  const signature = (value: ts.Signature, seen: Trail = new Set(), separator = ': '): string => {
    const declaration = signatureDeclaration(value)
    return within(declaration, () =>
      scopes.withScope(declaration, () => {
        const parameters = [...(value.thisParameter ? [value.thisParameter] : []), ...value.getParameters()]
        const returnType = returns(value, seen)
        return `${typeParameters(declaration?.typeParameters, seen)}(${parameters
          .map(parameter => {
            const at = parameter.valueDeclaration ?? parameter.declarations?.[0] ?? declaration
            if (!at) return parameter.name
            const parameterDeclaration = ts.isParameter(at) ? at : undefined
            const optional =
              (parameter.flags & ts.SymbolFlags.Optional) !== 0 ||
              parameterDeclaration?.questionToken !== undefined ||
              parameterDeclaration?.initializer !== undefined
            const parameterType = checker.getTypeOfSymbolAtLocation(parameter, at)
            // A destructured parameter is written by its pattern, as its declaration writes it, not the compiler's `__0`.
            const name = parameterDeclaration ? parameterName(parameterDeclaration.name) : parameter.name
            return `${parameterDeclaration?.dotDotDotToken ? '...' : ''}${name}${optional ? '?' : ''}: ${within(at, () => written(annotation(at), seen) ?? (optional ? asWritten(parameterType, at, seen) : type(parameterType, seen)))}`
          })
          .join(', ')})${separator}${returnType}`
      }),
    )
  }
  const member = (symbol: ts.Symbol, seen: Trail = new Set()): string => {
    const at = symbol.valueDeclaration ?? symbol.declarations?.[0]
    // A mapped type's members are synthesized: they have a type but no declaration.
    const value = at ? checker.getTypeOfSymbolAtLocation(symbol, at) : checker.getTypeOfSymbol(symbol)
    const writing = memberWriting(checker, symbol, value)
    // A mapped type's own template is judged first, inside the property it maps (see `MemberWriting`).
    return within(at, () =>
      within(writing.declaration, () => {
        const optional = Boolean(symbol.flags & ts.SymbolFlags.Optional)
        // An optional method's type is its function or `undefined`: it is written as a method, as its declaration is.
        const defined = optional && value.isUnion() ? value.types.filter(item => !(item.flags & ts.TypeFlags.Undefined)) : [value]
        const calls = defined.length === 1 && defined[0] ? defined[0].getCallSignatures() : []
        const prefix = `${modifiers(symbol)} ${propertyKey(symbol)}${optional ? '?' : ''}`.trim()
        const own = enumValue(symbol, value)
        if (own !== undefined) return `${prefix}: ${own}`
        return calls.length && symbol.flags & ts.SymbolFlags.Method
          ? calls.map(call => `${prefix}${signature(call, seen)}`).join('; ')
          : `${prefix}: ${written(writing.annotation, seen) ?? (optional ? asWritten(value, writing.declaration, seen) : type(value, seen))}`
      }),
    )
  }
  const tuple = (value: ts.Type, next: Trail): string => {
    const reference = value as ts.TypeReference
    const target = reference.target as ts.TupleType
    return `${target.readonly ? 'readonly ' : ''}[${checker
      .getTypeArguments(reference)
      .map((argument, index) => {
        const flag = target.elementFlags[index] ?? ts.ElementFlags.Required
        const text = type(argument, next)
        // An element written with `?` or `[]` after it groups a function, conditional, union or intersection type.
        const suffixed = flag & (ts.ElementFlags.Optional | ts.ElementFlags.Rest)
        const asOperand = /[|&]/u.test(text) ? `(${text})` : operand(text)
        const element = suffixed ? asOperand : text
        return `${flag & (ts.ElementFlags.Rest | ts.ElementFlags.Variadic) ? '...' : ''}${element}${flag & ts.ElementFlags.Optional ? '?' : ''}${flag & ts.ElementFlags.Rest ? '[]' : ''}`
      })
      .join(', ')}]`
  }
  /** Whether a type is the one its symbol declares (or an instance of it), rather than the symbol's value's type. */
  const typeSide = (value: ts.Type, symbol: ts.Symbol): boolean => {
    if (!(symbol.flags & ts.SymbolFlags.Value)) return true
    if (!(symbol.flags & ts.SymbolFlags.Type)) return false
    const declaredType = checker.getDeclaredTypeOfSymbol(symbol)
    return declaredType === value || Reflect.get(value, 'target') === declaredType
  }
  /** A declared symbol, unless it is `expand`, the declaration being written out, or an anonymous type's. */
  const declaredSymbol = (named: ts.Symbol | undefined, expand: ts.Symbol | undefined): ts.Symbol | undefined =>
    named && named !== expand && named.name !== '__type' && named.name !== '__object' ? named : undefined
  const declaredIn = (symbol: ts.Symbol, test: (source: ts.SourceFile) => boolean): boolean =>
    (symbol.declarations ?? []).some(declaration => test(declaration.getSourceFile()))
  /** Whether a symbol is always spelled by name: exported, from a declaration file, or another package's declared type. */
  const spelled = (named: ts.Symbol): boolean =>
    exported.has(named) ||
    declaredIn(named, source => source.isDeclarationFile) ||
    Boolean(named.flags & DECLARED && !declaredIn(named, source => local(source.fileName)))
  const enums = enumsOf(checker, spelled)
  /** Whether a symbol is a type alias, interface, class or enum this package declares without exporting. */
  const hidden = (named: ts.Symbol): boolean => !spelled(named) && Boolean(named.flags & DECLARED)
  const reference = (value: ts.Type, named: ts.Symbol, next: Trail, recurring = false): string => {
    // A type spelled by name is still the API's: the files declaring it are judged as the API's own.
    for (const declaration of named.declarations ?? []) namedFiles.add(declaration.getSourceFile().fileName)
    // An alias takes its own arguments, never those of the type it stands for (`type Names = Array<string>`).
    const given = givenArguments(checker, value, named)
    // Arguments equal to their defaults are left out, as the source leaves them out (see `withoutDefaults`).
    const arguments_ = withoutDefaults(checker, given, parametersOf(checker, value, named))
    // A recurring type's arguments that are recurring too (a type that is its own argument) are spelled by name alone.
    const argument = (item: ts.Type): string =>
      recurring && budgets.has(next, item) ? (item.aliasSymbol?.name ?? symbolOf(item)?.name ?? 'recursive') : type(item, next)
    return `${qualified.get(named) ?? displayName(named)}${arguments_.length ? `<${arguments_.map(argument).join(', ')}>` : ''}`
  }
  const object = (value: ts.Type, next: Trail): string => {
    const parts = value
      .getProperties()
      .filter(symbol => !privateMember(symbol))
      .map(symbol => member(symbol, next))
    parts.push(
      ...checker
        .getIndexInfosOfType(value)
        .map(info =>
          within(
            info.declaration,
            () => `${info.isReadonly ? 'readonly ' : ''}[key: ${type(info.keyType, next)}]: ${type(info.type, next)}`,
          ),
        ),
    )
    const callSignatures = value.getCallSignatures()
    const constructSignatures = value.getConstructSignatures()
    // A type that is only one call or construct signature is a function type, written as code writes one.
    const [lone] = [...callSignatures, ...constructSignatures]
    if (!parts.length && lone && callSignatures.length + constructSignatures.length === 1) {
      return grouped(`${constructSignatures.length ? 'new ' : ''}${signature(lone, next, ' => ')}`)
    }
    // Property order is irrelevant, but overload order controls resolution and inference.
    const calls = callSignatures.map(call => signature(call, next))
    const constructs = constructSignatures.map(call => `new ${signature(call, next)}`)
    const members = [...parts.toSorted(), ...calls, ...constructs]
    return members.length ? `{ ${members.join('; ')} }` : '{}'
  }
  // The compiler printer handles conditional/mapped/template-literal and primitive types, in canonical order and with
  // no host path in an import type (see `canonicalTypeText`).
  const printed = (value: ts.Type): string => {
    const {text, bare} = canonicalTypeText(checker, value, {scopes, outermost: frames[0]})
    return bare ? text : grouped(text)
  }
  /** An object type's members, or the checker's text for any other type (and for a mapped type, which it keeps whole). */
  const structure = (value: ts.Type, next: Trail): string =>
    value.flags & ts.TypeFlags.Object && !((value as ts.ObjectType).objectFlags & ts.ObjectFlags.Mapped)
      ? object(value, next)
      : printed(value)
  /** A type cut short where it recurs or nests too deep: by its declaration's name, or the checker's own text. */
  const cut = (value: ts.Type, next: Trail): string => {
    const named = declaredSymbol(value.aliasSymbol ?? symbolOf(value), undefined)
    return named ? reference(value, named, next, true) : printed(value)
  }
  /** An unexported declaration's type expanded by `render`, or by name when it recurs or the text runs past the budget. */
  const budgeted = (
    value: ts.Type,
    named: ts.Symbol,
    seen: Trail,
    next: Trail,
    render: (trail: Trail) => string,
    name = (): string => reference(value, named, next),
  ): string => {
    if (budgets.has(seen, named)) return name()
    // An unexported declaration may be in another file: an unresolved type in its expansion is written there.
    const expand = (): string => within(named.declarations?.[0], () => render(new Set(next).add(named)))
    return budgets.attempt(value, named, seen, frames, scopes.pushed(), expand, name)
  }
  /**
   * A type's text. `seen` holds the types and declared symbols being rendered around it: a type or declaration that
   * recurs, as a generic's instantiations do (`Observable<Observable<T>>`), is spelled by name instead of expanded,
   * and so is any type more than {@link MAX_TYPE_DEPTH} types deep.
   */
  function type(value: ts.Type, seen: Trail = new Set(), expand?: ts.Symbol): string {
    // What the checker gives an unresolved name or module: never published as if it were `any`.
    if (unresolvedType(value)) unresolvedHere()
    const next = new Set(seen).add(value)
    if (budgets.has(seen, value) || seen.size > MAX_TYPE_DEPTH) return cut(value, next)
    const unique = value.flags & ts.TypeFlags.UniqueESSymbol ? symbolOf(value) : undefined
    if (unique) return `typeof ${uniqueSymbolName(unique)}`
    // An alias names a union, intersection, tuple or array as well as an object: its name is what the declaration says.
    const alias = declaredSymbol(value.aliasSymbol, expand)
    if (alias && spelled(alias)) return reference(value, alias, next)
    if (alias && hidden(alias)) return budgeted(value, alias, seen, next, trail => body(value, trail, seen, expand))
    return body(value, next, seen, expand)
  }
  /** A union's constituents as the source writes them, unions an alias spelled by name stands for whole. */
  function writtenConstituents(value: ts.UnionType): ts.Type[] {
    return namedConstituents(value, spelled)
  }
  /** A union's constituents as code writes them (see `enumsOf`). */
  function constituents(types: readonly ts.Type[]): ts.Type[] {
    return enums.constituents(types)
  }
  /** One member of an enum spelled by name, as code writes it: `AssetOrder.Asc`, or `(typeof E)["a-b"]`, not its value. */
  function memberOfEnum(value: ts.Type, next: Trail): string | undefined {
    const found = enums.member(value)
    if (!found) return undefined
    const owner = reference(found.owner, found.symbol, next)
    if (found.whole) return owner
    return found.indexed ? `(typeof ${owner})[${found.key}]` : `${owner}.${found.key}`
  }
  /** A type's text past its alias: its constituents, its literal, its elements, its declaration's name or its members. */
  function body(value: ts.Type, next: Trail, seen: Trail, expand: ts.Symbol | undefined): string {
    if (value.isUnion()) return union(writtenConstituents(value), next)
    if (value.isIntersection()) return value.types.map(item => operand(type(item, next))).join(' & ')
    if (value.flags & ts.TypeFlags.TypeParameter) return scopes.nameOf(symbolOf(value), frames[0])
    const enumMember = memberOfEnum(value, next)
    if (enumMember) return enumMember
    if (value.flags & ts.TypeFlags.StringLiteral) return JSON.stringify((value as ts.StringLiteralType).value)
    if (value.flags & ts.TypeFlags.NumberLiteral) return String((value as ts.NumberLiteralType).value)
    if (checker.isTupleType(value)) return tuple(value, next)
    const array = arrayKind(checker, value)
    if (array) {
      return `${ARRAY_NAMES[array]}<${checker
        .getTypeArguments(value as ts.TypeReference)
        .map(item => type(item, next))
        .join(', ')}>`
    }
    const declared = declaredSymbol(symbolOf(value), expand)
    // A value's own type (a function's or member's, `typeof globalThis`, a class's constructor) isn't the type its
    // declaration names: a module, class or enum is spelled `typeof` it, never expanded; anything else is expanded.
    const valueSide = declared !== undefined && (value.flags & ts.TypeFlags.Object) !== 0 && !typeSide(value, declared)
    if (valueSide && (declared.flags & (ts.SymbolFlags.Module | ts.SymbolFlags.Class | ts.SymbolFlags.Enum)) !== 0) {
      // The checker's type query keeps instantiation arguments (`typeof Box<string>`) and spells modules by import.
      // One this package declares without exporting is expanded while short, so its changes still show.
      return hidden(declared)
        ? budgeted(
            value,
            declared,
            seen,
            next,
            trail => structure(value, trail),
            () => printed(value),
          )
        : printed(value)
    }
    const named = valueSide ? undefined : declared
    if (named && spelled(named)) return reference(value, named, next)
    if (named && hidden(named)) return budgeted(value, named, seen, next, trail => structure(value, trail))
    // Any other object type (an anonymous one, a function's) is expanded; one that recurs gets the checker's text.
    const own = value.flags & ts.TypeFlags.Object ? symbolOf(value) : undefined
    if (own && budgets.has(seen, own)) return printed(value)
    return structure(value, own ? new Set(next).add(own) : next)
  }
  /** Whether a type is written by its name, never expanded: exported, a declaration file's, or another package's. */
  function byName(value: ts.Type): boolean {
    const named = declaredSymbol(value.aliasSymbol ?? symbolOf(value), undefined)
    return named !== undefined && spelled(named)
  }
  /**
   * A reference that didn't resolve, whose error the compiler is told to ignore (`Unresolved.ignored`), by the name it
   * writes with its type arguments, recorded as accepted: the checker's text for it would be `any`.
   */
  function accepted(node: ts.TypeNode, seen: Trail): string | undefined {
    // Each argument is its own frame, so one that doesn't resolve is judged by its own names, not the reference's.
    const write = (argument: ts.TypeNode): string =>
      within(argument, () => asNamed(argument, () => checker.getTypeFromTypeNode(argument), seen))
    return acceptedReference(checker, node, untyped, write, place => recordUnresolved(ignored, [place]))
  }
  /** A type a declaration writes by reference (`ClientOptions['options']`), as it writes it (see `writtenOf`). */
  let writer: ReturnType<typeof writtenOf> | undefined
  function written(node: ts.TypeNode | undefined, seen: Trail): string | undefined {
    writer ??= writtenOf(checker, {type, operand, byName, accepted})
    return writer.written(node, seen)
  }
  return {
    type,
    written,
    constituents,
    signature,
    member,
    typeParameters,
    returns,
    within,
    withTypeParameters: scopes.withScope,
    unresolved: (): Unresolved[] => [...unresolved.values()],
    ignored: (): Unresolved[] => [...ignored.values()],
    named: () => namedFiles,
  }
}

/** A symbol's name as code writes it: a member keyed by a unique symbol by that symbol, never the compiler's id for it. */
function displayName(symbol: ts.Symbol): string {
  return String(symbol.escapedName).startsWith('__@') ? memberName(symbol) : symbol.name
}

export type TypeText = ReturnType<typeof typeText>

/** A type's symbol: anonymous and primitive types have none, whatever the compiler's types say. */
export function symbolOf(value: ts.Type): ts.Symbol | undefined {
  return value.symbol
}

/** A signature's declaration: a synthetic signature (a default constructor's, a mapped type's) has none. */
export function signatureDeclaration(value: ts.Signature): ts.SignatureDeclaration | undefined {
  return value.getDeclaration()
}
