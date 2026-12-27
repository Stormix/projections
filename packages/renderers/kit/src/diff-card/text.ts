// A graph card's text in diff mode, laid out whole (see `DiffCardText`).

import type {Entity} from '@githubnext/projections-schemas'
import {cardWidthRange, contextLength} from '../card-text.js'
import {labelMethod, methodLabel, methodRuns} from '../card-method.js'
import {cardIconRoom} from '../card-icons.js'
import {metricLayout} from '../card-metrics.js'
import {statusFitLines, statusFitWidth, svgStatusWidth} from '../svg-status.js'
import {cardFooterHeight, cardHeight} from '../layout.js'
import {nextLine, nextPillLine, writeDetail, writeFields, writeKindLine, type CardLines, type KindLine} from './lines.js'
import {fieldValueLength, phrasedLeadWidth} from './field-presence.js'
import {diffCardMetrics, type DiffCardInput, type DiffCardText} from './metrics.js'
import {labelled, labelLines, labelRoomOn, labelWidth, runsOf, spansFrom} from './label-lines.js'
import {lineMethod, pillLeast, pillRoom, routeLabels, type Label} from './method-change.js'
import type {FieldLine} from '../diff/lines.js'
import {markOf, shownFields} from './of.js'
import {shownDetail} from './detail.js'
import {summarySpans} from './summary.js'
import {presented} from '../graph-canvas/presented-facts.js'
import {cardTextMetrics, cardWidthStep, statusFitMetrics, svgMethodMetrics} from '../constants.js'

/** The kind line of a card that isn't a file's: the kind, its note and its detail per revision. */
function kindLine(input: DiffCardInput): KindLine {
  const entity = (input.after ?? input.before)!
  const note = [input.kind?.note, entity.confidence === 'inferred' ? 'Inferred' : undefined].filter(Boolean).join(' · ')
  const details = [input.before, input.after].map(side => (side ? input.detail?.(side) : undefined))
  // A detail one revision of the item has and the other doesn't (a version dropped or pinned again) changed too; one
  // showing a presentation field never does.
  const quiet = presented(input.detailField, input.presentation)
  const changed = Boolean(input.before && input.after) && details[0] !== details[1] && !quiet
  return {
    kind: input.kind?.text ?? entity.kind,
    identifier: input.kind?.identifier ?? false,
    note,
    noteText: note ? ` · ${note}` : '',
    context: contextLength(input.kind),
    detail: shownDetail(details, changed, quiet && Boolean(input.after)),
    details,
    changed,
    indent: input.icon ? cardIconRoom : 0,
  }
}

/** A summary line's width: the field it names in code, then its words in sans (see `summarySpans`); none for another line. */
const summaryLength = (field: FieldLine, mono: number, prose: number): number | undefined =>
  field.summary ? summarySpans(field).reduce((sum, span) => sum + span.text.length * (span.font === 'code' ? mono : prose), 0) : undefined

/**
 * The width a card's text needs on one line, its inset included: the kind line (with its note and detail), the
 * labels (with `labelLines`, a long one's widest wrapped line on the `widest` card, see `labelWidth`), the field
 * changes and the status, whichever is widest.
 */
function naturalWidth(
  input: DiffCardInput,
  kind: KindLine | undefined,
  labels: readonly Label[],
  left: number,
  widest: number,
  labelLeft: number,
  reserve: number,
): number {
  const m = diffCardMetrics
  const scale = input.textScale ?? 1
  const mono = m.charWidth * scale,
    prose = m.proseCharWidth * scale
  const kindRow = kind
    ? kind.indent +
      kind.kind.length * (kind.identifier ? mono : prose) +
      kind.noteText.length * prose +
      (kind.detail !== undefined ? cardTextMetrics.detailGap + kind.detail.length * mono : 0) +
      reserve
    : 0
  // A long label that wraps onto at most `labelLines` lines on the widest card (the card label width rule).
  // A label that leads with a pill keeps room for it and some of its path (`methodLeast`).
  const labelRow =
    Math.max(...labels.map(label => Math.max(labelWidth(input, label, widest, labelLeft), pillLeast(label, scale)))) + (kind ? 0 : reserve)
  const fieldRow = Math.max(
    0,
    ...shownFields(input.fields ?? [], m.fieldLineLimit)
      .flatMap(entry => ('field' in entry ? [entry.field] : []))
      .flatMap(field => [
        // A phrased field's lead, the card it comes from and the phrase, as its own line takes it (`writePhrased`).
        field.phrase === undefined
          ? (summaryLength(field, mono, prose) ?? field.key.length * (field.prose ? prose : mono))
          : phrasedLeadWidth(field, mono, prose),
        field.members
          ? (2 + Math.max(0, ...[...field.members.added, ...field.members.removed].map(member => member.length))) * mono
          : fieldValueLength(field) * mono,
      ]),
  )
  return (
    Math.max(left + Math.max(kindRow, labelRow, fieldRow), m.textLeft + svgStatusWidth(input.status ?? [], undefined, scale)) + m.textInset
  )
}

