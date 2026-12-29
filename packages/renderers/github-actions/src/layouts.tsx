// The workflow laid out both ways, left to right and top to bottom, and what the way it runs is chosen by.
import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode} from 'react'
import {layoutGraph, openingFloorPx, type GraphLayout, type LayoutNode} from '@githubnext/projections-renderer-kit'
import {DrawnContext, HeldPane} from '@githubnext/projections-renderer-kit/react'
import {revision, type Side} from './model.js'
import type {Frame} from './values.js'
import {TriggerCard} from './trigger.js'
import {JobCard, movingNote} from './job.js'
import type {Size} from './stage.js'
import {straighten} from './straighten.js'
import {changesFirst} from './order.js'
import type {Orientation} from './direction.js'
import type {Graph} from './graph.js'
import {floorScalePrecision} from './constants.js'

/** The ways a workflow can run: left to right first, as github.com draws a run. */
const orientations: readonly Orientation[] = ['horizontal', 'vertical']

/** A side's layout each way, and how wide the workflow it chooses its way by draws each way (see `useLayouts`). */
interface Laid {
  layouts: Record<Orientation, GraphLayout>
  widths: Record<Orientation, number>
  sizes: Map<string, Size>
  graph: Graph
  chooser: Chooser
}

/**
 * What the way a workflow runs is chosen by: its graph and each of its cards' size, with its text floor (see
 * `useOpeningFloor`). A side's own, outside a comparison and in its diff; else the diff's (`DiffMeasure`), so both sides
 * of a comparison (side-by-side panes, or the steps of a progress) run the same way.
 */
interface Chooser {
  graph: Graph
  sizes: Map<string, Size>
}

/**
 * The layouts of the cards at the sizes they draw at, left to right and top to bottom, once each is measured: only those
 * laid out for this very graph and these sizes, so a new graph (a need added) never draws with the last one's routes,
 * nor reports itself painted. With them, how wide the `chooser`'s workflow draws each way.
 */
export function useLayouts(graph: Graph, sizes: Map<string, Size> | undefined, side: Side, chooser: Chooser | undefined) {
  const [laid, setLaid] = useState<Laid>()
  useEffect(() => {
    if (sizes?.size !== graph.nodes.length || !chooser) return undefined
    let live = true
    const nodesOf = (rows: Graph['nodes'], measured: Map<string, Size>, which: Side) =>
      rows.flatMap((row): LayoutNode[] => {
        const size = measured.get(row.id)
        return size ? [{id: row.id, kind: revision(row, which).kind, ...size}] : []
      })
    const nodes = nodesOf(graph.nodes, sizes, side)
    // A column (or row) per stage of the needs (each job in the layer of its longest chain of needs from the trigger),
    // every job its own card with its own arrows, as github.com draws a run: no blocks of alike jobs, whose shared arrow
    // would reach one of them, and no junctions, which would take a layer of their own.
    const options = (orientation: Orientation) => ({orientation, layering: 'depth', blocks: new Map()}) as const
    const laidOut = (orientation: Orientation) =>
      layoutGraph(nodes, graph.edges, options(orientation))
        .then(result => {
          // In a comparison, laid out again with each layer's changed jobs first (at a column's top, or a row's left),
          // so a tall or wide workflow's changes are drawn first along each layer rather than scattered past the view's edge.
          const ordered = graph.comparing ? changesFirst(result, graph.nodes, sizes, orientation) : undefined
          return ordered ? layoutGraph(nodes, graph.edges, {...options(orientation), hints: ordered.hints}) : result
        })
        .then(result => straighten(result, graph.edges, sizes, orientation))
    const own = chooser.graph === graph && chooser.sizes === sizes
    const chosenBy = own ? nodes : nodesOf(chooser.graph.nodes, chooser.sizes, 'diff')
    const wide = (orientation: Orientation, layout: GraphLayout) =>
      own ? Promise.resolve(layout.width) : layoutGraph(chosenBy, chooser.graph.edges, options(orientation)).then(result => result.width)
    const each = orientations.map(orientation =>
      laidOut(orientation).then(async layout => ({layout, width: await wide(orientation, layout)})),
    )
    void Promise.all(each).then(([horizontal, vertical]) => {
      if (!live || !horizontal || !vertical) return
      setLaid({
        layouts: {horizontal: horizontal.layout, vertical: vertical.layout},
        widths: {horizontal: horizontal.width, vertical: vertical.width},
        sizes,
        graph,
        chooser,
      })
    })
    return () => {
      live = false
    }
  }, [graph, sizes, side, chooser])
  return laid && laid.sizes === sizes && laid.graph === graph && laid.chooser === chooser ? laid : undefined
}

/** The diff's cards as `DiffMeasure` measured them: of the diff's `graph`, while this side's cards were `measuredWith`. */
interface DiffMeasured {
  graph: Graph
  measuredWith: Map<string, Size>
  sizes: Map<string, Size>
  floor: number
}

