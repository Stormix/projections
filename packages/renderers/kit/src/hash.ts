// Opaque hashes (a digest, a commit) as one token, and a word too long for a line cut short.
import {hashMinLength, hashShownLength} from './constants.js'
import {graphemeBoundaries} from './graphemes.js'

/**
 * A run of hexadecimal digits as long as a hash, with anything but a letter or digit either side of it: an opening
 * bracket or quote before it (`[6c41…`), and a separator (`…f5d24b,`) or a closing bracket or quote (`…f5d24b)`) after
 * it, which `hashRuns` starts and ends it inside too.
 */
const hashRun = new RegExp(`^[^\\p{L}\\p{N}]*[0-9a-f]{${hashMinLength},}[^\\p{L}\\p{N}]*$`, 'iu')
/** What comes before a hash's digits in its segment: an opening bracket or quote. */
const hashLeadRun = /^[^\p{L}\p{N}]*/u

/** How many characters of a hash's segment (`isOpaqueHash`) come before its digits, which a cut hash still shows. */
export function hashLead(segment: string): number {
  return hashLeadRun.exec(segment.trim())?.[0].length ?? 0
}

/**
 * The hash rule: whether a segment of text (`textSegments`) is an opaque hash (a SHA-256 digest, a Git commit), at
 * least `hashMinLength` hexadecimal digits. A hash is one token: it never breaks inside, and takes a line of its own
 * when it doesn't fit after what comes before it; only one too long even for a line of its own is cut, at a stable
 * length (`hashShownLength` digits, its start, which identifies it), not wherever the line ends.
 */
export function isOpaqueHash(segment: string): boolean {
  return hashRun.test(segment.trim())
}

const hexDigit = /[0-9a-f]/iu
/** A letter or digit: next to a run of hexadecimal digits, part of the same word, so the run is not a hash. */
const wordCharacter = /[\p{L}\p{N}]/u

/**
 * The opaque hashes in `text` (the hash rule), as `[start, end)` ranges in order: each whole run of `hashMinLength` or
 * more hexadecimal digits, with no letter or digit either side. `textBreaks` breaks nowhere inside one, so a hash that
 * mixes cases (`aAbB…`) is one segment that `isOpaqueHash` recognises, not a camelCase name split at its capitals.
 */
export function hashRuns(text: string): [number, number][] {
  const runs: [number, number][] = []
  let index = 0
  while (index < text.length) {
    if (!hexDigit.test(text.charAt(index))) {
      index++
      continue
    }
    const start = index
    while (index < text.length && hexDigit.test(text.charAt(index))) index++
    const whole = !wordCharacter.test(text.charAt(start - 1)) && !wordCharacter.test(text.charAt(index))
    if (whole && index - start >= hashMinLength) runs.push([start, index])
  }
  return runs
}

/**
 * Whether a line may break at an index of `text` as far as its hashes go (`hashRuns`): anywhere but inside one. Ask in
 * increasing order of index, as `textBreaks` lists them: it resumes from the hash it last looked at.
 */
export function outsideHashes(text: string): (index: number) => boolean {
  const runs = hashRuns(text)
  let next = 0
  return index => {
    let run = runs[next]
    while (run && run[1] <= index) {
      next += 1
      run = runs[next]
    }
    return !run || index <= run[0]
  }
}

/** The first break opportunity after `start`, if any. */
function nextBreak(breaks: readonly number[], start: number): number | undefined {
  return breaks.find(at => at > start)
}

/**
 * The line a word longer than a whole line (`room` characters) starts at `start`: cut with an ellipsis where the line
 * ends, or, a hash, at a stable start (`hashShownLength` digits after any bracket or quote it opens with, the hash
 * rule).
 */
export function cutToken(text: string, breaks: readonly number[], start: number, room: number): string {
  const segment = text.slice(start, nextBreak(breaks, start) ?? text.length)
  const shown = isOpaqueHash(segment) ? Math.min(hashLead(segment) + hashShownLength, room - 1) : room - 1
  return `${text.slice(start, start + Math.max(1, shown))}…`
}

/** Where a line that a word longer than a whole line starts at `start` ends inside that word, or -1 where it doesn't. */
export type TokenBreak = (breaks: readonly number[], start: number, room: number) => number

/**
 * Where, in the title `text` (`wrapTitle`), each line that a word longer than a whole line (`room` characters) starts at
 * `start` ends inside that word: at the last grapheme boundary that fits (at least one grapheme on), or nowhere (-1)
 * for a hash, which `cutToken` cuts at its stable start instead (the hash rule). The word is classified whole, from the
 * break before it, so what is left of a word once broken never reads as a hash. Lines come in order, so the title's
 * grapheme boundaries and breaks are each read once, with a cursor, and wrapping stays linear in its length.
 */
export function breakToken(text: string): TokenBreak {
  const end = Number.POSITIVE_INFINITY
  let boundaries: number[] | undefined
  let boundary = 0
  let segment = 0
  return (breaks, start, room) => {
    while ((breaks[segment] ?? end) <= start) segment++
    if (isOpaqueHash(text.slice(breaks[segment - 1] ?? 0, breaks[segment] ?? text.length))) return -1
    boundaries ??= graphemeBoundaries(text)
    while ((boundaries[boundary] ?? end) <= start) boundary++
    while ((boundaries[boundary + 1] ?? end) - start <= room) boundary++
    return boundaries[boundary] ?? -1
  }
}

/** No break (-1) inside a word longer than a line, which `wrapText` cuts there (`cutToken`). */
export const keepToken: TokenBreak = () => -1
