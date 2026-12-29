// The order a tsconfig's `compilerOptions.paths` patterns are written in, read from its JSON's structure.

/** Reads JSON text's structure, to find keys in the order they are written. */
class Keys {
  readonly #text: string
  #at = 0

  constructor(text: string) {
    this.#text = text
  }

  #space(): void {
    while (/[ \t\n\r]/u.test(this.#text.charAt(this.#at))) this.#at++
  }

  #expect(character: string): void {
    this.#space()
    if (this.#text.charAt(this.#at) !== character) throw new SyntaxError(`expected ${character}`)
    this.#at++
  }

  /** A string's value. */
  #string(): string {
    this.#space()
    const start = this.#at
    this.#expect('"')
    for (let character = this.#text.charAt(this.#at); character !== '"'; character = this.#text.charAt(this.#at)) {
      if (!character) throw new SyntaxError('unterminated string')
      this.#at += character === '\\' ? 2 : 1
    }
    this.#at++
    const value: unknown = JSON.parse(this.#text.slice(start, this.#at))
    if (typeof value !== 'string') throw new SyntaxError('expected a string')
    return value
  }

  /** Skips a value. */
  #skip(): void {
    this.#space()
    const character = this.#text.charAt(this.#at)
    if (character === '"') this.#string()
    else if (character === '{') this.#object([])
    else if (character === '[') {
      this.#at++
      this.#space()
      if (this.#text.charAt(this.#at) === ']') {
        this.#at++
        return
      }
      for (;;) {
        this.#skip()
        this.#space()
        if (this.#text.charAt(this.#at) === ']') break
        this.#expect(',')
      }
      this.#at++
    } else {
      const end = /^[\w.+-]+/u.exec(this.#text.slice(this.#at))
      if (!end) throw new SyntaxError('expected a value')
      this.#at += end[0].length
    }
  }

  /**
   * Reads the object here: the keys, in order, of the object the keys `path` holds lead to from it (the last such
   * object, as a later key wins), every key when `path` is empty, or none when they lead nowhere.
   */
  #object(path: readonly string[]): string[] {
    this.#expect('{')
    let keys: string[] = []
    this.#space()
    if (this.#text.charAt(this.#at) === '}') {
      this.#at++
      return keys
    }
    for (;;) {
      const key = this.#string()
      this.#expect(':')
      const [first, ...rest] = path
      this.#space()
      if (first === undefined) {
        this.#skip()
        keys.push(key)
      } else if (key === first && this.#text.charAt(this.#at) === '{') keys = this.#object(rest)
      else if (key === first) throw new SyntaxError('expected an object')
      else this.#skip()
      this.#space()
      if (this.#text.charAt(this.#at) === '}') break
      this.#expect(',')
    }
    this.#at++
    return keys
  }

  /** The keys, in order, of `compilerOptions.paths`. */
  paths(): string[] {
    this.#space()
    if (this.#text.charAt(this.#at) !== '{') throw new SyntaxError('expected an object')
    return this.#object(['compilerOptions', 'paths'])
  }
}

/**
 * The patterns of the tsconfig `json`'s `compilerOptions.paths` in the order written, which TypeScript breaks ties
 * between equally specific patterns by: empty when it has none or they can't be read.
 */
export function pathOrder(json: string): string[] {
  try {
    return new Keys(json).paths()
  } catch {
    return []
  }
}
