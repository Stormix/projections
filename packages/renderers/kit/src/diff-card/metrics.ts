import type {Entity, LabelFormat} from '@githubnext/projections-schemas'
import type {LabelRun} from '../label-runs.js'
import {cardTextMetrics} from '../card-text.js'
import type {CardMetrics} from '../card-metrics.js'
import {changedValueLines, diffCardSpacing} from '../constants.js'
import type {FieldLine} from '../diff/lines.js'
import type {StatusFit, StatusPart} from '../emphasis.js'
import type {StatusChange} from '../svg-status.js'

/**
 * A graph card's text in diff mode, laid out whole. The card is as wide as its
 * longest line needs, up to the widest card (`cardWidthRange`); longer names,
 * types, versions and field values wrap onto more lines (after `_ . / - , :`,
 * a space, or before a capital inside a camelCase name or a bracket opening
 * arguments, an index or a generic; never inside a word,
 * see `wrapText`) and the card grows to hold them; the union layout places the
 * taller cards. Only a word longer than a whole line is cut, with an ellipsis,
 * and the card's tooltip has it whole (`cut`). Positions are in card units from
 * the card's top-left corner.
 */
export interface DiffCardText {
  /** Every line of text, top to bottom, each at its own position: draw them as they are (see `DiffCardLines`). */
  lines: DiffCardLine[]
  /** The card's width: what its text needs on one line, within `cardWidthRange`. */
  width: number
  /** The card's height: its kind's own height, or taller for its text, footer included. */
  height: number
  /** The lines the status footer holds its explanation on, when it fits it (`StatusFit` `fit`). */
  statusLines?: number
  /**
   * Text the card cut short with an ellipsis, whole, for its tooltip: a word longer than a line, which no line breaks
   * inside (see `wrapText`).
   */
  cut: string[]
}

/** One line of a diff card's text: an SVG `<text>` at (`x`, `y`) made of styled spans. */
export interface DiffCardLine {
  /** Where the line starts, from the card's left side; where it ends when `anchor` is `end`. */
  x: number
  /** Text baseline, from the card's top. */
  y: number
  /** `end` for a line aligned to the card's right (a detail beside the kind line); starts at `x` otherwise. */
  anchor?: 'end'
  /**
   * The line's role, for its style: `node-kind`, `node-label`, `node-detail`, `node-field-key` or
   * `node-field-value`.
   */
  className: string
  /** Drawn in the monospace font (an identifier or value). */
  identifier: boolean
  /** The line's text in runs, each in its own tone. */
  spans: DiffCardSpan[]
  /**
   * A label's line that leads with a request method's pill (`SvgHttpMethod`, `DiffCardInput.method`): the method, the
   * pill's left edge from the card's left side (the line's text starts `methodRoom` characters on, at `x`), and the
   * text's scale it is measured in. A method that changed while its path didn't leads one line with its old method
   * too (`was`), drawn as `HttpMethod` draws a changed one: the old change pill, the change arrow and the new
   * (`SvgHttpMethodChange`). A relabeled route's old and new lines whose methods differ draw theirs as those change
   * pills (`replaced`), the old one removed, the new one added.
   */
  method?: {name: string; x: number; textScale: number; was?: string; replaced?: 'removed' | 'added'}
  /** The items whose change the line shows, when they aren't its card (see `FieldLine.of`). */
  of?: readonly string[]
  /**
   * The line shows an excerpt of a changed value: what both sides share at their start or end is left out, marked by
   * an ellipsis, by design (the changed-value rule, `changedValueLines`). Drawn as `excerptAttribute`, which the
   * `wrap-before-cut` check passes by.
   */
  excerpt?: boolean
  /**
   * Names the value this line is part of when the value wraps onto more lines, the same for each of its lines (see
   * the SDK's `wrapAttribute`).
   */
  wrap?: string
}

/** A run of a diff card line's text in one tone. */
export interface DiffCardSpan {
  /** The text, verbatim. */
  text: string
  /**
   * `was` (struck, removed hue), `now` (added hue), `arrow` or `note` (muted sans), or `sign`: room at the line's start
   * for the change icon of a list member it leads (`sign`), which the card draws there (`DiffCardLines`).
   */
  tone?: 'was' | 'now' | 'arrow' | 'note' | 'sign'
  /** The change a `sign` span's icon stands for. */
  sign?: 'added' | 'removed'
  /**
   * `code` sets this run in the code font on a line that isn't (a data key a summary line names, see
   * `FieldLine.field`): one line of text and code runs.
   */
  font?: 'code'
  /** A note that describes the view around the card rather than the card (see `KindLineText.context`). */
  context?: boolean
  /**
   * The format of the label run the span is part of, on a label line that mixes code and text (see
   * `DiffCardInput.labelRuns`): the span sets that run's font. Absent, the span is in its line's font.
   */
  format?: LabelFormat
  /** A note that names what changed in a value (a summary's changed paths, `FieldLine.details`): a changed value. */
  changed?: boolean
}

