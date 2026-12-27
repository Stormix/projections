import type {Entity, Extraction, Relationship} from '@githubnext/projections-schemas'
import {rendererLimits, type SummaryFactItem, type SummaryNoun, type SummaryParent} from './protocol.js'
import type {SummaryCount, SummarySubject} from './summary.js'

/**
 * A kind counted by a key rather than item by item (see `SummaryNouns`): items that share a key count once, so a
 * tool's several schemas, say, are one tool. Its words are `noun`. The host counts kinds itself, so a
 * kind counted by key is sent as a fact (`keyedFact`) in the kind's place, filtering to the items it counts.
 */
export interface SummaryKindCount {
  /** The kind's words. */
  noun: SummaryNoun
  /** The key an item of the kind counts by; `undefined` leaves the item out of the count. */
  distinct: (item: Entity | Relationship) => string | undefined
  /** The kind whose count this one follows in the summary bar, or `false` for its own place (`SummaryParent`). */
  parent?: SummaryParent
}

/** Whether a `SummaryNouns` entry counts its kind by key. */
export function isKindCount(entry: SummaryNoun | SummaryKindCount | false | undefined): entry is SummaryKindCount {
  return typeof entry === 'object' && 'distinct' in entry && typeof entry.distinct === 'function'
}

/** The fact ID of a kind counted by key: `kind:<collection>:<kind>`. */
export function keyedFactId(count: Pick<SummaryCount, 'collection' | 'kind'>): string {
  return `kind:${count.collection}:${count.kind}`
}

/**
 * A kind counted by key, as a summary fact: the distinct keys of its items in the extraction (in `after` for a
 * comparison) and, for a comparison, the keys only `after` has (`added`), the keys only `before` has (`removed`) and
 * the keys both have whose items the comparison changed (`modified`). Its `ids` are the items it counts, so the
 * figure filters to them as a count figure filters to its kind.
 */
export function keyedFact(
  subject: SummarySubject,
  count: SummaryCount,
  distinct: SummaryKindCount['distinct'],
  noun: SummaryNoun,
): SummaryFactItem {
  const keys = (extraction: Extraction) => {
    const found = new Map<string, string>()
    for (const item of extraction[count.collection] as (Entity | Relationship)[]) {
      if (item.kind !== count.kind) continue
      const key = distinct(item)
      if (key !== undefined) found.set(item.id, key)
    }
    return found
  }
  const fact = (counted: Map<string, string>, changes: Partial<Record<'added' | 'removed' | 'modified', number>>): SummaryFactItem => ({
    type: 'fact',
    id: keyedFactId(count),
    count: new Set(counted.values()).size,
    noun,
    ...(counted.size > 0 && counted.size <= rendererLimits.summaryFactIds ? {ids: [...counted.keys()]} : {}),
    ...Object.fromEntries(Object.entries(changes).filter(([, value]) => value > 0)),
  })
  if (subject.mode === 'extraction') return fact(keys(subject.extraction), {})
  const before = keys(subject.before)
  const after = keys(subject.after)
  const was = new Set(before.values())
  const now = new Set(after.values())
  const changed = new Set<string>()
  for (const change of subject.comparison.changes) {
    if (change.status === 'unchanged' || change.collection !== count.collection) continue
    for (const id of change.before) {
      const key = before.get(id)
      if (key !== undefined && now.has(key)) changed.add(key)
    }
    for (const id of change.after) {
      const key = after.get(id)
      if (key !== undefined && was.has(key)) changed.add(key)
    }
  }
  return fact(after, {
    added: [...now].filter(key => !was.has(key)).length,
    removed: [...was].filter(key => !now.has(key)).length,
    modified: changed.size,
  })
}
