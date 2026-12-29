// The name an expression is assigned to, which names a function expression or arrow function bound to it.
import {is, isWord, type Token} from '../lexer.ts'
import {itemAt} from '../items.ts'

/**
 * The name the expression starting at `start` is assigned to, an `await` before it allowed: `configure` in
 * `const configure: Configure = …` and `configure = …`, `this.configure` in `this.configure = …`.
 */
export function assigned(tokens: readonly Token[], start: number): string | undefined {
  let at = start - 1
  if (at < 0) return undefined
  if (isWord(tokens[at], 'await')) {
    at--
    if (at < 0) return undefined
  }
  if (!is(tokens[at], '=')) return undefined
  // A declaration's type annotation, `: INestApplication<Server>`, comes between its name and the `=`.
  let end = at
  let angle = 0
  for (let index = at - 1; index >= 0; index--) {
    const token = itemAt(tokens, index)
    if (is(token, '>')) angle++
    else if (is(token, '<')) angle = Math.max(0, angle - 1)
    else if (is(token, ':') && angle === 0) {
      end = index
      break
    } else if (angle === 0 && token.kind !== 'ident' && !is(token, '.') && !is(token, '|') && !is(token, '&')) break
  }
  let first = end - 1
  if (first < 0 || itemAt(tokens, first).kind !== 'ident') return undefined
  while (first >= 2 && is(tokens[first - 1], '.') && itemAt(tokens, first - 2).kind === 'ident') first -= 2
  const member = first > 0 && (is(tokens[first - 1], '.') || is(tokens[first - 1], '?.'))
  const declared = first > 0 && ['const', 'let', 'var'].some(word => isWord(tokens[first - 1], word))
  if (member || (end < at && !declared)) return undefined
  return tokens
    .slice(first, end)
    .filter(token => token.kind === 'ident')
    .map(token => token.text)
    .join('.')
}
