// A diff card's label: its runs, the width it needs and its lines, each run in its font.
import type {Entity, LabelFormat} from '@githubnext/projections-schemas'
import {normalizedRuns, runsFormat} from '@githubnext/projections-renderer-sdk/presentation'
import {cardLabelWidth, cardLabelWrapRoom, cardTextWidth, labelRunLines, labelRunsCardWidth} from '../card-text.js'
import {runStyle, type LabelRun} from '../label-runs.js'
import {wrapTitle} from '../wrap.js'
import {wrapIn, type CardLines} from './lines.js'
import {diffCardMetrics, type DiffCardInput, type DiffCardSpan} from './metrics.js'
import type {Label} from './method-change.js'

/** One line of a label: its spans, and whether the line sets the code font whole. */
export interface LabelLine {
  identifier: boolean
  spans: DiffCardSpan[]
}

/** A revision's label as runs: the renderer's (`labelRuns`), else the label whole, text when `prose`, else code. */
export function runsOf(input: DiffCardInput, entity: Entity): readonly LabelRun[] {
  const whole: LabelFormat = input.prose ? 'text' : 'code'
  return input.labelRuns?.(entity) ?? normalizedRuns([{text: entity.label, format: whole}])
}

/** A label's text and its runs as laid out, and their format: an empty label has no runs and keeps its whole format. */
export function labelled(input: DiffCardInput, text: string, runs: readonly LabelRun[]): Pick<Label, 'text' | 'runs' | 'format'> {
  const whole: LabelFormat = input.prose ? 'text' : 'code'
  return {text, runs, format: runs.length > 0 ? runsFormat(runs) : whole}
}

/** The card units a line of a diff card's label has on a card `cardWidth` units wide. */
export const labelUnitsOn = (cardWidth: number, left: number): number => cardWidth - diffCardMetrics.textInset - left

/**
 * The characters a line of a diff card's label of one `format` holds on a card `cardWidth` units wide, counted in that
 * format's style (`runStyle`: semibold sans for text, code otherwise), as `cardLabelWidth` sizes it.
 */
export function labelRoomOn(input: DiffCardInput, format: LabelFormat, cardWidth: number, left: number): number {
  return Math.floor(labelUnitsOn(cardWidth, left) / cardTextWidth('x', runStyle(format), input.textScale ?? 1))
}

/**
 * The width a label needs, by the card label width rule: a long label that wraps onto at most `labelLines` lines on
 * the `widest` card needs only its widest line. A label of one format is measured in its style (`cardLabelWidth`), a
 * mixed one run by run (`labelRunsCardWidth`), as a card in the other comparison modes measures it.
 */
export function labelWidth(input: DiffCardInput, label: Label, widest: number, left: number): number {
  const scale = input.textScale ?? 1
  if (label.format === 'mixed') return labelRunsCardWidth(label.runs, labelUnitsOn(widest, left), input.labelLines, scale)
  return cardLabelWidth(label.text, runStyle(label.format), labelRoomOn(input, label.format, widest, left), input.labelLines, scale)
}

/**
 * A label's lines on the card, wrapped whole by the card label wrap rule, so where it breaks depends on the label
 * alone, never on the width its graph's cards share. A label of one format wraps by characters of its style
 * (`cardLabelWrapRoom`, `wrapIn`) as a title (`wrapTitle`), each line in that format's font. A mixed one wraps between its runs and at their
 * break opportunities (`labelRunLines`), at the widest line of the block it takes on the widest card, each run a span
 * in its own font; a piece wider than a line is cut and the card's tooltip has the label whole.
 */
export function labelLines(card: CardLines, input: DiffCardInput, label: Label, widest: number, left: number): LabelLine[] {
  const tone = label.tone ? {tone: label.tone} : {}
  if (label.format !== 'mixed') {
    const format = label.format
    const room = labelRoomOn(input, format, widest, left)
    const fits = labelRoomOn(input, format, card.cardWidth, left)
    // Declared runs (`labelRuns`) mark their format, as a mixed label's spans and a card's label in the other modes do.
    const declared = input.labelRuns ? {format} : {}
    return wrapIn(card, label.text, cardLabelWrapRoom(label.text, room, fits, input.labelLines), wrapTitle).map(part => ({
      identifier: format === 'code',
      spans: [{text: part, ...declared, ...tone}],
    }))
  }
  const scale = input.textScale ?? 1
  const block = labelRunsCardWidth(label.runs, labelUnitsOn(widest, left), input.labelLines, scale)
  const lines = labelRunLines(label.runs, Math.min(labelUnitsOn(card.cardWidth, left), block), diffCardMetrics.labelLines, scale)
  const shown = lines.map(line => line.map(run => run.text).join('')).join('')
  if (shown !== label.text && !card.cut.includes(label.text)) card.cut.push(label.text)
  return lines.map(line => ({identifier: false, spans: line.map(run => ({text: run.text, format: run.format, ...tone}))}))
}

/** A line's spans from its character `from` on: a route's path after its method's pill. */
export function spansFrom(spans: readonly DiffCardSpan[], from: number): DiffCardSpan[] {
  let skip = from
  const kept: DiffCardSpan[] = []
  for (const span of spans) {
    if (skip >= span.text.length) {
      skip -= span.text.length
      continue
    }
    kept.push({...span, text: span.text.slice(skip)})
    skip = 0
  }
  return kept
}
