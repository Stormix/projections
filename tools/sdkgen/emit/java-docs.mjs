// Javadoc for the Java SDK's generated files: a schema's or the contract's description as a `/** … */` comment, wrapped
// as the repository's comments are, with HTML's and Javadoc's special characters escaped and Markdown's `code` as
// <code>code</code>.
import {commented} from '../contract.mjs'

/**
 * `text` as Javadoc's HTML: `&`, `<`, `>` and `@` (a block tag) as entities, a backslash as one too (Java reads `\u` as
 * a Unicode escape even in a comment), `*` followed by `/` split so it never ends the comment, and Markdown's `code` as
 * <code>code</code>.
 */
export const html = text =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('@', '&#64;')
    .replaceAll('\\', '&#92;')
    .replaceAll('*/', '*&#47;')
    .replaceAll(/\x60([^\x60]+)\x60/gu, '<code>$1</code>')

/** The widest a generated comment line is, as the repository's own code wraps them. */
const COMMENT_WIDTH = 120

/** `text` as a Javadoc comment at `indent`: on one line when it fits, else wrapped. */
export function javadoc(text, indent) {
  const one = `${indent}/** ${html(text)} */`
  if (one.length <= COMMENT_WIDTH) return [one]
  return [`${indent}/**`, ...commented(html(text), `${indent} * `), `${indent} */`]
}
