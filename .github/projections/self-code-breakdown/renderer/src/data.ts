// The code breakdown extraction's entity data, read with defaults so a partial or older extraction still draws.
import type {Entity} from '@githubnext/projections-sdk/kit'
import {DECIMAL_BELOW_PERCENT, HALFWAY, PER_HUNDRED, PERCENT, SEGMENTS, type Segment} from './constants.js'

export interface Breakdown {
  path: string
  group: string
  product: number
  test: number
  other: number
  proved: number
  mutationChecked: number
  propertyTested: number
  languages: string[]
  otherKinds: Record<string, number>
  propertySuites: string[]
}

const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
const strings = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [])

/** An entity's breakdown. */
export function breakdownOf(entity: Entity | undefined): Breakdown {
  const data = (entity?.data ?? {}) as Record<string, unknown>
  const kinds: object = typeof data.otherKinds === 'object' && data.otherKinds !== null ? data.otherKinds : {}
  return {
    path: typeof data.path === 'string' ? data.path : '',
    group: typeof data.group === 'string' ? data.group : '',
    product: number(data.product),
    test: number(data.test),
    other: number(data.other),
    proved: number(data.proved),
    mutationChecked: number(data.mutationChecked),
    propertyTested: number(data.propertyTested),
    languages: strings(data.languages),
    otherKinds: Object.fromEntries(Object.entries(kinds).map(([kind, lines]) => [kind, number(lines)])),
    propertySuites: strings(data.propertySuites),
  }
}

/** The kind of entity the extraction draws a card for: one per area. */
const AREA = 'area'

/**
 * Whether an entity is an area. The project's totals are no entity: the renderer adds them up from the areas
 * (`total`). An older extraction's `project` entity, which recorded them twice, is left out.
 */
export const isArea = (entity: Entity | undefined) => entity?.kind === AREA

/** Areas' breakdowns added up: the project's totals, every language and every kind of other lines any of them has. */
export function total(parts: readonly Breakdown[]): Breakdown {
  const sum = (key: 'product' | 'test' | 'other' | 'proved' | 'mutationChecked' | 'propertyTested') =>
    parts.reduce((lines, part) => lines + part[key], 0)
  const otherKinds: Record<string, number> = {}
  for (const part of parts) for (const [kind, lines] of Object.entries(part.otherKinds)) otherKinds[kind] = (otherKinds[kind] ?? 0) + lines
  return {
    path: '',
    group: '',
    product: sum('product'),
    test: sum('test'),
    other: sum('other'),
    proved: sum('proved'),
    mutationChecked: sum('mutationChecked'),
    propertyTested: sum('propertyTested'),
    languages: [...new Set(parts.flatMap(part => part.languages))].toSorted(),
    otherKinds,
    propertySuites: [...new Set(parts.flatMap(part => part.propertySuites))].toSorted(),
  }
}

/** Product lines no level verifies. */
export const unverified = (b: Breakdown) => Math.max(0, b.product - b.proved - b.mutationChecked - b.propertyTested)

/** A segment's lines. */
export function segmentLines(b: Breakdown, segment: Segment): number {
  return segment.key === 'unverified' ? unverified(b) : b[segment.key]
}

/** Whether any count a bar draws (a segment's lines) differs between two breakdowns. */
export const drawnChanged = (before: Breakdown, after: Breakdown) =>
  SEGMENTS.some(segment => segment.key !== 'other' && segmentLines(before, segment) !== segmentLines(after, segment))

/**
 * Mixes two breakdowns' counts by `t` (0 Before, 1 After), for a bar that grows through its step: each kind of other
 * lines too, so what the other lines mostly are always matches their count.
 */
export function mix(before: Breakdown, after: Breakdown, t: number): Breakdown {
  const at = (a: number, b: number) => Math.round(a + (b - a) * t)
  const kinds = [...new Set([...Object.keys(before.otherKinds), ...Object.keys(after.otherKinds)])]
  return {
    ...(t < HALFWAY ? before : after),
    product: at(before.product, after.product),
    test: at(before.test, after.test),
    other: at(before.other, after.other),
    proved: at(before.proved, after.proved),
    mutationChecked: at(before.mutationChecked, after.mutationChecked),
    propertyTested: at(before.propertyTested, after.propertyTested),
    otherKinds: Object.fromEntries(kinds.map(kind => [kind, at(before.otherKinds[kind] ?? 0, after.otherKinds[kind] ?? 0)])),
  }
}

const integer = new Intl.NumberFormat('en-US')
/** A line count as written: `12,345`. */
export const lines = (count: number) => integer.format(count)

/** `part` as a percentage of `whole`, to one decimal below 10%: `0.7%`, `42%`. */
export function percent(part: number, whole: number): string {
  if (!whole || !part) return '0%'
  const share = (part / whole) * PERCENT
  return `${share < DECIMAL_BELOW_PERCENT ? share.toFixed(1) : Math.round(share)}%`
}

/** Test lines per hundred product lines, as a whole number. */
export const testsPerHundred = (b: Breakdown) => (b.product ? Math.round((b.test / b.product) * PER_HUNDRED) : 0)
