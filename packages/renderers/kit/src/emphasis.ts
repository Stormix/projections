import type {ChangeStatus, Entity, Relationship} from '@githubnext/projections-schemas'
import {
  type EntityChange,
  type ScheduledStep,
  diffEmphasis,
  emphasisRise,
  variedBeyond,
} from '@githubnext/projections-renderer-sdk/presentation'
import {crossfaded, showsAfter} from '@githubnext/projections-renderer-sdk/crossover'
import {unitProgress} from './motion.js'
import type {IconName} from '@githubnext/projections-renderer-sdk/protocol'
import {isDrawn} from './policy/emphasis.js'
import {presenceOpacity} from './policy/presence.js'
import {statusLine} from './status-line.js'
import {cssPrecision, percentWhole} from './constants.js'
import {kitMessages, type KitMessageId, type KitMessages} from './messages.js'
export {graphEdgeWeight} from './constants.js'
export {joinStatusLabels, statusLine} from './status-line.js'

/** Identity change and content change are orthogonal; presentation folds them into one label. */
export type ChangeClassification = ChangeStatus | 'renamed'

/** The ID of each change's word in the kit's messages (`kitMessages`): `status.added` for `added`. */
export const statusMessageIds = {
  added: 'status.added',
  removed: 'status.removed',
  modified: 'status.modified',
  renamed: 'status.renamed',
  unchanged: 'status.unchanged',
} as const satisfies Record<ChangeClassification, KitMessageId>

/** The ID of the words for a renamed item that also changed (`describeChange`), by its other change. */
const renamedAndMessageIds = {
  added: 'status.renamed-and-added',
  removed: 'status.renamed-and-removed',
  modified: 'status.renamed-and-modified',
} as const satisfies Record<Exclude<ChangeStatus, 'unchanged'>, KitMessageId>

/** Each change's word in `messages`, in sentence case (`Added`, `Renamed`). */
function statusWords(messages: KitMessages): Record<ChangeClassification, string> {
  return {
    added: messages[statusMessageIds.added],
    removed: messages[statusMessageIds.removed],
    modified: messages[statusMessageIds.modified],
    renamed: messages[statusMessageIds.renamed],
    unchanged: messages[statusMessageIds.unchanged],
  }
}

/**
 * The word for each change, in sentence case, as status text and accessible names say it (`Added`, `Renamed`): the
 * English defaults of the kit's messages (`statusMessageIds`). Inside a renderer, read a word that the renderer may
 * have replaced through `useKitMessage(statusMessageIds[status])`.
 */
export const statusLabels: Record<ChangeClassification, string> = statusWords(kitMessages)

interface Classifiable {
  status: ChangeStatus
  renamed?: boolean | undefined
  /** The comparison's volatile values (`change.varied`); within tolerance only, an item stays unchanged. */
  varied?: EntityChange<unknown>['varied'] | undefined
}

/**
 * The one change a row presents: its status, except that a renamed row whose content is unchanged is `renamed`. A
 * renamed and otherwise changed row keeps its status (see `describeChange` and `statusParts` for both).
 */
export function classifyChange(change: Classifiable): ChangeClassification {
  return change.renamed && change.status === 'unchanged' ? 'renamed' : change.status
}

/**
 * Whether a row changed in two ways, renamed and changed: no one hue is right for it, so a card draws it neutral
 * (`pk-mixed-change`), never one change color inside another, and its one status line (`statusLine`) says both in the
 * hue of its content's change ("Renamed and modified").
 */
export function mixedChange(change: Classifiable): boolean {
  return Boolean(change.renamed) && change.status !== 'unchanged'
}

/**
 * The kit's words a status helper was given, else its English: a helper passed straight to `Array.map` is given the
 * index there, not words.
 */
function givenWords(messages: unknown): KitMessages {
  return isWords(messages) ? messages : kitMessages
}

/** Whether a status helper's second argument is the kit's words (`KitMessages`), not an index. */
function isWords(messages: unknown): messages is KitMessages {
  return typeof messages === 'object' && messages !== null
}

/**
 * A change in words for titles and accessible names: its label, or both for a renamed and changed row (`Renamed and
 * modified`), in `messages` (the kit's English by default).
 */
export function describeChange(change: Classifiable): string
// eslint-disable-next-line @typescript-eslint/unified-signatures -- one optional parameter would refuse `rows.map(describeChange)`
export function describeChange(change: Classifiable, messages: KitMessages): string
export function describeChange(change: Classifiable, messages?: unknown): string {
  const words = givenWords(messages)
  if (change.renamed && change.status !== 'unchanged') return words[renamedAndMessageIds[change.status]]
  return words[statusMessageIds[classifyChange(change)]]
}

