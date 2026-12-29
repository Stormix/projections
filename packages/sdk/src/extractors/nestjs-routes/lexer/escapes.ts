// Escape sequences in strings and template literals, read as Rust reads them.
import {FIRST_SURROGATE, HEX_ESCAPE_DIGITS, HEX_RADIX, LAST_SURROGATE, MAX_CODE_POINT, UNICODE_ESCAPE_DIGITS} from '../constants.ts'
import type {Reader} from './reader.ts'

const ASCII_HEX = /^[\da-f]$/iu
/** What Rust's `u32::from_str_radix(_, 16)` reads: hexadecimal digits, after an optional `+`. */
const HEX_NUMBER = /^\+?[\da-f]+$/iu
/** The escapes that stand for one character each. */
const SIMPLE_ESCAPES: ReadonlyMap<string, string> = new Map([
  ['n', '\n'],
  ['t', '\t'],
  ['r', '\r'],
  ['b', '\b'],
  ['f', '\f'],
  ['v', '\v'],
  ['0', '\0'],
])

/** The code the hexadecimal `digits` name, as Rust's `u32::from_str_radix(_, 16)` reads them, when they are a number. */
function hexCode(digits: string): number | undefined {
  if (!HEX_NUMBER.test(digits)) return undefined
  else return Number.parseInt(digits.replace(/^\+/u, ''), HEX_RADIX)
}

/** The character `code` is, as Rust's `char::from_u32` reads it: none for a surrogate or past the last code point. */
function character(code: number | undefined): string | undefined {
  if (code === undefined || code > MAX_CODE_POINT || (code >= FIRST_SURROGATE && code <= LAST_SURROGATE)) return undefined
  else return String.fromCodePoint(code)
}

/**
 * Reads the escape sequence at the backslash, returning the character it stands for (none for a line continuation).
 * Only what a path or name could hold matters, so an unknown escape stands for its character.
 */
export function escape(reader: Reader): string | undefined {
  reader.at++
  const c = reader.chars[reader.at]
  if (c === undefined) return undefined
  reader.at++
  const simple = SIMPLE_ESCAPES.get(c)
  if (simple !== undefined) return simple
  else if (c === 'x') return hex(reader, HEX_ESCAPE_DIGITS)
  else if (c === 'u' && reader.chars[reader.at] === '{') return braced(reader)
  else if (c === 'u') return hex(reader, UNICODE_ESCAPE_DIGITS)
  else if (c === '\r') {
    if (reader.chars[reader.at] === '\n') reader.at++
    reader.line++
    return undefined
  } else if (c === '\n' || c === '\u2028' || c === '\u2029') {
    reader.line++
    return undefined
  } else return c
}

/** Reads a `\u{…}` escape's braces and digits, after its `u`. */
function braced(reader: Reader): string | undefined {
  reader.at++
  let digits = ''
  for (let c = reader.chars[reader.at]; c !== undefined && ASCII_HEX.test(c); c = reader.chars[reader.at]) {
    digits += c
    reader.at++
  }
  if (reader.chars[reader.at] === '}') reader.at++
  return character(hexCode(digits))
}

/**
 * Reads `digits` hexadecimal digits when they are a number, and the character they name: none for a surrogate (half of
 * `\uD83D\uDE00`), whose digits are read all the same.
 */
function hex(reader: Reader, digits: number): string | undefined {
  if (reader.at + digits > reader.chars.length) return undefined
  const code = hexCode(reader.chars.slice(reader.at, reader.at + digits).join(''))
  if (code !== undefined) reader.at += digits
  return character(code)
}
