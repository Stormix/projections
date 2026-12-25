import {fieldLineValues, type FieldLine} from '../diff/lines.js'
import {fieldValueLength, memberSign, memberSignRoom, presenceLines, presenceTone} from './field-presence.js'
import {notePlacement, noteSpans} from './kind-note.js'
import {wrapCut, wrapText} from '../wrap.js'
import {diffCardMetrics, type DiffCardLine, type DiffCardSpan} from './metrics.js'
import {markOf, shownFields} from './of.js'
import {inlineChange, transitionOnOneLine} from './transition.js'
import {fieldKeyLines} from './field-key.js'
import {cardTextMetrics, excerptBudget, excerptContext} from '../constants.js'
import {methodLineExtra} from '../card-method.js'
import {pillRoomUnder} from './pill-line.js'

/** A diff card's text as it is laid out, line by line: each line's baseline follows the one before. */
export interface CardLines {
  lines: DiffCardLine[]
  /** The last line's baseline. */
  y: number
  /** Where text starts, and the width it may take before the card's inset. */
  left: number
  width: number
  /** How many monospace characters fit in `width`. */
  room: number
  /** Room kept free at the right of the kind line's first line (see `DiffCardInput.reserve`). */
  reserve: number
  cardWidth: number
  /** Character advances at the card's type size: monospace and human text. */
  mono: number
  prose: number
  /** Text cut short with an ellipsis, whole, for the card's tooltip (see `DiffCardText.cut`). */
  cut: string[]
}

/**
 * `text` on lines of `room` characters (see `wrapText`, or `wrapTitle` for a title), noting it in the card's `cut` when
 * a word too long is cut.
 */
export function wrapIn(card: CardLines, text: string, room: number, wrap: typeof wrapText = wrapText): string[] {
  const lines = wrap(text, room)
  if (wrapCut(text, lines) && !card.cut.includes(text)) card.cut.push(text)
  return lines
}

/** The `wrap` key of a line of a value wrapped onto more lines (see `DiffCardLine.wrap`), or nothing on one line. */
const wrapKey = (key: string, count: number) => (count > 1 ? {wrap: key} : {})

/**
 * Starts a line `gap` below the usual line spacing and returns its baseline. Under a line a request method's pill leads,
 * at least the pill's pitch (`methodLineExtra`), so the pill clears the line's text.
 */
export function nextLine(card: CardLines, gap = 0): number {
  return (card.y += diffCardMetrics.line + Math.max(gap, pillRoomUnder(card.lines)))
}

/** Starts a line a request method's pill leads (`nextLine`): the pill's pitch under the line above, or `gap`. */
export function nextPillLine(card: CardLines, gap = 0): number {
  return nextLine(card, Math.max(gap, methodLineExtra(diffCardMetrics.line)))
}

/** A change too long for one line: the old value's lines, then the new value's after an arrow. */
function changeLines(card: CardLines, before: string, after: string, room: number): DiffCardSpan[][] {
  const beside = wrapText(`→ ${after}`, room)
  // A new value whose first word doesn't fit beside the arrow starts on the line after it.
  const now = beside[0] === '→ ' ? ['→ ', ...wrapText(after, room)] : beside
  if (wrapCut(`→ ${after}`, now) && !card.cut.includes(after)) card.cut.push(after)
  return [
    ...wrapIn(card, before, room).map(part => [{text: part, tone: 'was' as const}]),
    ...now.map((part, index): DiffCardSpan[] =>
      index === 0
        ? [
            {text: '→ ', tone: 'arrow' as const},
            {text: part.slice(2), tone: 'now' as const},
          ].filter(span => span.text)
        : [{text: part, tone: 'now'}],
    ),
  ]
}

/** A card's kind line: the kind, a note and a short detail per revision, all optional but the kind. */
export interface KindLine {
  kind: string
  identifier: boolean
  /** The note, and the note as it follows the kind (` · note`), or empty. */
  note: string
  noteText: string
  /** How many characters `note` starts with that describe the view around the card (see `contextLength`). */
  context: number
  /** The detail as shown (`was → now` when it changed, or the one revision's that has it), and per revision. */
  detail: string | undefined
  details: (string | undefined)[]
  /** Whether the item's two revisions have different details, one of them possibly none. */
  changed: boolean
  /** Room before the kind's text for the card's icon (see `GraphCanvasProps.icon`); 0 without one. */
  indent: number
}

/**
 * Lays out a card's kind line: a note and an unchanged detail stay on the kind's last line when they fit there (see
 * `notePlacement`).
 */
