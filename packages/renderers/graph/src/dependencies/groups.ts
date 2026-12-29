// The Changes scope's group cards in the dependency graph's words: each counts its members as the graph names them.
import type {Entity} from '@githubnext/projections-schemas'
import {kitMessages, type ComparisonModel, type KitMessages, type ScopeView} from '@githubnext/projections-renderer-kit'
import {foldLabel, undeclaredNouns, type KindNounOf} from '@githubnext/projections-renderer-kit/policy'
import {displayKind} from './kinds.js'

/**
 * `model` with each neighbour group card (`ScopeView.groups`) labeled by the kit's `foldLabel`, its members counted
 * under the kinds the graph draws them as (`displayKind`) rather than as extracted: `3 unchanged packages`, not
 * `3 unchanged external packages`, and `Unchanged: 2 packages and 1 workspace`, in the words `noun` declares for the
 * kinds it draws (`drawnNouns`) and the kit's `messages` as the renderer words them. The label is built from the members' declared kinds, never by rewriting the kit's. The card's links are named with it too, from the model's revisions.
 */
export function namedGroups(
  model: ComparisonModel,
  scope: Pick<ScopeView, 'all' | 'groups'> | undefined,
  noun: KindNounOf = undeclaredNouns,
  messages: KitMessages = kitMessages,
): ComparisonModel {
  const groups = scope?.groups
  if (!scope || groups === undefined || groups.size === 0) return model
  const rows = new Map(scope.all.entities.map(row => [row.id, row]))
  const labels = new Map(
    [...groups].map(([id, group]) => {
      const members = group.members.flatMap(member => rows.get(member) ?? [])
      const label = foldLabel(members, displayKind, noun, false, messages)
      return [id, {label, hide: foldLabel(members, displayKind, noun, true, messages)}] as const
    }),
  )
  // Its label, and what its control says while it is open (`data.hide`), in the graph's words.
  const named = <E extends Entity>(entity: E): E => {
    const words = labels.get(entity.id)
    return words === undefined ? entity : {...entity, label: words.label, data: {...entity.data, hide: words.hide}}
  }
  // The card's rows, and the revisions its links are named from (`relationshipName`).
  const entities = model.entities.map(row => {
    if (!labels.has(row.id)) return row
    return {...row, ...(row.before ? {before: named(row.before)} : {}), ...(row.after ? {after: named(row.after)} : {})}
  })
  const revision = (extraction: ComparisonModel['before']) => ({...extraction, entities: extraction.entities.map(named)})
  return {...model, entities, before: revision(model.before), after: revision(model.after)}
}
