// Where brackets close and type arguments end among tokens, and tokens split at their top-level commas.
import {MAX_TYPE_ARGUMENT_TOKENS} from '../constants.ts'
import {itemAt} from '../items.ts'
import {is, type Token} from '../lexer.ts'

/**
 * The index of the token that closes the bracket opened at `open` (`(`, `[` or `{`), when it is in `tokens`: the
 * tokenizer matched the brackets, so this never searches.
 */
export function closing(tokens: readonly Token[], open: number): number | undefined {
  const closer = tokens[open]?.closer
  if (closer === undefined) return undefined
  const close = open + closer
  if (close < tokens.length) return close
  else return undefined
}

/**
 * The index past the type arguments `<…>` at `open`, or `open` when there are none there: a `<` that nothing closes
 * within `MAX_TYPE_ARGUMENT_TOKENS` tokens, or before a `;`, is a comparison.
 */
export function skipAngles(tokens: readonly Token[], open: number): number {
  if (!is(tokens[open], '<')) return open
  let depth = 0
  const end = Math.min(tokens.length, open + MAX_TYPE_ARGUMENT_TOKENS)
  for (let index = open; index < end; index++) {
    const token = itemAt(tokens, index)
    if (is(token, '<')) depth++
    else if (is(token, '>')) {
      depth--
      if (depth === 0) return index + 1
    } else if (is(token, ';')) return open
    else {
      const close = closing(tokens, index)
      if (close !== undefined) index = close
    }
  }
  return open
}

/**
 * `tokens` split at their top-level commas, an empty last part (a trailing comma) left out; type arguments `<…>` count
 * as nesting when `angles` is set, as they do in parameter lists.
 */
export function split(tokens: readonly Token[], angles: boolean): Token[][] {
  const parts: Token[][] = []
  let depth = 0
  let angle = 0
  let start = 0
  for (const [index, token] of tokens.entries()) {
    if (token.kind !== 'punct') continue
    const text = token.text
    if (text === '(' || text === '[' || text === '{') depth++
    else if (text === ')' || text === ']' || text === '}') depth = Math.max(0, depth - 1)
    else if (text === '<' && angles) angle++
    else if (text === '>' && angles) angle = Math.max(0, angle - 1)
    else if (text === ',' && depth === 0 && angle === 0) {
      parts.push(tokens.slice(start, index))
      start = index + 1
    }
  }
  if (start < tokens.length) parts.push(tokens.slice(start))
  return parts
}
