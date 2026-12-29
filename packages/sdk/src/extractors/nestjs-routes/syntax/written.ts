// What an expression is, its properties, and how it and tokens are written back.
import type {Token} from '../lexer.ts'

/**
 * An argument or a value in one: a string (or a template literal without substitutions), a number as written, a
 * boolean, an array, an object literal's properties by key (a shorthand property's value is its name, a spread's key is
 * `...`), or anything else (a name, a member, a call, a template literal with substitutions) as written.
 */
export type Expr =
  | {readonly kind: 'str'; readonly value: string}
  | {readonly kind: 'number'; readonly text: string}
  | {readonly kind: 'bool'; readonly value: boolean}
  | {readonly kind: 'array'; readonly items: readonly Expr[]}
  | {readonly kind: 'object'; readonly properties: readonly (readonly [string, Expr])[]}
  | {readonly kind: 'other'; readonly text: string}

/** The string `expr` is, if it is one. */
export function asStr(expr: Expr | undefined): string | undefined {
  return expr?.kind === 'str' ? expr.value : undefined
}

/** A property's value as `property` finds it: the value (`undefined` when the literal has none), or why it can't be told. */
export type Property = {readonly found: Expr | undefined} | {readonly unknown: string}

/**
 * The value of the object property `key`: `{found: undefined}` when the object literal has none, and `{unknown}`, the
 * spread (`...options`) or the expression as written, when it can't be told. JavaScript keeps a key's last value, so a
 * spread after the key, or anywhere when the literal doesn't name the key, may set it; and an expression that isn't an
 * object literal may have any property.
 */
export function property(expr: Expr, key: string): Property {
  if (expr.kind !== 'object') return {unknown: written(expr)}
  let found: Property = {found: undefined}
  for (const [name, value] of expr.properties) {
    if (name === key) found = {found: value}
    else if (name === '...') found = {unknown: `...${written(value)}`}
  }
  return found
}

/** `expr` as written, with strings in single quotes and one space where the source had any. */
export function written(expr: Expr): string {
  if (expr.kind === 'str') return `'${expr.value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`
  else if (expr.kind === 'number' || expr.kind === 'other') return expr.text
  else if (expr.kind === 'bool') return String(expr.value)
  else if (expr.kind === 'array') return `[${expr.items.map(written).join(', ')}]`
  else if (!expr.properties.length) return '{}'
  else return `{ ${expr.properties.map(([key, value]) => propertyWritten(key, value)).join(', ')} }`
}

function propertyWritten(key: string, value: Expr): string {
  if (key === '...') return `...${written(value)}`
  else if (value.kind === 'other' && key === value.text) return key
  else return `${key}: ${written(value)}`
}

/** `tokens` as written: their text, with one space where the source had whitespace or a comment between two. */
export function writtenTokens(tokens: readonly Token[]): string {
  let text = ''
  for (const [index, token] of tokens.entries()) {
    if (index > 0 && token.spaced) text += ' '
    text += token.text
  }
  return text
}
