// What the PHP SDK's generated files are written with: a description as a PHPDoc comment, wrapped as the repository's
// comments are, and a string as a PHP literal.
import {commented} from '../contract.mjs'

/** The widest a generated line is, as the repository's own code wraps them. */
const LINE_WIDTH = 120

/** `text` as PHPDoc's text: `*` followed by `/` split so it never ends the comment, and `@` kept from starting a tag. */
const docText = text => text.replaceAll('*/', '*&#47;').replaceAll('@', '&#64;')

/** `text` as a PHPDoc comment at `indent`, on one line when it fits, else wrapped; `tags` (`@var string`) follow it. */
export function phpdoc(text, indent, tags = []) {
  const one = `${indent}/** ${docText(text)} */`
  if (!tags.length && one.length <= LINE_WIDTH) return [one]
  return [
    `${indent}/**`,
    ...commented(docText(text), `${indent} * `),
    ...(tags.length ? [`${indent} *`, ...tags.map(tag => `${indent} * ${tag}`)] : []),
    `${indent} */`,
  ]
}

/**
 * `text` as a PHP string literal: single-quoted, so nothing in it is interpolated or read as an escape but `\\` and
 * `\'`, and its characters written as they are, in the file's UTF-8.
 */
export const phpString = text => `'${text.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`
