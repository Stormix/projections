// What an export's `printed` text leaves out of the values merged into it: their statics drawn as members of their own,
// which have their own text, and, exported only as a type, the values themselves.
import type * as TypeScript from 'typescript'
import {STATIC_CALL, STATIC_VALUE} from './constants.ts'
import {
  isCompanion,
  literalMemberKey,
  namespaceStatements,
  namespaceValueKey,
  typeLiterals,
  wholeKey,
  withDeclarators,
} from './printed-companions.ts'
import {valueSide, withMembers, type MemberKey, type Members} from './printed-syntax.ts'

type Node = TypeScript.Node
type Statement = TypeScript.Statement

/** Whether an export exported only as a type leaves its merged values out: it is a class, an interface or a type alias. */
export function hasTypeSide(ts: typeof TypeScript, declarations: readonly Node[]): boolean {
  return declarations.some(
    declaration => ts.isClassDeclaration(declaration) || ts.isInterfaceDeclaration(declaration) || ts.isTypeAliasDeclaration(declaration),
  )
}

/** How an export's text shows its statements: without the members `removed`, and, exported only as a type, its values. */
export interface Shown {
  /** A class's or interface's members it keeps. */
  readonly kept: Members
  /** The drawn members, which have their own text. */
  readonly removed: ReadonlySet<MemberKey>
  /** Whether the export's merged values are left out (`hasTypeSide`, exported only as a type). */
  readonly typeSide: boolean
}

/**
 * One of an export's emitted statements as its text shows it, or none: a merged value's statics drawn as members of
 * their own have their own text, as a class's do.
 */
export function shownStatement(ts: typeof TypeScript, declaration: Node, statement: Node, shown: Shown): Node | undefined {
  const own = isCompanion(ts, declaration) ? withoutCompanionMembers(ts, statement, shown.removed) : withMembers(ts, statement, shown.kept)
  if (!own || !shown.typeSide) return own
  return typeSideOf(ts, own)
}

/**
 * A merged value's emitted statement without its members in `removed`, drawn with text of their own; none when nothing
 * of it is left.
 */
export function withoutCompanionMembers(ts: typeof TypeScript, statement: Node, removed: ReadonlySet<MemberKey>): Node | undefined {
  if (!removed.size) return statement
  if (ts.isVariableStatement(statement)) {
    const kept = statement.declarationList.declarations.flatMap(item => keptDeclarator(ts, item, removed))
    return kept.length ? withDeclarators(ts, statement, kept) : undefined
  }
  if (ts.isFunctionDeclaration(statement)) return removed.has(STATIC_CALL) ? undefined : statement
  if (!ts.isModuleDeclaration(statement)) return statement
  return withNamespaceStatements(ts, statement, item => keptNamespaceStatement(ts, item, removed))
}

/**
 * A namespace without its values, as a type-only export has it: its types are left, a class without its constructor and
 * statics; none when nothing is left. Any other statement as it is.
 */
export function typeSideOf(ts: typeof TypeScript, statement: Node): Node | undefined {
  if (!ts.isModuleDeclaration(statement)) return statement
  return typeSideNamespace(ts, statement)
}

function typeSideNamespace(ts: typeof TypeScript, statement: TypeScript.ModuleDeclaration): TypeScript.ModuleDeclaration | undefined {
  const kept = withNamespaceStatements(ts, statement, item => typeSideStatement(ts, item))
  if (!namespaceStatements(ts, kept).length) return undefined
  return kept
}

function typeSideStatement(ts: typeof TypeScript, statement: Statement): Statement | undefined {
  if (ts.isVariableStatement(statement) || ts.isFunctionDeclaration(statement)) return undefined
  if (ts.isModuleDeclaration(statement)) return typeSideNamespace(ts, statement)
  if (!ts.isClassDeclaration(statement)) return statement
  const members = statement.members.filter(member => !valueSide(ts, member))
  return ts.factory.updateClassDeclaration(
    statement,
    statement.modifiers,
    statement.name,
    statement.typeParameters,
    statement.heritageClauses,
    members,
  )
}

