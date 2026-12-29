// Text in the Ruby SDK's generated files: string literals and comments.
import {commented} from '../contract.mjs'

/**
 * `text` as a Ruby double-quoted string literal: JSON's escapes, which Ruby reads alike, with `#` escaped where it would
 * start an interpolation (`#{`, `#@`, `#$`). A lone surrogate, which no Ruby string literal holds, is an error.
 */
export function rubyString(text) {
  if (!text.isWellFormed()) throw new Error(`${JSON.stringify(text)} holds a lone surrogate, which a Ruby string literal can't`)
  return JSON.stringify(text).replaceAll(/#(?=[{@$])/gu, '\\#')
}

/** `text` as Ruby comment lines at `indent`, wrapped between words as the repository's comments are. */
export const rubyComment = (text, indent) => commented(text, `${indent}# `)
