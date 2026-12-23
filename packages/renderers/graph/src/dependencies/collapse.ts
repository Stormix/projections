import type {Entity, Relationship} from '@githubnext/projections-schemas'
import type {EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import {compareIds, isChanged} from '@githubnext/projections-renderer-kit'
import type {DependencyGraph} from './graph.js'
import {isCompactSummary, transitiveEdgePrefix, transitivePrefix} from './kinds.js'
import type {Expansion} from './model.js'
import {churn} from './churn.js'
import {keptPackages, summaryLabel} from './summary-label.js'
import {presenceStatus} from '@githubnext/projections-renderer-kit/policy'

/**
 * Which rows show, and which hidden rows each shown one owns: every root and direct dependency, every changed row and
 * the endpoints of every changed edge with the path that pulls each in, plus the children of expanded rows. Each
 * hidden row belongs to the first shown row that pulls it in, nearest the roots first.
 *
 * Transitive churn (see `churn`) is the exception: packages that only come or go with an added or removed direct
 * dependency fold into summary cards like unchanged ones, so swapping one tool for another reads as that swap rather
 * than the hundreds of packages each tool pulls in.
 */
export function collapse(graph: DependencyGraph, expansion: Expansion) {
  const {rows, ids, edges, endpoints, children, roots, direct, depth, parent} = graph
  // Rows no root reaches have nothing to collapse into, so they stay visible.
  const base = new Set<string>(expansion === 'all' ? ids : [...roots, ...direct, ...ids.filter(id => !depth.has(id))])
  const {folded, replaced} = churn(graph)
  const anchors = new Set(ids.filter(id => isChanged(rows.get(id)!) && !folded.has(id)))
  for (const row of edges) {
    if (!isChanged(row)) continue
    const pairs = endpoints(row)
    // An edge that leaves or arrives with a replaced package or its churn is part of that change.
    if (pairs.some(({from, to}) => replaced.has(from) || folded.has(from) || folded.has(to))) continue
    for (const {from, to} of pairs) anchors.add(from).add(to)
  }
  for (const anchor of [...anchors].toSorted(compareIds)) {
    for (let id: string | undefined = anchor; id !== undefined && !base.has(id); id = parent.get(id)) base.add(id)
  }
  // An expanded package shows its children; an expanded child that shows, in turn, shows its own.
  const reveal = (open: ReadonlySet<string>) => {
    const shown = new Set(base)
    const order = [...open].toSorted(compareIds)
    for (let grew = true; grew;) {
      grew = false
      for (const id of order) {
        if (shown.has(id)) {
          for (const child of children(id)) {
            if (!shown.has(child)) {
              shown.add(child)
              grew = true
            }
          }
        }
      }
    }
    return shown
  }
  const membersBy = (owner: ReadonlyMap<string, string>) => {
    const owned = new Map<string, string[]>()
    for (const [id, by] of owner) owned.set(by, [...(owned.get(by) ?? []), id])
    return owned
  }
  // Each revision counts its hidden packages on the cards of the shown packages that pull them in there, so a package
  // a removed package pulled in Before and an added one pulls in After is counted on each in its revision.
  const ownedIn = (shown: ReadonlySet<string>) => ({
    before: membersBy(sideOwnership(graph, shown, 'before')),
    after: membersBy(sideOwnership(graph, shown, 'after')),
  })
  const visible = expansion === 'all' ? base : reveal(expansion)
  const sideOwner = {before: sideOwnership(graph, visible, 'before'), after: sideOwnership(graph, visible, 'after')}
  const owned = {before: membersBy(sideOwner.before), after: membersBy(sideOwner.after)}
  const ownerOf = (id: string) => (rows.get(id)?.after ? sideOwner.after : sideOwner.before).get(id)
  // An expanded package that shows keeps a card where its summary was, to collapse it again: it counts what its
  // summary would, so the same card opens and closes the same packages.
  const opened = {before: new Map<string, string[]>(), after: new Map<string, string[]>()}
  if (expansion !== 'all') {
    for (const by of [...expansion].toSorted(compareIds)) {
      if (!visible.has(by) || owned.before.has(by) || owned.after.has(by)) continue
      const rest = new Set(expansion)
      rest.delete(by)
      // Each revision's members: the packages that revision would count on its summary.
      const closed = ownedIn(reveal(rest))
      for (const side of ['before', 'after'] as const) {
        const members = closed[side].get(by)
        if (members !== undefined && members.length > 0) opened[side].set(by, members)
      }
    }
  }
  const hidden = new Set([...sideOwner.before.keys(), ...sideOwner.after.keys()])
  // Map each hidden churn package to the visible owner card that presents it.
  const presented = new Map(
    [...folded].flatMap(id => {
      const by = ownerOf(id)
      return visible.has(id) || by === undefined ? [] : [[id, by] as const]
    }),
  )
  return {visible, hidden, ownerOf, ownedIn: owned, opened, presented}
}

/**
 * Each hidden row of one revision and the shown row that first pulls it in there, nearest the roots first, over that
 * revision's edges.
 */
function sideOwnership({rows, depth, childrenIn}: DependencyGraph, shown: ReadonlySet<string>, side: 'before' | 'after') {
  const owner = new Map<string, string>()
  const present = (id: string) => rows.get(id)?.[side] !== undefined
  const queue = [...shown].filter(present).toSorted((a, b) => (depth.get(a) ?? Infinity) - (depth.get(b) ?? Infinity) || compareIds(a, b))
  // The queue grows as it is read: an array's iterator reaches the items pushed during the loop.
  for (const id of queue) {
    const by = shown.has(id) ? id : owner.get(id)
    if (by === undefined) continue
    for (const child of childrenIn(side, id)) {
      if (!shown.has(child) && !owner.has(child) && present(child)) {
        owner.set(child, by)
        queue.push(child)
      }
    }
  }
  return owner
}

/**
 * One summary card (and its edge from its owner) per shown row that owns hidden rows in either revision, or that was
 * expanded. A card counts, in each revision, the hidden rows its owner pulls in there.
 */
export function summaryCards(
  rows: ReadonlyMap<string, EntityChange<Entity>>,
  ownedIn: Record<'before' | 'after', ReadonlyMap<string, string[]>>,
  opened: Record<'before' | 'after', ReadonlyMap<string, string[]>>,
) {
  const summaries: EntityChange<Entity>[] = []
  const summaryEdges: EntityChange<Relationship>[] = []
  const summaryOf = new Map<string, string>()
  const keys = [ownedIn.before, ownedIn.after, opened.before, opened.after].flatMap(map => [...map.keys()])
  for (const by of [...new Set(keys)].toSorted(compareIds)) {
    const open = opened.before.has(by) || opened.after.has(by)
    const ownerRow = rows.get(by)!
    const id = `${transitivePrefix}${by}`
    // The packages it counts, open or closed: an open card counts what it would closed, so it keeps its count and status.
    const countedIn = open ? opened : ownedIn
    // What each revision counts: the packages its owner pulls in there, none where the owner isn't.
    const countIn = (side: 'before' | 'after'): number => {
      const members = countedIn[side].get(by) ?? []
      return ownerRow[side] ? members.filter(member => rows.get(member)?.[side]).length : 0
    }
    const counts = {before: countIn('before'), after: countIn('after')}
    if (!counts.before && !counts.after) continue
    // A card whose count differs between revisions, or that counts a changed package, is modified.
    const counted = [...(countedIn.before.get(by) ?? []), ...(countedIn.after.get(by) ?? [])]
    const changes =
      counts.before !== counts.after ||
      counted.some(member => {
        const row = rows.get(member)
        return row !== undefined && isChanged(row)
      })
    const status = presenceStatus(counts.before > 0, counts.after > 0, changes)
    const compact = isCompactSummary({id, status})
    const entity = (side: 'before' | 'after'): Entity | undefined => {
      const count = counts[side]
      if (!count) return undefined
      const label = summaryLabel(count, open, compact, keptPackages(status, side, countedIn[side].get(by) ?? [], rows))
      return {id, kind: 'transitive', label, data: open ? {count, expanded: true} : {count}}
    }
    const before = entity('before')
    const after = entity('after')
    summaries.push({id, ...(before ? {before} : {}), ...(after ? {after} : {}), status, correspondence: 'exact'})
    const edgeId = `${transitiveEdgePrefix}${by}`
    const edge = (side: 'before' | 'after', present: Entity | undefined): Relationship | undefined =>
      present && {id: edgeId, kind: 'transitive', from: ownerRow[side]!.id, to: id}
    const edgeBefore = edge('before', before)
    const edgeAfter = edge('after', after)
    summaryEdges.push({
      id: edgeId,
      ...(edgeBefore ? {before: edgeBefore} : {}),
      ...(edgeAfter ? {after: edgeAfter} : {}),
      status,
      correspondence: 'exact',
    })
    summaryOf.set(by, id)
  }
  return {summaries, summaryEdges, summaryOf}
}
