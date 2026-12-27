// How a field's extracted values are written for drawing: as text, and a list's change as the members it gained and lost.

import type {ExactNumber} from '@githubnext/projections-schemas'
import {isExactNumber, unescapeReserved} from '@githubnext/projections-renderer-sdk/presentation'
import {changeValueLength} from '../constants.js'

/** The members a list gained and lost (see `listMembers`), each as written (`formatValue`), in list order. */
export interface ListMembers {
  /** Members the After list has more of than the Before one. */
  added: readonly string[]
  /** Members the Before list has more of than the After one. */
  removed: readonly string[]
}

// An exact number (`{"exactNumber": "9223372036854775807"}`) is a number, written as its text.
type Scalar = string | number | boolean | null | ExactNumber
const isScalar = (value: unknown): value is Scalar =>
  value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || isExactNumber(value)

/**
 * What a list of strings, numbers or booleans gained and lost between two revisions, counting repeats: `['a', 'b']`
 * to `['a', 'c', 'b']` added `c`. Undefined unless both are such lists, when the members both keep changed order (or
 * only the order changed), and when a member gained reads the same as one lost.
 */
export function listMembers(before: unknown, after: unknown): ListMembers | undefined {
  if (!Array.isArray(before) || !Array.isArray(after) || !before.every(isScalar) || !after.every(isScalar)) return undefined
  const key = (value: Scalar) => JSON.stringify(value)
  // Each list's members the other has as many of (`kept`), in order, and the rest (`extra`).
  const split = (from: readonly Scalar[], other: readonly Scalar[]) => {
    const left = new Map<string, number>()
    for (const value of other) left.set(key(value), (left.get(key(value)) ?? 0) + 1)
    const kept: string[] = [],
      extra: string[] = []
    for (const value of from) {
      const count = left.get(key(value)) ?? 0
      if (count) {
        left.set(key(value), count - 1)
        kept.push(key(value))
      } else extra.push(formatValue(value))
    }
    return {kept, extra}
  }
  const was = split(before, after),
    now = split(after, before)
  // Members both keep in another order: the order changed too, which members alone wouldn't say.
  if (was.kept.join('\u0000') !== now.kept.join('\u0000')) return undefined
  // Members that read alike (`"1"` and `1`) would hide the change: the lists show whole instead.
  const lost = new Set(was.extra)
  if (now.extra.some(member => lost.has(member))) return undefined
  return now.extra.length || was.extra.length ? {added: now.extra, removed: was.extra} : undefined
}

/**
 * The sign that marks an item a list gained or lost, one character each, for plain text (titles, keys). Drawn, the sign
 * is its change's icon (`ListChangeMark`, `ChangeSign`), never this text.
 */
export const listSigns = {added: '+', removed: '−'} as const

/** One item of a list as `listChange` reads it: unmarked when both lists have it, else the side that alone does. */
export interface ListItem {
  /** The item as written (`formatValue`), or, with every other item, as a literal's item (a string quoted) when two items of the lists would read the same. */
  text: string
  /** `added` in the After list when the Before one has fewer of it, `removed` in the Before list the other way round. */
  change?: 'added' | 'removed'
}

/** Two revisions of a list, each whole and in its own order, with the items only one of them has marked (`listChange`). */
export interface ListChange {
  /** The Before list, in its order, an item the After one has fewer of marked `removed`. */
  before: ListItem[]
  /** The After list, in its order, an item the Before one has fewer of marked `added`. */
  after: ListItem[]
}

/**
 * A list's change read as the list: both revisions whole, in their own order, the items both keep unmarked and only
 * those one side has more of marked, `removed` in Before and `added` in After, counting repeats. So `[sort_path]` to
 * `[sort_path, id]` reads `(sort_path) → (sort_path, +id)`: the list gained `id`, and nothing it kept reads as changed,
 * where its members alone (`listMembers`) would leave `id` without the list it joined. A list whose items only moved has
 * none marked; the two orders say how. Undefined unless both are lists of strings, numbers or booleans.
 */