function keptDeclarator(
  ts: typeof TypeScript,
  declarator: TypeScript.VariableDeclaration,
  removed: ReadonlySet<MemberKey>,
): TypeScript.VariableDeclaration[] {
  if (removed.has(STATIC_VALUE)) return []
  const type = declarator.type
  if (!type || !typeLiterals(ts, type).length) return removed.has(wholeKey(ts, type)) ? [] : [declarator]
  const kept = withoutLiteralMembers(ts, type, removed) ?? ts.factory.createTypeLiteralNode([])
  return [ts.factory.updateVariableDeclaration(declarator, declarator.name, declarator.exclamationToken, kept, declarator.initializer)]
}

function withoutLiteralMembers(
  ts: typeof TypeScript,
  type: TypeScript.TypeNode,
  removed: ReadonlySet<MemberKey>,
): TypeScript.TypeNode | undefined {
  if (ts.isTypeLiteralNode(type)) {
    const members = type.members.filter(member => !removed.has(literalMemberKey(ts, member) ?? ''))
    if (type.members.length && !members.length) return undefined
    return ts.factory.updateTypeLiteralNode(type, ts.factory.createNodeArray(members))
  }
  if (ts.isIntersectionTypeNode(type)) {
    const parts = type.types.flatMap(part => withoutLiteralMembers(ts, part, removed) ?? [])
    if (!parts.length) return undefined
    if (parts.length === 1) return parts[0]
    return ts.factory.updateIntersectionTypeNode(type, ts.factory.createNodeArray(parts))
  }
  if (ts.isParenthesizedTypeNode(type)) {
    const kept = withoutLiteralMembers(ts, type.type, removed)
    if (!kept) return undefined
    if (ts.isIntersectionTypeNode(type.type) && !ts.isIntersectionTypeNode(kept)) return kept
    return ts.factory.updateParenthesizedType(type, kept)
  }
  return type
}

function keptNamespaceStatement(ts: typeof TypeScript, statement: Statement, removed: ReadonlySet<MemberKey>): Statement | undefined {
  if (ts.isVariableStatement(statement)) {
    const kept = statement.declarationList.declarations.filter(
      item => !(ts.isIdentifier(item.name) && removed.has(`static ${item.name.text}`)),
    )
    return kept.length ? withDeclarators(ts, statement, kept) : undefined
  }
  const key = namespaceValueKey(ts, statement)
  if (key !== undefined && removed.has(key)) return undefined
  return statement
}

/** A namespace with each of its statements replaced by `keep`'s, those it returns none for left out. */
function withNamespaceStatements(
  ts: typeof TypeScript,
  statement: TypeScript.ModuleDeclaration,
  keep: (item: Statement) => Statement | undefined,
): TypeScript.ModuleDeclaration {
  const own = namespaceStatements(ts, statement)
  const statements = own.flatMap(item => keep(item) ?? [])
  if (statements.length === own.length && statements.every((item, at) => item === own[at])) return statement
  const [nested] = statements
  if (statement.body && ts.isModuleDeclaration(statement.body) && nested && isNamespaceBody(ts, nested)) {
    return ts.factory.updateModuleDeclaration(statement, statement.modifiers, statement.name, nested)
  }
  const body = ts.factory.createModuleBlock(statements)
  // An emptied namespace prints as declaration emit prints an empty one, `{ }`.
  if (!statements.length) ts.setEmitFlags(body, ts.EmitFlags.SingleLine)
  return ts.factory.updateModuleDeclaration(statement, statement.modifiers, statement.name, body)
}

/** Whether a statement is a namespace that can be a dotted namespace's body (`B` of `A.B`). */
function isNamespaceBody(ts: typeof TypeScript, statement: Statement): statement is TypeScript.NamespaceDeclaration {
  return ts.isModuleDeclaration(statement) && ts.isIdentifier(statement.name)
}