/**
 * Text glyphs for each change (`+` added, `−` removed, `~` modified, `→`
 * renamed), for plain-text contexts such as titles and the host's text view.
 * Rendered status draws `statusIcons` instead, always beside the word.
 */
export const statusGlyphs: Record<ChangeClassification, string> = {
  added: '+',
  removed: '−',
  modified: '~',
  renamed: '→',
  unchanged: '',
}

/** The icon that accompanies each change's word (see `Icon`). */
export const statusIcons: Record<Exclude<ChangeClassification, 'unchanged'>, IconName> = {
  added: 'added',
  removed: 'removed',
  modified: 'modified',
  renamed: 'renamed',
}

/**
 * One icon-and-word part of a change's status. `status` chooses the change
 * color; a renderer may word a domain's changes its own way (`−/+ Replace`)
 * as long as glyph and word say what the color says. A status is drawn as one
 * icon and one string: where a change has several parts (renamed and modified,
 * or a domain's two words), the kit joins them into one (`statusLine`) before
 * drawing, so no status ever draws two icons.
 */
export interface StatusPart {
  /** The change this part stands for, which chooses its color. */
  status: ChangeClassification
  /** The part as a text glyph, for plain-text contexts (titles, keys); rendered status shows `icon`. */
  glyph: string
  /** The icon drawn beside the word (see `Icon`). */
  icon: IconName
  /** The word, in sentence case (`Added`, or a domain's own such as `Replace`). */
  label: string
  /** The label describes the actual change in prose, not just its classification. */
  explainsChange?: boolean
}

/**
 * How a card's status holds an explanation (`StatusPart.explainsChange`) wider than the card: `cut` short with an
 * ellipsis, the card keeping its width; or `fit`, the card widening for it on one line up to `statusFitMetrics.widest`,
 * then breaking it between words onto more lines where the card can grow (a diff card), and only past those ending its
 * last line with an ellipsis after a whole word. A `fit` status never breaks or cuts a word.
 */
export type StatusFit = 'cut' | 'fit'

/**
 * A change's status as glyph-and-word parts: one, or two for a renamed and otherwise changed item, worded in `messages`
 * (the kit's English by default).
 */
export function statusParts(change: Classifiable): StatusPart[]
// eslint-disable-next-line @typescript-eslint/unified-signatures -- one optional parameter would refuse `rows.map(statusParts)`
export function statusParts(change: Classifiable, messages: KitMessages): StatusPart[]
export function statusParts(change: Classifiable, messages?: unknown): StatusPart[] {
  const words = givenWords(messages)
  const part = (status: Exclude<ChangeClassification, 'unchanged'>) => ({
    status,
    glyph: statusGlyphs[status],
    icon: statusIcons[status],
    label: words[statusMessageIds[status]],
  })
  if (!isChanged(change)) return []
  const status = classifyChange(change)
  if (change.renamed && change.status !== 'unchanged') return [part('renamed'), part(change.status)]
  return status === 'unchanged' ? [] : [part(status)]
}

/**
 * The status a status draws at `emphasis`, as its one line (`statusLine`), and whether it draws it: the line while it
 * does; while it doesn't, with `reserve`, the line of a status that may wrap (joined from more than one part, or beside
 * the volatile marker), laid out unseen with the marker, so it keeps its height as it fades (a lone word fits the line
 * its holder keeps anyway); else none. `worded` is a domain's own wording of the change (see `StatusPart`), its generic
 * parts otherwise, worded in `messages` (the kit's English by default).
 */
export function shownStatusParts(
  change: Classifiable,
  emphasis: number,
  reserve: boolean,
  worded?: readonly StatusPart[],
  messages: KitMessages = kitMessages,
): {parts: StatusPart[]; drawn: boolean} {
  const drawn = isDrawn(emphasis)
  const source = worded ?? statusParts(change, messages)
  const line = statusLine(source, messages)
  const all = line ? [line] : []
  // A renderer's own words may be wider than the room its holder keeps for a lone English word, so they're kept too.
  const wraps = source.length > 1 || variedBeyond(change) || messages !== kitMessages
  return {parts: drawn || (reserve && wraps) ? all : [], drawn}
}

/** Whether a row carries a change worth emphasizing. */
export function isChanged(change: Classifiable): boolean {
  return change.status !== 'unchanged' || Boolean(change.renamed)
}

