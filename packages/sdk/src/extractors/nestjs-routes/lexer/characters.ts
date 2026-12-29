// The classes of characters the tokenizer reads, and what an identifier starts with and holds.

const ALPHABETIC = /^\p{Alphabetic}$/u
const ALPHANUMERIC = /^[\p{Alphabetic}\p{N}]$/u
const WHITE_SPACE = /^\p{White_Space}$/u
export const ASCII_DIGIT = /^\d$/u
export const ASCII_ALPHANUMERIC = /^[0-9A-Za-z]$/u

/** Whether the character `c` is alphabetic, as Unicode's Alphabetic property says. */
export const alphabetic = (c: string | undefined): boolean => c !== undefined && ALPHABETIC.test(c)
/** Whether the character `c` is alphabetic or numeric. */
export const alphanumeric = (c: string | undefined): boolean => c !== undefined && ALPHANUMERIC.test(c)
/** Whether the character `c` is white space, as Unicode's White_Space property says. */
export const whiteSpace = (c: string | undefined): boolean => c !== undefined && WHITE_SPACE.test(c)

/** Whether the character `c` may start an identifier. */
export const identStart = (c: string | undefined): boolean => c === '_' || c === '$' || alphabetic(c)
/** Whether the character `c` may continue an identifier. */
export const identPart = (c: string | undefined): boolean => identStart(c) || alphanumeric(c) || c === '\u200c' || c === '\u200d'
