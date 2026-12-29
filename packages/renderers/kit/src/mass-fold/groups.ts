// Folding mass changes: the siblings that fold, and the cards that stand for them.
import {isContainment} from '@githubnext/projections-renderer-sdk/presentation'
import type {Extraction} from '@githubnext/projections-schemas'
import type {ComparisonModel} from '../model.js'
import {sides, type Side} from '../scope-parts.js'
import {kitMessages, localeOf} from '../messages.js'
import {massFoldLabel, massFoldMinimum, massFoldPrefix, sideOf, type MassFold, type MassFoldOptions, type MassStatus} from './model.js'

/** Each side's containment: what holds each entity row, and what each holds. */
export interface Containment {
  parentOf: Record<Side, Map<string, string>>
  childrenOf: Record<Side, Map<string, string[]>>
}

export function containmentOf(model: ComparisonModel): Containment {
  const tree: Containment = {parentOf: {before: new Map(), after: new Map()}, childrenOf: {before: new Map(), after: new Map()}}
  for (const side of sides) {
    const contains = isContainment(model[side])
    const rowOf = model.entityRow[side]
    for (const relationship of model[side].relationships) {
      if (!contains(relationship)) continue
      const parent = rowOf.get(relationship.from)
      const child = rowOf.get(relationship.to)
      if (parent === undefined || child === undefined || parent === child || tree.parentOf[side].has(child)) continue
      tree.parentOf[side].set(child, parent)
      tree.childrenOf[side].set(parent, [...(tree.childrenOf[side].get(parent) ?? []), child])
    }
  }
  return tree
}

/** Siblings that only one revision has. */
export interface SiblingGroup {
  status: MassStatus
  parent: string | undefined
  kind: string
  items: string[]
}

/**
 * Entity rows only one revision has, by status, container and kind; a part leaving (or arriving) with its container
 * goes with it. Items with no container are siblings only when they also share their neighbours: the same
 * relationships, by kind and direction, to the same items outside the group (`neighbourhood`), so removals scattered
 * through a graph never fold together; unless not `byNeighbours`, for items that share one namespace.
 */
export function siblingGroups(model: ComparisonModel, tree: Containment, byNeighbours = true): SiblingGroup[] {
  const statusOf = new Map(model.entities.map(row => [row.id, row.status]))
  const candidates = new Map<string, {status: MassStatus; parent: string | undefined; kind: string; id: string}>()
  for (const row of model.entities) {
    if (row.status !== 'removed' && row.status !== 'added') continue
    const status = row.status
    const side = sideOf(status)
    const entity = row[side]
    const parent = tree.parentOf[side].get(row.id)
    if (!entity || (parent !== undefined && statusOf.get(parent) === status)) continue
    candidates.set(row.id, {status, parent, kind: entity.kind, id: row.id})
  }
  const near = byNeighbours ? neighbourhood(model, candidates) : new Map<string, string>()
  const groups = new Map<string, SiblingGroup>()
  for (const {status, parent, kind, id} of candidates.values()) {
    const key = `${status}\n${parent ?? ''}\n${kind}\n${parent === undefined ? (near.get(id) ?? '') : ''}`
    const group = groups.get(key) ?? {status, parent, kind, items: []}
    group.items.push(id)
    groups.set(key, group)
  }
  return [...groups.values()]
}

/**
 * Each top-level candidate's neighbours outside its own kind and status, as one key: every relationship's direction,
 * kind and other end, in the revision that has it. Containment is left out: a part goes with its container.
 */
