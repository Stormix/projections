import type {SummaryItem, SummaryParent} from './protocol.js'
import type {SummaryKindCount} from './summary-distinct.js'
import type {SummaryCount, SummarySubject} from './summary.js'
import {derivedParent, revisionsOf, type Revision} from './summary-derived.js'

/** A figure the summary shows, in the summary's default order, with what may place it after another (`subsetOrder`). */
export interface PlacedFigure<T> {
  /** The kind the figure counts. */
  count: Pick<SummaryCount, 'collection' | 'kind'>
  /** The figure as the summary sends it. */
  item: T
  /** The figure the host shows it in (`summaryFigureKey`): figures of one group are drawn as one. */
  group: string
  /** The parent its noun declares, if any. */
  parent?: SummaryParent | undefined
  /** The key its kind counts by, when the figure counts by key (`keyedFact`). */
  distinct?: SummaryKindCount['distinct'] | undefined
}

const figureKey = (collection: string, kind: string) => `${collection}:${kind}`

/**
 * The key of the figure a host draws a summary item in: `fact:<id>` for a fact; for a count, `noun:<plural>` (its
 * plural noun, lowercased), so counts named alike are one figure, else `kind:<collection>:<kind>` (`*` for a count of a
 * kind in both collections). Hosts merge items by it, and `summaryItems` keeps the items of one figure together.
 */
export function summaryFigureKey(item: SummaryItem): string {
  if (item.type === 'fact') return `fact:${item.id}`
  if (item.noun) return `noun:${item.noun.plural.toLocaleLowerCase()}`
  return `kind:${item.collection ?? '*'}:${item.kind}`
}

/**
 * `figures` (in the summary's default order) with each count of a subset of another kind's items directly after that
 * kind's count: its parent. A parent is the one a figure's noun declares (`parent`; `false` declares none), else the
 * one the data shows for a relationship kind whose figure is really a count of entities of one kind (`derivedParent`).
 * Placing works on the figures the host draws (`summaryFigureKey`): figures it draws as one stay together where the first
 * of them is, and a group follows the group of the first parent one of its figures has. Subsets of one parent keep
 * their default order among themselves, and a subset may have subsets of its own. A parent the summary has no figure
 * of places nothing, and a chain of parents that comes back round leaves the group that would close it in its own
 * place, the rest of the loop following it. Words never place a figure: only kinds and the data do.
 */
export function subsetOrder<T>(subject: SummarySubject, figures: readonly PlacedFigure<T>[]): T[] {
  const index = new Map(figures.map((figure, at) => [figureKey(figure.count.collection, figure.count.kind), at]))
  let revisions: Revision[] | undefined
  const read = () => (revisions ??= revisionsOf(subject))
  const shown = (kind: string) => index.has(figureKey('entities', kind))
  const groups = new Map<string, Group<T>>()
  for (const figure of figures) {
    let group = groups.get(figure.group)
    if (!group) groups.set(figure.group, (group = {members: []}))
    group.members.push(figure.item)
    if (group.parent !== undefined) continue
    const parent = parentOf(figure, index, () => derivedParent(read(), figure.count.kind, figure.distinct, shown))
    const named = parent === undefined ? undefined : figures[parent]?.group
    if (named !== figure.group) group.parent = named
  }
  return treeOrder(groups).flatMap(group => group.members)
}

/** The figures a host draws as one (`summaryFigureKey`), in default order, and the group of the first parent one has. */
interface Group<T> {
  members: T[]
  parent?: string | undefined
}

/**
 * `groups` (in their default order) with each directly after the group it names as its parent, several after one in
 * their default order. A chain of parents that comes back round, walked in default order, is broken at the group it
 * comes back to: that group keeps its own place, and the rest of the loop still follows it.
 */
function treeOrder<T>(groups: ReadonlyMap<string, Group<T>>): Group<T>[] {
  const links = new Map<string, string>()
  for (const [key, {parent}] of groups) if (parent !== undefined && groups.has(parent)) links.set(key, parent)
  // Break each loop at the group a walk comes back to, walking each chain once.
  const done = new Set<string>()
  for (const key of groups.keys()) {
    const path: string[] = []
    const onPath = new Map<string, number>()
    let next: string | undefined = key
    while (next !== undefined && !done.has(next) && !onPath.has(next)) {
      onPath.set(next, path.length)
      path.push(next)
      next = links.get(next)
    }
    if (next !== undefined && onPath.has(next)) links.delete(next)
    for (const walked of path) done.add(walked)
  }
  const children = new Map<string, string[]>()
  for (const [key, parent] of links) {
    const found = children.get(parent)
    if (found) found.push(key)
    else children.set(parent, [key])
  }
  // Depth first with an explicit stack, so a long chain of parents can't overflow the call stack.
  const ordered: Group<T>[] = []
  for (const root of groups.keys()) {
    if (links.has(root)) continue
    const stack = [root]
    for (let key = stack.pop(); key !== undefined; key = stack.pop()) {
      const group = groups.get(key)
      if (!group) continue
      ordered.push(group)
      for (const child of (children.get(key) ?? []).toReversed()) stack.push(child)
    }
  }
  return ordered
}

/** The index of a figure's parent: the one it declares (`false` none), else for a relationship kind the derived one. */
function parentOf<T>(figure: PlacedFigure<T>, index: ReadonlyMap<string, number>, derived: () => string | undefined): number | undefined {
  const {parent} = figure
  if (parent === false) return undefined
  if (parent !== undefined) return namedFigure(parent, index)
  if (figure.count.collection !== 'relationships') return undefined
  const kind = derived()
  if (kind === undefined) return undefined
  return index.get(figureKey('entities', kind))
}

/**
 * The figure a declared parent names: a collection and a kind (`relationships:precedes`, the form of `index`'s own
 * keys), else the entity kind, else the relationship kind.
 */
function namedFigure(parent: string, index: ReadonlyMap<string, number>): number | undefined {
  return index.get(parent) ?? index.get(figureKey('entities', parent)) ?? index.get(figureKey('relationships', parent))
}
