// Lays out a graph with ELK: groups, places, routes and fits it, with recent layouts reused.
import type {LayoutEdge, GraphLayout, GraphLayoutOptions, LayoutNode} from './model.js'
import {boundaryKinds} from './groups.js'
import {layerGap, layerGapAttempts, layerGapGrowth} from './placement.js'
import {layOut} from './lay-out.js'
import {unrelieved, type Redone} from './routing.js'
import {compoundGrowthLimit, recentLayouts, redoneAbove, unrelievedGrowthLimit} from '../constants.js'

// Recent layouts by input: a new step order or direction reuses them instead of laying out again.
const recent = new Map<string, Promise<GraphLayout>>()

/**
 * Layouts a host keeps across frames: the check stage's, which the check probe offers as `projectionsLayouts` so a
 * check run lays out each picture once however many frames it loads (the renderer testing package's `SharedLayouts`).
 * Hosts offer none.
 */
interface SharedLayouts {
  get: (key: string) => Promise<GraphLayout | undefined>
  set: (key: string, layout: GraphLayout) => void
}

declare global {
  var projectionsLayouts: SharedLayouts | undefined
}

/** Takes the layout the host's shared layouts keep for `key`, or lays out with `fresh` and gives them it to keep. */
async function shared(layouts: SharedLayouts, key: string, fresh: () => Promise<GraphLayout>): Promise<GraphLayout> {
  const kept = await layouts.get(`graph-layout:${key}`)
  if (kept) return kept
  const layout = await fresh()
  layouts.set(`graph-layout:${key}`, layout)
  return layout
}

/**
 * Lays out a graph with ELK's layered algorithm: cards in layers (top to
 * bottom, or left to right for `horizontal`), relationships as splines that
 * leave and enter the cards' faces across the layers, containment-only
 * modules as compound boundaries. Browsers run ELK in a Worker. Layouts are
 * shared, never mutated: callers must not change the result.
 */
export function layoutGraph(
  nodes: readonly LayoutNode[],
  edges: readonly LayoutEdge[],
  options: GraphLayoutOptions = {},
): Promise<GraphLayout> {
  const key = JSON.stringify([
    nodes.map(node => [node.id, node.kind, node.height, node.width, node.headingWidth]),
    edges.map(edge => [edge.id, edge.from, edge.to, edge.kind, edge.bundle]),
    options.orientation,
    options.layering,
    options.compound,
    options.boundaries && [...options.boundaries],
    options.blocks && [...options.blocks],
    options.wraps && [...options.wraps].map(([id, wrap]) => [id, wrap.start, [...wrap.cells]]),
    options.columnPitch,
    options.junctions,
    options.hints && [...options.hints],
    options.hintSizes && [...options.hintSizes],
    options.layerGap,
    options.alignment,
  ])
  let result = recent.get(key)
  if (result) recent.delete(key)
  else {
    const layouts = globalThis.projectionsLayouts
    result = layouts ? shared(layouts, key, () => layOutFitting(nodes, edges, options)) : layOutFitting(nodes, edges, options)
    // A failed layout is not remembered.
    result.catch(() => {
      if (recent.get(key) === result) recent.delete(key)
    })
  }
  recent.set(key, result)
  if (recent.size > recentLayouts) recent.delete(recent.keys().next().value!)
  return result
}

/** Lays out once, and again with a wider layer gap while parallel runs that share a gap need more room for full turns. */
async function layOutFitting(
  nodes: readonly LayoutNode[],
  edges: readonly LayoutEdge[],
  options: GraphLayoutOptions,
): Promise<GraphLayout> {
  if (options.layerGap !== undefined) return (await layOut(nodes, edges, options, options.layerGap)).layout!
  const widest = layerGap + layerGapGrowth
  let gap = layerGap
  // Each try grows the gap by what the last one lacked, until the runs fit or the growth reaches its limit, keeping
  // the first try's order and alignment (one ELK run each): its plan, the alignment as given. Where ELK chose the
  // narrowest of the four (`NONE`), it chooses the same one again, as Brandes–Köpf places cards across the layers
  // whatever the gap between them. The alignment a layout records (`identifyAlignment`) is read from which
  // relationships came out straight, which can't always tell the four apart: a wider try placed in the one it named
  // among a tie moved its cards, an endpoint over the specification it applies to a column of its own, the drawing a
  // column wider. Large graphs with boundaries, whose dense routes rarely all
  // fit and whose every layout is costly, grow once; smaller ones grow as others do, so routes converging on a hub
  // each keep a track of their own rather than one shared run.
  const attempts = boundaryKinds(options.compound).length && nodes.length > compoundGrowthLimit ? 1 : layerGapAttempts
  // A try is redone, wider, when its crowding is over `redoneAbove` and there are tries and growth left. In a large
  // graph, a try grown from one just as crowded is kept instead: what crowds it isn't room a wider gap gives (a trunk
  // with nowhere to move off), and each growth would untangle its hubs again, at seconds a try, for the same crowding.
  // Routing stops as soon as a redo is certain (see `Redone`): only the try that is kept settles its hubs' converging
  // routes, which cost most. A redone try's order, alignment and crowding, all the next one takes from it, are known by
  // then.
  const unrelievedStops = nodes.length > unrelievedGrowthLimit
  const redone = (attempt: number, last?: number): Redone | undefined =>
    attempt < attempts && gap < widest ? {widest: widest - gap, above: redoneAbove, ...(last === undefined ? {} : {last})} : undefined
  let laid = await layOut(nodes, edges, options, gap, undefined, redone(0))
  let last: number | undefined
  for (
    let attempt = 0;
    attempt < attempts && laid.crowding > redoneAbove && gap < widest && !unrelieved(laid.crowding, redoneAbove, last);
    attempt++
  ) {
    last = unrelievedStops ? laid.crowding : undefined
    gap = Math.min(widest, gap + Math.ceil(laid.crowding / 2) * 2)
    laid = await layOut(nodes, edges, options, gap, laid.plan, redone(attempt + 1, last))
  }
  if (!laid.layout) throw new Error('Graph layout stopped routing without growing its layer gap.')
  return laid.layout
}
