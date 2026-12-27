// Where an inline diff's removed text and the added text after it would read as one (`touchingReplacement`), so the
// kit's `ReplacedBy` mark goes between them.

const startsWithSpace = /^\s/u
const endsWithSpace = /\s$/u

/**
 * Whether removed text drawn straight before the added text that replaces it would touch it: both have text, and
 * neither has white space where they meet. Drawn as they are, the two then read as one token, whatever marks them
 * (`20` replaced by `25` as `2025`, `u32` by `u8` as `u32u8`), so an inline diff draws the kit's `ReplacedBy` between
 * them. A space between them already reads as two.
 */
export function touchingReplacement(removed: string, added: string): boolean {
  if (!removed || !added) return false
  return !endsWithSpace.test(removed) && !startsWithSpace.test(added)
}
