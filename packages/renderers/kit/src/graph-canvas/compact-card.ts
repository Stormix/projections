// Compact cards: a card that stands for items with no change of their own (a group of unchanged neighbours) is drawn as
// a quiet label, so it is present and opens, but reads as less than the items around it.
import {cardTextMetrics, cardTextWidth, wrappedLabelRoom} from '../card-text.js'
import {cardIconRoom} from '../card-icons.js'
import {cardWidthRange, compactCardMetrics, titleLines} from '../constants.js'
import {cutKeepingEnd} from '../cut.js'
import {wrapText} from '../wrap.js'
import {expanderMetrics} from '../constants/react.js'
export {compactCardMetrics} from '../constants.js'

/** What a compact card shows: its label, whether it has an icon before it, and whether it opens (an expander). */
export interface CompactCardText {
  /** Its text, such as `2 unchanged packages`. */
  label: string
  /** Whether an icon goes before the label. */
  icon: boolean
  /** Whether it opens or folds what it stands for, with an expander at its right. */
  expander: boolean
  /** The theme's card text size over the default (see `GraphCardText.textScale`). */
  textScale?: number | undefined
  /**
   * The widest the card may be, such as a renderer's own card width: by default the widest graph card, with an icon's
   * room on a card with an icon (`cardWidthRange.max`, `cardIconRoom`).
   */
  max?: number | undefined
}

/** A compact card's size, in card units, and its label as drawn: whole, or wrapped and cut short to fit (see `compactCard`). */
export interface CompactCard {
  /** Its width, in card units: an even number. */
  width: number
  /** Its height, in card units: `compactCardMetrics.height`, and `cardTextMetrics.labelLine` more for each further line. */
  height: number
  /** Its label as drawn, its `lines` joined: whole, or cut short with an ellipsis. */
  label: string
  /** Its label's lines as drawn: one when it fits, else wrapped between its words (see `compactCard`). */
  lines: string[]
}

/**
 * A compact card (`GraphCanvasProps.compact`), the same in every layout: one line (`compactCardMetrics.height`), with no
 * kind line and no status footer, since what it stands for has no change; as wide as its icon, its label in the text
 * font and its expander need between its insets, rounded up to an even unit, but no wider than `max` (the widest graph
 * card by default, rounded down to an even unit). A label longer than that wraps, by the wrap-before-truncating rule:
 * between its words and after its dots and hyphens onto at most `titleLines` lines, on the balanced block
 * `wrappedLabelRoom` gives it, the card growing `cardTextMetrics.labelLine` for each further line. Only a label that
 * needs more is cut, keeping its end, on the widest card, and a word longer than a whole line is cut there with an
 * ellipsis, as data text is (`wrapText`), never broken inside: the card's tooltip has the label whole. It is laid out at this size (`GraphTransitionOptions.heights`,
 * `widths`), so its relationships meet its border.
 */
export function compactCard(text: CompactCardText): CompactCard {
  const {inset, gap, height} = compactCardMetrics
  const scale = text.textScale ?? 1
  const around = inset + (text.icon ? cardIconRoom : 0) + (text.expander ? gap + expanderMetrics.size : 0) + inset
  // An even width, so the card's sides fall on whole units either side of its centre.
  const max = 2 * Math.floor((text.max ?? cardWidthRange.max + (text.icon ? cardIconRoom : 0)) / 2)
  const advance = cardTextWidth('x', 'prose', scale)
  const room = Math.floor((max - around) / advance)
  // A label cut even on the widest card takes all of it, showing as much as it can; one that fits, its balanced block.
  const whole = compactLines(text.label, room).join('') === text.label
  const width = whole ? Math.min(2 * Math.ceil((around + wrappedLabelRoom(text.label, room) * advance) / 2), max) : max
  const lines = compactLines(text.label, Math.floor((width - around) / advance))
  return {width, height: height + (lines.length - 1) * cardTextMetrics.labelLine, label: lines.join(''), lines}
}

/**
 * A compact card's label on lines of `room` characters: whole when it fits, else wrapped between its words onto at most
 * `titleLines` lines (`wrapText`, which cuts a word longer than a line with an ellipsis and ends there), the last cut
 * keeping its end when it needs more.
 */
function compactLines(label: string, room: number): string[] {
  if (label.length <= room) return [label]
  const lines = wrapText(label, room)
  if (lines.length <= titleLines) return lines
  // The lines before the last are the label's own start: `wrapText` cuts only on the line it ends with.
  const kept = lines.slice(0, titleLines - 1)
  return [...kept, cutKeepingEnd(label.slice(kept.join('').length), room)]
}
