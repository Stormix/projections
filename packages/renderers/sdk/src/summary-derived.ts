import type {Extraction, Relationship} from '@githubnext/projections-schemas'
import type {SummaryKindCount} from './summary-distinct.js'
import type {SummarySubject} from './summary.js'

type End = 'from' | 'to'

/** A revision's relationships by kind and its entities' kinds by ID, read once for every figure. */
export interface Revision {
  relationships: ReadonlyMap<string, readonly Relationship[]>
  kinds: ReadonlyMap<string, string>
}

/**
 * The entity kind a relationship kind's figure is a count of, by what its items reach at one end (`to`, then `from`),
 * in every revision the subject has:
 *
 * - counted by key (`distinct`), every counted item's key is the ID of the entity at that end, and every such entity is
 *   of one kind: the figure counts those entities;
 * - counted item by item, every item reaches a different entity at that end, every such entity is of one kind, and
 *   every entity at the other end is of a kind the summary shows no figure of: each item stands for the entity it
 *   reaches, as each arrow from a workflow's trigger (no figure of its own) stands for a job it starts.
 *
 * The kind must have a figure of its own (`shown`). A relationship between kinds the summary counts on both ends (needs
 * between jobs, foreign keys between tables) relates them, so it is no subset of either.
 */
export function derivedParent(
  revisions: readonly Revision[],
  kind: string,
  distinct: SummaryKindCount['distinct'] | undefined,
  shown: (kind: string) => boolean,
): string | undefined {
  for (const end of ['to', 'from'] as const) {
    const found = distinct ? keyedEnd(revisions, kind, distinct, end) : itemEnd(revisions, kind, end, shown)
    if (found !== undefined && shown(found)) return found
  }
  return undefined
}

/** The one kind of the entities whose IDs are a keyed kind's keys at `end`, when every counted item's key is its `end`. */
function keyedEnd(revisions: readonly Revision[], kind: string, distinct: SummaryKindCount['distinct'], end: End): string | undefined {
  let parent: string | undefined
  for (const revision of revisions) {
    for (const item of revision.relationships.get(kind) ?? []) {
      const key = distinct(item)
      if (key === undefined) continue
      const reached = revision.kinds.get(item[end])
      if (key !== item[end] || reached === undefined || (parent !== undefined && reached !== parent)) return undefined
      parent = reached
    }
  }
  return parent
}

/**
 * The one kind of the entities a kind's items reach at `end`, when each item reaches a different one and every entity
 * at the other end is of a kind without a figure.
 */
function itemEnd(revisions: readonly Revision[], kind: string, end: End, shown: (kind: string) => boolean): string | undefined {
  const other: End = end === 'to' ? 'from' : 'to'
  let parent: string | undefined
  for (const revision of revisions) {
    const reached = new Set<string>()
    for (const item of revision.relationships.get(kind) ?? []) {
      const at = revision.kinds.get(item[end])
      const away = revision.kinds.get(item[other])
      if (at === undefined || away === undefined || shown(away) || reached.has(item[end])) return undefined
      if (parent !== undefined && at !== parent) return undefined
      reached.add(item[end])
      parent = at
    }
  }
  return parent
}

/** The subject's revisions: its extraction, or both sides of its comparison. */
export function revisionsOf(subject: SummarySubject): Revision[] {
  const extractions: Extraction[] = subject.mode === 'extraction' ? [subject.extraction] : [subject.before, subject.after]
  return extractions.map(extraction => {
    const relationships = new Map<string, Relationship[]>()
    for (const item of extraction.relationships) {
      const found = relationships.get(item.kind)
      if (found) found.push(item)
      else relationships.set(item.kind, [item])
    }
    return {relationships, kinds: new Map(extraction.entities.map(entity => [entity.id, entity.kind]))}
  })
}
