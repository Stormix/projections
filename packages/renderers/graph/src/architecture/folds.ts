// Kind folds, and the links an overview of cards keeps. A module's entry points (its routes, tools, flags) sit outside
// every boundary, often by the hundred; each kind of them folds into one card, which opens it.
import type {Entity} from '@githubnext/projections-schemas'
import type {EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import type {SummaryNoun} from '@githubnext/projections-renderer-sdk/protocol'
import {compareIds, kindCountWords, kitMessages, type ComparisonModel, type KitMessages} from '@githubnext/projections-renderer-kit'
import {kindFoldMinimum, listedKindFoldMinimum} from './limits.js'

export const foldPrefix = 'kind-fold:'

/** What a kind fold is opened by in an `Expansion`: its kind, apart from any boundary's ID. */
export const foldKey = (kind: string) => `${foldPrefix}${kind}`

/** A kind fold's card: the kind it folds, how many components, and whether the person opened it. */
export interface KindFold {
  kind: string
  count: number
  open: boolean
}

/** The kind folds of a view: each fold by card ID, the card entities, and each folded component's card. */
export interface KindFolds {
  folds: ReadonlyMap<string, KindFold>
  cards: readonly Entity[]
  members: ReadonlyMap<string, string>
}

const shown = <T>(row: EntityChange<T>): T | undefined => row.after ?? row.before

/**
 * The kinds that fold: `kindFoldMinimum` or more quiet components of one kind that nothing contains (and no boundary
 * themselves), or `listedKindFoldMinimum` of a kind another view lists (`listed`), each kind's components in ID order,
 * the kinds in ID order. A contained component is drawn inside its container, which collapses it if anything does.
 */
export function kindFolds(
  model: ComparisonModel,
  boundaries: ReadonlySet<string>,
  containers: ReadonlyMap<string, readonly string[]>,
  quiet: (id: string) => boolean,
  listed: ReadonlySet<string>,
): (readonly [string, string[]])[] {
  const loose = new Map<string, string[]>()
  for (const row of model.entities) {
    const kind = shown(row)?.kind
    const contained = (containers.get(row.id)?.length ?? 0) > 0
    if (kind === undefined || boundaries.has(row.id) || contained || !quiet(row.id)) continue
    loose.set(kind, [...(loose.get(kind) ?? []), row.id])
  }
  return [...loose]
    .filter(([kind, members]) => members.length >= (listed.has(kind) ? listedKindFoldMinimum : kindFoldMinimum))
    .map(([kind, members]) => [kind, members.toSorted(compareIds)] as const)
    .toSorted(([a], [b]) => compareIds(a, b))
}

/**
 * The cards of `kinds` (`kindFolds`): a closed fold counts its components in its kind's words, in the kit's `messages`
 * (its noun's form for the count, as a catalog of the frame's language gave it), and stands for them; an opened one
 * stays as the card that folds them again.
 */
export function foldCards(
  kinds: readonly (readonly [string, readonly string[]])[],
  opened: (key: string) => boolean,
  noun: (kind: string) => SummaryNoun | undefined,
  messages: KitMessages = kitMessages,
): KindFolds {
  const folds = new Map<string, KindFold>()
  const cards: Entity[] = []
  const members = new Map<string, string>()
  for (const [kind, ids] of kinds) {
    const card = foldKey(kind)
    const open = opened(card)
    // In the kind's declared words, else the kind as written (`kindCountWords`).
    const counted = kindCountWords(ids.length, kind, noun(kind), messages)
    folds.set(card, {kind, count: ids.length, open})
    if (!open) for (const id of ids) members.set(id, card)
    cards.push({
      id: card,
      kind: open ? 'collapse' : 'folded',
      label: open ? `Hide ${counted}` : counted,
      data: {count: ids.length, foldedKind: kind, ...(open ? {expanded: true} : {collapsed: true})},
    })
  }
  return {folds, cards, members}
}

/**
 * The links between two cards the view draws only as a list would: every one but those that first reach each card. An
 * overview of collapsed boundaries joins each pair of them that calls the other, which in a large module is most pairs,
 * so it draws each card once, from where the components outside every card (routes, entry points) first reach it,
 * breadth first, in ID order: a tree that reads as layers. Cards only other cards enter, round a cycle, start a tree of
 * their own from the first of them. Opening a card draws its components with every relationship.
 */
export function besideFirstReach(
  joined: ReadonlyMap<string, {from: string; to: string; kinds: readonly string[]}>,
  isCard: (id: string) => boolean,
): string[] {
  const between = [...joined].filter(([, entry]) => isCard(entry.from) && isCard(entry.to) && !entry.kinds.includes('contains'))
  const outgoing = new Map<string, (readonly [string, string])[]>()
  const entered = new Set<string>()
  for (const [key, entry] of between) {
    outgoing.set(entry.from, [...(outgoing.get(entry.from) ?? []), [key, entry.to] as const])
    entered.add(entry.to)
  }
  // Containment isn't a reach: a card an open boundary holds is reached by what calls it, like any other.
  const fromOutside = new Set(
    [...joined.values()]
      .filter(entry => !isCard(entry.from) && isCard(entry.to) && !entry.kinds.includes('contains'))
      .map(entry => entry.to),
  )
  const cards = [...new Set([...between.flatMap(([, entry]) => [entry.from, entry.to]), ...fromOutside])].toSorted(compareIds)
  const reached = new Set<string>()
  const kept = new Set<string>()
  const walk = (roots: readonly string[]) => {
    for (const root of roots) reached.add(root)
    const queue = [...roots]
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      for (const [key, to] of (outgoing.get(next) ?? []).toSorted(([, a], [, b]) => compareIds(a, b))) {
        if (reached.has(to)) continue
        reached.add(to)
        kept.add(key)
        queue.push(to)
      }
    }
  }
  walk(cards.filter(id => fromOutside.has(id) || !entered.has(id)))
  for (const id of cards) if (!reached.has(id)) walk([id])
  return between.map(([key]) => key).filter(key => !kept.has(key))
}
