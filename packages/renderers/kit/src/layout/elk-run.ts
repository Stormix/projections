// One ELK run over a laid-out graph's input, with its options, card ports and hinted places.
import type {ElkExtendedEdge, ElkNode, LayoutOptions} from 'elkjs/lib/elk-api.js'
import {createLayoutEngine} from '#layout-engine'
import type {Point} from '../edge-arrows.js'
import {cardWidth, cardHeight} from './model.js'
import type {Alignment} from './alignment.js'
import {elkOptions, hintedPlaces, rootPadding} from './placement.js'
import type {ElkInput} from './elk-input.js'
import {loopRooms} from './self-loops.js'
import type {WrapCells} from './wraps.js'
import {emptyBoundaryHeight} from '../constants.js'
import {boundaryPaddingSide, boundaryWideningRuns} from '../constants/boundaries.js'

let engine: ReturnType<typeof createLayoutEngine> | undefined

/**
 * A boundary's padding round its children: its heading above them, its status footer below, and `widened` more on
 * each side than `boundaryPaddingSide` where its heading needs it wider (see `LayoutNode.headingWidth`).
 */
const boundaryPadding = (widened = 0) => {
  const side = boundaryPaddingSide + widened
  return `[top=52,left=${side},bottom=24,right=${side}]`
}

/**
 * How a layer's cards line up: on the left of a left-to-right layer, else at the top. Under boundaries the option
 * reshapes ELK's hierarchical layout instead, so there `alignRowTops` brings each layer's cards to its top afterwards.
 */
function layerAlignment(direction: string, grouped: boolean): LayoutOptions {
  if (direction === 'RIGHT') {
    return {'elk.alignment': 'LEFT'}
  } else if (grouped) {
    return {}
  } else {
    return {'elk.alignment': 'TOP'}
  }
}

/**
 * One ELK run. `order` keeps a reference layout's layers and in-layer order. `ports` gives every card one port in
 * the middle of each face its relationships cross, so ELK lines cards up by their middles (a parent over its child)
 * rather than by wherever it spread their relationships along a face, and places them for straight relationships
 * (see `elkOptions`). An `ordering` run is read only for its layers and order: it places and routes the cheapest way.
 */
export type ElkRun = (
  order: ReadonlyMap<string, Point>,
  ports: boolean,
  alignment?: Alignment | 'NONE',
  ordering?: boolean,
  wraps?: ReadonlyMap<string, WrapCells>,
) => Promise<ElkNode>

/**
 * The boundaries ELK laid out narrower than their headings need (`LayoutNode.headingWidth`), with how much more padding
 * each side needs. ELK keeps no minimum size for a boundary it lays out with its children (`INCLUDE_CHILDREN`), so a
 * boundary is widened by its padding instead, its children staying centred under its heading.
 */
function narrowBoundaries(input: ElkInput, result: ElkNode): Map<string, number> {
  const sizes = new Map<string, number>()
  const visit = (node: ElkNode) => {
    for (const child of node.children ?? []) {
      sizes.set(child.id, child.width ?? 0)
      visit(child)
    }
  }
  visit(result)
  const narrow = new Map<string, number>()
  for (const node of input.laid) {
    const width = sizes.get(input.elkId.get(node.id) ?? '')
    if (!input.groups.has(node.id) || node.headingWidth === undefined || width === undefined) continue
    if (width < node.headingWidth) narrow.set(node.id, Math.ceil((node.headingWidth - width) / 2))
  }
  return narrow
}

/**
 * ELK runs over `input` with layers `gap` apart. A run that leaves a boundary narrower than its heading needs is run
 * again with that boundary widened (`narrowBoundaries`), at most `boundaryWideningRuns` times, and later runs start
 * from the widening earlier ones found.
 */