/** What `diffCardText` lays out: an entity row's two versions and the renderer's card text for it. */
export interface DiffCardInput {
  /** The entity in the Before revision; at least one of `before` and `after` must be given. */
  before?: Entity | undefined
  /** The entity in the After revision; its kind is drawn, else Before's, and a changed label shows both. */
  after?: Entity | undefined
  /** The card's kind line (see `GraphCanvasProps.kindLine`); the entity's kind otherwise. */
  kind?: {text: string; identifier?: boolean; note?: string; context?: boolean} | undefined
  /** Whether the card shows an icon before its kind line (see `GraphCanvasProps.icon`), which its kind line makes room for. */
  icon?: boolean | undefined
  /** A short identifier at the right of the kind line, per revision (see `GraphCanvasProps.detail`). */
  detail?: ((entity: Entity) => string | undefined) | undefined
  /** The data field `detail` shows, if it shows one (see `GraphCanvasProps.detailField`). */
  detailField?: string | undefined
  /** Header metrics, measured including their value transitions (see `GraphCanvasProps.metrics`). */
  metrics?: CardMetrics | undefined
  /**
   * The pair's presentation fields (`presentationFields`), whose differences are never a change: a header metric
   * (`CardMetric.path`) or the detail (`detailField`) showing one reads as unchanged, the after revision's value.
   */
  presentation?: ReadonlySet<string> | undefined
  /** The label is human language, drawn in sans; read only without `labelRuns`. */
  prose?: boolean
  /** The request method an entity's label leads with, drawn as a pill (see `GraphCanvasProps.method`). */
  method?: ((entity: Entity) => string | undefined) | undefined
  /**
   * Each revision's label as runs (see `GraphCanvasProps.labelRuns`), each drawn in its own font, as a card in the
   * other comparison modes draws it. Absent, a label is one run: text when `prose`, else code.
   */
  labelRuns?: ((entity: Entity) => readonly LabelRun[]) | undefined
  /**
   * Most lines the label's width is measured on (see `GraphCanvasProps.labelLines`, `titleLines` by default), by the
   * card label width rule (`cardLabelWidth`): a label longer than the widest card holds on one line needs only the
   * widest line of the block it wraps onto, so long dotted names don't widen the card to the widest. It still wraps
   * whole, however many lines it takes.
   */
  labelLines?: number | undefined
  /** Field changes drawn under the label (see `GraphCanvasProps.changedFields`), at most `fieldLineLimit` of each item's. */
  fields?: readonly FieldLine[] | undefined
  /** The parts of the card's status footer (see `SvgChangeStatus`), which the card is wide enough to hold. */
  status?: readonly StatusPart[] | undefined
  /** How the footer holds an explanation wider than the card (`StatusFit`); cut short by default. */
  statusFit?: StatusFit | undefined
  /** The row's change, for the volatile marker a fitting footer makes room for (`markerRoom`). */
  change?: StatusChange | undefined
  /** The theme's extra-small type size over the default 12 (see `GraphCardText.textScale`). */
  textScale?: number | undefined
  /** Room kept free at the right of the kind line, for an expander (see `EntityCard`). */
  reserve?: number | undefined
  /**
   * The card's width, when the graph's cards share one (at least what this card's text needs on one line, see
   * `DiffCardText.width`); by default the card's own.
   */
  width?: number | undefined
}

/**
 * Card geometry in card units: text runs from `textLeft` (`fileTextLeft` on a file card, after its icon) to
 * `textInset` before the card's right side. Advances are at the type scale's default size (12): `textScale` scales them.
 */
export const diffCardMetrics = {
  textLeft: cardTextMetrics.inset,
  textInset: cardTextMetrics.inset,
  fileTextLeft: cardTextMetrics.fileInset,
  /** Advance of one character at the card's text size (12px), rounded up so text never needs more room than reserved. */
  charWidth: cardTextMetrics.monoAdvance,
  firstBaseline: cardTextMetrics.firstBaseline,
  line: diffCardSpacing.line,
  /** Extra space above the label, and above the field changes. */
  labelGap: diffCardSpacing.labelGap,
  fieldsGap: diffCardSpacing.fieldsGap,
  fieldGap: 2,
  /** Space under the last line, above the footer. */
  bottom: diffCardSpacing.bottom,
  fieldLineLimit: diffCardSpacing.fieldLineLimit,
  /** Advance of one character of human text (a kind line in words), narrower than the monospace one. */
  proseCharWidth: cardTextMetrics.proseAdvance,
  /** A field value longer than this many lines is left to the detail panel: the card says so instead of showing part of it. */
  valueLineLimit: diffCardSpacing.valueLineLimit,
  /** The most lines a changed field value's old and new sides take together (see `changedValueLines`). */
  changedValueLines,
  /** A label is laid out whole, on as many lines as it needs (see `DiffCardText`). */
  labelLines: Number.POSITIVE_INFINITY,
} as const
