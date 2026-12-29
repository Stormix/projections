// Where a method's body starts: past its return type, at the body's `{`, or at its `;` when it has none.
import {is, type Token} from '../lexer.ts'
import {itemAt} from '../items.ts'

/** Tokens after which a `{` begins an object type rather than a method's body. */
const TYPE_CONTINUES = [':', '|', '&', ',', '=>', '(', '<', '?']

/** Where a return type that starts at `from` ends: at the method's body `{`, its `;`, or the end of the class body. */
export function bodyStart(tokens: readonly Token[], from: number): number {
  let depth = 0
  let angle = 0
  for (let index = from; index < tokens.length; index++) {
    const token = itemAt(tokens, index)
    if (token.kind !== 'punct') continue
    const top = depth === 0 && angle === 0
    const afterType = index === from || TYPE_CONTINUES.some(text => is(tokens[index - 1], text))
    const text = token.text
    if ((text === '{' || text === ';') && top && !afterType) return index
    else if (text === ';' && top) return index
    else if (text === '(' || text === '[' || text === '{') depth++
    else if (text === ')' || text === ']' || text === '}') depth = Math.max(0, depth - 1)
    else if (text === '<') angle++
    else if (text === '>') angle = Math.max(0, angle - 1)
  }
  return tokens.length
}
