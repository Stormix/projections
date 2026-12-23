// The syntax the `printed` stage reads: declarations' names, a container's members and how they key against the drawn
// members, and which statements declare an export.
import type * as TypeScript from 'typescript'
import type {Json} from '@githubnext/projections-typescript-support/api'
import type {Member} from './api.ts'
import {UNNAMED_SIDE} from './constants.ts'
import {nameOf, resolvedName} from './printed-names.ts'

type Node = TypeScript.Node

/** A member of a class or interface as a container's text and a member's entity key it: its side and name, or its kind. */
export type MemberKey = string

/**
 * A drawn member's key, as `elementKey` keys a container's: its side and name (`static call` for a static named `call`),
 * or its kind for an unnamed one, which a merged value's (`static:call`, `static:variable`) prefixes distinctly from
 * named statics.
 */
export function memberKey(member: Member): MemberKey {
  const contract: Json | undefined = member.entity.data?.contract
  const facts = typeof contract === 'object' && contract !== null && !Array.isArray(contract) ? contract : {}
  const side = facts.static === true ? 'static' : 'instance'
  if (member.symbol) return `${side} ${member.symbol.name}`
  const kind = typeof facts.declaration === 'string' ? facts.declaration : ''
  return `${UNNAMED_SIDE[side]}${kind}`
}

/**
 * How a container's member is keyed against the drawn members: `instance name`, `static name`, or its kind, a class's
 * static index signature's prefixed with its side (`static:index`), so it isn't taken for the instance one.
 */
export function elementKey(ts: typeof TypeScript, element: Node): MemberKey | undefined {
  if (ts.isConstructorDeclaration(element)) return 'constructor'
  const isStatic = ts.canHaveModifiers(element) && (ts.getModifiers(element) ?? []).some(m => m.kind === ts.SyntaxKind.StaticKeyword)
  if (ts.isIndexSignatureDeclaration(element)) return `${UNNAMED_SIDE[isStatic ? 'static' : 'instance']}index`
  if (ts.isCallSignatureDeclaration(element)) return 'call'
  if (ts.isConstructSignatureDeclaration(element)) return 'construct'
  const name = resolvedName(ts, memberNameOf(ts, element))
  if (name === undefined) return undefined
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
