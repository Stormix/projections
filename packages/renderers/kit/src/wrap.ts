import {balancedWrapLimits, layoutEpsilon} from './constants.js'
import {breakToken, cutToken, keepToken, outsideHashes, type TokenBreak} from './hash.js'

export {isOpaqueHash} from './hash.js'

/**
 * Balanced wrapping for rows of items (pills, chips, tags): as few lines as
 * greedy wrapping needs at the available width, then lines as close to the
 * same width as possible, never with a later line longer than an earlier one.
 * Item order is kept. CSS `text-wrap: balance` works only on inline text and
 * doesn't promise a top-heavy result, so renderers place items with this.
 */
export interface BalancedWrap {
  /** Item indices on each line, in order. */
  lines: number[][]
  /** Each line's width: its items plus the gaps between them. */
  widths: number[]
}

const lineWidth = (widths: readonly number[], start: number, end: number, gap: number) => {
  let total = 0
  for (let index = start; index < end; index++) total += widths[index]!
  return total + gap * Math.max(0, end - start - 1)
}

/** Greedy left-to-right wrapping at `limit`: each line takes items while they fit. An item wider than `limit` gets a line of its own. */
export function greedyWrap(widths: readonly number[], gap: number, limit: number): number[][] {
  const lines: number[][] = []
  let line: number[] = []
  let used = 0
  widths.forEach((width, index) => {
    const next = line.length ? used + gap + width : width
    if (line.length && next > limit + layoutEpsilon) {
      lines.push(line)
      line = [index]
      used = width
    } else {
      line.push(index)
      used = next
    }
  })
  if (line.length) lines.push(line)
  return lines
}

const describe = (lines: number[][], widths: readonly number[], gap: number): BalancedWrap => ({
  lines,
  widths: lines.map(line => lineWidth(widths, line[0]!, line.at(-1)! + 1, gap)),
})

const topHeavy = (lineWidths: readonly number[]) =>
  lineWidths.every((width, index) => index === 0 || lineWidths[index - 1]! >= width - layoutEpsilon)

/**
 * Wraps `widths` (each item's width, in order) into as few lines as greedy
 * wrapping needs within `available`, then narrows the lines to the smallest
 * maximum width that still needs no more lines. Greedy filling at that width
 * keeps earlier lines at least as long as later ones; where it can't (an item
 * order that forces a longer last line), the break set with the smallest
 * widest line among the top-heavy ones is used, and if none is top-heavy,
 * the narrowest.
 */
export function balancedWrap(widths: readonly number[], gap: number, available: number): BalancedWrap {
  if (!widths.length) return {lines: [], widths: []}
  const greedy = greedyWrap(widths, gap, available)
  const count = greedy.length
  if (count === 1) return describe(greedy, widths, gap)
  // Every line width a break set can produce is a contiguous run's width: the smallest that still gives `count` lines is exact.
  const candidates = new Set<number>()
  const widest = Math.max(...widths)
  for (let start = 0; start < widths.length; start++) {
    for (let end = start + 1; end <= widths.length; end++) {
      const width = lineWidth(widths, start, end, gap)
      if (width >= widest - layoutEpsilon && width <= Math.max(available, widest) + layoutEpsilon) candidates.add(width)
    }
  }
  // Greedy line count only falls as the limit grows: binary search for the smallest candidate that keeps `count` lines.
  const sorted = [...candidates].toSorted((a, b) => a - b)
  let low = 0,
    high = sorted.length - 1,
    best = greedy
  while (low <= high) {
    const middle = (low + high) >> 1
    const lines = greedyWrap(widths, gap, sorted[middle]!)
    if (lines.length <= count) {
      best = lines
      high = middle - 1
    } else low = middle + 1
  }
  const balanced = describe(best, widths, gap)
  if (topHeavy(balanced.widths)) return balanced
  return breakSets(widths, gap, best.length, Math.max(available, widest)) ?? balanced
}

