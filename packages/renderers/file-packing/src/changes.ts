// What a modified circle's status line says changed in it: its size, its kind and its flags, each old → new.
import type {Entity} from '@githubnext/projections-schemas'
import type {EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import {statusLine, type StatusPart} from '@githubnext/projections-renderer-kit'
import {flagsOf, formatDelta, formatSize, type CategoryMode, type SizeMeasure} from './files.js'
import {maxSignificantDigits} from './constants.js'

/** A value's old and new text, with what it is (`weight`) or its unit (`lines`) when the values don't say. */
export interface ValueChangePart {
  type: 'value'
  key?: string
  before: string
  after: string
  unit?: string
}

/**
 * One change a modified circle's status line names: a value's old and new text, with what it is (`weight 1 → 2`) or its
 * unit (`61 → 70 lines`) when the values don't say; a value's difference alone (`+9 lines`), where the old and new
 * don't fit, with the values it stands for (`values`), which a pane showing one side draws; or a flag it gained or
 * lost.
 */
export type ChangePart =
  | ValueChangePart
  | {type: 'delta'; key?: string; delta: string; values: ValueChangePart}
  | {type: 'flag'; flag: string; gained: boolean}

/**
 * What changed in a modified circle's item, as its status line may say it, most complete first: every change old → new
 * (`full`), then, for a circle too small for that, its size's difference alone (`compact`, `+340 B`). Either is empty
 * when it has nothing to say; `compact` is also empty when it would say no less than `full`, which then fits as well.
 */
export interface ChangeWordings {
  full: readonly ChangePart[]
  compact: readonly ChangePart[]
}

/** What naming a circle's changes reads from its document and view. */
export interface ChangeContext {
  /** What its circles are sized by. */
  measure: SizeMeasure
  /** Whether it is a repository's files or a weighted hierarchy's items. */
  mode: CategoryMode
  locale: string
  /** A kind's or flag's name as the legend shows it. */
  name: (key: string) => string
}

/** A size change both ways a status line may word it: old → new, and the difference alone. */
interface SizeChange {
  full: ChangePart
  compact: ChangePart
}

const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : undefined)

/** A file's metric as the extraction records it: `data.lines`, or `data.size` in bytes. */
const metricOf = (entity: Entity, metric: SizeMeasure) => count(metric === 'lines' ? entity.data?.lines : entity.data?.size)

/**
 * A file's size change, in what its circles are sized by when that changed, else in the other metric (a file whose
 * bytes changed and whose line count didn't), so a modified file always says how it changed size. Lines read
 * `61 → 70 lines`; bytes as GitHub shows them (`2.1 KB → 2.4 KB`), or exactly (`32,387 → 32,397 B`) when the two
 * would read the same. Its difference reads `+9 lines`, `+340 B`.
 */
function fileSizeChange(before: Entity, after: Entity, {measure, locale}: ChangeContext): SizeChange | undefined {
  const metrics: SizeMeasure[] = measure === 'lines' ? ['lines', 'bytes'] : ['bytes', 'lines']
  for (const metric of metrics) {
    const [was, now] = [metricOf(before, metric), metricOf(after, metric)]
    if (was === undefined || now === undefined || Math.round(was) === Math.round(now)) continue
    const values = sizeValues(was, now, metric, locale)
    return {full: values, compact: {type: 'delta', delta: formatDelta(now - was, metric, locale), values}}
  }
  return undefined
}

/** A file's old and new size in `metric`, as `fileSizeChange` words them. */
function sizeValues(was: number, now: number, metric: SizeMeasure, locale: string): ValueChangePart {
  const exact = (value: number) => Math.round(value).toLocaleString(locale)
  if (metric === 'lines') return {type: 'value', before: exact(was), after: exact(now), unit: Math.round(now) === 1 ? 'line' : 'lines'}
  const [shown, showing] = [formatSize(was, 'bytes', locale), formatSize(now, 'bytes', locale)]
  if (shown !== showing) return {type: 'value', before: shown, after: showing}
  return {type: 'value', before: exact(was), after: exact(now), unit: 'B'}
}

/**
 * Numbers as `toLocaleString` writes them, with as few significant digits past its default as tell apart the ones
 * that differ (`0.0001 → 0.0002`, not `0 → 0`) and keep a non-zero one non-zero (`+0.0001`, not `+0`).
 */
export function distinctNumbers(values: readonly number[], locale: string): string[] {
  // Values that differ read differently, and none but zero reads as the locale's zero, signed or not, in its digits.
  const distinct = (texts: readonly string[], options?: Intl.NumberFormatOptions) => {
    const zeroes = new Set([0, -0].map(zero => zero.toLocaleString(locale, options)))
    return (
      values.every((value, at) => values.every((other, to) => (value === other) === (texts[at] === texts[to]))) &&
      texts.every((text, at) => values[at] === 0 || !zeroes.has(text))
    )
  }
  const written = values.map(value => value.toLocaleString(locale))
  if (distinct(written)) return written
  for (let digits = 1; digits <= maxSignificantDigits; digits++) {
    const options = {maximumSignificantDigits: digits}
    const texts = values.map(value => value.toLocaleString(locale, options))
    if (distinct(texts, options)) return texts
  }
  return written
}

