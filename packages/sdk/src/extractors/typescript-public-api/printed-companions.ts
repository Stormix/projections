// The value side merged into a type, as the `printed` stage reads it: a `const`, `function` or `namespace` sharing an
// export's name. Its members are drawn as the export's statics (`static make`, `static:call`, `constructor`, `value`),
// and each is printed from the statement declaration emit writes for it, as a class's statics are from the class.
import type * as TypeScript from 'typescript'
import type {Api, Member} from './api.ts'
import type {Emitter} from './printed-emit.ts'
import {COMPANION_CONSTRUCTOR, STATIC_CALL, STATIC_VALUE} from './constants.ts'
import {nameOf, resolvedName} from './printed-names.ts'
import {elementKey, memberKey, type MemberKey} from './printed-syntax.ts'

type Node = TypeScript.Node
type Statement = TypeScript.Statement

/** One of a merged value's emitted members, keyed as the drawn member it prints. */
export interface CompanionElement {
  readonly key: MemberKey
  readonly node: Node
}

/** An emitted node and the declaration file it was parsed from. */
export interface EmittedNode {
  readonly node: Node
  readonly file: TypeScript.SourceFile
}

/** The statics of values merged into an export, found in those values' emitted statements. */
export class Companions {
  readonly #ts: typeof TypeScript
  readonly #api: Api
  readonly #emitter: Emitter

  constructor(api: Api, emitter: Emitter) {
    this.#api = api
    this.#ts = api.analysis.compiler
    this.#emitter = emitter
  }

  /** A static member's declarations in the values merged into its export; none for any other member. */
  elements(member: Member, key: MemberKey): EmittedNode[] {
    const ts = this.#ts
    if (!key.startsWith('static ') && key !== STATIC_CALL && key !== STATIC_VALUE && key !== COMPANION_CONSTRUCTOR) return []
    const declarations = this.#api.declaration(member.parent)?.exported.symbol.declarations ?? []
    const found: EmittedNode[] = []
    const seen = new Set<Node>()
    for (const declaration of declarations.filter(each => isCompanion(ts, each))) {
      const {file, nodes} = this.#emitter.emittedFor(declaration)
      if (!file) continue
      for (const statement of nodes.filter(each => !seen.has(each))) {
        seen.add(statement)
        const elements = companionElements(ts, statement).filter(element => element.key === key)
        found.push(...elements.map(element => ({node: element.node, file})))
      }
    }
    return found
  }
}

/**
 * How a container's member keys against a drawn member. An interface's members have no side: one typing a value merged
 * into the export (`declare const Shape: ShapeConstructor`) keys as that value's static. The container is one declaring
 * the static's own symbol (`ShapeConstructor`, or `Shape` for `declare const Shape: Shape`), never the export's interface
 * for a static declared elsewhere, so an instance member of the same name isn't taken for it.
 */
export function keyIn(ts: typeof TypeScript, container: Node, element: Node, member: Member): MemberKey | undefined {
  const key = elementKey(ts, element)
  const statics = member.symbol !== undefined && ts.isInterfaceDeclaration(container) && memberKey(member).startsWith('static ')
  if (!statics || !key?.startsWith('instance ')) return key
  return `static ${key.slice('instance '.length)}`
}

/** Whether a source declaration is a value merged into a type, whose emitted statements hold drawn statics. */
export function isCompanion(ts: typeof TypeScript, declaration: Node): boolean {
  return ts.isVariableDeclaration(declaration) || ts.isFunctionDeclaration(declaration) || ts.isModuleDeclaration(declaration)
}

/**
 * A merged value's emitted statement's members, each keyed as a drawn static: a type literal's members, call and construct
 * signatures, a function's declarations, a namespace's value statements, or a variable with no members as a whole.
 */
export function companionElements(ts: typeof TypeScript, statement: Node): CompanionElement[] {
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.flatMap(item => variableElements(ts, statement, item))
  }
  if (ts.isFunctionDeclaration(statement)) return [{key: STATIC_CALL, node: bare(ts, statement)}]
  return namespaceStatements(ts, statement).flatMap(item => namespaceElements(ts, item))
}

/**
 * A merged value's statement as a member's text, without `export`, `declare` and `default`, as a namespace's are: how
 * the export reaches the value is its container's text.
 */
