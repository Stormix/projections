// Regular expression literals, read as one token with their flags.
import {REGEX_UNCLOSED} from '../constants.ts'
import type {Reader} from './reader.ts'

/** A position whose regular expression body's close isn't known yet. */
const UNKNOWN = -1

const ASCII_ALPHABETIC = /^[A-Za-z]$/u

/**
 * Reads the regular expression literal at the `/`, with its flags; false, reading nothing, when no `/` closes it on its
 * line, so the `/` is a division after all.
 */
export function regex(reader: Reader): boolean {
  const close = regexClose(reader, reader.at + 1)
  if (close === undefined) return false
  let at = close + 1
  while (at < reader.chars.length && ASCII_ALPHABETIC.test(reader.chars[at] ?? '')) at++
  reader.at = at
  return true
}

/**
 * Where the `/` that closes a regular expression's body starting at `from` is, outside `[…]` classes and escapes, on the
 * same line. Each position's answer, in or out of a class, is kept once found (it depends only on the text after it),
 * so a failed read from one `/` never stops a later `/` on the line from starting one, and each position is walked at
 * most twice in all.
 */
function regexClose(reader: Reader, from: number): number | undefined {
  const {chars} = reader
  reader.closes ??= new Int32Array(2 * (chars.length + 1)).fill(UNKNOWN)
  const closes = reader.closes
  const walked: number[] = []
  let at = from
  let inClass = false
  let found = REGEX_UNCLOSED
  for (;;) {
    const slot = 2 * Math.min(at, chars.length) + (inClass ? 1 : 0)
    const known = closes[slot] ?? UNKNOWN
    if (known !== UNKNOWN) {
      found = known
      break
    }
    walked.push(slot)
    const c = chars[at]
    const next = chars[at + 1]
    if (c === undefined || c === '\n' || (c === '\\' && (next === undefined || next === '\n'))) break
    else if (c === '\\') at++
    else if (c === '[') inClass = true
    else if (c === ']') inClass = false
    else if (c === '/' && !inClass) {
      found = at
      break
    }
    at++
  }
  for (const slot of walked) closes[slot] = found
  return found === REGEX_UNCLOSED ? undefined : found
}
