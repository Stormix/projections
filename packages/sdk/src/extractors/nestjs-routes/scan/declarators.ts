// A `const` declaration's declarators: the names each declares, and its value as written.
import {is, isWord, type Token} from '../lexer.ts'
import {closing, writtenTokens} from '../syntax.ts'
import {annotationEnd, declaratorEnd, valueEnds} from './ends.ts'
import {boundNames} from './patterns.ts'
import type {Constant} from './types.ts'

/**
 * The end of the value at `at` that the values reader may read (a string, a template literal, or a name or member such
 * as `ApiPath.Rest`), past an `as` type assertion (`'api' as const`), with the end of what it keeps; `undefined` for any
 * other expression.
 */
function operand(tokens: readonly Token[], at: number): [number, number] | undefined {
  const first = tokens[at]
  if (!first) return undefined
  let end = at + 1
  if (first.kind === 'ident') {
    while (is(tokens[end], '.') && tokens[end + 1]?.kind === 'ident') end += 2
  } else if (first.kind !== 'str' && first.kind !== 'template') return undefined
  const kept = end
  if (isWord(tokens[end], 'as') && tokens[end + 1]?.kind === 'ident') end += 2
  return [kept, end]
}

/**
 * The declarators of the `const` declaration whose first name is at `at`, each with its value as written when it is one
 * `operand` reads (`exported` when the declaration is), added to `found`; returns where reading stopped. A destructuring
 * pattern's names are declared without a value read.
 */ export function constants(tokens: readonly Token[], from: number, isExported: boolean, found: Constant[]): number {
  let at = from
  for (;;) {
    const first = tokens[at]
    if (!first) return at
    let names: Token[]
    const close = is(first, '{') || is(first, '[') ? closing(tokens, at) : undefined
    if (first.kind === 'ident') {
      names = [first]
      at++
    } else if (close !== undefined) {
      names = boundNames(tokens.slice(at + 1, close))
      at = close + 1
    } else return at
    if (is(tokens[at], ':')) at = annotationEnd(tokens, at + 1)
    let value: string | undefined
    if (is(tokens[at], '=')) {
      at++
      const read = operand(tokens, at)
      if (read && valueEnds(tokens, read[1]) && first.kind === 'ident') {
        value = writtenTokens(tokens.slice(at, read[0]))
        at = read[1]
      } else at = declaratorEnd(tokens, at)
    }
    for (const name of names) found.push({name: name.text, value, exported: isExported, line: name.line})
    if (!is(tokens[at], ',')) return at
    at++
  }
}
