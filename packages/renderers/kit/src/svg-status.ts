// An SVG status line's metrics (`SvgChangeStatus`), so a card can reserve its width before it is drawn.
import type {ChangeStatus} from '@githubnext/projections-schemas'
import {variedBeyond, type EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import {statusLabels, statusLine, type StatusPart} from './emphasis.js'
import {cardTextMetrics, statusFitMetrics, svgIcon, svgIconDrop, svgIconGap, svgWordAdvance} from './constants.js'

/** A row's change, as a status line shows it. */
export interface StatusChange {
  status: ChangeStatus
  renamed?: boolean | undefined
  varied?: EntityChange<unknown>['varied'] | undefined
}

export {svgIcon, svgIconDrop, svgIconGap, svgPartGap, svgWordAdvance} from './constants.js'

/**
 * The width an SVG status line (`SvgChangeStatus`) takes with its words estimated rather than measured: its one icon,
 * a gap and its words (`statusLine`, however many parts it has), then the volatile marker. A card reserves it so its
 * status always fits; `textScale` is the theme's extra-small type size over the default 12. Explanations fit the
 * available footer instead of widening every card and rewrapping unrelated subtitles at neutral endpoints.
 */
export function svgStatusWidth(parts: readonly StatusPart[], change?: StatusChange, textScale = 1): number {
  const line = statusLine(parts)
  if (!line) return 0
  const label = line.explainsChange ? statusLabels[line.status] : line.label
  return svgIcon + svgIconGap + label.length * svgWordAdvance * textScale + (change && variedBeyond(change) ? svgIconGap * 2 + svgIcon : 0)
}

/** The top of a status icon on a line whose baseline is `baseline`: its foot `svgIconDrop` below it. */
export function statusIconTop(baseline: number): number {
  return baseline - svgIcon + svgIconDrop
}

/**
 * A status explanation's width estimated at the semibold label advance (`cardTextMetrics.labelAdvance`), as status
 * words are drawn: a card laid out for it holds words of wide letters too.
 */
export const estimatedStatusWidth =
  (textScale = 1) =>
  (text: string): number =>
    text.length * cardTextMetrics.labelAdvance * textScale

/**
 * `label` broken between words onto lines no wider than `room` as `width` measures them, at most `max`; two lines
 * are balanced, so neither holds a lone word it needn't. When the words need more lines, or one word is wider than a
 * line, the last line keeps the whole words that fit before an ellipsis (`cut`): no word is broken, and only the last
 * line can end in an ellipsis. Only a first word wider than a line is cut inside, as nothing else could show it.
 */
export function wordLines(label: string, room: number, max: number, width: (text: string) => number): {lines: string[]; cut: boolean} {
  const lines: string[] = []
  let line = ''
  for (const word of label.split(' ')) {
    const next = line ? `${line} ${word}` : word
    if (width(next) <= room) {
      line = next
      continue
    }
    if (line && lines.length + 1 < max && width(word) <= room) {
      lines.push(line)
      line = word
      continue
    }
    return {lines: ended(lines, line || word, room, width), cut: true}
  }
  lines.push(line)
  return {lines: lines.length === 2 ? balanced(lines, room, width) : lines, cut: false}
}

/**
 * `lines`, then `last` ended with an ellipsis after the whole words that fit with it, a trailing separator dropped.
 * When none of `last` does, the line before it ends instead; only a first word too wide for a line is cut inside.
 */
function ended(lines: readonly string[], last: string, room: number, width: (text: string) => number): string[] {
  const kept = last.split(' ')
  while (kept.length) {
    const words = kept
      .join(' ')
      .replace(/[,;:·]$/u, '')
      .trimEnd()
    if (words && width(`${words}…`) <= room) return [...lines, `${words}…`]
    kept.pop()
  }
  const previous = lines.at(-1)
  if (previous !== undefined) return ended(lines.slice(0, -1), previous, room, width)
  const characters = Array.from(last)
  while (characters.length > 1 && width(`${characters.join('')}…`) > room) characters.pop()
  return [`${characters.join('')}…`]
}

/** Two lines of words broken where the wider is narrowest, each still within `room`. */
function balanced(lines: readonly string[], room: number, width: (text: string) => number): string[] {
  const words = lines.join(' ').split(' ')
  let best = [...lines]
  let widest = Math.max(...lines.map(width))
  for (let split = 1; split < words.length; split++) {
    const pair = [words.slice(0, split).join(' '), words.slice(split).join(' ')]
    const wider = Math.max(...pair.map(width))
    if (wider <= room && wider < widest) {
      best = pair
      widest = wider
    }
  }
  return best
}

/**
 * The lone explanation a status words its change with (`StatusPart.explainsChange`), if it has one: what a `fit`
 * status fits.
 */
export function statusExplanation(parts: readonly StatusPart[] | undefined): string | undefined {
  const line = statusLine(parts ?? [])
  return line?.explainsChange ? line.label : undefined
}

/**
 * The card width a `fit` status asks for its explanation on one line (0 without one): the explanation and its icon
 * between the footer's insets, rounded up to `step`, at most `statusFitMetrics.widest`.
 */
export function statusFitWidth(parts: readonly StatusPart[] | undefined, step: number, textScale = 1, change?: StatusChange): number {
  const label = statusExplanation(parts)
  if (label === undefined) return 0
  const need = 2 * cardTextMetrics.footerInset + svgIcon + svgIconGap + markerRoom(change) + estimatedStatusWidth(textScale)(label)
  return Math.min(statusFitMetrics.widest, Math.ceil(need / step) * step)
}

/**
 * The lines a `fit` status's explanation takes on a card `cardWidth` wide, at most `statusFitMetrics.lines`: all of
 * them when the estimate overflows them, so the drawn font, narrower than the estimate, has them to fit it whole.
 */
export function statusFitLines(parts: readonly StatusPart[] | undefined, cardWidth: number, textScale = 1, change?: StatusChange): number {
  const label = statusExplanation(parts)
  if (label === undefined) return 1
  const room = cardWidth - 2 * cardTextMetrics.footerInset - svgIcon - svgIconGap - markerRoom(change)
  const fitted = wordLines(label, room, statusFitMetrics.lines, estimatedStatusWidth(textScale))
  return fitted.cut ? statusFitMetrics.lines : fitted.lines.length
}

/** The room the volatile marker takes after a status (`variedBeyond`): none without one. */
export function markerRoom(change: StatusChange | undefined): number {
  return change && variedBeyond(change) ? svgIconGap * 2 + svgIcon : 0
}
