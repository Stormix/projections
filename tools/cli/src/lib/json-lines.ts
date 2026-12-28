// Where each value in a JSON document starts, so a problem can name the line of the node it is about.

/** RFC 6901 escape of one key. */
const escapeKey = (key: string) => key.replaceAll('~', '~0').replaceAll('/', '~1')

/**
 * The line each value in JSON `text` starts on, by RFC 6901 pointer (`''` for the whole document), read from the text
 * itself rather than by searching it. `text` must be valid JSON.
 */
export function jsonLines(text: string): Map<string, number> {
  const lines = new Map<string, number>()
  let at = 0
  let line = 1
  const skipSpace = () => {
    while (/\s/u.test(text[at] ?? '')) {
      if (text[at] === '\n') line += 1
      at += 1
    }
  }
  const readString = (): string => {
    const start = at
    at += 1
    while (text[at] !== '"') {
      if (text[at] === '\\') at += 1
      at += 1
    }
    at += 1
    return String(JSON.parse(text.slice(start, at)))
  }
  const readValue = (pointer: string) => {
    skipSpace()
    lines.set(pointer, line)
    const open = text[at]
    if (open === '{' || open === '[') {
      const close = open === '{' ? '}' : ']'
      at += 1
      skipSpace()
      for (let index = 0; text[at] !== close; index += 1) {
        let key = String(index)
        if (open === '{') {
          key = readString()
          skipSpace()
          at += 1
        }
        readValue(`${pointer}/${escapeKey(key)}`)
        skipSpace()
        if (text[at] === ',') at += 1
        skipSpace()
      }
      at += 1
    } else if (open === '"') {
      readString()
    } else {
      while (at < text.length && !/[\s,\]}]/u.test(text[at] ?? '')) at += 1
    }
  }
  readValue('')
  return lines
}
