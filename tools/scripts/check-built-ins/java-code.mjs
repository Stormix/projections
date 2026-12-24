// Java source as code for the built-ins check (languages/java.mjs): its comments and literals blanked out (lengths and
// newlines kept), and what a file declares, imports and runs as tests, from text, without a toolchain.
import {closing} from './bodies.mjs'

/** Spaces for `text`, its newlines kept: what a comment or a literal's text leaves of itself in code. */
const blank = text => text.replaceAll(/[^\n]/gu, ' ')

/**
 * The index just past the literal whose delimiter (`"`, `'` or a text block's `"""`) is at `at`. An escaped character
 * never closes one, so a text block's `\"""` is text.
 */
function literalEnd(source, at) {
  const block = source.startsWith('"""', at)
  const delimiter = block ? '"""' : source[at]
  for (let index = at + delimiter.length; index < source.length; index++) {
    if (source[index] === '\\') index++
    else if (source.startsWith(delimiter, index)) return index + delimiter.length
    else if (!block && source[index] === '\n') return index + 1
  }
  return source.length
}

/** `source` with its comments and literals' text blanked out: a literal keeps its delimiters, so it is still one. */
export function javaCode(source) {
  let code = ''
  let at = 0
  while (at < source.length) {
    const two = source.slice(at, at + 2)
    if (two === '//' || two === '/*') {
      const end = two === '//' ? source.indexOf('\n', at) : source.indexOf('*/', at + 2) + 2
      const stop = end < 2 || end < at ? source.length : end
      code += blank(source.slice(at, stop))
      at = stop
    } else if (source[at] === '"' || source[at] === "'") {
      const end = literalEnd(source, at)
      const quote = source.startsWith('"""', at) ? '"""' : source[at]
      code +=
        quote +
        blank(source.slice(at + quote.length, end - quote.length)) +
        source.slice(Math.max(at + quote.length, end - quote.length), end)
      at = end
    } else {
      code += source[at]
      at++
    }
  }
  return code
}

/** The package `code` declares, or undefined for the default package. */
export const javaPackage = code => /^\s*package\s+([\w.]+)\s*;/mu.exec(code)?.[1]

/**
 * The imports of `code`: `{name, wildcard, isStatic}`, `name` the type, member or package (for a wildcard) imported. A
 * declaration starts a line or follows another's `;`.
 */
export const javaImports = code =>
  [...code.matchAll(/(?<=^|;)\s*import\s+(static\s+)?([\w.]+?)(\.\*)?\s*;/gmu)].map(([, isStatic, name, wildcard]) => ({
    name,
    wildcard: Boolean(wildcard),
    isStatic: Boolean(isStatic),
  }))

/** A type declaration: its keyword (`class`, `interface`, `@interface`, `enum` or `record`) and name, not a `.class` literal. */
const typeDeclaration = /(?<![\w.])(@\s*)?(class|interface|enum|record)\s+(\w+)/gu

/** What follows a record's name: its components (or its type parameters), from where the name ends. */
const recordHead = /\s*[(<]/uy

/** Kinds whose member types are public without saying so. */
const implicitlyPublic = new Set(['interface', '@interface'])

/**
 * The types `code` declares, in order: `{name, open, end, exported}`, `[open, end)` the body, and `exported` whether
 * code in another package can name it: declared public (or a member of an interface), in a type that's exported too.
 */
export function javaTypeDeclarations(code) {
  const types = []
  const enclosing = []
  for (const found of code.matchAll(typeDeclaration)) {
    const kind = `${found[1] ? '@' : ''}${found[2]}`
    const after = found.index + found[0].length
    // `record` is a keyword only before a record's components (or its type parameters).
    recordHead.lastIndex = after
    if (kind === 'record' && !recordHead.test(code)) continue
    const open = code.indexOf('{', after)
    if (open < 0) continue
    while (enclosing.length && enclosing.at(-1).end <= found.index) enclosing.pop()
    const outer = enclosing.at(-1)
    const boundary = Math.max(code.lastIndexOf(';', found.index), code.lastIndexOf('{', found.index), code.lastIndexOf('}', found.index))
    const declared = /\bpublic\b/u.test(code.slice(boundary + 1, found.index)) || implicitlyPublic.has(outer?.kind)
    const type = {name: found[3], kind, open, end: closing(code, open), exported: declared && (!outer || outer.exported)}
    types.push(type)
    enclosing.push(type)
  }
  return types
}

/** Whether code at `index` is in an exported type's body, its innermost type's: what another package can call. */
export const exportedAt = (types, index) => types.findLast(type => type.open < index && index < type.end)?.exported ?? false

/** A program's entry point: `public static void main(String[] …)` or `(String… …)`. */
export const programMain = /\bpublic\s+static\s+void\s+main\s*\(\s*(?:final\s+)?String\s*(?:\[\s*\]|\.\.\.)/u

/** The names of the top-level types `code` declares. */
export const javaTypes = code =>
  [
    ...code.matchAll(
      /^(?:\s*@\w+(?:\([^)]*\))?)*\s*(?:(?:public|final|abstract|sealed|non-sealed|strictfp)\s+)*(?:class|interface|record|enum)\s+(\w+)/gmu,
    ),
  ].map(([, name]) => name)

/** Words that come before `(` in a statement, never a method's name. */
const statements = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'new', 'throw', 'else', 'synchronized', 'try', 'case'])

/** What may follow a method's parameters before its body: nothing, or what it `throws`. */
const beforeBody = /^\s*(?:throws\b[^;{}()=]*)?$/u

/**
 * Each method in `code` with a body: `{name, annotations, body, text}`, `annotations` the names before it (`Test`). A
 * method is a name and its parameters after a type (a word, `>` or `]`, then white space), then its body.
 */
export function javaMethods(code) {
  const methods = []
  for (const found of code.matchAll(/\b(\w+)\s*\(/gu)) {
    const name = found[1]
    const start = Math.max(code.lastIndexOf(';', found.index), code.lastIndexOf('{', found.index), code.lastIndexOf('}', found.index)) + 1
    const head = code.slice(start, found.index)
    const typed = head.trimEnd()
    const lastWord = /\w+$/u.exec(typed)?.[0]
    if (statements.has(name) || typed === head || !/[\w>\]]$/u.test(typed) || statements.has(lastWord)) continue
    const afterParameters = closing(code, found.index + found[0].length - 1)
    const open = code.indexOf('{', afterParameters)
    if (open < 0 || !beforeBody.test(code.slice(afterParameters, open))) continue
    const end = closing(code, open)
    const annotations = [...head.matchAll(/@([\w.]+)/gu)].map(([, annotation]) => annotation.split('.').at(-1))
    methods.push({name, annotations, body: code.slice(open, end), text: code.slice(start, end)})
  }
  return methods
}

/** Whether `text`, a method's signature and body, declares `name` itself: a parameter, a local or a lambda's. */
export const javaShadows = (text, name) => new RegExp(`(?:[\\w>\\]]\\s+|\\(\\s*|,\\s*)${name}\\s*(?:[=;,):]|->)`, 'u').test(text)

/** Every `.java` file under `directory` (repository-relative), recursively, through `repo`'s listings. */
export function javaSourcesUnder(repo, directory) {
  const files = (repo.list(directory) ?? []).filter(name => name.endsWith('.java')).map(name => `${directory}/${name}`)
  for (const child of repo.directories?.(directory) ?? []) files.push(...javaSourcesUnder(repo, `${directory}/${child}`))
  return files.toSorted()
}
