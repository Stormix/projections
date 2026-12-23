// What a card grid's DOM says about its cards, for its folds.
import {entityAliasesAttribute} from '@githubnext/projections-renderer-sdk/interactions'

/** A card's slot in its grid, which stays in place while a fold takes it. */
export const slotAttribute = 'data-pk-grid-card'
export const statusAttribute = 'data-pk-grid-status'
export const kindAttribute = 'data-pk-grid-kind'
export const presenceAttribute = 'data-pk-grid-presence'
export const emphasisAttribute = 'data-pk-grid-emphasis'
const ownFolds = '.pk-mass-fold, .pk-grid-band'

/** A card as drawn, and the items a fold of it presents. */
export interface GridCard {
  id: string
  status: string
  kind: string
  presence: number
  emphasis: number
  ids: string[]
}

/** A card, or anything else that breaks a run of cards. */
export type GridEntry = GridCard | null

const number = (value: string | null) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 1
}

/** The items drawn in a card, its own ID first, with the aliases of each. */
function drawnIds(card: Element): string[] {
  const ids: string[] = []
  for (const element of [card, ...card.querySelectorAll('[data-entity-id]')]) {
    const id = element.getAttribute('data-entity-id')
    if (id !== null) ids.push(id)
    try {
      const aliases: unknown = JSON.parse(element.getAttribute(entityAliasesAttribute) ?? '[]')
      if (Array.isArray(aliases)) ids.push(...aliases.filter((alias): alias is string => typeof alias === 'string'))
    } catch {
      // An unreadable alias list presents nothing more.
    }
  }
  return [...new Set(ids)]
}

/**
 * What a grid's children say, and whether the Changes scope is shown. A single revision folds nothing. An unchanged
 * card holding or drawing a change is not unchanged: a band would hide that change.
 */
export function readGrid(element: Element): {key: string; entries: readonly GridEntry[]; scoped: boolean} {
  const scoped = element.closest('[data-scope="changes"]') !== null
  const mode = element.closest('[data-mode]')?.getAttribute('data-mode')
  const children = mode === undefined || mode === 'comparison' ? [...element.children] : []
  const entries = children.flatMap((child): GridEntry[] => {
    if (child.matches(ownFolds)) return []
    const id = child.getAttribute(slotAttribute)
    if (id === null) return [null]
    const status = child.getAttribute(statusAttribute) ?? ''
    const marked = status === 'unchanged' && (child.matches('.pk-holds-changes') || child.querySelector('[data-change]') !== null)
    return [
      {
        id,
        status: marked ? 'touched' : status,
        kind: child.getAttribute(kindAttribute) ?? '',
        presence: number(child.getAttribute(presenceAttribute)),
        emphasis: number(child.getAttribute(emphasisAttribute)),
        ids: drawnIds(child),
      },
    ]
  })
  return {key: JSON.stringify([scoped, entries]), entries, scoped}
}
