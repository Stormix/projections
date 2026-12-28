// Where a style is written in code, for tools/scripts/logical-rule.mjs (.decisions/0094-css-logical-properties.md): an
// object literal TypeScript reads as a style (React's `CSSProperties`, csstype's properties, a keyframe or a
// `CSSStyleDeclaration`), one written in a JSX `style` attribute or given to `Object.assign(element.style, …)` or
// `element.animate(…)`, and any object spread into one of those. Other objects with a `top` or a `left` (a box, a point)
// aren't styles.

/** The names a type is known by that make an object literal of it a style. */
const styleTypes = new Set(['CSSProperties', 'CSSStyleDeclaration', 'Keyframe', 'PropertyIndexedKeyframes'])

/** csstype's names for its property interfaces, which React's `CSSProperties` extends. */
const csstypeTypes = /^(?:Standard|Vendor|Obsolete|Svg)?(?:Longhand|Shorthand)?Properties(?:Hyphen)?(?:Fallback)?$/u

/** Whether a TypeScript type is a style's, or a union, intersection or alias holding one. */
function isStyleType(type, seen = new Set()) {
  if (!type || seen.has(type)) return false
  seen.add(type)
  for (const symbol of [type.aliasSymbol, type.getSymbol()]) {
    if (!symbol) continue
    if (styleTypes.has(symbol.name)) return true
    const file = symbol.declarations?.[0]?.getSourceFile().fileName ?? ''
    if (csstypeTypes.test(symbol.name) && file.includes('csstype')) return true
  }
  const parts = [...(type.types ?? []), ...(type.aliasTypeArguments ?? [])]
  return parts.some(part => isStyleType(part, seen))
}

/** Whether a type annotation names a style type, without type information: `CSSProperties`, `React.CSSProperties`. */
function namesStyleType(annotation) {
  const type = annotation?.type === 'TSTypeAnnotation' ? annotation.typeAnnotation : annotation
  if (type?.type === 'TSTypeReference') {
    const name = type.typeName.type === 'TSQualifiedName' ? type.typeName.right.name : type.typeName.name
    return styleTypes.has(name)
  } else if (type?.type === 'TSUnionType' || type?.type === 'TSIntersectionType') {
    return type.types.some(namesStyleType)
  }
  return false
}

/** Expressions a value passes through unchanged on its way to where it's used: `(a)`, `a as T`, `c ? a : b`, `x && a`. */
const passThrough = new Set([
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'ConditionalExpression',
  'LogicalExpression',
  'ChainExpression',
])

/** Whether `node` is `<something>.style`. */
export const isStyleMember = node => node?.type === 'MemberExpression' && !node.computed && node.property.name === 'style'

/** Whether a call is `<something>.<name>(…)`. */
export const calls = (call, name) =>
  call?.type === 'CallExpression' && call.callee.type === 'MemberExpression' && !call.callee.computed && call.callee.property.name === name

/** Whether an object literal is a style (see the top of this file), and the services to ask TypeScript with. */
export function isStyleObject(object, services) {
  let node = object
  while (passThrough.has(node.parent.type) || node.parent.type === 'ArrayExpression') {
    if (node.parent.type === 'TSAsExpression' || node.parent.type === 'TSSatisfiesExpression') {
      if (namesStyleType(node.parent.typeAnnotation)) return true
    }
    node = node.parent
  }
  const {parent} = node
  if (parent.type === 'SpreadElement' && parent.parent.type === 'ObjectExpression') return isStyleObject(parent.parent, services)
  if (parent.type === 'JSXExpressionContainer' && parent.parent.type === 'JSXAttribute' && parent.parent.name.name === 'style') return true
  if (calls(parent, 'assign') && parent.arguments[0] !== node && isStyleMember(parent.arguments[0])) return true
  if (calls(parent, 'animate') && parent.arguments[0] === node) return true
  if (parent.type === 'VariableDeclarator' && namesStyleType(parent.id.typeAnnotation)) return true
  if (services?.program && services.esTreeNodeToTSNodeMap) {
    const checker = services.program.getTypeChecker()
    return isStyleType(checker.getContextualType(services.esTreeNodeToTSNodeMap.get(object)))
  }
  return false
}
