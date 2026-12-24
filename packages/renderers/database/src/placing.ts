// The relationships that place a row in its card, which the row presents (`data-entity-aliases`): a table draws its
// columns and keys as rows inside it rather than as links, so the row stands for the relationship too.
import {entityAliasesAttribute} from '@githubnext/projections-renderer-sdk/interactions'
import type {ComparisonModel} from '@githubnext/projections-renderer-kit'

/** Each pair of rows the relationships join, from and to, as a key of `placingRelationships`. */
const pair = (from: string, to: string) => JSON.stringify([from, to])

const placed = new WeakMap<ComparisonModel, ReadonlyMap<string, readonly string[]>>()

/**
 * The relationships (any kind, as the renderer reads `contains`) from the card `card` to the row `row`, in either
 * revision, by their rows' IDs: what places the row in the card.
 */
export function placingRelationships(model: ComparisonModel, card: string, row: string): readonly string[] {
  let byPair = placed.get(model)
  if (!byPair) {
    const found = new Map<string, string[]>()
    for (const relationship of model.relationships) {
      for (const side of ['before', 'after'] as const) {
        const revision = relationship[side]
        if (!revision) continue
        const from = model.entityRow[side].get(revision.from)
        const to = model.entityRow[side].get(revision.to)
        if (from === undefined || to === undefined) continue
        const key = pair(from, to)
        const ids = found.get(key) ?? []
        if (!ids.includes(relationship.id)) ids.push(relationship.id)
        found.set(key, ids)
      }
    }
    byPair = found
    placed.set(model, byPair)
  }
  return byPair.get(pair(card, row)) ?? []
}

/** The attribute a row presents its placing relationships in (`placingRelationships`); none when it has none. */
export function placingAliases(model: ComparisonModel, card: string, row: string): Record<string, string> {
  const ids = placingRelationships(model, card, row)
  return ids.length ? {[entityAliasesAttribute]: JSON.stringify(ids)} : {}
}