/** A weighted hierarchy's item's weight change (`data.value`, `weight 1 → 2`, or `weight +1`). */
function weightChange(before: Entity, after: Entity, {locale}: ChangeContext): SizeChange | undefined {
  const [was, now] = [count(before.data?.value), count(after.data?.value)]
  if (was === undefined || now === undefined || was === now) return undefined
  const sign = now > was ? '+' : '−'
  const [old, current] = distinctNumbers([was, now], locale)
  const [difference] = distinctNumbers([Math.abs(now - was)], locale)
  const values: ValueChangePart = {type: 'value', key: 'weight', before: old ?? '', after: current ?? ''}
  return {full: values, compact: {type: 'delta', key: 'weight', delta: `${sign}${difference ?? ''}`, values}}
}

/** A renamed item's old and new name (`name Old → New`), when its identity is the same. */
function labelChange(before: Entity, after: Entity): ChangePart | undefined {
  return before.label === after.label ? undefined : {type: 'value', key: 'name', before: before.label, after: after.label}
}

/** A kind change, by the kinds' legend names: what the circle's color says. */
function kindChange(before: Entity, after: Entity, {name}: ChangeContext): ChangePart | undefined {
  return before.kind === after.kind ? undefined : {type: 'value', before: name(before.kind), after: name(after.kind)}
}

/**
 * The flags a circle's dots gained and lost (`flagsOf`), lost first. A flag that became the item's kind, or a kind that
 * became a flag, isn't gained or lost: the item still carries it, as its color or a dot, and the kind change says so.
 */
function flagChanges(before: Entity, after: Entity, {name}: ChangeContext): ChangePart[] {
  const [was, now] = [new Set(flagsOf(before)), new Set(flagsOf(after))]
  const lost = [...was].filter(flag => !now.has(flag) && flag !== after.kind)
  const gained = [...now].filter(flag => !was.has(flag) && flag !== before.kind)
  return [
    ...lost.map(flag => ({type: 'flag' as const, flag: name(flag), gained: false})),
    ...gained.map(flag => ({type: 'flag' as const, flag: name(flag), gained: true})),
  ]
}

/** The wordings of an item with no change to name: its status alone. */
export const noChanges: ChangeWordings = {full: [], compact: []}

/**
 * What changed in a modified circle's item, as its status line names it in place of `Modified`: its size, then its
 * name, kind and the flags it gained and lost (`full`); or its size's difference alone (`compact`). Empty for anything
 * else, or when none of them changed.
 */
export function circleChanges(row: EntityChange<Entity>, context: ChangeContext): ChangeWordings {
  const {before, after} = row
  if (row.status !== 'modified' || !before || !after) return noChanges
  const size = context.mode === 'files' ? fileSizeChange(before, after, context) : weightChange(before, after, context)
  const kind = kindChange(before, after, context)
  const label = labelChange(before, after)
  const full = [...(size ? [size.full] : []), ...(label ? [label] : []), ...(kind ? [kind] : []), ...flagChanges(before, after, context)]
  return {full, compact: size ? [size.compact] : []}
}

/**
 * The widest a change part is drawn: as `changeText` reads, or for a difference, the value a pane showing one side
 * draws in its place (`ChangeSpans`), when that is longer. What a status line is measured by, so it fits in every view.
 */
export function widestText(part: ChangePart): string {
  if (part.type !== 'delta') return changeText(part)
  const unit = part.values.unit ? ` ${part.values.unit}` : ''
  const key = part.key ? `${part.key} ` : ''
  return [changeText(part), `${key}${part.values.before}${unit}`, `${key}${part.values.after}${unit}`].reduce((a, b) =>
    b.length > a.length ? b : a,
  )
}

/**
 * A change part as plain text, for measuring, keys, tooltips and accessible names: `61 → 70 lines`, `+9 lines`, and a
 * flag in words (`Pre-release added`), never a sign before it.
 */
export function changeText(part: ChangePart): string {
  const key = 'key' in part && part.key ? `${part.key} ` : ''
  if (part.type === 'flag') return `${part.flag} ${part.gained ? 'added' : 'removed'}`
  if (part.type === 'delta') return `${key}${part.delta}`
  return `${key}${part.before} → ${part.after}${part.unit ? ` ${part.unit}` : ''}`
}

/**
 * How a status line words a status (one icon and one string, decision 0076): its parts joined (`statusLine`), or for a
 * modified item whose changes it names, its other parts joined, if any (`head`), before the changes (`modified`).
 */
export function lineStatus(
  parts: readonly StatusPart[],
  changes: readonly ChangePart[],
): {head: StatusPart | undefined; modified: StatusPart | undefined} {
  const modified = changes.length ? parts.find(part => part.status === 'modified') : undefined
  if (!modified) return {head: statusLine(parts), modified: undefined}
  return {head: statusLine(parts.filter(part => part !== modified)), modified}
}
