// Strings and template literals, each read as one token.
import {escape} from './escapes.ts'
import {TokenizeError, type Reader} from './reader.ts'

/** Reads the string the quote `quote` opens, returning its value. */
export function string(reader: Reader, quote: string): string {
  const line = reader.line
  reader.at++
  let value = ''
  for (;;) {
    const c = reader.chars[reader.at]
    if (c === undefined || c === '\n') throw new TokenizeError(`line ${line}: a string never ends`)
    else if (c === quote) {
      reader.at++
      return value
    } else if (c === '\\') value += escape(reader) ?? ''
    else {
      value += c
      reader.at++
    }
  }
}

/** Reads the template literal at the backtick: its value when it has no substitutions. */
export function template(reader: Reader): {value: string | undefined} {
  const line = reader.line
  reader.at++
  let value = ''
  let substitutions = false
  // Only the outermost literal's parts are kept: a nested one is inside a substitution, kept as written.
  const kept = reader.outer === 0 ? reader.parts : undefined
  for (;;) {
    const c = reader.chars[reader.at]
    if (c === undefined) throw new TokenizeError(`line ${line}: a template literal never ends`)
    else if (c === '`') {
      reader.at++
      kept?.texts.push(value)
      return {value: substitutions ? undefined : value}
    } else if (c === '\\') value += escape(reader) ?? ''
    else if (c === '$' && reader.chars[reader.at + 1] === '{') {
      substitutions = true
      reader.at += 2
      const start = reader.at
      reader.substitution()
      if (kept) {
        kept.texts.push(value)
        value = ''
        kept.substitutions.push(reader.chars.slice(start, reader.at - 1).join(''))
      }
    } else {
      if (c === '\n') reader.line++
      value += c
      reader.at++
    }
  }
}