export function listChange(before: unknown, after: unknown): ListChange | undefined {
  if (!Array.isArray(before) || !Array.isArray(after) || !before.every(isScalar) || !after.every(isScalar)) return undefined
  const key = (value: Scalar) => JSON.stringify(value)
  // Items that would read alike though they differ (`1` and `"1"`): then every item of both lists is written as a
  // literal's item (`literalItem`: a string quoted, an exact number its bare text), as `formatChange` writes a change
  // between such values, so no two differing items read alike, a quoted string's JSON included, and a reorder or a swap
  // between them still shows.
  const readings = new Map<string, Set<string>>()
  for (const value of [...before, ...after]) {
    const text = formatValue(value)
    readings.set(text, (readings.get(text) ?? new Set()).add(key(value)))
  }
  const collides = [...readings.values()].some(values => values.size > 1)
  const written = (value: Scalar) => (collides ? literalItem(value) : formatValue(value))
  const mark = (from: readonly Scalar[], other: readonly Scalar[], change: 'added' | 'removed'): ListItem[] => {
    const left = new Map<string, number>()
    for (const value of other) left.set(key(value), (left.get(key(value)) ?? 0) + 1)
    return from.map(value => {
      const count = left.get(key(value)) ?? 0
      if (!count) return {text: written(value), change}
      left.set(key(value), count - 1)
      return {text: written(value)}
    })
  }
  return {before: mark(before, after, 'removed'), after: mark(after, before, 'added')}
}

/**
 * A change's two values as `formatValue` writes them, a string quoted (`"false"`, `"1"`, `"[]"`) where the two
 * would otherwise read alike, so the line still shows the change: an exact number and its digits as a string read
 * `9223372036854775807 → "9223372036854775807"`. Two lists or objects too long or deep to write
 * (`valueLiteral`) may still read alike (`list of 3 items`): `changedDetails` names what changed in them instead.
 */
export function formatChange(before: unknown, after: unknown): {before: string; after: string} {
  const [was, now] = [formatValue(before), formatValue(after)]
  if (was !== now) return {before: was, after: now}
  const quoted = (value: unknown, written: string) => (typeof value === 'string' ? JSON.stringify(value) : written)
  return {before: quoted(before, was), after: quoted(after, now)}
}

/**
 * An extracted value as it is written: a string as it is, an absent value as `null`, a number or boolean as itself (an
 * exact number as its text, `9223372036854775807`), a short list or flat object as a literal (`valueLiteral`: `["web", "api"]`), and anything deeper or longer by its shape (`valueShape`):
 * never as JSON, and never longer than `changeValueLength` but for a string, which is the author's own text.
 */
export function formatValue(value: unknown): string {
  return valueLiteral(value) ?? valueShape(value)
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** An object's key inside a literal: bare when it is a name (`memory`, `max-age`), quoted otherwise. */
const literalKey = (key: string) => (/^[A-Za-z_$][\w$-]*$/u.test(key) ? key : JSON.stringify(key))

/**
 * A scalar inside a literal as code writes it: a string quoted (so `"1"` never reads as `1`), an exact number as its
 * text, anything else as itself.
 */
function literalItem(value: Scalar): string {
  if (typeof value === 'string') return JSON.stringify(value)
  if (isExactNumber(value)) return value.exactNumber
  return String(value)
}

/**
 * A value as a short literal, as code writes it: a string as it is, an absent value as `null`, a number or boolean as
 * itself (an exact number as its text, the SDK's `valueText`, and a real object escaped as one, `{"~exactNumber": …}`,
 * unescaped), a list of strings, numbers or booleans in brackets (`["web", "api"]`) and an object of them in braces, by key
 * (`{ cpu: 2, memory: "4Gi" }`), a string inside them quoted, so no two differing lists or objects read alike.
 * Undefined for a list or object holding another, or one longer than `changeValueLength`: too deep or too long to read
 * on a line.
 */
export function valueLiteral(value: unknown): string | undefined {
  if (value === undefined || value === null) return 'null'
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (isExactNumber(value)) return value.exactNumber
  const bounded = (text: string) => (text.length <= changeValueLength ? text : undefined)
  if (Array.isArray(value)) return value.every(isScalar) ? bounded(`[${value.map(literalItem).join(', ')}]`) : undefined
  // A real object escaped because it looks like a reserved form (`{"~exactNumber": "12"}`) as its document wrote it.
  const plain = unescapeReserved(value)
  if (!isRecord(plain)) return undefined
  // By key, so two objects that differ only in key order read the same, as `sameValue` compares them.
  const entries = Object.entries(plain).toSorted(([a], [b]) => (a < b ? -1 : Number(a > b)))
  if (!entries.length) return '{}'
  const fields = entries.flatMap(([key, item]) => (isScalar(item) ? [`${literalKey(key)}: ${literalItem(item)}`] : []))
  return fields.length === entries.length ? bounded(`{ ${fields.join(', ')} }`) : undefined
}

/** A list or object by its shape, for one too deep or long to write (`list of 40 items`, `object with 3 fields`). */
export function valueShape(value: unknown): string {
  if (Array.isArray(value)) return `list of ${value.length} ${value.length === 1 ? 'item' : 'items'}`
  if (isRecord(value)) {
    const size = Object.keys(value).length
    return `object with ${size} ${size === 1 ? 'field' : 'fields'}`
  }
  return typeof value
}
