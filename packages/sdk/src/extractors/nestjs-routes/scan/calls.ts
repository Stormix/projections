// A file's calls to the methods that configure a NestJS application.
import type {Token} from '../lexer.ts'
import {skipAngles, writtenTokens} from '../syntax.ts'
import {callArguments, member} from './decorators.ts'
import type {Call} from './types.ts'
import {itemAt} from '../items.ts'

/**
 * The methods whose calls `calls` records: `NestFactory.create`, `app.setGlobalPrefix`, `app.enableVersioning` and
 * `RouterModule.register`.
 */
export const CALLS: readonly string[] = ['create', 'setGlobalPrefix', 'enableVersioning', 'register']
/** Each call of a method `CALLS` names, through a member (`app.setGlobalPrefix(…)`), with its receiver's names. */
export function calls(tokens: readonly Token[]): Call[] {
  const found: Call[] = []
  for (const [at, token] of tokens.entries()) {
    if (token.kind !== 'ident' || !CALLS.includes(token.text) || at < 2) continue
    if (!member(tokens, at)) continue
    const read = callArguments(tokens, skipAngles(tokens, at + 1))
    if (!read) continue
    const [args, end] = read
    let start = at
    const names = [token.text]
    while (start >= 2 && member(tokens, start) && itemAt(tokens, start - 2).kind === 'ident') {
      start -= 2
      names.push(itemAt(tokens, start).text)
    }
    names.reverse()
    found.push({callee: names.join('.'), arguments: args, text: writtenTokens(tokens.slice(start, end)), line: token.line, at})
  }
  return found
}