/**
 * How strongly to emphasize a change, ignoring steps: the host's
 * `highlighting` for changed rows, 0 for everything else. Highlighting is
 * exactly 0 at both endpoints, so nothing looks changed there. Renderers use
 * the step-scoped `RendererProps.emphasis` (see `stepEmphasis`) instead.
 */
export function presentedEmphasis(change: Classifiable, highlighting: number): number {
  if (!isChanged(change) || !Number.isFinite(highlighting)) return 0
  return Math.max(0, Math.min(1, highlighting))
}

const edgeColors: Record<ChangeClassification, string> = {
  added: 'var(--green)',
  removed: 'var(--red)',
  modified: 'var(--amber)',
  renamed: 'var(--violet)',
  unchanged: 'var(--edge)',
}

/** `base` blended toward a change's color by `emphasis` (0 to 1), as a relationship's line and its label are drawn. */
function towardChange(base: string, change: ChangeClassification, emphasis: number, color = edgeColors[change]): string {
  const strength = Math.round(emphasis * percentWhole)
  return `color-mix(in srgb, ${base} ${percentWhole - strength}%, ${color} ${strength}%)`
}

/**
 * Text paint for a change, blended from `base` (muted text) toward its change color by emphasis, as `edgePaint` blends
 * its relationship's line: an edge label is as highlighted as the arrow it names, and muted without emphasis.
 * `textShare`, a CSS percentage, first blends that much of the text color into the change color, so words on a ground
 * tinted with their own hue (an edge label's pill) keep their contrast.
 */
export function changeTextFill(change: ChangeClassification, emphasis: number, base = 'var(--muted)', textShare?: string): string {
  if (!isDrawn(emphasis)) return base
  const color = textShare ? `color-mix(in srgb, var(--text) ${textShare}, ${edgeColors[change]})` : edgeColors[change]
  return towardChange(base, change, emphasis, color)
}

/**
 * Explicit stroke paint for a relationship, blended toward its change color by
 * emphasis. `weight` is the line's weight relative to the host's border width
 * (the kit's `--stroke`); emphasis thickens it toward the thick border width.
 * `base` is its paint without emphasis (the kit's edge color by default).
 */
export function edgePaint(
  change: Classifiable,
  emphasis: number,
  weight: number,
  base = 'var(--edge)',
): {stroke: string; strokeWidth: string} {
  if (!isDrawn(emphasis)) return {stroke: base, strokeWidth: `calc(var(--stroke) * ${weight})`}
  return {
    stroke: towardChange(base, classifyChange(change), emphasis),
    strokeWidth: `calc(var(--stroke) * ${weight} + (var(--stroke-strong) - var(--stroke)) * ${Math.round(emphasis * cssPrecision) / cssPrecision})`,
  }
}

/**
 * The version of a row a viewer should read at this point: before until halfway, then after. A row that exists on one
 * side only gives that side throughout, so an item that fades in or out with `presence()` (an `EntityCard`) has
 * something to draw while it fades. A row drawn without a fade, such as an item of a list in a card, takes `present`
 * instead, which gives nothing where the row doesn't exist yet or any more.
 */
export function current<T>(change: EntityChange<T>, progress: number): T {
  return crossfaded(change, progress)!
}

/**
 * The version of a row that exists at this point, or nothing where it doesn't: before until halfway, then after, so an
 * added row is absent until halfway and a removed one from then on. For rows drawn without a presence fade, such as a
 * card's list of relationships: skip the rows it leaves out (`rows.map(row => present(row, local)).filter(Boolean)`),
 * so Before lists only what Before has. An item that fades with `presence()` takes `current` instead.
 */
export function present<T>(change: EntityChange<T>, progress: number): T | undefined {
  return showsAfter(progress) ? change.after : change.before
}

/** Linear presence for renderers without staged timing: arrivals fade in, departures out. */
export function entityPresence(change: EntityChange<unknown>, progress: number): number {
  const t = unitProgress(progress)
  return presenceOpacity(change.before !== undefined, change.after !== undefined, t)
}

/** A numeric `data` field interpolated between versions; a missing side counts as 0. */
export function numericValue(change: EntityChange<Entity>, key: string, progress: number): number {
  const before = change.before?.data?.[key]
  const after = change.after?.data?.[key]
  const a = typeof before === 'number' ? before : 0
  const b = typeof after === 'number' ? after : 0
  return a + (b - a) * unitProgress(progress)
}

