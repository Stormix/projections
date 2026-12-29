// What a graph's opening view frames when the host asks for a focus (see `RendererFocus`): its bounds, from every layout
// the transition passes through.
import {isScopeChange} from '@githubnext/projections-renderer-sdk/presentation'
import type {RendererFocus} from '@githubnext/projections-renderer-sdk/protocol'
import {isChanged} from '../emphasis.js'
import type {GraphFrame, GraphTransition, TransitionEdge} from '../graph-transition.js'
import type {ComparisonModel} from '../model.js'
import type {ContentBox} from '../zoom.js'
import {focusMargin} from '../constants.js'

/**
 * What an opening view frames: its bounds, the boxes of the cards in it (for its reading start), and every card the
 * graph draws (so the view's edges can fall between cards rather than through them).
 */
export interface FocusArea {
  box: ContentBox
  cards: ContentBox[]
  /**
   * The changed cards among `cards`: the changes themselves, not the unchanged cards at the ends of changed
   * relationships. An opening that can't hold every card in the area holds as many of these as it can first.
   */
  changed: ContentBox[]
  drawn: ContentBox[]
  /**
   * The cards of the item a request names itself (an entity's, or a relationship's two ends'): what an opening that
   * can't hold the whole area centres on, so the item is never cut off for the cards it connects to.
   */
  item?: ContentBox
}

/**
 * The area a focus request frames in a laid-out graph: the item it names with the cards it connects to, or, asked for
 * a comparison's changes (`on: 'changes'`), every changed card and relationship (with the cards at their ends) that
 * this graph draws, and in the Changes scope (`shown`) its identity changes, the members of its changed containment
 * links, and the context cards one relationship away from a changed card, not the rest of the scope's context (a path
 * that pulls a change in can be far wider than the change). Undefined for everything: no request, `all`, only `fit`,
 * or nothing it names is drawn. `diff` reads the diff's layout rather than each revision's.
 */
export function focusArea(
  transition: GraphTransition,
  diff: boolean,
  model: ComparisonModel,
  request: RendererFocus | undefined,
  shown?: ReadonlySet<string>,
): FocusArea | undefined {
  if (!request || (request.id === undefined && (request.on !== 'changes' || model.mode !== 'comparison'))) return undefined
  // In the Changes scope, an identity change (a split's or merge's further part, which can keep `unchanged`) is one too.
  const focusesOn = (row: ComparisonModel['entities'][number] | TransitionEdge) =>
    isChanged(row) || (shown?.has(row.id) === true && isScopeChange(row))
  const frames: GraphFrame[] = diff ? [transition.diff] : [transition(0), transition(1)]
  const nodes = new Map(frames.flatMap(frame => frame.nodes.filter(node => !node.group).map(node => [node.id, node] as const)))
  const edges = frames.flatMap(frame => frame.edges.filter(edge => !edge.containment))
  const wanted = new Set<string>()
  // The changed cards themselves, as opposed to the cards at the ends of changed relationships.
  const own = new Set<string>()
  if (request.id !== undefined) {
    wanted.add(request.id)
    for (const edge of edges) {
      if (edge.id === request.id || edge.fromId === request.id || edge.toId === request.id) wanted.add(edge.fromId).add(edge.toId)
    }
  } else {
    const changed = new Set(model.entities.filter(focusesOn).map(row => row.id))
    for (const id of changed) {
      wanted.add(id)
      own.add(id)
    }
    if (shown) {
      for (const edge of edges) {
        if (changed.has(edge.fromId) && shown.has(edge.toId)) wanted.add(edge.toId)
        if (changed.has(edge.toId) && shown.has(edge.fromId)) wanted.add(edge.fromId)
      }
      // A changed containment link is drawn by its boundary, not routed: its member card is part of the change.
      for (const frame of frames) {
        for (const edge of frame.edges) if (edge.containment && focusesOn(edge)) wanted.add(edge.fromId).add(edge.toId)
      }
    }
  }
  const routes = edges.filter(edge => (request.id === undefined ? focusesOn(edge) : edge.id === request.id))
  for (const edge of routes) wanted.add(edge.fromId).add(edge.toId)
  const boxOf = (node: {x: number; y: number; width: number; height: number}) => ({
    x: node.x - node.width / 2,
    y: node.y - node.height / 2,
    width: node.width,
    height: node.height,
  })
  const boxesOf = (ids: Iterable<string>) =>
    [...ids].flatMap(id => {
      const node = nodes.get(id)
      return node ? [boxOf(node)] : []
    })
  const cards = boxesOf(wanted)
  if (!cards.length) return undefined
  const xs = [...cards.flatMap(card => [card.x, card.x + card.width]), ...routes.flatMap(edge => edge.points.map(point => point.x))]
  const ys = [...cards.flatMap(card => [card.y, card.y + card.height]), ...routes.flatMap(edge => edge.points.map(point => point.y))]
  const left = Math.min(...xs) - focusMargin,
    top = Math.min(...ys) - focusMargin
  const drawn = [...nodes.values()].map(boxOf)
  const item =
    request.id === undefined
      ? undefined
      : itemBox(boxesOf(nodes.has(request.id) ? [request.id] : routes.flatMap(edge => [edge.fromId, edge.toId])))
  return {
    box: {x: left, y: top, width: Math.max(...xs) + focusMargin - left, height: Math.max(...ys) + focusMargin - top},
    cards,
    changed: boxesOf(own),
    drawn,
    ...(item ? {item} : {}),
  }
}

/** The box round `cards`, or undefined for none. */
function itemBox(cards: readonly ContentBox[]): ContentBox | undefined {
  if (!cards.length) return undefined
  const left = Math.min(...cards.map(card => card.x)),
    top = Math.min(...cards.map(card => card.y))
  return {
    x: left,
    y: top,
    width: Math.max(...cards.map(card => card.x + card.width)) - left,
    height: Math.max(...cards.map(card => card.y + card.height)) - top,
  }
}
