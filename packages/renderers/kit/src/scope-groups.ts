// Neighbour groups in a scoped model: each a card that counts a card's unchanged neighbours nothing else needs
// (`connectingContext`), linked to it, which opens in place.
import type {Extraction} from '@githubnext/projections-schemas'
import type {ComparisonModel} from './model.js'
import {extractedKind, foldLabel, partsOf, sides, undeclaredNouns, type FoldedParts, type KindNounOf, type Side} from './scope-parts.js'
import type {NeighbourGroup} from './scope-neighbourhood.js'

/**
 * The cards and links that draw neighbour groups in a scoped model (`scopedModel`): each group an unchanged entity of
 * its members' most common kind, labeled with their counts (`3 unchanged packages`), linked to its anchor in the group's
 * direction and kind, in each revision that has the anchor and a member. A group in `open` adds its members to
 * `entities` (their links to the anchor are unchanged, so they are drawn with them) and stays, with the same label and
 * `data.open` (and `data.hide`, what its control then says: `Hide 3 unchanged packages`), as the way to fold them again (its card says which, `useNeighbourGroups`). Groups whose anchor isn't drawn are left out.
 */
export function groupRows<X extends Extraction>(
  model: ComparisonModel<X>,
  entities: Set<string>,
  groups: ReadonlyMap<string, NeighbourGroup>,
  open: ReadonlySet<string>,
  noun: KindNounOf = undeclaredNouns,
): FoldedParts<X> {
  const folds = new Map<string, string[]>()
  const rows: ComparisonModel<X>['entities'] = []
  const links: ComparisonModel<X>['relationships'] = []
  const byId = new Map(model.entities.map(row => [row.id, row]))
  for (const group of groups.values()) {
    const anchor = byId.get(group.anchor)
    const members = group.members.flatMap(id => byId.get(id) ?? [])
    if (!anchor || !entities.has(anchor.id) || !members.length) continue
    const present = sides.filter(side => anchor[side] && members.some(member => member[side]))
    const kinds = new Map<string, number>()
    for (const member of members) {
      const own = (member.after ?? member.before)?.kind ?? ''
      kinds.set(own, (kinds.get(own) ?? 0) + 1)
    }
    const [[kind] = ['']] = [...kinds].toSorted((a, b) => b[1] - a[1])
    const opened = open.has(group.id)
    const label = foldLabel(members, extractedKind, noun)
    // What its control says while it is open, worded whole, so no one strips the closed label's words to say it.
    const hide = foldLabel(members, extractedKind, noun, true)
    folds.set(group.id, [...group.members])
    const card = {
      id: group.id,
      kind,
      label,
      data: opened ? {count: members.length, hide, open: true} : {count: members.length, hide},
    } as X['entities'][number]
    const link = (side: Side) => {
      const own = anchor[side]?.id ?? anchor.id
      const [from, to] = group.direction === 'out' ? [own, group.id] : [group.id, own]
      return {id: `${group.id}:link`, kind: group.kind, from, to} as X['relationships'][number]
    }
    rows.push({id: group.id, ...Object.fromEntries(present.map(side => [side, card])), status: 'unchanged', correspondence: 'exact'})
    links.push({
      id: `${group.id}:link`,
      ...Object.fromEntries(present.map(side => [side, link(side)])),
      status: 'unchanged',
      correspondence: 'exact',
    })
  }
  return {folds, rows, links}
}

/**
 * What the groups in `open` draw (`scopedModel`): their members and every container that holds one, in either
 * revision, so a member opens in its boundary as any shown entity is placed in its own (`placingContext`), before the
 * canvas's parts policy keeps their parts whole or folds them. Their links to the anchor are unchanged, so they are
 * drawn with them.
 */
export function openedMembers(model: ComparisonModel, groups: ReadonlyMap<string, NeighbourGroup>, open: ReadonlySet<string>): Set<string> {
  const members = new Set<string>()
  for (const group of groups.values()) {
    if (open.has(group.id)) for (const member of group.members) members.add(member)
  }
  if (!members.size) return members
  const container = new Map<string, string[]>()
  for (const [parent, children] of partsOf(model)) {
    for (const child of children) container.set(child, [...(container.get(child) ?? []), parent])
  }
  const stack = [...members]
  for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
    for (const parent of container.get(id) ?? []) {
      if (members.has(parent)) continue
      members.add(parent)
      stack.push(parent)
    }
  }
  return members
}
