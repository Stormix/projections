// A decorator and a call's arguments, as the scanner reads them where it finds them.
import {is, type Token} from '../lexer.ts'
import {argumentsOf, closing, type Expr, writtenTokens} from '../syntax.ts'
import type {Decorator} from './types.ts'
import {itemAt} from '../items.ts'

/** The decorator at `at` (an `@`) and the index after it, or `undefined` when no name follows the `@`. */
export function decorator(tokens: readonly Token[], at: number): [Decorator, number] | undefined {
  let end = at + 1
  const first = tokens[end]
  if (first?.kind !== 'ident') return undefined
  let name = first.text
  end++
  for (let dot = tokens[end], part = tokens[end + 1]; is(dot, '.') && part?.kind === 'ident'; dot = tokens[end], part = tokens[end + 1]) {
    name += `.${part.text}`
    end += 2
  }
  // Only a called decorator has arguments to read; the tokenizer matched its parentheses, so this never searches.
  const close = is(tokens[end], '(') ? closing(tokens, end) : undefined
  let args: Expr[] | undefined
  if (close !== undefined) {
    args = argumentsOf(tokens.slice(end + 1, close))
    end = close + 1
  }
  return [{name, arguments: args, text: writtenTokens(tokens.slice(at, end)), line: itemAt(tokens, at).line}, end]
}

/** The arguments of a call whose parentheses open at `open`, and the index after them. */
export function callArguments(tokens: readonly Token[], open: number): [Expr[], number] | undefined {
  if (!is(tokens[open], '(')) return undefined
  const close = closing(tokens, open)
  if (close === undefined) return undefined
  return [argumentsOf(tokens.slice(open + 1, close)), close + 1]
}

/** Whether the token before `at` is a `.` or `?.`, making the token at `at` a member's name. */
export function member(tokens: readonly Token[], at: number): boolean {
  return at > 0 && (is(tokens[at - 1], '.') || is(tokens[at - 1], '?.'))
}
