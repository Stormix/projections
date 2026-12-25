import {normalizedRuns, runsFormat, type LabelRun} from '@githubnext/projections-renderer-sdk/presentation'
import {wrapCut, wrapText, wrapTitle, textSegments} from './wrap.js'
import {cutKeepingEnd} from './cut.js'
import {graphemeBoundaries} from './graphemes.js'
import {cutRuns, labelRunsWidth, runAdvance, runStyle, type LabelCut} from './label-runs.js'
import {cardTextMetrics, titleLines, kindLineLength, subtitleMetrics} from './constants.js'
export {cardTextMetrics, cardWidthRange, subtitleMetrics, kindLineLength, titleLines} from './constants.js'

/** A card's kind line, the small text above its label (see `GraphCanvasProps.kindLine` and `entityKindLine`). */
export interface KindLineText {
  /** The text as drawn; a long one is cut at its end, after its note gives way (see `kindText`). */
  text: string
  /** Draw `text` in monospace, as code (a resource type, a qualified name); sans when unset. */
  identifier?: boolean
  /**
   * Text after the kind line in sans, after a ` · ` (`aws_db_instance · Replace`); `Inferred` follows it when the
   * entity is inferred.
   */
  note?: string
  /**
   * The note describes the view around the entity, not the entity: a count of what else it shows or leaves out, which
   * differs as what a view shows differs. It is marked as context (`contextAttribute`), which the renderer checks don't
   * compare across views, and stays out of the card's tooltip.
   */
  context?: boolean
}

/**
 * An entity kind as a card shows it when the renderer gives no kind line of its own: the renderer's declared word for
 * it (`label`, `GraphCanvasProps.kindLabel`) exactly as declared, in sans ("Workspace"). Without one, a plain word or
 * phrase (`resource`, `data-source`, `message_queue`) is a category, so it reads as words in sans, its case as
 * written ("resource", "data source"; no casing is derived from it); anything code-like (dots, slashes, colons, inner
 * capitals, digits) is data, shown verbatim in mono.
 */
export function entityKindLine(kind: string, label?: string): KindLineText {
  if (label !== undefined) return {text: label}
  if (!/^[a-z]+(?:[-_ ][a-z]+)*$/u.test(kind)) return {text: kind, identifier: true}
  return {text: kind.replaceAll(/[-_]+/gu, ' ')}
}

/**
 * The room for one row of text in a card's footer band (a change line such as `Lifetime Scoped → Singleton`, above
 * the status), in card units: the card's `width` less its text inset on each side. Footer rows are centred on the
 * card (see `SvgFooterRow`), so text laid out within this keeps the inset from both sides; longer text wraps onto
 * more rows.
 */
export function cardFooterRoom(width: number): number {
  return width - 2 * cardTextMetrics.inset
}

/** The style text is drawn in on a card: code in monospace, human text in sans, and a sans label in semibold. */
export type CardTextStyle = 'mono' | 'prose' | 'label'

/** How far one character of a card text style advances, in card units at the default size. */
const styleAdvances: Record<CardTextStyle, keyof typeof cardTextMetrics> = {
  mono: 'monoAdvance',
  prose: 'proseAdvance',
  label: 'labelAdvance',
}
const advanceOf = (style: CardTextStyle): number => cardTextMetrics[styleAdvances[style]]

/** Width of `text` drawn in `style`, in card units, at `textScale` times the default size. */
export function cardTextWidth(text: string, style: CardTextStyle, textScale = 1): number {
  return text.length * advanceOf(style) * textScale
}

/** `text` cut to at most `room` characters: whole when it fits, else its start and an ellipsis. */
export function cutText(text: string, room: number): string {
  return text.length <= room ? text : `${text.slice(0, Math.max(1, room - 1))}…`
}

/**
 * Human text in sans on lines `room` card units wide: whole words fill each line (a word wider than a line is cut), and
 * text needing more than `max` lines ends its last in an ellipsis. Empty text is no lines.
 */
