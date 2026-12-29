// Expressions as a decorator or call takes them: literals the reader can use (strings, numbers, arrays and objects of
// them) and everything else kept as written, never evaluated.
import {is, type Token} from './lexer.ts'
import {closing, split} from './syntax/brackets.ts'
import {writtenTokens, type Expr} from './syntax/written.ts'

export {closing, skipAngles, split} from './syntax/brackets.ts'
export {asStr, property, written, writtenTokens} from './syntax/written.ts'
export type {Expr, Property} from './syntax/written.ts'

/** The arguments a call's or decorator's parentheses hold. */
export function argumentsOf(tokens: readonly Token[]): Expr[] {
  return split(tokens, false).map(expression)
}

/** The expression `tokens` hold. */
export function expression(tokens: readonly Token[]): Expr {
  const first = tokens[0]
  const last = tokens.at(-1)
  if (!first || !last) return {kind: 'other', text: ''}
  const other: Expr = {kind: 'other', text: writtenTokens(tokens)}
  const enclosed = closing(tokens, 0) === tokens.length - 1
  if (tokens.length === 1 && (first.kind === 'str' || first.kind === 'template')) {
    return first.value === undefined ? other : {kind: 'str', value: first.value}
  } else if (tokens.length === 1 && first.kind === 'number') return {kind: 'number', text: first.text}
  else if (tokens.length === 1 && first.kind === 'ident' && (first.text === 'true' || first.text === 'false')) {
    return {kind: 'bool', value: first.text === 'true'}
  } else if (tokens.length === 2 && is(first, '-') && last.kind === 'number') return {kind: 'number', text: writtenTokens(tokens)}
  else if (is(first, '[') && enclosed) return {kind: 'array', items: argumentsOf(tokens.slice(1, -1))}
  else if (is(first, '{') && enclosed) return object(tokens.slice(1, -1))
  else return other
}

/**
 * An object literal's properties; one that isn't `key: value`, shorthand or a spread (a method) makes the whole literal
 * kept as written.
 */
function object(tokens: readonly Token[]): Expr {
  const properties: [string, Expr][] = []
  const whole: Expr = {kind: 'other', text: `{ ${writtenTokens(tokens)} }`}
  for (const part of split(tokens, false)) {
    const [name, colon] = part
    if (is(name, '...')) {
      properties.push(['...', expression(part.slice(1))])
      continue
    } else if (part.length === 1 && name?.kind === 'ident') {
      properties.push([name.text, {kind: 'other', text: name.text}])
      continue
    } else if (!name || !is(colon, ':')) return whole
    let key: string
    if (name.kind === 'ident' || name.kind === 'number') key = name.text
    else if (name.kind === 'str') key = name.value ?? ''
    else return whole
    properties.push([key, expression(part.slice(2))])
  }
  return {kind: 'object', properties}
}
