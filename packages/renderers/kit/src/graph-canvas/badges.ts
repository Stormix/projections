// A card's badges: their geometry, and how they are laid out in rows under a card's text.
import type {Entity} from '@githubnext/projections-schemas'
import type {EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import {cardTextMetrics, cardTextWidth, cardWidthRange, cutText, type CardTextStyle} from '../card-text.js'
import {badgeMetrics, badgeWidthGrowth, cardWidthStep, pillMetrics} from '../constants.js'
import {diffBadges} from './badge-changes.js'
export {pillMetrics, badgeMetrics} from '../constants.js'
export {badgeKeys, unionBadges} from './badge-captions.js'
export {diffBadges, type BadgeChange} from './badge-changes.js'

/**
 * The box of a pill (see `pillMetrics`) around one line of text `advance` card units wide, its baseline at `baseline`,
 * starting at `x` or, anchored at its `end`, ending there. The pill is a whole number of card units wide.
 */
export function textPill(
  x: number,
  baseline: number,
  advance: number,
  anchor: 'start' | 'end' = 'start',
): {x: number; y: number; width: number; height: number} {
  const width = Math.round(advance + 2 * pillMetrics.padding)
  return {
    x: anchor === 'end' ? x + pillMetrics.padding - width : x - pillMetrics.padding,
    y: baseline - pillMetrics.baseline,
    width,
    height: pillMetrics.height,
  }
}

/** A card's accent: its paint, and what it means in words (`scope: secret`), for assistive technology. */
export interface CardAccent {
  /** CSS paint: a color or a theme token's variable. */
  paint: string
  /** What the color means, added to the card's accessible name; empty when the card already says it (its kind). */
  label: string
  /**
   * The category the color stands for (`Rust`, a kind), when it is a categorical color: a language's own color isn't a
   * theme token, so the band is marked `data-projections-category` with it, as categorical marks are.
   */
  category?: string
}

/**
 * A badge: code, drawn in monospace on a pill, or `{text, prose: true}`, human words in sans on a pill. Its `tone`
 * sets it apart: a `highlight` (words, with a shield check, in the accent hue) is a fact to see first, such as how it
 * is formally verified; a `quiet` one is a code tag without a pill, muted, on rows of its own after the pills (where
 * it runs, say). A `caption` names the badges after it: muted words without a pill, as a card's kind reads, that start
 * a row of their own, the row's later lines indented past it (`Reaches` before the systems a component reaches); a `note` is muted
 * text without a pill beside the badges, code or, with `prose`, words (`background loop`, `+6`). A `field` names the
 * data field the badge shows: where that is a presentation field of the card's pair (`presentationFields`), whose
 * differences are never a change, the diff marks none of its badges and draws the after revision's (`diffBadges`).
 */
export type CardBadge = string | {text: string; prose?: true; tone?: BadgeTone; field?: string}

/** How a badge is set apart (see `CardBadge`). */
export type BadgeTone = 'highlight' | 'quiet' | 'caption' | 'note'

/** A badge's text. */
export const badgeText = (badge: CardBadge): string => (typeof badge === 'string' ? badge : badge.text)
/** A badge's tone (see `CardBadge`). */
const badgeTone = (badge: CardBadge) => (typeof badge === 'string' ? undefined : badge.tone)
/** Tones drawn without a pill: their text alone. */
const bare = (tone: BadgeTone | undefined) => tone === 'quiet' || tone === 'caption' || tone === 'note'
/** The style a badge's text is drawn in: highlights are semibold words and captions measured as such, quiet tags code. */
function badgeStyle(badge: CardBadge): CardTextStyle {
  if (typeof badge === 'string' || badge.tone === 'quiet') return 'mono'
  if (badge.tone === 'highlight' || badge.tone === 'caption') return 'label'
  return badge.prose ? 'prose' : 'mono'
}
/** The room a badge takes besides its text: a pill's insets, and a highlight's icon. */
const badgeChrome = (badge: CardBadge) =>
  bare(badgeTone(badge)) ? 0 : 2 * badgeMetrics.inset + (badgeTone(badge) === 'highlight' ? badgeMetrics.icon + badgeMetrics.iconGap : 0)

interface Placed {
  text: string
  prose: boolean
  tone: BadgeTone | undefined
  x: number
  row: number
  width: number
}

/** The space after a badge: wider after a quiet tag, so tags read apart, and after a caption. */
function spaceAfter(tone: BadgeTone | undefined): number {
  if (tone === 'quiet') return badgeMetrics.tagGap
  return tone === 'caption' ? badgeMetrics.captionGap : badgeMetrics.gap
}

/**
 * Badges in rows `room` wide, each as wide as its text; one too wide for a row ends in an ellipsis. Quiet tags start a
 * row of their own after the pills, and so does each caption, whose badges wrap to lines indented past it (by at most
 * half the room). Words without a pill (a prose note) end their row.
 */
export function placeBadges(values: readonly CardBadge[], room: number, textScale = 1): Placed[] {
  const placed: Placed[] = []
  let x = 0,
    row = 0,
    indent = 0
  for (const value of values) {
    const style = badgeStyle(value)
    const tone = badgeTone(value)
    if (tone === 'caption') indent = 0
    const advance = cardTextWidth('x', style, textScale)
    const inner = Math.max(advance, room - indent - badgeChrome(value))
    const text = cutText(badgeText(value), Math.floor(inner / advance))
    const width = cardTextWidth(text, style, textScale) + badgeChrome(value)
    const after = placed.at(-1)
    // Words without a pill end their row: their width is only estimated, so nothing is set right after them.
    const afterWords = after?.prose === true && after.tone === 'note'
    const ownRow = tone === 'caption' || afterWords || (tone === 'quiet' && after?.tone !== 'quiet')
    if (x > indent && (x + width > room || ownRow)) {
      x = tone === 'caption' ? 0 : indent
      row++
    } else if (x > 0 && ownRow) {
      x = 0
      row++
    }
    placed.push({text, prose: style !== 'mono', tone, x, row, width})
    x += width + spaceAfter(tone)
    if (tone === 'caption') indent = Math.min(x, room / 2)
  }
  return placed
}

/** The widest a badge makes a graph's cards: half again the card range's most. */
const badgeWidthLimit = Math.round(cardWidthRange.max * badgeWidthGrowth)

/**
 * The card width the widest single badge needs, so one badge never ends in an ellipsis: at least the card range's
 * least, and past its most when a badge needs it, up to `badgeWidthLimit`.
 */
export function badgeCardWidth(
  rows: readonly EntityChange<Entity>[],
  badges: ((entity: Entity) => readonly CardBadge[] | undefined) | undefined,
  textScale = 1,
): number {
  let widest = 0
  for (const row of rows) {
    for (const side of [row.before, row.after]) {
      for (const value of (side ? badges?.(side) : undefined) ?? []) {
        widest = Math.max(widest, cardTextWidth(badgeText(value), badgeStyle(value), textScale) + badgeChrome(value))
      }
    }
  }
  if (!widest) return cardWidthRange.min
  return Math.min(badgeWidthLimit, Math.ceil((widest + 2 * cardTextMetrics.inset) / cardWidthStep) * cardWidthStep)
}

/** The width a card's badges may take: its text's room. */
export function badgeRoom(cardWidth: number): number {
  return cardWidth - 2 * cardTextMetrics.inset
}

/**
 * How much taller each card grows for its badge rows: as many rows as either revision's badges need (both together in
 * the diff, `diffBadges`, either way round, given each row's presentation fields), so a card never resizes while
 * scrubbing and a reversed comparison sizes it alike. Rows without
 * badges grow nothing.
 */
export function badgeGrowth(
  rows: readonly EntityChange<Entity>[],
  badges: (entity: Entity) => readonly CardBadge[] | undefined,
  widths: ReadonlyMap<string, number>,
  textScale: number,
  presentation?: (row: EntityChange<Entity>) => ReadonlySet<string>,
): Map<string, number> {
  const growth = new Map<string, number>()
  for (const row of rows) {
    const before = row.before ? (badges(row.before) ?? []) : []
    const after = row.after ? (badges(row.after) ?? []) : []
    const room = badgeRoom(widths.get(row.id) ?? 0)
    const count = (values: readonly CardBadge[]) => (placeBadges(values, room, textScale).at(-1)?.row ?? -1) + 1
    // The diff in either direction, so a reversed comparison sizes its cards alike.
    const quiet = presentation?.(row)
    const united = [diffBadges(before, after, quiet), diffBadges(after, before, quiet)].map(diffed => count(diffed.badges))
    const lines = Math.max(count(before), count(after), ...united)
    if (lines) growth.set(row.id, lines * badgeMetrics.row)
  }
  return growth
}
