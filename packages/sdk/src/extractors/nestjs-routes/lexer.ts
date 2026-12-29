// A TypeScript tokenizer, enough to find decorators, classes and calls without the TypeScript compiler: it skips
// comments, and reads strings, template literals (with their substitutions) and regular expression literals as one
// token each, so a `@Get(` inside any of them is never read as a decorator. A template literal's substitutions are read
// as code (their regular expressions included) and discarded; `template` reads one literal's parts again when a path is
// built from it. Each opening bracket records where its closing one is, so the scanner never searches for it, and
// nesting deeper than `MAX_NESTING` is an error rather than a stack overflow. It reads characters (Unicode scalar
// values), not UTF-16 code units.
import {MAX_NESTING} from './constants.ts'
import {Brackets} from './lexer/brackets.ts'
import {ASCII_DIGIT, identPart, identStart} from './lexer/characters.ts'
import {string, template as templateLiteral} from './lexer/literals.ts'
import {TokenizeError, type Reader, type Template} from './lexer/reader.ts'
import {regex} from './lexer/regex.ts'
import type {Kind, Token} from './lexer/tokens.ts'

export {alphabetic, alphanumeric, whiteSpace} from './lexer/characters.ts'
export {TokenizeError} from './lexer/reader.ts'
export type {Template} from './lexer/reader.ts'
export {is, isWord} from './lexer/tokens.ts'
export type {Kind, Token} from './lexer/tokens.ts'

/** Keywords after which a `/` starts a regular expression rather than a division. */
const BEFORE_EXPRESSION = new Set([
  'return',
  'typeof',
  'instanceof',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'throw',
  'case',
  'do',
  'else',
  'yield',
  'await',
])

class Lexer extends Brackets implements Reader {
  /**
   * Where a regular expression's body read from each position, in or out of a `[…]` class, closes (or that it
   * doesn't): each position is read at most twice however many `/` try to start one, so scanning stays linear.
   */
  closes: Int32Array | undefined
  /** The parts of the outermost template literal, when `template` reads one. */
  parts: Template | undefined

  constructor(source: string, parts?: Template) {
    super(source)
    this.parts = parts
  }

  /** Reads tokens to the end, or, for a substitution (`substitution`), past the `}` that closes it. */
  run(substitution: boolean): void {
    const line = this.line
    for (let c = this.peek(0); c !== undefined; c = this.peek(0)) {
      if (this.skipSpace(c)) continue
      if (substitution && c === '}' && !this.open.length) {
        this.at++
        return
      }
      const start = this.at
      const tokenLine = this.line
      const spaced = this.spaced
      this.spaced = false
      const [kind, value] = this.token(c)
      const text = this.chars.slice(start, this.at).join('')
      this.push({kind, text, value, line: tokenLine, spaced, closer: undefined})
    }
    if (substitution) throw new TokenizeError(`line ${line}: a template literal's substitution never ends`)
  }

  /** Reads a template literal's `${…}` substitution, past the `}` that closes it, as code of its own whose tokens are discarded. */
  substitution(): void {
    const depth = this.outer + this.open.length + 1
    if (depth >= MAX_NESTING) throw new TokenizeError(`line ${this.line}: template literals nest deeper than ${MAX_NESTING}`)
    const {tokens, open, control, spaced, outer} = this
    this.tokens = []
    this.open = []
    this.control = false
    this.spaced = false
    this.outer = depth
    try {
      this.run(true)
    } finally {
      this.tokens = tokens
      this.open = open
      this.control = control
      this.spaced = spaced
      this.outer = outer
    }
  }

  /** Reads the token that starts with `c`: its kind, and its value when it is a string. */
  token(c: string): [Kind, string | undefined] {
    const next = this.peek(1)
    if (c === "'" || c === '"') return ['str', string(this, c)]
    else if (c === '`') return ['template', templateLiteral(this).value]
    else if (c === '/' && this.regexAllowed() && regex(this)) return ['regex', undefined]
    else if (ASCII_DIGIT.test(c) || (c === '.' && next !== undefined && ASCII_DIGIT.test(next))) {
      this.number()
      return ['number', undefined]
    } else if (identStart(c) || (c === '#' && identStart(next))) {
      this.at++
      while (identPart(this.peek(0))) this.at++
      return ['ident', undefined]
    } else {
      this.punct()
      return ['punct', undefined]
    }
  }

  /**
   * Whether a `/` here starts a regular expression: at the start, after an operator or opening bracket, or after a
   * keyword that an expression follows; not after a value, a closing bracket or `++` and `--`.
   */
  regexAllowed(): boolean {
    const last = this.tokens.at(-1)
    if (!last) return true
    else if (last.kind === 'punct' && last.text === ')') return this.control
    else if (last.kind === 'punct') return ![')', ']', '}', '++', '--'].includes(last.text)
    else if (last.kind === 'ident') return BEFORE_EXPRESSION.has(last.text) && !this.property(1)
    else return false
  }
}

/**
 * The tokens of `source`; a `TokenizeError` names the line of a string, template literal or comment that never ends, or
 * of brackets and substitutions nested deeper than `MAX_NESTING`.
 */
export function tokenize(source: string): Token[] {
  const lexer = new Lexer(source)
  lexer.skipShebang()
  lexer.run(false)
  return lexer.tokens
}

/** The parts of the template literal `text` is (a template token's text), or `undefined` when it is something else. */
export function template(text: string): Template | undefined {
  const lexer = new Lexer(text, {texts: [], substitutions: []})
  if (lexer.peek(0) !== '`') return undefined
  try {
    templateLiteral(lexer)
  } catch {
    return undefined
  }
  if (lexer.at !== lexer.chars.length) return undefined
  return lexer.parts
}