/** Lays out a diff card's text (see `DiffCardText`). Deterministic: the same entities always give the same lines. */
export function diffCardText(input: DiffCardInput): DiffCardText {
  const m = diffCardMetrics
  const scale = input.textScale ?? 1
  const entity = (input.after ?? input.before)!
  const file = entity.kind === 'file'
  const left = file ? m.fileTextLeft : m.textLeft
  const kind = file ? undefined : kindLine(input)
  // A route's label leads with its method's pill room (`methodLabel`, `methodRuns`), a file's never.
  const labelOf = (side: Entity, tone?: 'was' | 'now'): Label => {
    // A method only where the label leads with it and a space (`labelMethod`): `GETTER /x` doesn't lead with `GET`.
    const method = file ? undefined : labelMethod(side.label, input.method?.(side))
    const runs = runsOf(input, side)
    return {
      ...labelled(input, methodLabel(side.label, method, scale), methodRuns(runs, side.label, method, scale)),
      ...(tone ? {tone} : {}),
      ...(method === undefined ? {} : {method, plain: side.label, plainRuns: runs}),
    }
  }
  // An icon and an expander take room of their own: the widest card is that much wider, so its text keeps the room
  // it had.
  const reserve = (input.reserve ?? 0) + metricLayout(input, input.metrics, true, scale).reserve
  const widest = cardWidthRange.max + Math.ceil(kind?.indent ?? 0) + reserve
  // As wide as its longest line needs unwrapped, within the card range (and its expander's room past it); its text
  // then wraps to that width.
  // A file's expander sits right of its path, so its label lines have that much less room.
  const labelLeft = file ? left + reserve : left
  const labelRoom = labelRoomOn(input, input.prose ? 'text' : 'code', widest, labelLeft)
  const pilledLabels = routeLabels(input, entity, labelOf, side => runsOf(input, side), labelRoom, scale)
  // A line with too little room for a method's pill and some of its path draws the label as written, its method too.
  const labels = pilledLabels.map(label =>
    label.method !== undefined && labelRoom - pillRoom(label, scale) < svgMethodMetrics.pathLeast
      ? {...labelled(input, label.plain ?? label.text, label.plainRuns ?? label.runs), ...(label.tone ? {tone: label.tone} : {})}
      : label,
  )
  // A fitting footer widens the card for its explanation on one line, up to the widest it widens one.
  const natural = Math.max(
    naturalWidth(input, kind, labels, left, widest, labelLeft, reserve),
    input.statusFit === 'fit' ? statusFitWidth(input.status, cardWidthStep, scale, input.change) : 0,
  )
  const cardWidth = input.width ?? Math.min(widest, Math.max(cardWidthRange.min, Math.ceil(natural / cardWidthStep) * cardWidthStep))
  const width = cardWidth - m.textInset - left
  const mono = m.charWidth * scale
  const card: CardLines = {
    lines: [],
    y: m.firstBaseline - m.line,
    left,
    width,
    room: Math.floor(width / mono),
    reserve,
    cardWidth,
    mono,
    prose: m.proseCharWidth * scale,
    cut: [],
  }
  // A relationship's change the card's detail already shows (a dependency's resolved version, `1.8.1 → 1.9.1`) isn't
  // repeated: the detail is marked as showing it too.
  const repeats = (field: FieldLine) =>
    field.of !== undefined && kind?.changed === true && field.before === kind.details[0] && field.after === kind.details[1]
  const fields = (input.fields ?? []).filter(field => !repeats(field))
  // The detail then shows the card's own change and the relationships': it names them all.
  const repeated = (input.fields ?? []).filter(repeats).flatMap(field => field.of ?? [])
  const detailOf = repeated.length ? [entity.id, ...repeated] : []
  if (kind) {
    const start = card.lines.length
    writeKindLine(card, kind)
    markOf(
      card.lines.slice(start).filter(line => line.className === 'node-detail'),
      detailOf,
    )
  }
  labels.forEach((label, index) => {
    // Its line breaks depend on the label alone (the card label wrap rule), not on the width the graph's cards share.
    const parts = labelLines(card, input, label, widest, labelLeft)
    parts.forEach((part, line) => {
      // The first line of a route's label is its method's pill, then the rest after the pill's room.
      const shown = part.spans.map(span => span.text).join('')
      const method = line === 0 && label.method !== undefined && shown.startsWith(`${label.method} `) ? label.method : undefined
      const spans = method === undefined ? part.spans : spansFrom(part.spans, shown.length - shown.slice(method.length).trimStart().length)
      // A line its pill leads stands the pill's pitch (`svgMethodMetrics.pitch`) from the lines beside it (`nextLine`).
      const gap = !file && index === 0 && line === 0 ? m.labelGap : 0
      card.lines.push({
        ...(parts.length > 1 ? {wrap: `label-${index}`} : {}),
        x: left + (method === undefined ? 0 : pillRoom(label, scale)) * mono,
        y: method === undefined ? nextLine(card, gap) : nextPillLine(card, gap),
        className: `node-label${file ? ' file-path' : ''}`,
        identifier: part.identifier,
        spans,
        ...(method === undefined ? {} : {method: lineMethod(label, method, left, scale)}),
      })
    })
  })
  // A file has no kind line: its detail (a size, a version) takes a line of its own under its path.
  const fileDetail = file ? kindLine(input) : undefined
  if (fileDetail?.detail !== undefined) writeDetail(card, fileDetail, false)
  writeFields(card, fields)
  const statusLines = input.statusFit === 'fit' ? statusFitLines(input.status, cardWidth, scale, input.change) : 1
  const footer = cardFooterHeight + (statusLines - 1) * statusFitMetrics.line
  return {
    lines: card.lines,
    width: cardWidth,
    height: Math.max(cardHeight(entity.kind), card.y + m.bottom + footer),
    cut: card.cut,
    ...(input.statusFit === 'fit' ? {statusLines} : {}),
  }
}
