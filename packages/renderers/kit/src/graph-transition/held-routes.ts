// The routes a transition holds between its first and last steps: a relationship drawn alike at both ends, between
// cards that never move, never moves.
import type {GraphLayout, LayoutBlock, RoutePorts} from '../layout.js'
import type {GraphFrame} from '../graph-transition.js'
import {sampleSpline, type Spline} from '../splines.js'
import {heldVisible, pixelTolerance} from '../constants.js'
import {passedThrough} from './held-crossings.js'
import {linesAlong, routesAlong} from './held-lines.js'
import {samePoint} from '../tolerance.js'
import type {Ends} from './timing.js'

const none: ReadonlySet<string> = new Set()

/** Whether two numbers are the same one: closer than `pixelTolerance`. */
const sameNumber = (a: number, b: number) => Math.abs(a - b) < pixelTolerance

/** Whether two routes run the same course, point for point. */
export function sameRoute(a: Spline, b: Spline): boolean {
  return (
    a.length === b.length &&
    a.every((point, index) => {
      const other = b[index]
      return other !== undefined && samePoint(point, other)
    })
  )
}

/**
 * Whether two routes leave and enter their cards at the same ports and bend alike (an S's band and track), or neither
 * has ports. A route without a track sits on its band's middle, as one with track 0 does.
 */
export function samePorts(a: RoutePorts | undefined, b: RoutePorts | undefined): boolean {
  if (!a || !b) return a === b
  const sameBend = () => {
    if (!a.bend || !b.bend) return a.bend === b.bend
    return sameNumber(a.bend[0], b.bend[0]) && sameNumber(a.bend[1], b.bend[1])
  }
  return samePoint(a.from, b.from) && samePoint(a.to, b.to) && sameBend() && sameNumber(a.track ?? 0, b.track ?? 0)
}

/** The block a card is in, if any. */
export const blockOf = (layout: GraphLayout, id: string) => [...layout.blocks.values()].find(block => block.members.includes(id))

/** Whether two blocks are the same one: the same cards, in the same order, in the same box. */
export function sameBlock(a: LayoutBlock, b: LayoutBlock | undefined): boolean {
  return (
    !!b &&
    samePoint(a, b) &&
    sameNumber(a.width, b.width) &&
    sameNumber(a.height, b.height) &&
    a.members.length === b.members.length &&
    a.members.every((member, index) => b.members[index] === member)
  )
}

/**
 * The held union (`held`, between a transition's first layout `before` and its last `after`) with every relationship
 * that both ends draw alike (its route and ports, see `sameRoute` and `samePorts`), between cards in the same place in
 * all three, drawn as they draw it. The union lays out everything the comparison brings at once, so a card's ports and
 * an S's track spread for relationships that are never there together (one leaving before another arrives): drawn as
 * the union draws it, the relationship would move on the first step and straight back on the last while neither of its
 * cards moved. A route through a shared-prerequisite junction, one from or to a boundary, one from or to a block's card unless the block is the same in all three, one with
 * ends unknown (`ends`, each route's cards by its key) and one in `skip` stays as the union draws it. Returns `held`
 * itself when no route changes.
 */
export function heldRoutes(
  held: GraphLayout,
  before: GraphLayout,
  after: GraphLayout,
  ends: ReadonlyMap<string, Ends>,
  skip: ReadonlySet<string> = none,
): GraphLayout {
  // A card in the same place in all three layouts, in the same block in each if in one (whose routes are the block's,
  // shared by every card in it).
  const still = (id: string) => {
    const now = held.points.get(id),
      was = before.points.get(id),
      will = after.points.get(id)
    if (!now || !was || !will || !samePoint(now, was) || !samePoint(now, will)) return false
    const block = blockOf(held, id)
    return !block || (sameBlock(block, blockOf(before, id)) && sameBlock(block, blockOf(after, id)))
  }
  const kept = [...held.routes].flatMap(([key, route]) => {
    const edge = ends.get(key)
    const was = before.routes.get(key),
      will = after.routes.get(key)
    if (!edge || !was || !will || skip.has(key) || held.shared.has(key) || before.shared.has(key) || after.shared.has(key)) return []
    const placed = [edge.from, edge.to].every(id => still(id) && !held.groups.has(id))
    if (!placed || !sameRoute(was, will) || !samePorts(before.ports.get(key), after.ports.get(key))) return []
    return sameRoute(route, was) && samePorts(held.ports.get(key), before.ports.get(key)) ? [] : [key]
  })
  if (!kept.length) return held
  const routes = new Map(held.routes),
    ports = new Map(held.ports)
  for (const key of kept) {
    const route = before.routes.get(key)
    if (route) routes.set(key, route)
    const port = before.ports.get(key)
    if (port) ports.set(key, port)
    else ports.delete(key)
  }
  return {...held, routes, ports}
}

