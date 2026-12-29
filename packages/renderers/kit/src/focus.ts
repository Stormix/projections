// Where a kit renderer's opening view looks: only where the host's focus request asks. Without one, a view opens at its
// start.
import type {RendererFocus} from '@githubnext/projections-renderer-sdk/protocol'
import {isChanged} from './emphasis.js'
import type {ComparisonModel} from './model.js'

/** Marks a scroll container whose renderer places its own opening view (see `useScrollAnchor`): the shell leaves it. */
export const placedAttribute = 'data-projections-placed'

/**
 * Marks such a container (`placedAttribute`) whose renderer opens its view on the item the host's focus names
 * (`RendererFocus.id`), as the graph canvas does: what it draws of the item counts as opened on (`drawsFocus`). An
 * item drawn in a placed container without it may lie out of view, so the picture doesn't say it opened on it.
 */
export const opensFocusAttribute = 'data-projections-opens-focus'

/**
 * The selection IDs a focus request names, in a model: its item, or a comparison's changed entities and relationships
 * when it asks for its changes (`on: 'changes'`). Undefined when it names none (no request, `all`, or only `fit`), so
 * the view opens at its start: a diff, or the host's Changes scope, never moves it on its own.
 */
export function focusedIds(model: ComparisonModel | undefined, focus: RendererFocus | undefined): Set<string> | undefined {
  if (focus?.id !== undefined) return new Set([focus.id])
  if (model?.mode !== 'comparison' || focus?.on !== 'changes') return undefined
  return new Set([...model.entities, ...model.relationships].filter(isChanged).map(row => row.id))
}

/**
 * The rows that contain `id` in a model (its `contains` parents in either revision, then theirs), nearest first, each
 * once. A focus request can name an item the picture doesn't draw on its own, such as a step counted in its test's row:
 * the opening view then looks for these in turn, so it opens on the nearest drawn item that holds it (`useOpeningReveal`).
 */
export function focusContainers(model: Pick<ComparisonModel, 'relationships' | 'entityRow'>, id: string): string[] {
  const parents = new Map<string, string[]>()
  for (const change of model.relationships) {
    for (const side of ['before', 'after'] as const) {
      const relationship = change[side]
      if (relationship?.kind !== 'contains') continue
      const from = model.entityRow[side].get(relationship.from),
        to = model.entityRow[side].get(relationship.to)
      if (from === undefined || to === undefined || from === to) continue
      const known = parents.get(to) ?? []
      if (!known.includes(from)) parents.set(to, [...known, from])
    }
  }
  const found: string[] = []
  const seen = new Set([id])
  // Breadth first, so a nearer container comes before a farther one.
  for (let level = [id]; level.length;) {
    const next: string[] = []
    for (const child of level) {
      for (const parent of parents.get(child) ?? []) {
        if (seen.has(parent)) continue
        seen.add(parent)
        found.push(parent)
        next.push(parent)
      }
    }
    level = next
  }
  return found
}
