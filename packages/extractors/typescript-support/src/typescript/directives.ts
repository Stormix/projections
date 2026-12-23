// Where a source tells the compiler to ignore an error: a `// @ts-ignore` or `// @ts-expect-error` comment, which
// covers the next line that isn't blank or a `//` comment. Read from the compiler's own record of a file's comment
// directives, so an error is taken as ignored exactly where TypeScript ignores it.
import type ts from 'typescript'

/** A line holding only a `//` comment, which a directive reaches past to the line it covers. */
const LINE_COMMENT = /^\/\/.*$/u

/** The lines of each file a directive ends on, as the compiler records them. */
const directiveLines = new WeakMap<ts.SourceFile, ReadonlySet<number>>()

/** Whether a value is a text range, as the compiler records a comment directive's. */
function isRange(value: unknown): value is ts.TextRange {
  return typeof value === 'object' && value !== null && typeof Reflect.get(value, 'end') === 'number'
}

/** The lines the comment directives of a file end on. A compiler that records none gives none, so nothing is ignored. */
function linesOf(source: ts.SourceFile): ReadonlySet<number> {
  const known = directiveLines.get(source)
  if (known) return known
  const recorded: unknown = Reflect.get(source, 'commentDirectives')
  const lines = new Set<number>()
  for (const directive of Array.isArray(recorded) ? recorded : []) {
    const range: unknown = typeof directive === 'object' && directive !== null ? Reflect.get(directive, 'range') : undefined
    if (isRange(range)) lines.add(source.getLineAndCharacterOfPosition(range.end).line)
  }
  directiveLines.set(source, lines)
  return lines
}

/** Whether an error the compiler reports at `node` is one its source tells it to ignore (`@ts-ignore`, `@ts-expect-error`). */
export function ignoredAt(node: ts.Node): boolean {
  const source = node.getSourceFile()
  const lines = linesOf(source)
  if (!lines.size) return false
  const starts = source.getLineStarts()
  for (let line = source.getLineAndCharacterOfPosition(node.getStart(source)).line - 1; line >= 0; line--) {
    if (lines.has(line)) return true
    const text = source.text.slice(starts[line], starts[line + 1]).trim()
    if (text !== '' && !LINE_COMMENT.test(text)) return false
  }
  return false
}
