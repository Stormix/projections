// TypeScript's automatic semicolon insertion: whether a line break ends a statement.
import type {Token} from '../lexer.ts'

/** Tokens that end an expression, so a line break after one ends the statement unless the next line continues it. */
export function endsExpression(token: Token): boolean {
  if (token.kind === 'punct') return [')', ']', '}', '++', '--', '!'].includes(token.text)
  else return true
}

/** Tokens that continue the statement on the line before. */
export function continues(token: Token): boolean {
  if (token.kind === 'punct') return !['@', '*', '#', '{', '}', '++', '--', '!', '~'].includes(token.text)
  else if (token.kind === 'ident') return ['as', 'satisfies', 'instanceof', 'in'].includes(token.text)
  else return false
}

/** Whether a line break before `token`, after `previous`, ends the statement. */
export function breaksAfter(previous: Token, token: Token): boolean {
  return token.line > previous.line && endsExpression(previous) && !continues(token)
}
