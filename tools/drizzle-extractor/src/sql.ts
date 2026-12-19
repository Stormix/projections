import type {Dialect} from './model.ts'

export function columnType(sql: string, declared: number) {
  let type = sql.trimEnd()
  let dimensions = declared
  while (type.endsWith('[]')) {
    type = type.slice(0, -'[]'.length).trimEnd()
    dimensions++
  }
  // Keep spaces inside MySQL enum literals when compacting numeric(8, 2).
  type = type.replaceAll(/'(?:''|[^'])*'|, +/gu, part => (part.startsWith(',') ? ',' : part))
  return {type, dimensions}
}

// Keep strings, dollar-quoted bodies and comments opaque when removing 0.x table qualifiers.
const tokens =
  /'(?:''|\\.|[^'\\])*'|\$(\w*)\$.*?\$\1\$|\/\*.*?\*\/|--[^\n]*|"(?:[^"]|"")*"|\x60(?:[^\x60]|\x60\x60)*\x60|[\p{L}_][\p{L}\p{N}_$]*|\S/gsu

export function unqualified(dialect: Dialect, table: string, sql: string): string {
  const quote = dialect === 'mysql' ? '`' : '"'
  const name = quote + table.replaceAll(quote, quote + quote) + quote
  if (!sql.includes(`${name}.`)) return sql
  const words = [...sql.matchAll(tokens)].filter(([word]) => !word.startsWith('/*') && !word.startsWith('--'))
  let start = 0
  let result = ''
  for (const [i, token] of words.entries()) {
    if (token[0] !== name || words[i - 1]?.[0] === '.') continue
    const dot = words.at(i + 1)
    if (dot?.[0] !== '.' || dot.index !== token.index + name.length) continue
    const column = i + 2
    if (!/^["\x60\p{L}_]/u.test(words.at(column)?.[0] ?? '') || words.at(column + 1)?.[0] === '.') continue
    result += sql.slice(start, token.index)
    start = dot.index + 1
  }
  return result + sql.slice(start)
}