function bare(ts: typeof TypeScript, statement: TypeScript.VariableStatement | TypeScript.FunctionDeclaration): Node {
  const unwritten = new Set([ts.SyntaxKind.ExportKeyword, ts.SyntaxKind.DeclareKeyword, ts.SyntaxKind.DefaultKeyword])
  const modifiers = (ts.getModifiers(statement) ?? []).filter(modifier => !unwritten.has(modifier.kind))
  if (ts.isVariableStatement(statement)) return ts.factory.updateVariableStatement(statement, modifiers, statement.declarationList)
  return ts.factory.updateFunctionDeclaration(
    statement,
    modifiers,
    statement.asteriskToken,
    statement.name,
    statement.typeParameters,
    statement.parameters,
    statement.type,
    statement.body,
  )
}

/** A variable's members: its type literal's, or the variable itself, keyed by its type. */
function variableElements(
  ts: typeof TypeScript,
  statement: TypeScript.VariableStatement,
  declarator: TypeScript.VariableDeclaration,
): CompanionElement[] {
  const type = declarator.type
  const value = {key: wholeKey(ts, type), node: bare(ts, withDeclarators(ts, statement, [declarator]))}
  const literals = type ? typeLiterals(ts, type) : []
  if (literals.length) {
    const members = literals
      .flatMap(literal => literal.members)
      .flatMap(member => {
        const key = literalMemberKey(ts, member)
        return key === undefined ? [] : [{key, node: member}]
      })
    return [...members, value]
  }
  return [value]
}

/** Literal types written directly in a value's type, including compound intersections, but not nested property types. */
export function typeLiterals(ts: typeof TypeScript, type: TypeScript.TypeNode): TypeScript.TypeLiteralNode[] {
  if (ts.isTypeLiteralNode(type)) return [type]
  if (ts.isIntersectionTypeNode(type)) return type.types.flatMap(part => typeLiterals(ts, part))
  if (ts.isParenthesizedTypeNode(type)) return typeLiterals(ts, type.type)
  return []
}

/** How a variable with no type literal is drawn: a function type as its call, a constructor type as its constructor. */
export function wholeKey(ts: typeof TypeScript, type: TypeScript.TypeNode | undefined): MemberKey {
  if (type && ts.isFunctionTypeNode(type)) return STATIC_CALL
  if (type && ts.isConstructorTypeNode(type)) return COMPANION_CONSTRUCTOR
  return STATIC_VALUE
}

/** A merged value's type literal member's key; none for an index signature, which isn't drawn as a static. */
export function literalMemberKey(ts: typeof TypeScript, member: TypeScript.TypeElement): MemberKey | undefined {
  if (ts.isCallSignatureDeclaration(member)) return STATIC_CALL
  if (ts.isConstructSignatureDeclaration(member)) return COMPANION_CONSTRUCTOR
  if (ts.isIndexSignatureDeclaration(member)) return undefined
  const name = resolvedName(ts, member.name)
  if (name === undefined) return undefined
  return `static ${name}`
}

/** A namespace's statement as drawn statics: a variable statement per variable, a function, class, enum or namespace. */
function namespaceElements(ts: typeof TypeScript, statement: Statement): CompanionElement[] {
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.flatMap(item => {
      const name = ts.isIdentifier(item.name) ? item.name.text : undefined
      return name === undefined ? [] : [{key: `static ${name}`, node: withDeclarators(ts, statement, [item])}]
    })
  }
  const key = namespaceValueKey(ts, statement)
  if (key === undefined) return []
  return [{key, node: statement}]
}

/** A namespace's value declaration's key, `static <name>`; none for a type, which isn't drawn as a static. */
export function namespaceValueKey(ts: typeof TypeScript, statement: Statement): MemberKey | undefined {
  const value =
    ts.isFunctionDeclaration(statement) ||
    ts.isClassDeclaration(statement) ||
    ts.isEnumDeclaration(statement) ||
    ts.isModuleDeclaration(statement)
  const name = value ? nameOf(ts, statement) : undefined
  return name === undefined ? undefined : `static ${name}`
}

/** A namespace's own statements: a dotted namespace's (`A.B`) is the namespace it declares. None for any other node. */
export function namespaceStatements(ts: typeof TypeScript, statement: Node): readonly Statement[] {
  if (!ts.isModuleDeclaration(statement) || !statement.body) return []
  if (ts.isModuleDeclaration(statement.body)) return [statement.body]
  if (ts.isModuleBlock(statement.body)) return statement.body.statements
  return []
}

export function withDeclarators(
  ts: typeof TypeScript,
  statement: TypeScript.VariableStatement,
  declarators: readonly TypeScript.VariableDeclaration[],
): TypeScript.VariableStatement {
  const list = ts.factory.updateVariableDeclarationList(statement.declarationList, declarators)
  return ts.factory.updateVariableStatement(statement, statement.modifiers, list)
}
