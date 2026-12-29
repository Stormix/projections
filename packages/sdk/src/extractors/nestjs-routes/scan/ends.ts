// Where a property or a `const` declarator ends: at its `;` (and a declarator's type annotation and value at a `,`, `;`
// or `=`) outside its brackets, or where TypeScript's automatic semicolon insertion ends it.
import {is, type Token} from '../lexer.ts'
import {closing} from '../syntax.ts'
import {breaksAfter, continues, endsExpression} from './breaks.ts'
import {itemAt} from '../items.ts'

/**
 * Where the property starting at `from` ends: after its `;`, before a decorator, or at a line break where the statement
 * can't go on.
 */
export function propertyEnd(tokens: readonly Token[], from: number): number {
  let depth = 0
  for (let index = from; index < tokens.length; index++) {
    const token = itemAt(tokens, index)
    if (depth === 0 && index > from && (is(token, '@') || breaksAfter(itemAt(tokens, index - 1), token))) return index
    if (token.kind !== 'punct') continue
    const text = token.text
    if (text === ';' && depth === 0) return index + 1
    else if (text === '(' || text === '[' || text === '{') depth++
    else if (text === ')' || text === ']' || text === '}') depth = Math.max(0, depth - 1)
  }
  return tokens.length
}

/**
 * Whether a declarator's value ends at `end`: a `,` or `;` follows, nothing does, or a line break the next line doesn't
 * continue. In a value, unlike among a class's members, a line starting with `*` multiplies.
 */
export function valueEnds(tokens: readonly Token[], end: number): boolean {
  const next = tokens[end]
  if (!next) return true
  const previous = itemAt(tokens, end - 1)
  const continued = continues(next) || is(next, '*')
  return is(next, ',') || is(next, ';') || (next.line > previous.line && endsExpression(previous) && !continued)
}

/**
 * Where a value that starts at `from` ends: at a `,` or `;` outside its brackets, or a line break where the statement
 * can't go on.
 */
export function declaratorEnd(tokens: readonly Token[], from: number): number {
  let at = from
  for (;;) {
    const close = closing(tokens, at)
    at = close === undefined ? at + 1 : close + 1
    if (at >= tokens.length || valueEnds(tokens, at)) return at
  }
}

/**
 * Where a type annotation starting at `from` ends: at the `=`, `,` or `;` outside its brackets and type arguments, or a
 * line break where the statement can't go on (`declare const PREFIX: string`, then the next declaration).
 */
export function annotationEnd(tokens: readonly Token[], from: number): number {
  let angle = 0
  let at = from
  for (let token = tokens[at]; token; token = tokens[at]) {
    const previous = itemAt(tokens, Math.max(at, 1) - 1)
    if (at > from && angle === 0 && breaksAfter(previous, token)) return at
    const close = closing(tokens, at)
    if (close !== undefined) {
      at = close + 1
      continue
    }
    if (is(token, '<')) angle++
    else if (is(token, '>')) angle = Math.max(0, angle - 1)
    else if ((is(token, '=') || is(token, ',') || is(token, ';')) && angle === 0) return at
    at++
  }
  return at
}
