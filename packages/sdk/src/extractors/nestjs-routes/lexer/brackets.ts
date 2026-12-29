// The tokens read so far, each opening bracket recording where its closing one is.
import {MAX_NESTING} from '../constants.ts'
import {itemAt} from '../items.ts'
import {Cursor} from './cursor.ts'
import {TokenizeError} from './reader.ts'
import {is, isWord, type Token} from './tokens.ts'

/** Keywords whose parenthesized head a statement follows, so a `/` after its `)` starts a regular expression. */
const CONTROL = ['if', 'while', 'for', 'with']

/** The tokens read so far, and the brackets open among them. */
export class Brackets extends Cursor {
  tokens: Token[] = []
  /** The brackets open in `tokens`: each one's index, and whether it opens a control statement's head. */
  open: [number, boolean][] = []
  /** Whether the last token is the `)` that closes a control statement's head. */
  control = false
  /** How deep the enclosing template substitutions and their brackets nest. */
  outer = 0

  /** Adds `token`, matching brackets as they close. */
  push(token: Token): void {
    const index = this.tokens.length
    this.control = false
    if (token.kind === 'punct') {
      if (token.text === '(' || token.text === '[' || token.text === '{') {
        if (this.outer + this.open.length >= MAX_NESTING) {
          throw new TokenizeError(`line ${token.line}: brackets nest deeper than ${MAX_NESTING}`)
        }
        const control = token.text === '(' && this.controlHead()
        this.open.push([index, control])
      } else if (token.text === ')' || token.text === ']' || token.text === '}') {
        const opened = this.open.pop()
        if (opened) {
          const [opener, control] = opened
          itemAt(this.tokens, opener).closer = index - opener
          this.control = control && token.text === ')'
        }
      }
    }
    this.tokens.push(token)
  }

  /** Whether a `(` here opens a control statement's head: the last token is `if`, `while`, `for` or `with`, and not a member's name. */
  controlHead(): boolean {
    const last = this.tokens.at(-1)
    const keyword = CONTROL.some(word => isWord(last, word))
    return keyword && !this.property(1)
  }

  /** Whether the token `back` from the end is a property's name (`obj.return`, `obj?.if`), which is never a keyword. */
  property(back: number): boolean {
    const index = this.tokens.length - (back + 1)
    const before = index >= 0 ? this.tokens[index] : undefined
    return is(before, '.') || is(before, '?.')
  }
}