/** Every way to break `widths` into `count` lines no wider than `limit`: the top-heavy set with the narrowest widest line (then the most even), or the narrowest overall. */
function breakSets(widths: readonly number[], gap: number, count: number, limit: number): BalancedWrap | undefined {
  let heavy: BalancedWrap | undefined
  let any: BalancedWrap | undefined
  const score = (wrap: BalancedWrap) => [Math.max(...wrap.widths), wrap.widths[0]! - wrap.widths.at(-1)!] as const
  const better = (a: BalancedWrap, b: BalancedWrap | undefined) => {
    if (!b) return true
    const [aMax, aSpread] = score(a),
      [bMax, bSpread] = score(b)
    return aMax < bMax - layoutEpsilon || (Math.abs(aMax - bMax) <= layoutEpsilon && aSpread < bSpread - layoutEpsilon)
  }
  const visit = (start: number, lines: number[][]) => {
    if (lines.length === count - 1) {
      if (start >= widths.length) return
      const last = Array.from({length: widths.length - start}, (_, index) => start + index)
      const wrap = describe([...lines, last], widths, gap)
      if (wrap.widths.some(width => width > limit + layoutEpsilon && wrap.lines[wrap.widths.indexOf(width)]!.length > 1)) return
      if (topHeavy(wrap.widths) && better(wrap, heavy)) heavy = wrap
      if (better(wrap, any)) any = wrap
      return
    }
    for (let end = start + 1; end <= widths.length - (count - 1 - lines.length); end++) {
      if (lineWidth(widths, start, end, gap) > limit + layoutEpsilon && end - start > 1) break
      visit(end, [...lines, Array.from({length: end - start}, (_, index) => start + index)])
    }
  }
  // The search is exhaustive; keep it to rows a renderer actually wraps.
  if (widths.length > balancedWrapLimits.widths || count > balancedWrapLimits.lines) return undefined
  visit(0, [])
  return heavy ?? any
}

/** Characters a line may break after: separators inside identifiers and values, and spaces. */
const separators = /[_./\-,:\s]/u
const digit = /\p{N}/u
const lowerLetter = /\p{Ll}/u
const upper = /\p{Lu}/u
/** A decimal point or a version's dot between two digits (`3.11`), as three characters. */
const numberPoint = /^\p{N}\.\p{N}$/u
/** Two capitals, as an acronym ends. */
const acronymEnd = /^\p{Lu}{2}$/u
/** A bracket opening an argument list, index or generic, and what it opens after: a name or a closing bracket. */
const opening = /[([<]/u
const opened = /[\p{L}\p{N}$)\]>]/u
const closing = /[)\]]/u
const whitespace = /\s/u

/**
 * Whether the capital at `index` of `text` starts a word inside a camelCase or PascalCase name: after a lowercase
 * letter (`order|Service`); after a digit only where a lowercase letter follows it (`Base64|Encoder`, `v2|Beta`), since
 * a capital between digits is part of one code (`4C8P`, `UTF8`, `X509`); or as the last capital of an acronym of two or
 * more before a word (`HTTP|Server`, but `IClock` whole).
 */
function startsCamelWord(text: string, index: number): boolean {
  const previous = text.charAt(index - 1)
  const acronym = acronymEnd.test(text.slice(Math.max(0, index - 2), index))
  const wordFollows = lowerLetter.test(text.charAt(index + 1))
  return upper.test(text.charAt(index)) && (lowerLetter.test(previous) || ((digit.test(previous) || acronym) && wordFollows))
}

/**
 * Whether `index` of `text` falls just after the `.` inside a number or version (`3.|11`, `1.2.|3`): the dot is part of
 * one value there, not a separator between words, so a line never breaks after it.
 */
function insideNumber(text: string, index: number): boolean {
  return numberPoint.test(text.slice(Math.max(0, index - 2), index + 1))
}

/**
 * Where `text` may break across lines, as indices a new line may start at, in order: after a space or line break,
 * whatever follows it; after one of `, . _ / - :` (after a run of them, so `::` and `__` stay whole, never right
 * before a closing `)` or `]`, and never after the `.` inside a number or version such as `3.11`, `insideNumber`); before a capital that starts a word inside a camelCase or PascalCase identifier
 * (`order|Service`, `HTTP|Server`, `Base64|Encoder`, but `IClock` and a code such as `4C8P` whole), and before a
 * `(`, `[` or `<` that opens an argument list, index or generic after a name (`categorize|(transactions)`,
 * `List|<Order>`, `items|[0]`). Nowhere else: a line never breaks inside a word or an opaque hash (`hashRuns`, so
 * `aAbB…` is one hash, not a camelCase name), and a bracket stays with what it holds. The kit's `BreakableText` breaks HTML text the same way (see `textSegments`).
 */
export function textBreaks(text: string): number[] {
  const breaks: number[] = []
  for (let index = 1; index < text.length; index++) {
    const previous = text.charAt(index - 1),
      current = text.charAt(index)
    // After a separator, but not one right before a closing bracket (`f(a_)` stays whole); after a space or line break,
    // which ends a line anyway, a closing bracket may still start the next.
    const afterSeparator =
      separators.test(previous) &&
      !separators.test(current) &&
      !(closing.test(current) && !whitespace.test(previous)) &&
      !insideNumber(text, index)
    // After a space or line break, whatever follows (`a --flag`): a line may start with a separator there.
    const afterSpace = whitespace.test(previous) && !whitespace.test(current)
    const opens = opening.test(current) && opened.test(previous)
    const camel = startsCamelWord(text, index)
    if (afterSeparator || afterSpace || camel || opens) breaks.push(index)
  }
  // An opaque hash breaks nowhere inside (the hash rule).
  return breaks.filter(outsideHashes(text))
}

