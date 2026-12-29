// The functions a file declares by name, and their bodies: a call to a method inside a function of the same name is an
// implementation forwarding it (NestJS's own `setGlobalPrefix(prefix) { this.config.setGlobalPrefix(prefix) }`), not a
// use of it.
import {HEADS} from '../constants.ts'
import {is, isWord, type Token} from '../lexer.ts'
import {closing} from '../syntax.ts'
import {assigned} from './assigned.ts'
import {breaksAfter} from './breaks.ts'
import {returnTypeEnd, typeListStart} from './headers.ts'
import type {FunctionDeclaration} from './types.ts'
import {itemAt} from '../items.ts'

/** The functions `tokens` declare by name. */
export function functions(tokens: readonly Token[]): FunctionDeclaration[] {
  const found: FunctionDeclaration[] = []
  const add = (start: number, arrow: boolean, from: number) => {
    // An unnamed function's body is never searched for its end.
    const name = declared(tokens, start, arrow)
    const range = name === undefined ? undefined : body(tokens, from)
    if (name !== undefined && range) found.push({name, body: range})
  }
  for (const [at, token] of tokens.entries()) {
    if (token.kind === 'ident' && is(tokens[at + 1], '=>')) {
      // `prefix => …`: one parameter without parentheses.
      add(at, true, at + 1)
      continue
    }
    if (!is(token, '(')) continue
    const close = closing(tokens, at)
    if (close === undefined) continue
    // A generic function's name comes before its type parameters: `configure<T>(`.
    const head = typeListStart(tokens, at)
    const returns = returnTypeEnd(tokens, close + 1)
    const arrow = is(tokens[returns], '=>')
    if (arrow || is(tokens[returns], '{')) add(head, arrow, returns)
  }
  return found
}

/**
 * The tokens of a function's body that starts at `from` (after its parameters and return type): a block, or an arrow
 * function's expression, which ends at the first `,`, `;` or closing bracket outside its own brackets, or at a line
 * break where automatic semicolon insertion ends the statement.
 */
function body(tokens: readonly Token[], from: number): {start: number; end: number} | undefined {
  const block = (open: number) => {
    const close = closing(tokens, open)
    return close === undefined ? undefined : {start: open, end: close + 1}
  }
  const token = tokens[from]
  if (!token) return undefined
  else if (is(token, '{')) return block(from)
  else if (!is(token, '=>')) return undefined
  const start = from + 1
  if (is(tokens[start], '{')) return block(start)
  let at = start
  for (let current = tokens[at]; current; current = tokens[at]) {
    if (at > start && breaksAfter(itemAt(tokens, at - 1), current)) break
    const close = closing(tokens, at)
    if (close !== undefined) {
      at = close + 1
      continue
    }
    if (current.kind === 'punct' && [',', ';', ')', ']', '}'].includes(current.text)) break
    at++
  }
  return {start, end: at}
}

/**
 * The name of the function whose parameters start at `start`: `name` in `function name(` and a method's `name(` (for a
 * block body, not an arrow), and the binding in `name = (…) =>`, `name: Type = (…) =>`, `name: (…) =>` and
 * `name = function apply(…)` (rather than the expression's own name), `async` allowed before the parameters or
 * `function`.
 */
function declared(tokens: readonly Token[], start: number, arrow: boolean): string | undefined {
  let at = start - 1
  if (at < 0) return undefined
  const before = itemAt(tokens, at)
  const named = !arrow && before.kind === 'ident' && !HEADS.includes(before.text) && !isWord(before, 'async')
  const own = named ? before.text : undefined
  const expression = (index: number) => index > 0 && isWord(tokens[index - 1], 'function')
  if (own !== undefined && !expression(at)) return own
  // Past `function` and `async` to what comes before them, the declaration's own name when nothing does.
  if (own !== undefined || (!arrow && isWord(before, 'function'))) {
    const keyword = at - (own === undefined ? 0 : 1)
    if (keyword === 0) return own
    at = keyword - 1
  }
  if (isWord(tokens[at], 'async')) {
    if (at === 0) return own
    at--
  }
  if (is(tokens[at], '=')) {
    const binding = assigned(tokens, at + 1)
    return binding === undefined ? own : binding.slice(binding.lastIndexOf('.') + 1)
  }
  const name = at > 0 ? tokens[at - 1] : undefined
  const property = is(tokens[at], ':') && name?.kind === 'ident'
  if (property) return name.text
  else return own
}