export function proseLines(text: string, room: number, textScale = 1, max: number = subtitleMetrics.lines): string[] {
  const fits = Math.max(1, Math.floor(room / cardTextWidth('x', 'prose', textScale)))
  const words = text.split(/\s+/u).filter(Boolean)
  const lines: string[] = []
  let line = ''
  for (const word of words) {
    const next = line ? `${line} ${word}` : word
    if (next.length <= fits) {
      line = next
      continue
    }
    if (line) lines.push(line)
    line = word
    if (lines.length === max) {
      line = ''
      break
    }
  }
  if (line) lines.push(line)
  const cut = lines.length > max || lines.join(' ').length < words.join(' ').length
  const shown = lines.slice(0, max).map(item => cutText(item, fits))
  if (cut && shown.length) {
    shown[shown.length - 1] = `${shown
      .at(-1)!
      .slice(0, Math.max(1, fits - 1))
      .replace(/\s+$/u, '')}…`
  }
  return shown
}

/** How many characters of a card's label fit on a line of a card `width` wide, with `reserve` kept free at its right. */
export function labelRoom(width: number, prose: boolean, textScale = 1, reserve = 0): number {
  return Math.floor((width - 2 * cardTextMetrics.inset - reserve) / cardTextWidth('x', prose ? 'label' : 'mono', textScale))
}

/**
 * A card's label on lines of `room` characters, by the wrap-before-truncating rule: whole on one when it fits, else
 * wrapped between its words, after its dots, slashes and other separators, or before a capital inside a camelCase name
 * or an opening bracket, and inside a word only where the word alone is longer than a line (see `wrapTitle`), onto at
 * most `max` lines (`titleLines` by default). Only a label that needs more is cut, keeping its end (`cutKeepingEnd`),
 * where names that share a start tell themselves apart. With `max` 1 (a file's path) a longer label is cut on its one
 * line the same way.
 */
export function cardLabelLines(label: string, room: number, max: number = titleLines): string[] {
  if (label.length <= room) return [label]
  if (max <= 1) return [cutKeepingEnd(label, room)]
  const lines = wrapTitle(label, room)
  if (lines.length <= max) return lines
  // The lines before the last are the label's own start, never cut (`wrapTitle` stops only at a hash it cuts).
  const kept = lines.slice(0, max - 1)
  return [...kept, cutKeepingEnd(label.slice(kept.join('').length), room)]
}

/**
 * The fewest characters a line of a label wrapped onto at most `max` lines needs (see `cardLabelLines`): its whole
 * length when it fits in `room`, else the narrowest line that wraps it onto no more lines than `room` does, between its
 * words, so a long name takes a balanced block, not one long line and a short one. A label with a word longer than
 * `room` has no narrower block: it takes all of `room`, so the word breaks inside as little as it can.
 */
export function wrappedLabelRoom(label: string, room: number, max: number = titleLines): number {
  if (label.length <= room) return label.length
  const widest = wrapText(label, room)
  if (max <= 1 || wrapCut(label, widest)) return room
  const lines = Math.min(max, widest.length)
  for (let narrower = Math.ceil(label.length / lines); narrower < room; narrower++) {
    const wrapped = wrapText(label, narrower)
    // A narrower line that cuts a word the room keeps whole is no narrower block.
    if (wrapped.length <= lines && !wrapCut(label, wrapped)) return narrower
  }
  return room
}

/**
 * The card label width rule: the width a card's label needs, in card units, drawn in `style`. A label longer than
 * `room` characters (a line of the widest card) that wraps onto at most `lines` lines needs only the widest line of the
 * balanced block it wraps onto (see `wrappedLabelRoom`); otherwise, including a label cut short at the widest card, its
 * whole length. Every graph card sizes its label by it, a revision's (`graphCardWidth`) and a diff's
 * (`diffCardText`), so a graph of long dotted names (`GraphCanvasProps.labelLines`) is as narrow in diff mode as in
 * the others.
 */
