// What the literal readers read, a template literal's parts, and the error of a source that can't be tokenized.

/** A template literal's parts: the text around its substitutions, escapes read, and each substitution as written. */
export interface Template {
  /** The text before, between and after the substitutions: one more than there are substitutions. */
  readonly texts: string[]
  /** Each `${…}` substitution's code, as written. */
  readonly substitutions: string[]
}

/** The error of a source that can't be tokenized, naming its line. */
export class TokenizeError extends Error {}

/** What the literals are read from: the lexer's characters and position, and its substitutions. */
export interface Reader {
  readonly chars: readonly string[]
  at: number
  line: number
  /** How deep the enclosing template substitutions and their brackets nest. */
  readonly outer: number
  /** The parts of the outermost template literal, when `template` reads one. */
  readonly parts: Template | undefined
  /** Where a regular expression's body read from each position, in or out of a class, closes (or that it doesn't). */
  closes: Int32Array | undefined
  /** Reads a template literal's `${…}` substitution, past the `}` that closes it. */
  substitution: () => void
}
