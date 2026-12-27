// Whether a single quote in a signature opens a string or writes a lifetime.

/**
 * What can come before a single-quoted string outside a generic (`= ''`, `Literal['a', 'b']`, `value: 'a,b'`, a union's
 * `| 'b'`): a lifetime follows anything else (`&'a`, `+ 'a`).
 */
const beforeString = /[=([{,:|]/u

/** What can come right before a generic's `<` (`Array<T>`, `f<T>`): an operator (`a < b`) follows a space. */
const generic = /[\p{L}\p{N}_$]/u

/** A string's prefix written against its quote: Python's `r'…'`, `b'…'`, `f'…'`, `rb'…'`, or Rust's byte `b'…'`. */
const prefix = /(?:^|[^\p{L}\p{N}_$])([rbfu]{1,2})$/iu

/** A character that continues a name: a quote right before one starts a lifetime (`'b` in `<'a, 'b>`), not a string's end. */
const continuesName = /[\p{L}\p{N}_$]/u

/** The last non-space character before `at`. */
function previousCharacter(text: string, at: number): string {
  let index = at - 1
  while (index >= 0 && /\s/u.test(text.charAt(index))) index--
  return text.charAt(index)
}

/**
 * Whether a `'` at `at` opens a string, closed by a `'` on its line that no name continues (so `'a, 'b` is two
 * lifetimes): at the text's start, after `=`, `|`, an opening bracket, or a `,` or `:` outside a generic, with or without a prefix written
 * against it (`r'a,b'`); or anywhere inside a generic (`Box<'a,b'>`). Anywhere else it is a lifetime (`&'a str`,
 * `<T: 'static>`).
 */
function opensString(text: string, at: number, innermost: string | undefined): boolean {
  const end = closingQuote(text, at)
  if (end === undefined || continuesName.test(text.charAt(end + 1))) return false
  if (innermost === '<') return true
  const written = prefix.exec(text.slice(0, at))?.[1] ?? ''
  const before = previousCharacter(text, at - written.length)
  return before === '' || beforeString.test(before)
}

/** Where the string a `'` at `at` opens closes: the next `'` on its line that no backslash escapes. */
function closingQuote(text: string, at: number): number | undefined {
  for (let index = at + 1; index < text.length; index++) {
    const character = text.charAt(index)
    if (character === '\n') return undefined
    if (character === '\\') index++
    else if (character === "'") return index
  }
  return undefined
}

/**
 * Where the double-quoted or backticked literal a quote at `at` opens closes: the next same quote no backslash escapes,
 * else the text's end.
 */
function closingLiteral(text: string, at: number): number {
  const quote = text.charAt(at)
  for (let index = at + 1; index < text.length; index++) {
    const character = text.charAt(index)
    if (character === '\\') index++
    else if (character === quote) return index
  }
  return text.length
}

/**
 * Which of a text's characters are in a single-quoted string (`opensString`) or a backticked literal, their quotes too: a
 * `,` or `;` there is part of a value (`'a,b'`, `` `a,b` ``), not a separator. A double-quoted literal, which the
 * tokenizer keeps whole, and a character a backslash escapes hold no single-quoted string (`"['a"`). Brackets are
 * followed only to tell a generic's lifetimes (`<'a, 'b>`) apart.
 */
export function quotedCharacters(text: string): boolean[] {
  const inside = Array.from({length: text.length}, () => false)
  const open: string[] = []
  for (let at = 0; at < text.length; at++) {
    const character = text.charAt(at)
    const end = character === "'" && opensString(text, at, open.at(-1)) ? closingQuote(text, at) : undefined
    if (end !== undefined) {
      inside.fill(true, at, end + 1)
      at = end
    } else if (character === '`') {
      const close = closingLiteral(text, at)
      inside.fill(true, at, close + 1)
      at = close
    } else if (character === '"') at = closingLiteral(text, at)
    else if (character === '\\') at++
    else if (character === '<') {
      if (generic.test(text.charAt(at - 1))) open.push(character)
    } else if ('([{'.includes(character)) open.push(character)
    else if (')]}'.includes(character) || (character === '>' && !'-='.includes(text.charAt(at - 1)))) open.pop()
  }
  return inside
}