export function cardLabelWidth(label: string, style: 'mono' | 'label', room: number, lines: number = titleLines, textScale = 1): number {
  const wrapped = wrappedLabelRoom(label, room, lines)
  return wrapped < room ? wrapped * cardTextWidth('x', style, textScale) : cardTextWidth(label, style, textScale)
}

/**
 * The card label wrap rule: the characters a line of a label holds on a card whose label lines hold `fits` (both
 * counted in the label's own style), when it may wrap onto `lines` lines on lines of `room` characters (a line of the
 * widest card, see `cardWidthRange`). A label that fits the card's line stays on one line. A longer one breaks at the
 * balanced block it wraps onto (`wrappedLabelRoom`, the block `cardLabelWidth` sizes the card for) on the widest line
 * a card reaches: `room`, or this card's own `fits` where the graph's shared width is wider still (a header metric
 * on another card widens them all), so it takes no more lines than its card needs. Where it breaks then depends only on
 * the label and the card's width, which is the same at every progress, in every mode that draws the card that wide.
 * Otherwise (one line, or a word longer than a line, which no narrower block holds) it uses all the card holds, `fits`.
 */
export function cardLabelWrapRoom(label: string, room: number, fits: number, lines: number = titleLines): number {
  if (lines <= 1 || label.length <= fits) return fits
  const reach = Math.max(room, fits)
  const block = wrappedLabelRoom(label, reach, lines)
  return block < reach ? Math.min(fits, block) : fits
}

/**
 * A kind line cut to `room` characters: whole when it fits, else its start and an ellipsis (see `cutText`). A kind is
 * read from its start, so it is never cut there; a card cuts its note before its kind (see `GraphCanvasProps.kindLine`).
 */
export function kindText(text: string, room = kindLineLength): string {
  return cutText(text, Math.max(1, room))
}

/** A detail (a version) as a card shows it: at most `cardTextMetrics.detailLength` characters. */
export function detailText(text: string): string {
  return cutText(text, cardTextMetrics.detailLength)
}

/** The note after a kind line (the renderer's, then `Inferred`), or nothing. */
export function kindNote(kind: KindLineText | undefined, inferred: boolean): string {
  return [kind?.note, inferred ? 'Inferred' : undefined].filter(Boolean).join(' · ')
}

/** How many characters a kind line's note starts with that describe the view around its card (`KindLineText.context`). */
export function contextLength(kind: KindLineText | undefined): number {
  return kind?.context && kind.note ? kind.note.length : 0
}

/**
 * A kind line's note as shown, in parts: its first `context` characters, the renderer's note that describes the view
 * around the card (see `contextLength`), then the rest, `Inferred` say, which describes the card.
 */
export function noteParts(shown: string, context: number): {text: string; context: boolean}[] {
  return [
    {text: shown.slice(0, context), context: true},
    {text: shown.slice(context), context: false},
  ].filter(part => part.text)
}

/** The runs a single run's lines make: each line one run of its format. */
const asRuns = (lines: readonly string[], format: LabelRun['format']): LabelRun[][] => lines.map(text => (text ? [{text, format}] : []))

/**
 * Pieces a line of mixed runs may break between: each run's break opportunities (`textSegments`) and its ends, where
 * they are grapheme boundaries of the whole label (`graphemeBoundaries`). A grapheme spanning two runs (a letter in
 * words and its accent in code) keeps its runs together in one piece, each in its own font.
 */
function pieces(runs: readonly LabelRun[]): LabelRun[][] {
  const boundaries = new Set(graphemeBoundaries(runs.map(run => run.text).join('')))
  const all: LabelRun[][] = []
  let piece: LabelRun[] = []
  let offset = 0
  for (const run of runs) {
    for (const text of textSegments(run.text)) {
      piece.push({text, format: run.format})
      offset += text.length
      if (!boundaries.has(offset)) continue
      all.push(piece)
      piece = []
    }
  }
  return all
}

