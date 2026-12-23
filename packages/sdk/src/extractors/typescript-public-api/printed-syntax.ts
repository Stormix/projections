// The syntax the `printed` stage reads: declarations' names, a container's members and how they key against the drawn
// members, and which statements declare an export.
import type * as TypeScript from 'typescript'
import type {Json} from '@githubnext/projections-typescript-support/api'
import type {Member} from './api.ts'
import {UNNAMED_SIDE} from './constants.ts'

type Node = TypeScript.Node

/** A member of a class or interface as a container's text and a member's entity key it: its side and name, or its kind. */
export type MemberKey = string

/**
 * A drawn member's key, as `elementKey` keys a container's: its side and name, or its kind for an unnamed one, which a
 * merged value's (`static:call`, `static:variable`) prefixes distinctly from named statics.
 */
export function memberKey(member: Member): MemberKey {
  const contract: Json | undefined = member.entity.data?.contract
  const facts = typeof contract === 'object' && contract !== null && !Array.isArray(contract) ? contract : {}
  const side = facts.static === true ? 'static' : 'instance'
  if (member.symbol) return `${side} ${member.symbol.name}`
  const kind = typeof facts.declaration === 'string' ? facts.declaration : ''
  return `${UNNAMED_SIDE[side]}${kind}`
}

/** How a container's member is keyed against the drawn members: `instance name`, `static name`, or its kind. */
export function elementKey(ts: typeof TypeScript, element: Node): MemberKey | undefined {
  if (ts.isConstructorDeclaration(element)) return 'constructor'
  if (ts.isIndexSignatureDeclaration(element)) return 'index'
  if (ts.isCallSignatureDeclaration(element)) return 'call'
  if (ts.isConstructSignatureDeclaration(element)) return 'construct'
  const name = resolvedName(ts, memberNameOf(ts, element))
  if (name === undefined) return undefined
  const isStatic = ts.canHaveModifiers(element) && (ts.getModifiers(element) ?? []).some(m => m.kind === ts.SyntaxKind.StaticKeyword)
  return `${isStatic ? 'static' : 'instance'} ${name}`
}

/** Whether a class's member belongs to its value, the class itself: a constructor, or a static member. */
export function valueSide(ts: typeof TypeScript, element: Node): boolean {
  if (ts.isConstructorDeclaration(element)) return true
  return ts.canHaveModifiers(element) && (ts.getModifiers(element) ?? []).some(m => m.kind === ts.SyntaxKind.StaticKeyword)
}

/** A class's or interface's member's name, or none (a constructor, an index or call signature). */
export function memberNameOf(ts: typeof TypeScript, node: Node): TypeScript.PropertyName | undefined {
  return ts.isClassElement(node) || ts.isTypeElement(node) ? node.name : undefined
}

/** A class's or interface's members, or none for any other statement. */
export function elementsOf(ts: typeof TypeScript, statement: Node): readonly Node[] {
  if (ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement)) return statement.members
  return []
}

/**
 * Whether a class has a member compared by where the class is declared: private (`private`, `#x`) or protected,
 * including a constructor's parameter properties, which are instance members. With `instanceOnly`, as for a class
 * exported only as a type, its constructors and statics, which aren't exported, don't count themselves.
 */
export function hasNominalMembers(ts: typeof TypeScript, declaration: TypeScript.ClassDeclaration, instanceOnly = false): boolean {
  const restricted = (node: Node) =>
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node) ?? []).some(m => m.kind === ts.SyntaxKind.PrivateKeyword || m.kind === ts.SyntaxKind.ProtectedKeyword)
  return declaration.members.some(member => {
    if (ts.isConstructorDeclaration(member) && member.parameters.some(restricted)) return true
    if (instanceOnly && valueSide(ts, member)) return false
    return (member.name !== undefined && ts.isPrivateIdentifier(member.name)) || restricted(member)
  })
}

/** The name a member's name resolves to (`m`, `'m'` and `"m"` are one; `1` and `1.0` are one), or none when computed. */
export function resolvedName(ts: typeof TypeScript, name: TypeScript.PropertyName | undefined): string | undefined {
  if (name === undefined) return undefined
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) {
    return name.text
  }
  if (ts.isNumericLiteral(name)) return String(Number(name.text))
  return undefined
}

/** A statement's or declaration's own name, `default` for a default export, or none. */
export function nameOf(ts: typeof TypeScript, node: Node): string | undefined {
  if (ts.isExportAssignment(node)) return 'default'
  const own = namedDeclaration(ts, node) ? ts.getNameOfDeclaration(node) : undefined
  if (own && (ts.isIdentifier(own) || ts.isStringLiteral(own))) return own.text
  const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined
  return modifiers?.some(item => item.kind === ts.SyntaxKind.DefaultKeyword) ? 'default' : undefined
}

/** Whether a node is a declaration with a name of its own: what declaration emit writes as a statement, or a variable. */
function namedDeclaration(ts: typeof TypeScript, node: Node): node is TypeScript.NamedDeclaration {
  return (
    ts.isClassDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isEnumDeclaration(node) ||
    ts.isModuleDeclaration(node) ||
    ts.isVariableDeclaration(node)
  )
}

/** Whether a statement declares and exports `name` itself. */
export function declares(ts: typeof TypeScript, statement: TypeScript.Statement, name: string): boolean {
  if (ts.isExportAssignment(statement)) return name === 'default'
  const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined
  if (!modifiers?.some(item => item.kind === ts.SyntaxKind.ExportKeyword)) return false
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.some(item => ts.isIdentifier(item.name) && item.name.text === name)
  }
  if (modifiers.some(item => item.kind === ts.SyntaxKind.DefaultKeyword)) return name === 'default'
  return nameOf(ts, statement) === name
}

/** Replaces a container's members, keeping their kind. */
export type Members = <T extends Node>(items: readonly T[]) => T[]

/** A class or interface with `members` in place of its own; any other node as it is. */
export function withMembers(ts: typeof TypeScript, node: Node, members: Members): Node {
  if (ts.isClassDeclaration(node)) {
    return ts.factory.updateClassDeclaration(
      node,
      node.modifiers,
      node.name,
      node.typeParameters,
      node.heritageClauses,
      members(node.members),
    )
  }
  if (ts.isInterfaceDeclaration(node)) {
    const kept = members(node.members)
    return ts.factory.updateInterfaceDeclaration(node, node.modifiers, node.name, node.typeParameters, node.heritageClauses, kept)
  }
  return node
}
