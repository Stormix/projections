// Python source with its comments and string literals blanked, for the built-ins check's Python readers (python.mjs),
// without an interpreter.

/**
 * `source` with every comment and string literal (docstrings, bytes and f-strings included) blanked to spaces, newlines
 * kept, so brackets, names and line numbers are code's. An f-string's replacement fields stay: they are code that runs.
 */
export function pythonCode(source) {
  let out = ''
  let at = 0
  while (at < source.length) {
    const character = source[at]
    if (character === '#') {
      const end = source.indexOf('\n', at)
      const stop = end < 0 ? source.length : end
      out += ' '.repeat(stop - at)
      at = stop
      continue
    }
    // A literal's prefix (`r`, `b`, `f`, `rb`…) and its quote; a name's last letters before a quote are no prefix.
    const literal = /^([bfru]{0,2})("""|'''|"|')/iu.exec(source.slice(at, at + 5))
    const startsName = /\w/u.test(source[at - 1] ?? '')
    if (literal && !startsName && /f/iu.test(literal[1])) {
      const [text, end] = formatted(source, at + literal[0].length, literal[2], /r/iu.test(literal[1]))
      out += ' '.repeat(literal[0].length) + text + ' '.repeat(Math.min(source.length, end + literal[2].length) - end)
      at = Math.min(source.length, end + literal[2].length)
      continue
    }
    if (literal && !startsName) {
      const quote = literal[2]
      const raw = /r/iu.test(literal[1])
      let end = at + literal[0].length
      while (end < source.length && !source.startsWith(quote, end)) {
        if (source[end] === '\\' && !raw) end++
        else if (source[end] === '\\' && raw && source[end + 1] === quote[0]) end++
        if (quote.length === 1 && source[end] === '\n') break
        end++
      }
      end = Math.min(source.length, end + quote.length)
      out += source.slice(at, end).replaceAll(/[^\n]/gu, ' ')
      at = end
      continue
    }
    out += character
    at++
  }
  return out
}

/** `text` blanked to spaces, its newlines kept. */
const blank = text => text.replaceAll(/[^\n]/gu, ' ')

/**
 * An f-string's contents from `at` to its closing `quote`, as `[text, end]`: its literal text blanked and its
 * replacement fields (`{expression!r:spec}`) kept as code, their own strings blanked; `end` is where the quote starts.
 */
function formatted(source, at, quote, raw) {
  let text = ''
  let end = at
  while (end < source.length && !source.startsWith(quote, end)) {
    if (quote.length === 1 && source[end] === '\n') break
    if (source.startsWith('{{', end)) {
      text += '  '
      end += 2
    } else if (source[end] === '{') {
      const close = fieldEnd(source, end + 1, quote)
      text += ` ${pythonCode(source.slice(end + 1, close))}${close < source.length && source[close] === '}' ? ' ' : ''}`
      end = source[close] === '}' ? close + 1 : close
    } else {
      const step = source[end] === '\\' && (!raw || source[end + 1] === quote[0]) ? 2 : 1
      text += blank(source.slice(end, end + step))
      end += step
    }
  }
  return [text, end]
}

/** Where the replacement field starting at `at` ends: its `}`, past nested brackets and strings, or its f-string's end. */
function fieldEnd(source, at, quote) {
  let depth = 0
  let end = at
  while (end < source.length) {
    const character = source[end]
    if (depth === 0 && character === '}') return end
    if (source.startsWith(quote, end) || (quote.length === 1 && character === '\n')) return end
    if ('([{'.includes(character)) depth++
    else if (')]}'.includes(character)) depth--
    else if (character === '"' || character === "'") {
      const close = source.indexOf(character, end + 1)
      end = close < 0 ? source.length : close
    }
    end++
  }
  return end
}
