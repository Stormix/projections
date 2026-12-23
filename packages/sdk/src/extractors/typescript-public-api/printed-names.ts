// The names the `printed` stage reads declarations and members by: a statement's own name, and the name a member's name
// resolves to, as the compiler names its symbol.
import type * as TypeScript from 'typescript'

type Node = TypeScript.Node

/**
 * The name a member's name resolves to (`m`, `'m'`, `"m"` and `["m"]` are one; `1`, `1.0` and `[1]` are one), or none
 * when computed from anything but a literal (`[key]`, `[Symbol.iterator]`).
 */
export function resolvedName(ts: typeof TypeScript, name: TypeScript.PropertyName | undefined): string | undefined {
  if (name === undefined) return undefined
  if (ts.isComputedPropertyName(name)) return literalName(ts, name.expression)
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) {
    return name.text
  }
  if (ts.isNumericLiteral(name)) return String(Number(name.text))
  return undefined
}

function literalName(ts: typeof TypeScript, expression: TypeScript.Expression): string | undefined {
  if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) return expression.text
  if (ts.isNumericLiteral(expression)) return String(Number(expression.text))
  return undefined
}

/** A statement's or declaration's own name, `default` for a default export, or none. */
export function nameOf(ts: typeof TypeScript, node: Node): string | undefined {
  if (ts.isExportAssignment(node)) return 'default'
  const own = namedDeclaration(ts, node) ? ts.getNameOfDeclaration(node) : undefined
  if (own && (ts.isIdentifier(own) || ts.isStringLiteral(own))) return own.text
  const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined
  if (modifiers?.some(item => item.kind === ts.SyntaxKind.DefaultKeyword)) return 'default'
  else return undefined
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

/**
 * The literal value a constant declares, as a member name it gives (`const key = "k"`, `const key: "k"`), or none.
 */
export function constantOf(ts: typeof TypeScript, declaration: Node): string | undefined {
  if (!ts.isVariableDeclaration(declaration)) return undefined
  const type = declaration.type
  if (type && ts.isLiteralTypeNode(type)) return literalName(ts, type.literal)
  return declaration.initializer && literalName(ts, declaration.initializer)
}
