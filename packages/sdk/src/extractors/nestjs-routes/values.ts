// Paths built from static values, read without running anything: a string enum member (`ApiPath.Rest`), a `const`
// string, and a template literal made only of those, followed through the repository's own modules (relative imports,
// and its tsconfig's `paths` and `baseUrl`) at most `MAX_REFERENCES` references deep. Anything else (a call, a
// concatenation, an object's property, a numeric enum member, a package's export) stays computed.
import {ASSERTION_TOKENS, MAX_REFERENCES, MAX_VALUE_CHARS} from './constants.ts'
import {isWord, is, template, tokenize, type Token} from './lexer.ts'
import {scan, type Scanned} from './scan.ts'
import {expression, written} from './syntax.ts'
import {resolve, type Mapping, type Resolver} from './values/modules.ts'
import {local, lookup, seenKey, type Seen} from './values/scope.ts'

/** What the values reader reads: the revision's files, and its text. */
export interface Readable {
  /** The project's files. */
  files: () => string[]
  /** A UTF-8 file of the project, which throws when it can't be read. */
  readText: (path: string) => string
}

/** `tokens` without a last `as` type assertion: `'api' as const`. */
function withoutAssertion(tokens: readonly Token[]): readonly Token[] {
  const [word, kind] = tokens.slice(-ASSERTION_TOKENS)
  return tokens.length > ASSERTION_TOKENS && isWord(word, 'as') && kind?.kind === 'ident' ? tokens.slice(0, -ASSERTION_TOKENS) : tokens
}

/** The names of a name or member (`ApiPath.Rest`), or `undefined` for any other expression. */
function names(tokens: readonly Token[]): string[] | undefined {
  const found: string[] = []
  for (const [index, token] of tokens.entries()) {
    const name = index % 2 === 0
    if (name && token.kind === 'ident') found.push(token.text)
    else if (name || !is(token, '.')) return undefined
  }
  return found.length && tokens.length % 2 === 1 ? found : undefined
}

/** `text`'s tokens, or `undefined` when it can't be tokenized. */
function tokensOf(text: string): Token[] | undefined {
  try {
    return tokenize(text)
  } catch {
    return undefined
  }
}

/** Reads the static values the repository's modules declare. */
export class Values implements Resolver {
  readonly #revision: Readable
  readonly listed: ReadonlySet<string>
  readonly #read: ReadonlyMap<string, Scanned>
  readonly #imported = new Map<string, Scanned | undefined>()
  readonly mappings = new Map<string, Mapping | undefined>()
  readonly tsconfigs = new Map<string, readonly [number, Mapping | undefined]>()
  /**
   * The values found, by module and lookup (an enum member's sibling included), as a module's value never depends on
   * where it is read from: each with how many references deeper than its own lookup reading it went.
   */
  readonly #known = new Map<string, readonly [string, number]>()
  /** The deepest reference the lookups being made have gone to. */
  #deepest = 0

  /** A reader of the values in `revision`, reusing what the scan stage found in `files`. */
  constructor(revision: Readable, files: readonly {readonly path: string; readonly scanned: Scanned}[]) {
    this.#revision = revision
    this.listed = new Set(revision.files())
    this.#read = new Map(files.map(file => [file.path, file.scanned]))
  }

  /** A UTF-8 file of the revision, or `undefined` when it can't be read. */
  read(path: string): string | undefined {
    try {
      return this.#revision.readText(path)
    } catch {
      return undefined
    }
  }

  /** Records that a lookup reached `depth` references. */
  reached(depth: number): void {
    this.#deepest = Math.max(this.#deepest, depth)
  }

  /** The file the module specifier `specifier` in `file` names. */
  resolve(file: string, specifier: string): string | undefined {
    return resolve(this, file, specifier)
  }

  /**
   * The paths a path argument as written in `file` gives (`ApiPath.Rest`, `` `${PREFIX}/orders` ``, `['a', PREFIX]`),
   * when every one is built from static values.
   */
  paths(file: string, text: string): string[] | undefined {
    const tokens = tokensOf(text)
    if (!tokens) return undefined
    const parsed = expression(tokens)
    if (parsed.kind === 'array' && !parsed.items.length) return ['']
    const items = parsed.kind === 'array' ? parsed.items : [parsed]
    const found: string[] = []
    for (const item of items) {
      const value = this.value(file, written(item))
      if (value === undefined) return undefined
      found.push(value)
    }
    return found
  }

  /** The string the expression `text`, as written in `file`, is, when it is built from static values. */
  value(file: string, text: string): string | undefined {
    return this.evaluate(file, text, undefined, 0, new Set())
  }

  /**
   * The string `text` is in `file`, inside the enum `within` when it is a member's initializer (whose siblings it may
   * name), `depth` references in.
   */
  evaluate(file: string, text: string, within: string | undefined, depth: number, seen: Seen): string | undefined {
    const tokens = tokensOf(text)
    if (!tokens) return undefined
    const operand = withoutAssertion(tokens)
    const one = operand.length === 1 ? operand[0] : undefined
    if (one?.kind === 'str') return one.value
    else if (one?.kind === 'template' && one.value !== undefined) return one.value
    else if (one?.kind === 'template') return this.#template(file, one.text, within, depth, seen)
    const named = names(operand)
    if (named === undefined) return undefined
    else return this.#named(file, named, within, depth, seen)
  }

  /** The string the template literal `text` is in `file`, when each of its substitutions is built from static values. */
  #template(file: string, text: string, within: string | undefined, depth: number, seen: Seen): string | undefined {
    const parts = template(text)
    const first = parts?.texts[0]
    if (parts === undefined || first === undefined) return undefined
    let value = first
    for (const [index, substitution] of parts.substitutions.entries()) {
      const after = parts.texts[index + 1]
      if (after === undefined) break
      const part = this.evaluate(file, substitution, within, depth + 1, seen)
      if (part === undefined) return undefined
      if (Buffer.byteLength(value) + Buffer.byteLength(part) + Buffer.byteLength(after) > MAX_VALUE_CHARS) return undefined
      value += part + after
    }
    return value
  }

  /**
   * The value of the name or member `named` (`PREFIX`, `ApiPath.Rest`, `paths.ApiPath.Rest`) in `file`. A value found
   * before is reused `depth` references in where the references reading it took stay within `MAX_REFERENCES`, so each
   * is read once however often it's repeated; deeper in, it's read again, as some of those references may have been to
   * modules that didn't have it.
   */
  #named(file: string, named: readonly string[], within: string | undefined, depth: number, seen: Seen): string | undefined {
    const key = seenKey(file, lookup(named, within))
    const before = this.#known.get(key)
    if (before && depth + before[1] <= MAX_REFERENCES) {
      this.reached(depth + before[1])
      return before[0]
    }
    const outer = this.#deepest
    this.#deepest = depth
    const value = local(this, file, named, within, depth, new Set(seen))
    const height = this.#deepest - depth
    this.#deepest = Math.max(this.#deepest, outer)
    const known = this.#known.get(key)
    if (value !== undefined && (known === undefined || height < known[1])) this.#known.set(key, [value, height])
    return value
  }

  /** The declarations of the module at `path`: the files stage's, or read now, once. */
  module(path: string): Scanned | undefined {
    const read = this.#read.get(path)
    if (read) return read
    if (!this.#imported.has(path)) {
      const text = this.read(path)
      let scanned: Scanned | undefined
      try {
        scanned = text === undefined ? undefined : scan(text)
      } catch {
        scanned = undefined
      }
      this.#imported.set(path, scanned)
    }
    return this.#imported.get(path)
  }
}
