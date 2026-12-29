// A function's header: the type parameters before its parameter list, and its return type.
import {MAX_TYPE_ARGUMENT_TOKENS} from '../constants.ts'
import {is, type Token} from '../lexer.ts'
import {closing, skipAngles} from '../syntax.ts'
import {itemAt} from '../items.ts'

/** The index of the `<` that opens the type parameters or arguments ending just before `open`, or `open` when none do. */
export function typeListStart(tokens: readonly Token[], open: number): number {
  if (!(open > 0 && is(tokens[open - 1], '>'))) return open
  let depth = 0
  for (let index = open - 1; index >= Math.max(0, open - MAX_TYPE_ARGUMENT_TOKENS); index--) {
    const token = itemAt(tokens, index)
    if (is(token, '>')) depth++
    else if (is(token, '<')) {
      depth--
      if (depth === 0) return skipAngles(tokens, index) === open ? index : open
    } else if (is(token, ';')) break
  }
  return open
}

/** The index past a return type annotation (`: Promise<void>`) starting at `from`, or `from` when there is none. */
export function returnTypeEnd(tokens: readonly Token[], from: number): number {
  if (!is(tokens[from], ':')) return from
  let at = from + 1
  for (let token = tokens[at]; token; token = tokens[at]) {
    const previous = tokens[at - 1]
    const objectType = is(token, '{') && ['|', '&', ':'].some(text => is(previous, text))
    if (token.kind === 'ident' || is(token, '.') || is(token, '|') || is(token, '&')) at++
    else if (is(token, '[') || objectType) {
      // A tuple, or an object type where a type starts: `: { ready: boolean }`.
      const close = closing(tokens, at)
      at = close === undefined ? tokens.length : close + 1
    } else if (is(token, '<') && skipAngles(tokens, at) > at) at = skipAngles(tokens, at)
    else break
  }
  return at
}