/** `text` split at its break opportunities (`textBreaks`): joined, the segments are `text`. Empty text is no segments. */
export function textSegments(text: string): string[] {
  const segments: string[] = []
  let start = 0
  for (const index of textBreaks(text)) {
    segments.push(text.slice(start, index))
    start = index
  }
  if (start < text.length) segments.push(text.slice(start))
  return segments
}

/**
 * Data text on lines of at most `limit` characters, broken only where `textBreaks` allows: words and identifier
 * segments fill each line (`aws_cloudwatch_metric_alarm` reads `aws_cloudwatch_metric_` then `alarm`, and
 * `OrderFulfillmentService` `OrderFulfillment` then `Service`), and spaces at a break stay at the end of their line,
 * not counted against the limit. A line never breaks inside a word: a segment longer than a whole line is cut there
 * with an ellipsis and the text ends (a title breaks it instead, `wrapTitle`), so show the whole text where the reader
 * can find it (a tooltip, the details).
 * Otherwise nothing is dropped and joining the lines gives the text back (`wrapCut` says which). An empty text is one
 * empty line.
 */
export function wrapText(text: string, limit: number): string[] {
  return wrapLines(text, limit, keepToken)
}

/**
 * A title on lines of at most `limit` characters, as `wrapText` wraps data text, except that a segment longer than a
 * whole line (the first word of `tracingpoliciesnamespaced.cilium.io`) breaks inside itself where its line ends, and
 * the title goes on wrapping after it, so it keeps the rest (`cilium.io`) rather than ending in an ellipsis: a title is
 * read whole, and its lines are cut only past their most (`cardLabelLines`). An opaque hash is still cut at its stable
 * length, ending the text (the hash rule), and a line never splits a grapheme. Joining the lines gives the text back
 * unless a hash was cut (`wrapCut`).
 */
export function wrapTitle(text: string, limit: number): string[] {
  return wrapLines(text, limit, breakToken(text))
}

/**
 * Text on lines of `limit` characters (`wrapText`), a segment longer than a line ending its line where `inside` says
 * (`breakToken`), else cut there, ending the text (`cutToken`).
 */
function wrapLines(text: string, limit: number, inside: TokenBreak): string[] {
  const room = Math.max(1, Math.floor(limit))
  const breaks = textBreaks(text)
  const lines: string[] = []
  let start = 0
  // The next break to look at: each line resumes where the last stopped, so every break is visited about once.
  let next = 0
  // Where the text ends less the spaces it ends in: what is left of it from `start`, without slicing it each line.
  const end = text.trimEnd().length
  while (end - start > room) {
    const line = lineEnd(text, breaks, start, room, next)
    next = line.next
    const cut = line.cut < 0 ? inside(breaks, start, room) : line.cut
    if (cut < 0) {
      lines.push(cutToken(text, breaks, start, room))
      return lines
    }
    lines.push(text.slice(start, cut))
    start = cut
  }
  lines.push(text.slice(start))
  return lines
}

/**
 * Where a line from `start` ends: the last break whose line, less the spaces it ends in, fits `room`, and the last
 * between tokens where one does (the token rule, `betweenTokens`); -1 where none fits. `next` is the first break not yet
 * looked at, returned past the one chosen, so each line resumes where the last stopped.
 */
function lineEnd(text: string, breaks: readonly number[], start: number, room: number, from: number): {cut: number; next: number} {
  let cut = -1,
    token = -1,
    afterToken = from,
    next = from
  for (let at = breaks[next]; at !== undefined; at = breaks[next]) {
    if (at > start && text.slice(start, at).trimEnd().length > room) break
    if (at > start) cut = at
    if (at > start && betweenTokens(text, at)) {
      token = at
      afterToken = next + 1
    }
    next++
  }
  return token > 0 ? {cut: token, next: afterToken} : {cut, next}
}

/**
 * The token rule: whether a break at `index` falls between tokens (after a space or line break), not inside one (after
 * a separator, before a camelCase capital or an opening bracket). A line breaks between tokens where one fits, so
 * `function: WithInfoValidatorFunction` moves its type to the next line whole; it breaks inside a token only where the
 * token alone is longer than the rest of the line can hold, as `BreakableText` breaks HTML text (`pk-token`).
 */
export function betweenTokens(text: string, index: number): boolean {
  return whitespace.test(text.charAt(index - 1))
}

/** Whether `wrapText` cut `text` short to make `lines`: joining them no longer gives the text back. */
export function wrapCut(text: string, lines: readonly string[]): boolean {
  return lines.join('') !== text
}