export function writeKindLine(card: CardLines, kind: KindLine): void {
  const width = card.width - kind.indent - card.reserve
  const left = card.left + kind.indent
  const kindLines = wrapIn(card, kind.kind, Math.max(1, Math.floor(width / (kind.identifier ? card.mono : card.prose))))
  const last = kindLines.at(-1)!
  const kindWidth = (text: string) => text.length * (kind.identifier ? card.mono : card.prose)
  // The kind line's last line, `note` and a gap, then `extra` monospace characters at the right.
  const fits = (note: string, extra: number) =>
    kindWidth(last) + note.length * card.prose + (extra ? cardTextMetrics.detailGap + extra * card.mono : 0) <= width
  // A kind cut short is the more important label: its note goes on a line of its own.
  const placed = notePlacement(kind, fits, wrapCut(kind.kind, kindLines))
  kindLines.forEach((part, index) => {
    card.lines.push({
      x: left,
      y: nextLine(card),
      className: 'node-kind',
      identifier: kind.identifier,
      spans: [{text: part}, ...(index === kindLines.length - 1 ? placed.beside : [])],
      ...wrapKey('kind', kindLines.length),
    })
  })
  // On a line of its own the note has no separator before it: the context takes the one after it, so what is left reads
  // as the note without the context does.
  const own = (text: string) => {
    if (text) card.lines.push({x: left, y: nextLine(card), className: 'node-kind', identifier: false, spans: noteSpans(text, kind.context)})
  }
  own(placed.before)
  if (kind.detail !== undefined) writeDetail(card, kind, placed.detailBeside)
  own(placed.after)
}

/** Writes a kind line's detail: beside the kind's last line, or on lines of its own under what is written so far. */
export function writeDetail(card: CardLines, kind: KindLine, beside: boolean): void {
  const detailLine = (spans: DiffCardSpan[], atEnd: boolean, wrap: {wrap?: string} = {}): void => {
    card.lines.push({
      ...wrap,
      x: atEnd ? card.cardWidth - diffCardMetrics.textInset - card.reserve : card.left,
      y: atEnd ? card.y : nextLine(card),
      ...(beside ? {anchor: 'end' as const} : {}),
      className: 'node-detail',
      identifier: true,
      spans,
    })
  }
  const [before, after] = kind.details
  // A detail only one revision has is struck where it went away and marked new where it appeared.
  const detailTone = () => {
    if (!kind.changed) return undefined
    if (before === undefined) return 'now' as const
    return after === undefined ? ('was' as const) : undefined
  }
  const tone = detailTone()
  const span = (text: string): DiffCardSpan => (tone ? {text, tone} : {text})
  if (kind.changed && before !== undefined && after !== undefined) {
    // The transition rule: beside the kind, else whole on a line of its own wherever it fits one.
    if (beside) detailLine(inlineChange(before, after), true)
    else if (transitionOnOneLine(before, after, card.room)) detailLine(inlineChange(before, after), false)
    else changeGroups(changeLines(card, before, after, card.room), 'detail', (spans, wrap) => detailLine(spans, false, wrap))
  } else if (beside) detailLine([span(kind.detail!)], true)
  else {
    const parts = wrapIn(card, kind.detail!, card.room)
    for (const part of parts) detailLine([span(part)], false, wrapKey('detail', parts.length))
  }
}

/** Lays out a card's field changes, at most `fieldLineLimit` of each item's, then how many more there are. */
export function writeFields(card: CardLines, fields: readonly FieldLine[]): void {
  const m = diffCardMetrics
  shownFields(fields, m.fieldLineLimit).forEach((entry, index) => {
    if ('more' in entry) {
      card.lines.push({
        x: card.left,
        y: nextLine(card, m.fieldGap),
        className: 'node-field-key',
        identifier: false,
        spans: [{text: `and ${entry.more} more ${entry.more === 1 ? 'change' : 'changes'}`, tone: 'note'}],
      })
      return
    }
    const {field} = entry
    const start = card.lines.length
    // The space above a field: wider above the first, which starts the fields.
    const fieldGap = index === 0 ? m.fieldsGap : m.fieldGap
    const key = fieldKeyLines(card, field)
    key.lines.forEach((spans, line) => {
      card.lines.push({
        ...wrapKey(`field-${index}`, key.lines.length),
        x: card.left,
        y: nextLine(card, line === 0 ? fieldGap : 0),
        className: 'node-field-key',
        identifier: key.identifier,
        spans,
      })
    })
    card.y += key.gapAfter
    if (!key.withChange) writeFieldValue(card, field, index)
    markOf(card.lines.slice(start), field.of)
  })
}

/**
 * The part of a long change that differs: each side from a little before its first difference to a little after its
 * last, `…` marking what is left out, and at most `budget` characters. A value that changed throughout keeps its start.
 */
function changedExcerpt(before: string, after: string, budget: number): [string, string] {
  const was = Array.from(before),
    now = Array.from(after)
  const shortest = Math.min(was.length, now.length)
  let start = 0
  while (start < shortest && was[start] === now[start]) start++
  let end = 0
  while (end < shortest - start && was[was.length - 1 - end] === now[now.length - 1 - end]) end++
  const context = Math.min(excerptContext.most, Math.floor(budget / excerptContext.budgetParts))
  const cut = (characters: string[]) => {
    const from = Math.max(0, start - context)
    const to = Math.min(characters.length, characters.length - end + context)
    const lead = from > 0 ? '…' : ''
    const middle = characters.slice(from, to)
    if (lead.length + middle.length + (to < characters.length ? 1 : 0) <= budget) {
      return lead + middle.join('') + (to < characters.length ? '…' : '')
    }
    return `${lead}${middle.slice(0, Math.max(1, budget - lead.length - 1)).join('')}…`
  }
  return [cut(was), cut(now)]
}

