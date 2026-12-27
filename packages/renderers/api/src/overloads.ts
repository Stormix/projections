// A signature's overloads: where one ends and the next begins.

import {quotedCharacters} from './single-quotes.js'

/** One overload of a signature (`f(a: string): string; f(a: number): number`), with the separator before it. */
export interface Overload {
  text: string
  /** What separates it from the overload before it; empty for the first. */
  separator: string
}

/** What closes each bracket. */
const closers: Record<string, string> = {'(': ')', '[': ']', '{': '}', '<': '>'}
/** What can come right before a generic's `<` (`Array<T>`, `f<T>`): an operator (`func < (lhs`, `<=`) follows a space. */
const generic = /[\p{L}\p{N}_$]/u

/**
 * A signature's overloads: the parts between `;` or line breaks outside brackets and double-quoted or backticked text
 * (an object type's members, `{ a: string; b: number }`, stay in their overload). A `<` opens a bracket only right
 * after a name, so a comparison operator's overload (`static func < (lhs: A, rhs: A) -> Bool`) closes none, and a `>`
 * closes only a `<`, so an arrow (`=>`, `->`) closes nothing. A single quote quotes where it opens a string rather than
 * a lifetime (`quotedCharacters`): `Literal['a;b']` is one overload, `&'a str` quotes nothing. One overload for a signature
 * without any.
 */
export function overloadsOf(signature: string): Overload[] {
  const quoted = quotedCharacters(signature)
  const overloads: Overload[] = []
  const open: string[] = []
  let quote = '',
    start = 0,
    separator = '',
    previous = ''
  for (const match of signature.matchAll(/\\.|[;\n]\s*|[\s\S]/gu)) {
    const [text] = match
    const character = text[0] ?? ''
    if (quoted[match.index]) {
      // A single-quoted string's characters are its value: they open, close and separate nothing.
      previous = character
      continue
    }
    if (quote) {
      if (character === quote) quote = ''
    } else if (character === '"' || character === '`') quote = character
    else if (character === '<' ? generic.test(previous) : character in closers && character !== '<') open.push(character)
    else if (character === '>') {
      if (open.at(-1) === '<' && previous !== '=' && previous !== '-') open.pop()
    } else if (character === ')' || character === ']' || character === '}') {
      // Closes its own bracket, and any generic left open inside it.
      const at = open.findLastIndex(bracket => closers[bracket] === character)
      if (at >= 0) open.length = at
    } else if (!open.length && (character === ';' || character === '\n') && match.index + text.length < signature.length) {
      overloads.push({text: signature.slice(start, match.index), separator})
      separator = text
      start = match.index + text.length
    }
    previous = text.at(-1) ?? ''
  }
  overloads.push({text: signature.slice(start), separator})
  return overloads
}
