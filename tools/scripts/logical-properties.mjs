// The physical CSS properties, keywords and units that have flow-relative equivalents, as an inline style writes them
// (camel case), for tools/scripts/logical-rule.mjs (.decisions/0094-css-logical-properties.md). Box sizes (`width`,
// `height`) and `overflowX`/`overflowY` aren't here: they may stay physical, as in stylesheets.

/** Physical sides, as they're written in a camel-case property name, and their flow-relative names. */
const sides = {Top: 'BlockStart', Right: 'InlineEnd', Bottom: 'BlockEnd', Left: 'InlineStart'}

/** Physical corners of `border-*-radius`, and their flow-relative names. */
const corners = {TopLeft: 'StartStart', TopRight: 'StartEnd', BottomLeft: 'EndStart', BottomRight: 'EndEnd'}

/** Each physical property in camel case, and its flow-relative replacement. */
export const physicalProperties = new Map([
  ['top', 'insetBlockStart'],
  ['right', 'insetInlineEnd'],
  ['bottom', 'insetBlockEnd'],
  ['left', 'insetInlineStart'],
  ...['margin', 'padding', 'scrollMargin', 'scrollPadding'].flatMap(family =>
    Object.entries(sides).map(([side, logical]) => [`${family}${side}`, `${family}${logical}`]),
  ),
  ...['', 'Width', 'Style', 'Color'].flatMap(part =>
    Object.entries(sides).map(([side, logical]) => [`border${side}${part}`, `border${logical}${part}`]),
  ),
  ...Object.entries(corners).map(([corner, logical]) => [`border${corner}Radius`, `border${logical}Radius`]),
  ['overscrollBehaviorX', 'overscrollBehaviorInline'],
  ['overscrollBehaviorY', 'overscrollBehaviorBlock'],
])

/** Properties whose physical keywords have flow-relative ones: `textAlign: 'left'` is `textAlign: 'start'`. */
const physicalValues = {
  textAlign: {left: 'start', right: 'end'},
  float: {left: 'inline-start', right: 'inline-end'},
  clear: {left: 'inline-start', right: 'inline-end'},
  resize: {horizontal: 'inline', vertical: 'block'},
}

/** Whether a property has physical keywords. */
export const hasPhysicalValues = name => Object.hasOwn(physicalValues, name)

/** The flow-relative keyword for a property's physical one, or undefined when it has none. */
export function logicalKeyword(name, value) {
  const keywords = hasPhysicalValues(name) ? physicalValues[name] : {}
  return Object.hasOwn(keywords, value) ? keywords[value] : undefined
}

/** Shorthands whose second value sets the left and right sides (`padding: '4px 8px'`), and what to write instead. */
export const shorthands = new Map([
  ['margin', 'marginBlock and marginInline'],
  ['padding', 'paddingBlock and paddingInline'],
  ['inset', 'insetBlock and insetInline'],
  ['scrollMargin', 'scrollMarginBlock and scrollMarginInline'],
  ['scrollPadding', 'scrollPaddingBlock and scrollPaddingInline'],
])

/** Physical viewport and container units, and their flow-relative ones. */
export const units = {vh: 'vb', vw: 'vi', svh: 'svb', svw: 'svi', lvh: 'lvb', lvw: 'lvi', dvh: 'dvb', dvw: 'dvi', cqh: 'cqb', cqw: 'cqi'}

/** A number followed by a physical unit; the unit is its first group. */
export const unitPattern = new RegExp(`\\d(${Object.keys(units).join('|')})\\b`, 'u')

/** `margin-left` → `marginLeft`, as `style.setProperty` names what a style object calls `marginLeft`. */
export const camel = name => name.replaceAll(/-([a-z])/gu, (_, letter) => letter.toUpperCase())

/**
 * The string a value is written as: a string literal, or a template literal's text with each expression as `0`, a
 * number, so a unit written after one (`${size}vh`) reads as the unit it is.
 */
export function text(value) {
  if (value.type === 'Literal' && typeof value.value === 'string') return value.value
  else if (value.type === 'TemplateLiteral') return value.quasis.map(quasi => quasi.value.cooked).join('0')
  else return undefined
}

/** Whether a shorthand's value sets more than one value: two or more space-separated parts outside any parentheses. */
export function isMultiValue(written) {
  let depth = 0
  let parts = 0
  let inPart = false
  for (const character of written.trim()) {
    if (character === '(') depth += 1
    else if (character === ')') depth -= 1
    if (character === ' ' && depth === 0) inPart = false
    else if (!inPart) {
      inPart = true
      parts += 1
    }
  }
  return parts > 1
}
