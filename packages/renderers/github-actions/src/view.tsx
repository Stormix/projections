// The workflow as a graph, left to right as github.com draws a run where that fits the stage across at a readable size,
// else top to bottom: what starts it, then a column (or row) of jobs per stage of their `needs`, each card sized to what
// it holds and laid out by the kit's layered layout, with an arrow for every start and every need.
import {useMemo, useRef, useState, type CSSProperties} from 'react'
import {contentStart, focusStart, focusedIds, isChanged, type ScrollStart} from '@githubnext/projections-renderer-kit'
import {
  AbsentDomain,
  EmptyDomain,
  useCoveredPadding,
  useFitScale,
  useOpeningFloor,
  usePaintGate,
  useScrolledPadding,
  keptViewStyle,
  useHeldScale,
  useKeptView,
  useLaidOutScope,
  useStageZoom,
  useViewMorph,
  type RendererProps,
} from '@githubnext/projections-renderer-kit/react'
import type {Entity, Relationship} from '@githubnext/projections-schemas'
import {ownViewChange, sideAbsent, type EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import type {accepts} from './accepts.js'
import {revision, type Side} from './model.js'
import type {Frame, NeedsNote} from './values.js'
import {TriggerCard} from './trigger.js'
import {JobCard} from './job.js'
import {Arrows, changedLinkEnds} from './arrows.js'
import {useCardSizes, useStagePadding, useStageWidth, type Style} from './stage.js'
import {direction} from './direction.js'
import {useGraph} from './graph.js'
import {ScopeMeasure, useChooser, useLayouts} from './layouts.js'
import {comparisonSide} from '@githubnext/projections-renderer-sdk/crossover'
import {centredAcross, openingMargin} from './constants.js'
import {hiddenNeedsIn} from './scope.js'
import {layoutTravel, morphLayout, restingLayout, type MovingNote} from './scope-morph.js'

/** What the projection describes, for a revision without it (`AbsentDomain`). */
export const subjectNoun = 'workflow'
/** `subjectNoun` as it starts a title: "Workflow not added yet". */
export const subjectLabel = 'Workflow'

/**
 * A GitHub Actions workflow, left to right as github.com draws a run, or top to bottom where only that fits the stage
 * across at a readable size (`direction`): a start card for its events and filters, then a column (or row) of cards per
 * stage of the jobs' `needs`, so jobs nothing orders stack in one column (or line up in one row). A job card says what
 * it runs on, its timeout, condition, environment and the actions its steps use, and a matrix job lays its runs out as
 * a grid. In the diff, jobs, needs, events and runs that arrive are highlighted and those that leave are dashed; a
 * side-by-side pane draws its own revision, tinting what differs.
 */
export function WorkflowView(props: RendererProps<typeof accepts>) {
  const {model, comparing, diff} = props
  const side: Side = comparisonSide({comparing, diff, progress: props.progress})
  const graph = useGraph(model, side, comparing)
  // A side of a comparison chooses the way it runs by its diff: both revisions' jobs and needs, as the diff draws them.
  const diffGraph = useGraph(model, comparing && side !== 'diff' ? 'diff' : side, comparing)
  const strength = (row: EntityChange<Entity> | EntityChange<Relationship>) =>
    !comparing || !isChanged(row) ? 0 : props.emphasis(row, row.id)
  const joined = useMemo(() => changedLinkEnds(graph.links, comparing), [graph, comparing])
  // The whole workflow, which every scope's cards are drawn from: a layout's notes on the needs it leaves out are read
  // from it and the jobs that layout draws, whichever scope it was laid out for.
  const whole = props.scope?.all ?? model
  const hidden = useMemo(() => hiddenNeedsIn(whole, new Set(model.entities.map(row => row.id)), side), [whole, model, side])
  const canvas = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const sizes = useCardSizes(
    canvas,
    useMemo(() => new Set(graph.nodes.map(row => row.id)), [graph]),
  )
  // The cards' text is the same whichever way they run, so its floor is known once they are measured.
  const floor = useOpeningFloor(scroller, sizes)
  // Its cards are measured as the scope asked for draws them, with their notes whole.
  const measuring: Frame = {props, side, comparing, strength, joined, hiddenNeeds: drawnNotes(undefined, hidden, 1)}
  const chosen = useChooser(graph, diffGraph, sizes, floor, measuring)
  const laid = useLayouts(graph, sizes, side, chosen.chooser)
  const stagePadding = useStagePadding()
  const stageWidth = useStageWidth(scroller, graph.nodes.length > 0)
  const chosenFloor = chosen.floor
  const orientation = laid ? direction(laid.widths, stageWidth, stagePadding.x, chosenFloor) : 'horizontal'
  const laidOut = useMemo(() => laid && {layout: laid.layouts[orientation], sizes: laid.sizes, graph: laid.graph}, [laid, orientation])
  usePaintGate(laidOut !== undefined || !graph.nodes.length)
  // A switch between Changes and All keeps the old scope's layout drawn, busy, until the new one's arrives, then moves
  // the cards and arrows from one to the other (`morphLayout`). `laidScope` is the scope of the layout drawn.
  const scopeKey = props.scope ? 'changes' : 'all'
  const {layout: ready, laidScope, switching} = useLaidOutScope(scopeKey, laidOut)
  // One object per layout: a new one every render would make a new padding, and so a new opening, which places the view
  // there again on any render (a selection), over a view the host has just scrolled.
  const bounds = useMemo(() => (ready ? {width: ready.layout.width, height: ready.layout.height} : undefined), [ready])
  const padding = useCoveredPadding(scroller, bounds, stagePadding)
  // Zoomed in, a content-sized stage grows to the drawn scale (see `FitOptions.drawnScale`).
  const [drawnScale, setDrawnScale] = useState(0)
  const fit = useFitScale(scroller, bounds, {padding, floor, drawnScale})
  const drawnPadding = useScrolledPadding(padding, drawnScale, fit.scale, bounds && {content: bounds.height, view: fit.height})
  // A view that opens at the text floor opens with no card cut at its edges (the kit's `contentStart`): left to right on
  // its top left corner, the first column in view and the top row too; top to bottom on its top row, centred across, as
  // the kit's graph canvas opens. Of the cards the host's focus request names (a job, or a need's two jobs) or a diff's
  // changes, where the view holds them all, else on the most of them, changed jobs first (`focusStart`); else of them all.
  const focus = props.focusRequest
  const start = useMemo((): ScrollStart => {
    if (!ready) return {x: centredAcross, y: 0}
    const boxes = [...ready.layout.points].flatMap(([id, point]) => {
      const size = ready.sizes.get(id)
      return size ? [{id, x: point.x - size.width / 2, y: point.y - size.height / 2, ...size}] : []
    })
    // A diff opens on its changes, unless the host names something to focus.
    const named = focusedIds(model, focus, side === 'diff')
    const cards =
      named &&
      new Set(
        [...named].flatMap(id => {
          const parts = ready.graph.links.filter(link => link.row.id === id)
          return parts.length ? parts.flatMap(link => [link.from, link.to]) : [id]
        }),
      )
    const focused = cards ? boxes.filter(box => cards.has(box.id)) : []
    const area = {x: 0, y: 0, width: ready.layout.width, height: ready.layout.height}
    // On what it focuses, the most of it where it doesn't fit the view (a phone's view of jobs fanning out of a trigger):
    // the most of the jobs it names first (a diff's changed jobs), then of the jobs at the ends of the needs it names.
    const changed = focused.filter(box => named?.has(box.id))
    const align = orientation === 'horizontal' ? 'top-left' : 'centre'
    return focused.length
      ? focusStart({cards: focused, changed}, area, drawnPadding, openingMargin, align, orientation)
      : contentStart(boxes, area, drawnPadding, openingMargin, align)
  }, [ready, drawnPadding, model, focus, side, orientation])
  // Across a scope switch the stage keeps its scale, and a card in view stays where it was (`useKeptView`).
  // The scope whose layout the cards were moving to, as of the last render: switched back mid-move, the render the new
  // layout lands in still has the last switch's move, which isn't this one's.
  const [movingTo, setMovingTo] = useState<string>()
  const morphing = movingTo !== undefined && movingTo === laidScope
  const hold = useHeldScale(scopeKey, drawnScale, fit.scale, {switching, moving: morphing, laidScope})
  const {zoom, scale, keep} = useStageZoom(scroller, props.onAction, fit.scale, {floor, start, ...(hold ? {hold} : {})})
  if (drawnScale !== scale) setDrawnScale(scale)
  const camera = useKeptView(
    scroller,
    canvas,
    {switching, laidScope, morphing, reducedMotion: props.reducedMotion, cards: 'data-gha-node'},
    keep,
  )
  const resting = useMemo(
    () =>
      ready &&
      restingLayout(ready.layout, ready.sizes, hiddenNeedsIn(whole, new Set(ready.graph.nodes.map(row => row.id)), side), ready.graph),
    [ready, whole, side],
  )
  // The graph the drawn layout was laid out for: while a new scope is laid out, the old one's cards and arrows stay drawn
  // with it, and the new scope's cards are drawn too, unplaced, so they can be measured for its layout.
  const drawnGraph = ready?.graph ?? graph
  // The cards each arrow joins, so one only the new layout draws stays on its cards while they move.
  const ends = useMemo(() => new Map(drawnGraph.links.map(link => [link.key, {from: link.from, to: link.to}])), [drawnGraph])
  const morph = useViewMorph(resting, laidScope, (from, to, mix) => (from && to ? morphLayout(from, to, mix, ends) : to), {
    reducedMotion: props.reducedMotion,
    // As far as the farthest card travels in the drawing, or the drawing itself does, whichever is farther.
    travel: (from, to) => Math.max(from && to ? layoutTravel(from, to) * scale : 0, camera.travel()),
    document: props.scope?.all ?? model,
  })
  const nowMovingTo = morph.moving ? laidScope : undefined
  if (movingTo !== nowMovingTo) setMovingTo(nowMovingTo)
  const moving = morph.frame
  // What the move draws: the new layout's cards and arrows, and while they fade out, those only the old one drew.
  const drawing = moving?.drawing ?? drawnGraph
  const nodes = useMemo(() => {
    const asked = new Set(graph.nodes.map(row => row.id))
    return [...graph.nodes, ...drawing.nodes.filter(row => !asked.has(row.id))]
  }, [graph, drawing])
  const frame: Frame = {props, side, comparing, strength, joined, hiddenNeeds: drawnNotes(moving?.needs, hidden)}
  // Where the kept card stays: the drawing's offset, gone by the end of the cards' move, on its clock.
  const cameraStyle = keptViewStyle(camera.offset, morph)
  if (!graph.nodes.length) {
    // A side without the workflow file says the change adds or removes it: it isn't a workflow without jobs.
    const shown = comparing && side !== 'diff' ? side : undefined
    if (side !== 'diff' && sideAbsent(props.presence, shown)) {
      return <AbsentDomain presence={props.presence} side={shown} noun={subjectNoun} label={subjectLabel} />
    }
    return <EmptyDomain title="No jobs">This revision of the workflow declares no jobs.</EmptyDomain>
  }
  const place = (id: string): CSSProperties => {
    const point = moving?.layout.points.get(id)
    // As drawn: the old layout's size until the cards move, then between the two with them.
    const size = moving?.sizes?.get(id) ?? sizes?.get(id) ?? ready?.sizes.get(id)
    // eslint-disable-next-line logical/inline-styles -- layout coordinates: the workflow layout places each job card at computed pixel positions
    if (!point || !size) return {left: 0, top: 0, visibility: 'hidden'}
    const arriving = moving?.arriving.get(id)
    // eslint-disable-next-line logical/inline-styles -- layout coordinates: the workflow layout places each job card at computed pixel positions
    return {left: point.x - size.width / 2, top: point.y - size.height / 2, ...(arriving === undefined ? {} : {opacity: arriving})}
  }
  const stage: Style = {'--gha-fit-top': `${drawnPadding.top}px`, '--gha-fit-bottom': `${drawnPadding.y}px`}
  return (
    <div className="gha-view" data-side={side}>
      {chosen.measure}
      <div
        className="gha-scroll pk-dot-grid"
        ref={scroller}
        style={stage}
        data-projections-scroll="github-actions"
        role="region"
        aria-label="Scrollable workflow"
        tabIndex={0}
        data-zoom={zoom}
        data-orientation={orientation}
        aria-busy={switching ? 'true' : undefined}
      >
        <div
          className="gha-zoom"
          style={{...(bounds ? {width: bounds.width * scale, height: bounds.height * scale} : {}), ...cameraStyle}}
          // It moves its own cards and arrows across a scope switch (`morphLayout`), and offsets itself to keep the card
          // in view (`useKeptView`): the page's glide leaves it to that.
          {...ownViewChange}
        >
          <div
            ref={canvas}
            className="gha-canvas"
            style={{
              ...(bounds ? {width: bounds.width, height: bounds.height} : {}),
              ...(scale === 1 ? {} : {transform: `scale(${scale})`}),
            }}
            data-scale={scale}
            data-projections-content=""
          >
            {ready && moving && (
              <Arrows
                layout={moving.layout}
                sizes={moving.sizes ?? ready.sizes}
                links={drawing.links}
                side={side}
                strength={strength}
                presence={moving.arriving}
              />
            )}
            {nodes.map(row => (
              <ul key={row.id} className="gha-node" data-gha-node={row.id} style={place(row.id)}>
                {revision(row, side).kind === 'trigger' ? <TriggerCard row={row} frame={frame} /> : <JobCard row={row} frame={frame} />}
              </ul>
            ))}
          </div>
        </div>
      </div>
      {/* After the cards, so a copy is never counted before the card it copies. */}
      <ScopeMeasure nodes={graph.nodes} drawn={frame} frame={measuring} />
    </div>
  )
}

/**
 * Each card's note on the needs left out, as drawn (`Frame.hiddenNeeds`): the drawn layout's (`drawn`, growing in or
 * shrinking away while the cards move), marked with whether the scope asked for draws it (`asked`). One only the scope
 * asked for draws, before its layout is drawn, has no room yet (`whole`: 0) and the card is measured with it all the
 * same; measuring cards for a layout (`whole`: 1), each is drawn whole.
 */
function drawnNotes(
  drawn: ReadonlyMap<string, MovingNote> | undefined,
  asked: ReadonlyMap<string, number>,
  whole = 0,
): Map<string, NeedsNote> {
  const notes = new Map<string, NeedsNote>()
  for (const id of new Set([...(drawn?.keys() ?? []), ...asked.keys()])) {
    const note = drawn?.get(id)
    notes.set(id, {count: note?.count ?? asked.get(id) ?? 0, presence: note?.presence ?? whole, shown: (asked.get(id) ?? 0) > 0})
  }
  return notes
}