export function elkRun(input: ElkInput, gap: number): ElkRun {
  const widened = new Map<string, number>()
  const run = elkPass(input, gap, widened)
  return async (...args) => {
    let result = await run(...args)
    for (let again = 0; again < boundaryWideningRuns; again++) {
      const narrow = narrowBoundaries(input, result)
      if (!narrow.size) break
      for (const [id, more] of narrow) widened.set(id, (widened.get(id) ?? 0) + more)
      result = await run(...args)
    }
    return result
  }
}

/** One ELK run over `input` with layers `gap` apart, each boundary's padding `widened` as `elkRun` found it needs. */
function elkPass(input: ElkInput, gap: number, widened: ReadonlyMap<string, number>): ElkRun {
  const {nodes, direction, layering, groups, member, laid, elkId, byElk, stages, hintSizes} = input
  const loopRoom = loopRooms(input)
  return async (order, ports, alignment = 'BALANCED', ordering = false, wraps = new Map()) => {
    const settings = {
      ...elkOptions(direction, order.size > 0 && !groups.size, gap, alignment),
      // By depth, each card's layer is its longest chain from a source; a hinted layout keeps its reference's layers.
      ...(layering === 'depth' && !order.size ? {'elk.layered.layering.strategy': 'LONGEST_PATH_SOURCE'} : {}),
      ...(ordering ? {'elk.layered.nodePlacement.strategy': 'SIMPLE', 'elk.edgeRouting': 'POLYLINE'} : {}),
      // Unconnected parts share the layers, so every layer has one baseline.
      ...(groups.size ? {} : {'elk.separateConnectedComponents': 'false'}),
      ...(order.size && groups.size ? {'elk.layered.crossingMinimization.semiInteractive': 'true'} : {}),
    }
    const hint = (id: string): LayoutOptions => {
      const point = order.get(id)
      return point ? {'elk.position': `(${point.x},${point.y})`} : {}
    }
    // ELK ignores interactive layering inside compound graphs: pin cards to the hinted layers and order instead.
    const pinned =
      groups.size && order.size ? hintedPlaces(nodes, groups, member, order, direction, hintSizes) : new Map<string, LayoutOptions>()
    const elkNodes = new Map<string, ElkNode>(
      laid.map(node => {
        const id = elkId.get(node.id)!
        if (groups.has(node.id)) {
          return [
            node.id,
            {
              id,
              children: [],
              // A boundary with nothing left in it (see `GraphLayoutOptions.boundaries`) keeps its heading and footer.
              ...(groups.get(node.id)!.length
                ? {}
                : {width: Math.max(node.width ?? cardWidth, node.headingWidth ?? 0), height: emptyBoundaryHeight}),
              layoutOptions: {...settings, ...hint(node.id), 'elk.padding': boundaryPadding(widened.get(node.id))},
            },
          ]
        }
        // A card with self-loops is laid out broader on the side they arc on, by the room they take (see `loopRooms`), its
        // ports and hinted place where the card itself is; `layOut` gives the room back.
        const room = loopRoom.get(node.id) ?? 0
        const width = node.width ?? cardWidth,
          height = node.height ?? cardHeight(node.kind)
        return [
          node.id,
          {
            id,
            width: width + (direction === 'DOWN' ? room : 0),
            height: height + (direction === 'DOWN' ? 0 : room),
            ...cardPorts(direction, ports, id, width, height),
            // Interactive layering reads where a card is, by its corner, in either direction.
            ...(order.has(node.id) && !groups.size ? {x: order.get(node.id)!.x - width / 2, y: order.get(node.id)!.y - height / 2} : {}),
            layoutOptions: {
              // Cards in a layer line up on the side their relationships enter, the layer's left or top, so every layer has
              // one baseline. (Under boundaries, `alignRowTops` does it once ELK has placed them.)
              ...layerAlignment(direction, groups.size > 0),
              ...(ports ? {'elk.portConstraints': 'FIXED_POS'} : {}),
              ...hint(node.id),
              ...pinned.get(node.id),
            },
          },
        ]
      }),
    )
    const root: ElkNode = {
      id: 'root',
      children: [],
      layoutOptions: {
        ...settings,
        'elk.padding': `[top=${rootPadding},left=${rootPadding},bottom=${rootPadding},right=${rootPadding}]`,
        'elk.json.shapeCoords': 'ROOT',
        'elk.json.edgeCoords': 'ROOT',
        ...(groups.size ? {'elk.hierarchyHandling': 'INCLUDE_CHILDREN'} : {}),
      },
    }
    for (const node of laid) (elkNodes.get(member.get(node.id) ?? '') ?? root).children!.push(elkNodes.get(node.id)!)
    for (const index of stages.keys()) root.children!.push({id: `j${index}`, width: 1, height: 1})
    const card = (id: string) => elkNodes.has(byElk.get(id) ?? '') && !groups.has(byElk.get(id)!)
    root.edges = placingEdges(input, wraps).map(edge => ({
      ...edge,
      sources: edge.sources.map(id => (ports && card(id) ? `${id}o` : id)),
      targets: edge.targets.map(id => (ports && card(id) ? `${id}i` : id)),
    }))
    engine ??= createLayoutEngine()
    return engine.layout(root)
  }
}

