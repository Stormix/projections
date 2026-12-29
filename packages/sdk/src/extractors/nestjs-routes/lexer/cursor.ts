// The tokenizer's position, and what it reads past: white space, comments, a shebang, numbers and punctuation.
import {LONGEST_OPERATOR} from '../constants.ts'
import {TokenizeError} from './reader.ts'
import {ASCII_ALPHANUMERIC, whiteSpace} from './characters.ts'

/** Operators read as one token, longest first. */
const OPERATORS = ['...', '===', '!==', '=>', '?.', '++', '--', '&&', '||', '??', '==', '!=', '<=', '>=', '**', '::']

/** The characters being read, and where in them the tokenizer is. */
export class Cursor {
  readonly chars: string[]
  at = 0
  line = 1
  spaced = false

  constructor(source: string) {
    this.chars = Array.from(source)
  }

  peek(ahead: number): string | undefined {
    return this.chars[this.at + ahead]
  }

  skipShebang(): void {
    if (this.peek(0) === '#' && this.peek(1) === '!') {
      while (this.peek(0) !== undefined && this.peek(0) !== '\n') this.at++
    }
  }

  /** Skips the whitespace or comment at `c`, if it is one. */
  skipSpace(c: string): boolean {
    const next = this.peek(1)
    let skipped = true
    if (c === '\n') {
      this.line++
      this.at++
    } else if (whiteSpace(c) || c === '\ufeff') this.at++
    else if (c === '/' && next === '/') this.skipLineComment()
    else if (c === '/' && next === '*') this.skipBlockComment()
    else skipped = false
    this.spaced ||= skipped
    return skipped
  }

  skipLineComment(): void {
    while (this.peek(0) !== undefined && this.peek(0) !== '\n') this.at++
  }

  skipBlockComment(): void {
    const line = this.line
    this.at += 2
    for (;;) {
      const c = this.peek(0)
      if (c === undefined) throw new TokenizeError(`line ${line}: a comment never ends`)
      else if (c === '*' && this.peek(1) === '/') {
        this.at += 2
        return
      } else if (c === '\n') this.line++
      this.at++
    }
  }

  number(): void {
    for (let c = this.peek(0); c !== undefined; c = this.peek(0)) {
      const previous = this.at > 0 ? this.chars[this.at - 1] : undefined
      const exponentSign = (c === '+' || c === '-') && (previous === 'e' || previous === 'E')
      if (!(ASCII_ALPHANUMERIC.test(c) || c === '_' || c === '.' || exponentSign)) break
      this.at++
    }
  }

  punct(): void {
    const rest = this.chars.slice(this.at, this.at + LONGEST_OPERATOR).join('')
    const operator = OPERATORS.find(candidate => rest.startsWith(candidate))
    this.at += operator === undefined ? 1 : operator.length
  }
}
