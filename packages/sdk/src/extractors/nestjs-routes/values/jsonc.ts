// tsconfig files' JSON, which allows comments and trailing commas, as plain JSON.
import {itemAt} from '../items.ts'
import {whiteSpace} from '../lexer.ts'

/** `text`, a tsconfig's JSON with comments and trailing commas, as plain JSON. */
export function plain(text: string): string {
  const characters = Array.from(text.startsWith('\ufeff') ? text.slice(1) : text)
  const kept: string[] = []
  let string = false
  for (let index = 0; index < characters.length; index++) {
    const character = itemAt(characters, index)
    const next = characters[index + 1]
    if (string) {
      kept.push(character)
      if (character === '\\' && next !== undefined) {
        kept.push(next)
        index++
      } else if (character === '"') string = false
    } else if (character === '/' && next === '/') {
      while (index + 1 < characters.length && characters[index + 1] !== '\n') index++
    } else if (character === '/' && next === '*') index = commentEnd(characters, index + 2)
    else {
      string = character === '"'
      kept.push(character)
    }
  }
  return withoutTrailingCommas(kept)
}

/** The index of the `/` that ends a block comment whose text starts at `from`, or the last index when none does. */
function commentEnd(characters: readonly string[], from: number): number {
  let previous = ' '
  for (let index = from; index < characters.length; index++) {
    if (previous === '*' && characters[index] === '/') return index
    previous = itemAt(characters, index)
  }
  return characters.length
}

/** The first character from `from` on that isn't whitespace, read in place. */
function nextVisible(characters: readonly string[], from: number): string | undefined {
  for (let index = from; index < characters.length; index++) {
    const character = itemAt(characters, index)
    if (!whiteSpace(character)) return character
  }
  return undefined
}

/** `characters` as text, without each comma before a closing bracket, past any whitespace: a trailing comma. */
function withoutTrailingCommas(characters: readonly string[]): string {
  let json = ''
  let string = false
  let escaped = false
  for (const [index, character] of characters.entries()) {
    if (string) {
      string = escaped || character !== '"'
      escaped = !escaped && character === '\\'
    } else if (character === '"') string = true
    else if (character === ',') {
      const next = nextVisible(characters, index + 1)
      if (next === '}' || next === ']') continue
    }
    json += character
  }
  return json
}