/** Whether either version of the row has one of `kinds`, so a row that changed kind matches both. */
export function isKind(change: EntityChange<Entity>, ...kinds: string[]): boolean {
  return kinds.includes(change.before?.kind ?? '') || kinds.includes(change.after?.kind ?? '')
}

/** A relationship row's kind: After's, or Before's for a removed relationship. */
export function edgeKind(edge: EntityChange<Relationship>): string {
  return (edge.after ?? edge.before!).kind
}

/** Whether a relationship is present at this point, so lists match the timeline. */
export function edgePresence(edge: EntityChange<Relationship>, progress: number): number {
  return entityPresence(edge, progress)
}

/** One held pane of side by side or swipe (`RendererProps.pane`): the revision it shows. */
export type Pane = 'before' | 'after'

/** A changed item's classification; an item the comparison counts unchanged is unchanged, whatever it holds. */
const classifiedOrUnchanged = (change: Classifiable): ChangeClassification => (isChanged(change) ? classifyChange(change) : 'unchanged')

/**
 * Whether a held pane marks a change: each pane marks only the changes on its side. Before marks what was removed,
 * changed or renamed; After what was added, changed or renamed. Nothing else is marked, and unchanged items are neutral
 * in both, so a removed item is marked only in Before and an added one only in After. Outside a pane (`undefined`: the
 * diff, a transition), every change is marked.
 */
export function paneShows(change: ChangeClassification | Classifiable, pane: Pane | undefined): boolean {
  const classified = typeof change === 'string' ? change : classifiedOrUnchanged(change)
  if (classified === 'unchanged') return false
  return pane === 'before' ? classified !== 'added' : pane === undefined || classified !== 'removed'
}

/** The change a value or item shows in a held pane (`paneShows`), else unchanged; outside a pane, its own change. */
export function paneChange<C extends ChangeClassification>(change: C, pane: Pane | undefined): C | 'unchanged' {
  return paneShows(change, pane) ? change : 'unchanged'
}

/** Step-scoped emphasis for one row: pass the row, and its row ID when the row object has none. */
export type EmphasisOf = (change: Classifiable & {id?: string}, id?: string) => number

/**
 * Change emphasis scoped to each change's own comparison step: a change shows
 * none of the host's highlighting until its step's window begins (in the
 * direction the schedule is travelled, so an explicit reverse order mirrors
 * it), rises over the start of the window, then follows the host's
 * highlighting, which is exactly 0 at both endpoints. Earlier steps never
 * pre-tint later changes. Rows no step places use the host's highlighting.
 * A held pane of side by side or swipe (`pane`) is a static comparison, not a
 * moment of the transition, so the neutral endpoints of the animation don't
 * apply to it: every change on its side (`paneShows`) follows the host's
 * highlighting alike, so Before marks its removals and changes as After marks
 * its additions and changes, and the other side's changes show none.
 */
export function stepEmphasis(schedule: readonly ScheduledStep[], progress: number, highlighting: number, pane?: Pane): EmphasisOf {
  const stepOf = new Map<string, ScheduledStep>()
  if (!pane) for (const step of schedule) for (const id of [...step.entities, ...step.relationships]) stepOf.set(id, step)
  return (change, id = change.id) => {
    if (pane && !paneShows(change, pane)) return 0
    const strength = presentedEmphasis(change, highlighting)
    return strength && id !== undefined ? strength * emphasisRise(stepOf.get(id), progress) : strength
  }
}

/**
 * How far each change's sign (`Chip`'s `sign`) has grown in, 0 to 1, on the same clock as `stepEmphasis`: 0 for an
 * unchanged row and at both endpoints, rising with the change's own step and easing out with the host's endpoint fade
 * (`diffEmphasis`), so Before and After draw no sign and no room for one. It ignores the host's highlighting, so
 * turning highlighting off never resizes a chip. In the diff (`'diff'`) every change's sign is whole; a held pane
 * (`'before'` or `'after'`) draws no signs.
 */
export function stepSigns(schedule: readonly ScheduledStep[], progress: number, held?: 'diff' | 'before' | 'after'): EmphasisOf {
  const stepOf = new Map<string, ScheduledStep>()
  if (!held) for (const step of schedule) for (const id of [...step.entities, ...step.relationships]) stepOf.set(id, step)
  const signsFade = () => {
    if (held === 'diff') return 1
    return held ? 0 : diffEmphasis(progress)
  }
  const fade = signsFade()
  return (change, id = change.id) => {
    if (!isChanged(change) || !fade) return 0
    return id === undefined ? fade : fade * emphasisRise(stepOf.get(id), progress)
  }
}