/**
 * Copies of the cards whose note on the needs left out moves with a scope switch (`movingNote`), drawn as the scope
 * asked for draws them (`frame`, each note whole or absent), not shown: `useCardSizes` reads their sizes, so the layout
 * is laid out for that scope while the drawn cards' notes grow and shrink. Always drawn, empty when none moves, so
 * `useCardSizes` watches it.
 */
export function ScopeMeasure({nodes, drawn, frame}: {nodes: Graph['nodes']; drawn: Frame; frame: Frame}) {
  const moving = nodes.filter(row => movingNote(drawn.hiddenNeeds?.get(row.id)))
  // Drawn in the pane the cards are drawn in (its `HeldPane`), as they are; measured, not shown, so they aren't among
  // what the picture draws (`DrawnContext`).
  return (
    <DrawnContext value={undefined}>
      <div className="gha-scope-measure" data-gha-scope-measure="" aria-hidden="true" inert>
        {moving.map(row => (
          <ul key={row.id} className="gha-node" data-gha-measure-for={row.id}>
            <JobCard row={row} frame={frame} />
          </ul>
        ))}
      </div>
    </DrawnContext>
  )
}

/**
 * The diff's cards, drawn hidden only to be measured, each card's size and the floor of their smallest text (as
 * `useOpeningFloor` reads it), then gone: `onMeasured` is called before the frame paints, and the view stops drawing
 * them, so they are never painted nor seen by anything that reads the frame once it has painted. A side of a
 * comparison chooses the way it runs by them, so both sides choose alike.
 */
function DiffMeasure({
  graph,
  frame,
  onMeasured,
}: {
  graph: Graph
  frame: Frame
  onMeasured: (sizes: Map<string, Size>, floor: number) => void
}) {
  const layer = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = layer.current
    if (!element) return
    const sizes = new Map<string, Size>()
    for (const node of element.querySelectorAll<HTMLElement>('[data-gha-measure]')) {
      const id = node.dataset.ghaMeasure
      if (id !== undefined) sizes.set(id, {width: Math.ceil(node.offsetWidth), height: Math.ceil(node.offsetHeight)})
    }
    let smallest = Number.POSITIVE_INFINITY
    const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.parentElement
      if (!text || !node.textContent?.trim() || text.offsetWidth <= 1 || text.offsetHeight <= 1) continue
      const size = Number.parseFloat(getComputedStyle(text).fontSize)
      if (size > 0) smallest = Math.min(smallest, size)
    }
    onMeasured(sizes, Number.isFinite(smallest) ? Math.round((openingFloorPx / smallest) * floorScalePrecision) / floorScalePrecision : 0)
  }, [graph, frame, onMeasured])
  // Drawn as the diff draws them, both revisions' values, not as this side's held pane would (`HeldPane`). Measured,
  // not shown, so its cards aren't among what the picture draws (`DrawnContext`).
  return (
    <HeldPane value={undefined}>
      <DrawnContext value={undefined}>
        <div ref={layer} className="gha-measure" aria-hidden="true" inert>
          {graph.nodes.map(row => (
            <ul key={row.id} className="gha-node" data-gha-measure={row.id}>
              {revision(row, 'diff').kind === 'trigger' ? <TriggerCard row={row} frame={frame} /> : <JobCard row={row} frame={frame} />}
            </ul>
          ))}
        </div>
      </DrawnContext>
    </HeldPane>
  )
}

/**
 * What a side chooses the way it runs by (`Chooser`) and the text floor it chooses with: its own cards outside a
 * comparison and in its diff (`graph`, `sizes` and `floor`); else the diff's (`diffGraph`), drawn hidden for a moment
 * to be measured (`measure`, to draw while it is set) whenever this side's cards are measured again.
 */
export function useChooser(
  graph: Graph,
  diffGraph: Graph,
  sizes: Map<string, Size> | undefined,
  floor: number,
  frame: Frame,
): {chooser: Chooser | undefined; floor: number; measure: ReactNode} {
  const byDiff = frame.comparing && frame.side !== 'diff'
  const [diffMeasured, setDiffMeasured] = useState<DiffMeasured>()
  const measured = useCallback(
    (measuredSizes: Map<string, Size>, measuredFloor: number) => {
      if (sizes) setDiffMeasured({graph: diffGraph, measuredWith: sizes, sizes: measuredSizes, floor: measuredFloor})
    },
    [sizes, diffGraph],
  )
  // A new comparison can change only the other revision, keeping this side's sizes: the diff is measured again.
  const current = diffMeasured && diffMeasured.measuredWith === sizes && diffMeasured.graph === diffGraph ? diffMeasured : undefined
  const chooser = useMemo((): Chooser | undefined => {
    if (!byDiff) return sizes && {graph, sizes}
    return current && {graph: diffGraph, sizes: current.sizes}
  }, [byDiff, graph, sizes, diffGraph, current])
  // Measured again with this side's cards, as fonts arrive: the diff's cards are drawn in the same faces.
  const measure =
    byDiff && sizes !== undefined && !current ? (
      <DiffMeasure graph={diffGraph} frame={{...frame, side: 'diff', props: {...frame.props, pane: undefined}}} onMeasured={measured} />
    ) : null
  return {chooser, floor: byDiff ? (current?.floor ?? 0) : floor, measure}
}