/** The width of a line less the spaces it ends in, which don't count against its room. */
function lineWidth(line: readonly LabelRun[], textScale: number): number {
  const last = line.at(-1)
  if (!last) return 0
  return labelRunsWidth([...line.slice(0, -1), {text: last.text.trimEnd(), format: last.format}], textScale)
}

/**
 * A label's runs on lines `room` card units wide, each run in its own font. Runs of one format are laid out as a card
 * label of that font always was (`cardLabelLines`, by characters of its advance), so declaring a format never moves a
 * line break. Mixed runs fill each line with whole pieces (`pieces`: between runs and at each run's break
 * opportunities), and a label needing more than `max` lines, or a piece wider than a line, has its last line cut
 * (`cutRuns`, at its `end` or `start`). An empty label is one empty line.
 */
export function labelRunLines(
  runs: readonly LabelRun[],
  room: number,
  max: number = titleLines,
  textScale = 1,
  cut: LabelCut = 'end',
): LabelRun[][] {
  const format = runsFormat(runs)
  if (format !== 'mixed') {
    const text = runs.map(run => run.text).join('')
    const characters = Math.floor(room / runAdvance(format, textScale))
    if (cut === 'start' && max <= 1) return [cutRuns(runs, room, textScale, 'start')]
    return asRuns(cardLabelLines(text, characters, max), format)
  }
  if (max <= 1 || labelRunsWidth(runs, textScale) <= room) return [cutRuns(runs, room, textScale, cut)]
  const lines: LabelRun[][] = []
  let line: LabelRun[] = []
  const all = pieces(runs)
  for (const [index, piece] of all.entries()) {
    if (lineWidth([...line, ...piece], textScale) <= room) {
      line.push(...piece)
      continue
    }
    // A line with lines left after it is done; the piece starts the next, if it fits there on its own.
    if (line.length && lines.length < max - 1) {
      lines.push(line)
      line = []
      if (lineWidth(piece, textScale) <= room) {
        line.push(...piece)
        continue
      }
    }
    // The last line, or a piece wider than a whole line: what is left is cut to fit.
    lines.push(cutRuns([...line, ...all.slice(index).flat()], room, textScale, cut))
    return lines.map(normalizedRuns)
  }
  lines.push(line)
  return lines.map(normalizedRuns)
}

/**
 * A graph card's label runs on lines `room` card units wide, on a graph whose widest card's label lines are `widest`
 * units. Runs of one format break by the card label wrap rule (`cardLabelWrapRoom`), by characters of their font, as
 * an undeclared label always has; mixed runs as `labelRunLines` lays them out in `room`.
 */
export function cardLabelRunLines(
  runs: readonly LabelRun[],
  room: number,
  widest: number,
  max: number = titleLines,
  textScale = 1,
): LabelRun[][] {
  const format = runsFormat(runs)
  if (format === 'mixed') return labelRunLines(runs, room, max, textScale)
  const advance = runAdvance(format, textScale)
  const text = runs.map(run => run.text).join('')
  const fits = Math.floor(room / advance)
  return asRuns(cardLabelLines(text, cardLabelWrapRoom(text, Math.floor(widest / advance), fits, max), max), format)
}

/**
 * The width a card's label needs, as `cardLabelWidth` measures one in a single font: runs of one format exactly as it
 * does; mixed runs their widest line when they wrap onto at most `lines` lines in `room` card units (the widest
 * card's label room), else their whole width.
 */
export function labelRunsCardWidth(runs: readonly LabelRun[], room: number, lines: number = titleLines, textScale = 1): number {
  const format = runsFormat(runs)
  if (format !== 'mixed') {
    const characters = Math.floor(room / runAdvance(format, textScale))
    return cardLabelWidth(runs.map(run => run.text).join(''), runStyle(format), characters, lines, textScale)
  }
  const whole = labelRunsWidth(runs, textScale)
  if (whole <= room || lines <= 1) return whole
  return Math.max(...labelRunLines(runs, room, lines, textScale).map(line => lineWidth(line, textScale)))
}
