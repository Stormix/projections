// A class's header and body: its name, its `extends` clause, and the methods its body declares.
import {is, isWord, type Token} from '../lexer.ts'
import {closing, skipAngles, writtenTokens} from '../syntax.ts'
import {methods} from './methods.ts'
import type {Class, Decorator} from './types.ts'
import {itemAt} from '../items.ts'

/** Words that begin another declaration, so a class header that reaches one has no body. */
const DECLARATIONS = new Set(['class', 'function', 'import', 'export', 'const', 'let', 'var', 'interface'])

/** The class whose `class` keyword is at `at`, with `decorators`, and the index after its body. */
export function classAt(tokens: readonly Token[], at: number, decorators: Decorator[]): [Class, number] {
  let index = at + 1
  const named = tokens[index]
  const hasName = named?.kind === 'ident' && named.text !== 'extends' && named.text !== 'implements'
  if (hasName) index++
  const read: Class = {
    name: hasName ? named.text : '',
    line: itemAt(tokens, at).line,
    decorators,
    methods: [],
    extends: undefined,
    moduleScope: false,
  }
  const open = body(tokens, index)
  if (open === undefined) return [read, index]
  read.extends = heritage(tokens.slice(Math.min(skipAngles(tokens, index), open), open))
  const close = closing(tokens, open)
  if (close === undefined) return [read, tokens.length]
  read.methods = methods(tokens.slice(open + 1, close))
  return [read, close + 1]
}

/** The `extends` clause among a class's heritage clauses, as written. */
function heritage(tokens: readonly Token[]): string | undefined {
  const found = tokens.findIndex(token => isWord(token, 'extends'))
  if (found < 0) return undefined
  const start = found + 1
  let angle = 0
  let index = start
  for (let token = tokens[index]; token; token = tokens[index]) {
    if (is(token, '(') || is(token, '[') || is(token, '{')) index = closing(tokens, index) ?? tokens.length
    else if (is(token, '<')) angle++
    else if (is(token, '>')) angle = Math.max(0, angle - 1)
    else if (angle === 0 && isWord(token, 'implements')) break
    index++
  }
  return writtenTokens(tokens.slice(start, Math.min(index, tokens.length)))
}

/**
 * The index of the `{` that opens the class body, past its type parameters (`const`, `in` and `out` ones included) and
 * heritage clauses; none when the header ends (a `;`, a `}`, a decorator or another declaration) first. Brackets are
 * skipped whole, so each token is visited at most once.
 */
function body(tokens: readonly Token[], from: number): number | undefined {
  let angle = 0
  for (let index = from; index < tokens.length; index++) {
    const token = itemAt(tokens, index)
    // `const` (like `in` and `out`, which begin nothing) may modify a type parameter: `class C<const T>`.
    const previous = index > 0 ? tokens[index - 1] : undefined
    const parameter = angle > 0 && isWord(token, 'const') && (is(previous, '<') || is(previous, ','))
    if (token.kind === 'ident' && DECLARATIONS.has(token.text) && !parameter) return undefined
    if (token.kind !== 'punct') continue
    const text = token.text
    if (text === '{' && angle === 0) return index
    else if (text === '(' || text === '[' || text === '{') {
      const close = closing(tokens, index)
      if (close === undefined) return undefined
      index = close
    } else if (text === '<') angle++
    else if (text === '>') angle = Math.max(0, angle - 1)
    else if ([';', '}', ')', ']', '@'].includes(text)) return undefined
  }
  return undefined
}
