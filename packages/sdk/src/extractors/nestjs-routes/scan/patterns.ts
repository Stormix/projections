// The names a destructuring pattern binds.
import {is, type Token} from '../lexer.ts'
import {closing} from '../syntax.ts'

/**
 * The names a destructuring pattern's `tokens` (inside its braces or brackets) binds, nested patterns' included: each
 * name a `,`, `=` or a pattern's end follows, so not a property a `:` renames (`{ key: name }`), a default value
 * (`{ x = PATH }`) or a computed key (`{ [key]: name }`).
 */
export function boundNames(tokens: readonly Token[]): Token[] {
  const names: Token[] = []
  let at = 0
  for (let token = tokens[at]; token; token = tokens[at]) {
    const close = closing(tokens, at)
    const computedKey = is(token, '[') && close !== undefined && is(tokens[close + 1], ':')
    if (is(token, '=')) {
      at = defaultEnd(tokens, at + 1)
      continue
    } else if (computedKey) {
      at = close + 2
      continue
    } else if (token.kind === 'ident' && binds(tokens[at + 1])) names.push(token)
    at++
  }
  return names
}

/** Whether a name `next` follows is bound: a `,`, `=` or a pattern's end, or nothing. */
function binds(next: Token | undefined): boolean {
  return next === undefined || [',', '=', '}', ']'].some(end => is(next, end))
}

/** Where a default value that starts at `from` ends: at the `,` or the pattern's end outside its brackets. */
function defaultEnd(tokens: readonly Token[], from: number): number {
  let at = from
  for (let token = tokens[at]; token; token = tokens[at]) {
    if ([',', '}', ']'].some(end => is(token, end))) return at
    const close = closing(tokens, at)
    at = close === undefined ? at + 1 : close + 1
  }
  return at
}
