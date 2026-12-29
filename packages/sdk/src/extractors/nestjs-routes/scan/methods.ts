// A class body's methods, with their decorators, parameters and return types; properties are skipped.
import {is, isWord, type Token} from '../lexer.ts'
import {closing, skipAngles, split, writtenTokens} from '../syntax.ts'
import {bodyStart} from './bodies.ts'
import {decorator} from './decorators.ts'
import {propertyEnd} from './ends.ts'
import type {Decorator, Method, Parameter} from './types.ts'
import {itemAt} from '../items.ts'

/** Words that modify a member rather than name it, when a name follows them. */
const MODIFIERS = new Set([
  'public',
  'private',
  'protected',
  'static',
  'readonly',
  'async',
  'abstract',
  'override',
  'declare',
  'accessor',
  'get',
  'set',
  'export',
])

/** Whether `token` can begin a member's name. */
function startsName(token: Token | undefined): boolean {
  return token !== undefined && (['ident', 'str', 'number'].includes(token.kind) || is(token, '[') || is(token, '*'))
}

/** The methods of a class body. */
export function methods(tokens: readonly Token[]): Method[] {
  const found: Method[] = []
  let pending: Decorator[] = []
  let at = 0
  let isStatic = false
  while (at < tokens.length) {
    const token = itemAt(tokens, at)
    const read = is(token, '@') ? decorator(tokens, at) : undefined
    if (read) {
      pending.push(read[0])
      at = read[1]
      continue
    }
    if (isWord(token, 'static') && is(tokens[at + 1], '{')) {
      const close = closing(tokens, at + 1)
      at = close === undefined ? tokens.length : close + 1
      pending = []
      continue
    }
    if (token.kind === 'ident' && MODIFIERS.has(token.text) && startsName(tokens[at + 1])) {
      isStatic ||= token.text === 'static'
      at++
      continue
    }
    if (is(token, '*') || is(token, ';')) {
      at++
      continue
    }
    const memberName = name(tokens, at)
    if (!memberName) {
      pending = []
      isStatic = false
      at++
      continue
    }
    let index = memberName[1]
    if (is(tokens[index], '?') || is(tokens[index], '!')) index++
    index = skipAngles(tokens, index)
    const decorators = pending
    pending = []
    if (is(tokens[index], '(')) {
      const [method, next] = methodAt(tokens, index, memberName[0], token.line, decorators, isStatic)
      found.push(method)
      at = next
    } else at = propertyEnd(tokens, index)
    isStatic = false
  }
  return found
}

/** The member name at `at`, as written, and the index after it. */
function name(tokens: readonly Token[], at: number): [string, number] | undefined {
  const token = itemAt(tokens, at)
  if (token.kind === 'ident' || token.kind === 'number') return [token.text, at + 1]
  else if (token.kind === 'str') return [token.value ?? '', at + 1]
  else if (!is(token, '[')) return undefined
  const close = closing(tokens, at)
  if (close === undefined) return undefined
  else return [writtenTokens(tokens.slice(at, close + 1)), close + 1]
}

/** The method whose parameters open at `open`, and the index after its body (or its `;`). */
function methodAt(
  tokens: readonly Token[],
  open: number,
  methodName: string,
  line: number,
  decorators: Decorator[],
  isStatic: boolean,
): [Method, number] {
  const close = closing(tokens, open) ?? tokens.length
  const parameters = split(tokens.slice(Math.min(open + 1, close), close), true).map(parameter)
  let index = close + 1
  let returns: string | undefined
  if (is(tokens[index], ':')) {
    const start = bodyStart(tokens, index + 1)
    returns = writtenTokens(tokens.slice(index + 1, start))
    index = start
  }
  let next = index
  if (is(tokens[index], '{')) {
    const end = closing(tokens, index)
    next = end === undefined ? tokens.length : end + 1
  } else if (is(tokens[index], ';')) next = index + 1
  return [{name: methodName, line, decorators, parameters, returns, isStatic}, next]
}

/** A parameter: its decorators, then the rest as written. */
function parameter(tokens: readonly Token[]): Parameter {
  const decorators: Decorator[] = []
  let at = 0
  while (is(tokens[at], '@')) {
    const read = decorator(tokens, at)
    if (!read) break
    decorators.push(read[0])
    at = read[1]
  }
  return {decorators, text: writtenTokens(tokens.slice(Math.min(at, tokens.length)))}
}