/**
 * A list's change as its members: each one lost (struck) then each one gained, on lines of their own, at most
 * `valueLineLimit` lines, then how many more there are.
 */
function writeMembers(card: CardLines, {added, removed}: NonNullable<FieldLine['members']>, field: number): void {
  const limit = diffCardMetrics.valueLineLimit
  const members = [...removed.map(text => ({text, tone: 'was' as const})), ...added.map(text => ({text, tone: 'now' as const}))]
  const lines = members.map(({text, tone}) =>
    wrapIn(card, text, Math.max(1, card.room - 2)).map((part, index): DiffCardSpan[] => [
      index ? {text: '  ', tone: 'arrow'} : {text: memberSignRoom, tone: 'sign', sign: memberSign(tone)},
      {text: part, tone},
    ]),
  )
  // Whole members only, each that fits in turn (a long one left out doesn't hide the short ones after it); when they
  // don't all fit, the last line says how many are left.
  const total = lines.reduce((sum, member) => sum + member.length, 0)
  const room = total <= limit ? limit : limit - 1
  let used = 0
  const shown = lines.filter(member => {
    if (used + member.length > room) return false
    used += member.length
    return true
  })
  shown.forEach((member, index) => {
    for (const spans of member) {
      card.lines.push({
        ...wrapKey(`field-${field}-member-${index}`, member.length),
        x: card.left,
        y: nextLine(card),
        className: 'node-field-value',
        identifier: true,
        spans,
      })
    }
  })
  const more = members.length - shown.length
  if (more) {
    card.lines.push({
      x: card.left,
      y: nextLine(card),
      className: 'node-field-value',
      identifier: false,
      spans: [{text: `and ${more} more`, tone: 'note'}],
    })
  }
}

/**
 * A field's change on one line where it fits, wrapped otherwise (the wrap-before-truncating rule), onto up to
 * `changedValueLines` lines; past them, the part that differs whole, and only when even that is too long is it cut.
 */
function writeFieldValue(card: CardLines, field: FieldLine, index: number): void {
  if (field.members) {
    writeMembers(card, field.members, index)
    return
  }
  let excerpt = false
  const value = (spans: DiffCardSpan[], wrap: {wrap?: string} = {}): void => {
    const line = {...wrap, x: card.left, y: nextLine(card), className: 'node-field-value', identifier: true, spans}
    card.lines.push(excerpt ? {...line, excerpt} : line)
  }
  const values = fieldLineValues(field)
  // A field only one revision has: its one value alone, never a change from or to `null`.
  if (values.status !== 'modified') {
    const tone = presenceTone[values.status]
    const {parts, cut} = presenceLines(values.value, card.room)
    if (cut && !card.cut.includes(values.value)) card.cut.push(values.value)
    parts.forEach(part => value([{text: part, tone}], wrapKey(`field-${index}-${tone}`, parts.length)))
    return
  }
  const limit = diffCardMetrics.changedValueLines
  let {before, after} = values
  if (fieldValueLength({before, after}) <= card.room) {
    value(inlineChange(before, after))
    return
  }
  const cut = card.cut.length
  let lines = changeLines(card, before, after, card.room)
  // Too long whole: first the part that differs, whole, leaving out only what both sides share (an unbounded budget),
  // then, each side getting half the lines less the arrow before the new value, smaller excerpts until it fits (text
  // that wraps early at its separators needs them).
  const most = card.room * Math.floor(limit / 2) - 2
  for (
    let budget = Number.POSITIVE_INFINITY;
    lines.length > limit && budget > excerptBudget.least;
    budget = Math.min(most, Math.floor(budget * excerptBudget.shrink))
  ) {
    ;[before, after] = changedExcerpt(values.before, values.after, budget)
    card.cut.length = cut
    lines = changeLines(card, before, after, card.room)
  }
  // An excerpt shows part of each value: the tooltip has both whole, not the excerpts or what they cut.
  if (before !== values.before || after !== values.after) {
    excerpt = true
    card.cut.length = cut
    for (const whole of [values.before, values.after]) if (!card.cut.includes(whole)) card.cut.push(whole)
  }
  if (fieldValueLength({before, after}) <= card.room) value(inlineChange(before, after))
  else changeGroups(lines, `field-${index}`, value)
}

/** A change's lines (`changeLines`), each with the `wrap` key of its value: the old one's lines, then the new one's. */
function changeGroups(lines: DiffCardSpan[][], key: string, write: (spans: DiffCardSpan[], wrap: {wrap?: string}) => void): void {
  const side = (spans: DiffCardSpan[]) => (spans.at(-1)?.tone === 'was' ? 'was' : 'now')
  const count = (name: string) => lines.filter(spans => side(spans) === name).length
  for (const spans of lines) write(spans, wrapKey(`${key}-${side(spans)}`, count(side(spans))))
}
