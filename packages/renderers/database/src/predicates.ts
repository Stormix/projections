import type {Entity} from '@githubnext/projections-schemas'
import {djangoCondition, isRecord} from './django-conditions.js'

/**
 * A partial index's predicate, the rows it covers, as each extractor declares it, written as the source writes it:
 * `data.where` (Rails, SQL DDL, Drizzle, Ecto: `(latest = true)`), EF Core's `data.filter` (`[IsDeleted] = 0`) or
 * Django's `condition`, a deconstructed `Q` in `data.definition.options` (`Q(archived=False)`). `undefined` for an index
 * on every row, or a condition it can't read.
 */
export function keyPredicate(entity: Entity): string | undefined {
  const data = entity.data ?? {}
  for (const field of ['where', 'filter']) {
    const value = data[field]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  const options = isRecord(data.definition) ? data.definition.options : undefined
  if (!isRecord(options) || options.condition === undefined) return undefined
  return djangoCondition(options.condition)
}

/** The kinds of key that can be partial: an index and a unique key, on the rows their predicate selects. */
export const partialKinds: ReadonlySet<string> = new Set(['index', 'unique'])

/** How a key row draws a predicate after what the key covers: `rubygem_id, position WHERE (latest = true)`. */
export const withPredicate = (covers: string, predicate: string) => `${covers} WHERE ${predicate}`