/** What a transition draws across the moves into and out of a held union, by `heldLinesDrawn`. */
export interface HeldDrawing {
  /** The cards drawn at any of the frames read. */
  cards: Set<string>
  /** The routes drawn at any of the frames read, by key. */
  routes: Set<string>
  /** At each of them, each of the routes asked about, by key, with the routes drawn differently it runs along then. */
  along: Map<string, Set<string>>[]
  /** The routes among those asked about drawn through a card, or along a route `allowed` doesn't let them, at any of them. */
  crossing: Set<string>
}

/**
 * What `frame` draws at any of the progress values `samples` (across each move into and out of the held union, see
 * `heldSamples`), and which of the relationships among `keys` (by route key) it draws through a card then, or along a
 * route drawn differently (`looks`, see `linesAlong`) that `allowed` doesn't let it: a route moving past a held one can
 * lie along it mid-move, though the two share no card and lie apart in every layout. Cards and relationships fade in or
 * out once each, so whatever is drawn while the union is held is drawn at one end of the hold: these are every card and
 * route the held union shows.
 */
export function heldLinesDrawn(
  frame: (progress: number) => GraphFrame,
  keys: ReadonlySet<string>,
  samples: readonly number[],
  looks: ReadonlyMap<string, string>,
  allowed: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
): HeldDrawing {
  const drawing: HeldDrawing = {cards: new Set(), routes: new Set(), along: [], crossing: new Set()}
  for (const progress of samples) {
    const drawn = frame(progress)
    for (const node of drawn.nodes) drawing.cards.add(node.id)
    const cards = drawn.nodes.filter(node => !node.group && node.opacity > heldVisible)
    const shown = new Map<string, Spline>()
    for (const edge of drawn.edges) {
      drawing.routes.add(edge.key)
      if (edge.containment || edge.opacity <= heldVisible) continue
      shown.set(edge.key, edge.points)
      if (keys.has(edge.key) && passedThrough(sampleSpline(edge.points), cards).length) drawing.crossing.add(edge.key)
    }
    const along = linesAlong(
      shown,
      [...keys].filter(key => shown.has(key)),
      looks,
    )
    drawing.along.push(along)
    for (const [key, others] of along) if ([...others].some(other => !allowed.get(key)?.has(other))) drawing.crossing.add(key)
  }
  return drawing
}

/**
 * The routes among `keys` that the held union (`held`) draws through a card, or along a route drawn differently
 * (`looks`, see `routesAlong`) other than one it runs along at rest (`settled`, see `heldLinesSettled`), counting only
 * the cards and routes it shows (`drawing`): it stands still while held. Boundaries are left out.
 */
export function heldLinesClash(
  held: GraphLayout,
  keys: ReadonlySet<string>,
  looks: ReadonlyMap<string, string>,
  drawing: Pick<HeldDrawing, 'cards' | 'routes'>,
  settled?: ReadonlyMap<string, ReadonlySet<string>>,
): Set<string> {
  const cards = [...held.points]
    .filter(([id]) => !held.groups.has(id) && drawing.cards.has(id))
    .flatMap(([id, point]) => {
      const size = held.sizes.get(id)
      return size ? [{id, ...point, ...size}] : []
    })
  const found = routesAlong(held.routes, keys, looks, drawing.routes, settled)
  for (const key of keys) {
    const route = held.routes.get(key)
    if (route && passedThrough(sampleSpline(route), cards).length) found.add(key)
  }
  return found
}

/** The routes each key runs along in any of `found` (see `linesAlong`), together. */
export function mergeLines(...found: readonly ReadonlyMap<string, ReadonlySet<string>>[]): Map<string, Set<string>> {
  const merged = new Map<string, Set<string>>()
  for (const lines of found) for (const [key, others] of lines) merged.set(key, new Set([...(merged.get(key) ?? []), ...others]))
  return merged
}

/**
 * The routes each of `keys` already runs along at rest, in `before` and `after`, as the router laid them out: drawing
 * one held along those shows nothing those layouts don't.
 */
export function heldLinesSettled(
  before: GraphLayout,
  after: GraphLayout,
  keys: ReadonlySet<string>,
  looks: ReadonlyMap<string, string>,
): Map<string, Set<string>> {
  return mergeLines(linesAlong(before.routes, keys, looks), linesAlong(after.routes, keys, looks))
}
