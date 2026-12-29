// A token of a source file, and the tests of what one is.

/** What a token is: an identifier or keyword (`#private` names included), a `'…'` or `"…"` string, a `` `…` `` template literal, a number, a `/…/flags` regular expression literal, or punctuation. */
export type Kind = 'ident' | 'str' | 'template' | 'number' | 'regex' | 'punct'

/** One token of a source file. */
export interface Token {
  readonly kind: Kind
  /** Its text, as written. */
  readonly text: string
  /** A string's value, or a template literal's when it has no substitutions. */
  readonly value: string | undefined
  /** The line it starts on, from 1. */
  readonly line: number
  /** Whether whitespace or a comment comes before it. */
  readonly spaced: boolean
  /**
   * For an opening bracket (`(`, `[` or `{`), how many tokens after it the bracket that closes it is; `undefined` when
   * nothing closes it.
   */
  closer: number | undefined
}

/** Whether `token` is the punctuation `text`. */
export function is(token: Token | undefined, text: string): boolean {
  return token?.kind === 'punct' && token.text === text
}

/** Whether `token` is the identifier or keyword `text`. */
export function isWord(token: Token | undefined, text: string): boolean {
  return token?.kind === 'ident' && token.text === text
}
