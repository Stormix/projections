import {keyed} from '@githubnext/projections-renderer-sdk/presentation'
import type {Entity} from '@githubnext/projections-schemas'
import {cardIconRoom, isCardIconName, type CardIconName} from './card-icons.js'
import {cardTextMetrics} from './constants.js'
import {transitionText} from './diff-card/transition.js'
import {pointedField, presented} from './graph-canvas/presented-facts.js'

/** A number or formatted value with its unit at the right of a graph card's kind line. */
export interface CardMetric {
  /** Stable field pointer for matching sparse measurements and the comparator's volatile paths. */
  path?: string
  /** Number or formatted value, without its unit. */
  value: number | string
  /** Label following the value, written once for a transition. */
  unit: string
  /** Optional glyph before the value. */
  icon?: CardIconName
}

/** Metrics in reading order. Match by field pointer where available, otherwise by unit, icon and occurrence. */
export type CardMetrics = (entity: Entity) => readonly CardMetric[] | undefined

interface Sides {
  before?: Entity | undefined
  after?: Entity | undefined
  varied?: readonly {path: string; within: boolean}[]
  /** The pair's presentation fields (`presentationFields`), whose differences the diff never marks. */
  presentation?: ReadonlySet<string> | undefined
}

function byUnit(entity: Entity | undefined, metrics: CardMetrics) {
  const values = entity ? metrics(entity) : undefined
  return new Map(keyed(values ?? [], metric => JSON.stringify([metric.path, metric.unit, metric.icon])))
}

/** One header metric's fixed slot (see `metricLayout`). */
export interface MetricSlot {
  /** Matches the slot across revisions (field pointer, unit and icon). */
  key: string
  /** The value in each revision, as text; undefined where that revision has none. */
  was: string | undefined
  now: string | undefined
  /**
   * Whether both revisions are shown and the value differs between them. In the diff, a presentation field's value
   * (`presentationFields`) never has: its differences are never a change, so the slot shows one revision's value.
   */
  changed: boolean
  /** A change within the comparison's tolerance, drawn without change hues. */
  neutral: boolean
  unit: string
  glyph: CardIconName | undefined
  /** The estimated width of the slot's widest text (the value or transition, a space and the unit), without its glyph. */
  width: number
}

/**
 * One fixed slot per metric, in reading order, and the room the header keeps for them at its right (`reserve`, the
 * estimated widths with each glyph's room and a gap before each slot). While scrubbing, even a value that comes or goes
 * keeps its slot, and a change takes the wider side. In the diff it takes the entire transition, with the unit written
 * only once. The estimate rounds up (see `cardTextMetrics`), so the reserve always holds the text as drawn; where it is
 * drawn comes from its measured width (`placeMetrics`).
 */
export function metricLayout(row: Sides, metrics: CardMetrics | undefined, diff: boolean, scale: number) {
  if (!metrics) return {slots: [] as MetricSlot[], reserve: 0}
  const before = byUnit(row.before, metrics)
  const after = byUnit(row.after, metrics)
  const keys = new Set([...after.keys(), ...before.keys()])
  // In the diff, a presentation field's number is the after revision's: a slot only the before revision has is left out.
  const shown = [...keys].filter(key => {
    const metric = before.get(key)
    return !(diff && row.after && !after.has(key) && metric && presented(pointedField(metric.path), row.presentation))
  })
  const slots = shown.map((key): MetricSlot => {
    const left = before.get(key)
    const right = after.get(key)
    const metric = right ?? left
    if (!metric) throw new Error('Missing header metric for a measured slot')
    const {unit, icon} = metric
    const was = left && String(left.value)
    const now = right && String(right.value)
    const quiet = diff && presented(pointedField(metric.path), row.presentation)
    const changed = Boolean(row.before && row.after) && was !== now && !quiet
    const neutral = row.varied?.some(item => item.path === metric.path && item.within) === true
    const transition = diff && changed && was !== undefined && now !== undefined ? transitionText(was, now) : undefined
    const length = transition?.length ?? Math.max(was?.length ?? 0, now?.length ?? 0)
    const width = Math.ceil((length + 1 + unit.length) * cardTextMetrics.proseAdvance * scale)
    const glyph = isCardIconName(icon) ? icon : undefined
    return {key, was, now, changed, neutral, unit, glyph, width}
  })
  const reserve = slots.reduce((sum, slot) => sum + slotWidth(slot.glyph, slot.width) + cardTextMetrics.detailGap, 0)
  return {slots, reserve}
}

/** A slot's width with its text `width` wide: the text, and its glyph's room before it. */
function slotWidth(glyph: CardIconName | undefined, width: number): number {
  return width + (glyph ? cardIconRoom : 0)
}

/** Where a header metric is drawn: its text's right end (the text is end-anchored) and its glyph's left edge. */
export interface PlacedMetric {
  slot: MetricSlot
  textRight: number
  glyphX: number
}

/**
 * Where each slot is drawn, in reading order: right to left from `right` (the card's right text inset, where the
 * header's other right-aligned text ends), each text ending at its slot's right edge, so the last metric ends exactly
 * there and the unit holds still as the value changes. A slot is as wide as its widest text, `widths` where measured
 * (else the estimate), so it doesn't move while scrubbing; its glyph sits before that and holds still too. Slots are
 * `cardTextMetrics.detailGap` apart.
 */
export function placeMetrics(slots: readonly MetricSlot[], right: number, widths: readonly (number | undefined)[] = []): PlacedMetric[] {
  let edge = right
  const placed = slots
    .map((slot, index) => ({slot, width: widths[index] ?? slot.width}))
    .toReversed()
    .map(({slot, width}) => {
      const textRight = edge
      const glyphX = textRight - slotWidth(slot.glyph, width)
      edge = glyphX - cardTextMetrics.detailGap
      return {slot, textRight, glyphX}
    })
  return placed.toReversed()
}