/** A card's ports, when it has them: the middles of the faces its relationships enter and leave. */
function cardPorts(direction: 'DOWN' | 'RIGHT', ports: boolean, id: string, width: number, height: number): Pick<ElkNode, 'ports'> {
  return ports
    ? {
        ports:
          direction === 'DOWN'
            ? [
                {id: `${id}i`, x: width / 2, y: 0, width: 0, height: 0, layoutOptions: {'elk.port.side': 'NORTH'}},
                {id: `${id}o`, x: width / 2, y: height, width: 0, height: 0, layoutOptions: {'elk.port.side': 'SOUTH'}},
              ]
            : [
                {id: `${id}i`, x: 0, y: height / 2, width: 0, height: 0, layoutOptions: {'elk.port.side': 'WEST'}},
                {id: `${id}o`, x: width, y: height / 2, width: 0, height: 0, layoutOptions: {'elk.port.side': 'EAST'}},
              ],
      }
    : {}
}

/**
 * The edges ELK places a graph by when it has wrapped layers (see `wrapLayers`): each wrapped card's column held
 * together by an edge from it to the card under it in the next row, which ELK lines up as it does a card and the card
 * it leads to, and each relationship into a wrapped card entering its column's top card instead, and each out of one
 * leaving its column's bottom card, so no relationship runs through the rows and spreads them apart. The kit routes
 * the relationships themselves between the cells, so these only place the cards.
 */
function placingEdges(input: ElkInput, wraps: ReadonlyMap<string, WrapCells>): ElkExtendedEdge[] {
  if (!wraps.size) return input.elkEdges
  const top = new Map<string, string>(),
    bottom = new Map<string, string>()
  const columns: ElkExtendedEdge[] = []
  for (const {cells} of wraps.values()) {
    const byColumn = new Map<number, {id: string; row: number}[]>()
    for (const [id, cell] of cells) {
      const elk = input.elkId.get(id)
      if (elk === undefined) continue
      byColumn.set(cell.column, [...(byColumn.get(cell.column) ?? []), {id: elk, row: cell.row}])
    }
    for (const column of byColumn.values()) {
      column.sort((a, b) => a.row - b.row)
      const [first, last] = [column[0], column.at(-1)]
      for (const [index, {id}] of column.entries()) {
        if (first) top.set(id, first.id)
        if (last) bottom.set(id, last.id)
        const above = column[index - 1]
        if (above) columns.push({id: `w${columns.length}`, sources: [above.id], targets: [id]})
      }
    }
  }
  return [
    ...input.elkEdges.map(edge => ({
      ...edge,
      sources: edge.sources.map(id => bottom.get(id) ?? id),
      targets: edge.targets.map(id => top.get(id) ?? id),
    })),
    ...columns,
  ]
}