function neighbourhood(
  model: ComparisonModel,
  candidates: ReadonlyMap<string, {status: MassStatus; parent: string | undefined; kind: string}>,
): Map<string, string> {
  const ends = new Map<string, Set<string>>()
  const group = (id: string) => {
    const candidate = candidates.get(id)
    return candidate && candidate.parent === undefined ? `${candidate.status}\n${candidate.kind}` : undefined
  }
  for (const side of sides) {
    const contains = isContainment(model[side])
    const rowOf = model.entityRow[side]
    for (const relationship of model[side].relationships) {
      if (contains(relationship)) continue
      const from = rowOf.get(relationship.from) ?? ''
      const to = rowOf.get(relationship.to) ?? ''
      for (const [own, other, direction] of [
        [from, to, 'out'],
        [to, from, 'in'],
      ] as const) {
        const mine = group(own)
        if (mine === undefined || group(other) === mine) continue
        const set = ends.get(own) ?? new Set<string>()
        set.add(`${direction}\t${relationship.kind}\t${other}`)
        ends.set(own, set)
      }
    }
  }
  return new Map([...ends].map(([id, set]) => [id, [...set].toSorted().join('\n')]))
}

/** What folding adds and hides, as it is built: by `foldMassChanges`, or by `foldIdenticalChanges` with its own folds. */
export interface Folding<X extends Extraction, F extends {presents: string[]} = Omit<MassFold, 'presents'> & {presents: string[]}> {
  folds: Map<string, F>
  /** Each hidden row and the card or link drawn for it. */
  hidden: Map<string, string>
  rows: ComparisonModel<X>['entities']
  links: ComparisonModel<X>['relationships']
  stands: Map<string, string[]>
  /** Each fold's container and the link that puts the card in it. */
  holders: Map<string, {parent: string; link: string}>
}

/** The cards for every group of `minimum` or more, and the link from each card's container. */
export function foldGroups<X extends Extraction>(
  model: ComparisonModel<X>,
  tree: Containment,
  groups: readonly SiblingGroup[],
  options: MassFoldOptions,
): Folding<X> {
  const minimum = Math.max(2, options.minimum ?? massFoldMinimum)
  const open = options.open ?? new Set<string>()
  const rows = new Map(model.entities.map(row => [row.id, row]))
  const folding: Folding<X> = {folds: new Map(), hidden: new Map(), rows: [], links: [], stands: new Map(), holders: new Map()}
  for (const {status, parent, kind, items} of groups) {
    const [first] = items
    if (first === undefined || items.length < minimum) continue
    const side = sideOf(status)
    // Named by its container, or at the top level (where neighbourhoods can split one status and kind into several
    // folds) by its first item, as `CardGrid`'s are. A container is in both revisions and the item in one, so the two
    // never meet.
    const id = `${massFoldPrefix}${status}:${kind}:${parent ?? first}`
    const opened = open.has(id)
    // The items and every part they hold that leaves (or arrives) with them.
    const members: string[] = []
    const stack = items.toReversed()
    for (let item = stack.pop(); item !== undefined; item = stack.pop()) {
      members.push(item)
      stack.push(...(tree.childrenOf[side].get(item) ?? []).filter(child => rows.get(child)?.status === status).toReversed())
    }
    if (!opened) for (const member of members) folding.hidden.set(member, id)
    const noun = options.noun?.(kind)
    const label = massFoldLabel(items.length, status, kind, noun, opened, options.messages)
    const labelLocale = localeOf(options.messages ?? kitMessages, noun ? 'fold.changed' : 'fold.changed-kind')
    folding.folds.set(id, {id, status, kind, items, presents: members, open: opened, label, labelLocale})
    folding.stands.set(id, items)
    const entity: X['entities'][number] = {id, kind, label, data: {count: items.length, ...(opened ? {open: true} : {})}}
    folding.rows.push({id, [side]: entity, status, correspondence: 'exact'})
    const holder = parent === undefined ? undefined : rows.get(parent)?.[side]
    if (parent === undefined || !holder) continue
    const link = `${id}:contains`
    const contains: X['relationships'][number] = {id: link, kind: 'contains', from: holder.id, to: id}
    folding.links.push({id: link, [side]: contains, status, correspondence: 'exact'})
    folding.stands.set(link, items)
    folding.holders.set(id, {parent, link})
  }
  return folding
}
