// Lays out a staged graph transition's stages up front and returns the transition, a pure function of progress.
import type {GraphLayout} from '../layout.js'
import type {ComparisonModel} from '../model.js'
import {takesTime, type ScheduledStep} from '../timeline.js'
import {unscheduledWindow, type StepWindows} from '../stages.js'
import type {GraphTransition, GraphTransitionOptions} from '../graph-transition.js'
import {classifyChange} from '../emphasis.js'
import {ramp} from '../motion.js'
import {fadeRadius} from '../constants.js'
import {moveCollides} from './collisions.js'
import {crossingMorphs} from './crossing.js'
import {diffFrame} from './diff-frame.js'
import {cardOpacity, transitionFrame} from './frame.js'
import {clearMorphs} from './clear-morphs.js'
import {moveProgress, VISIBLE, type RouteMorph} from './geometry.js'
import type {MoveWindow} from './held-crossings.js'
import {stageLayout} from './layouts.js'
import {bandsLayers, layerBands} from './bands.js'
import {holdUnion} from './held-union.js'
import {steadyRoutes} from './steady-routes.js'
import {transitionTiming, type Ends} from './timing.js'

/**
 * Lays out a comparison's staged graph transition (see `GraphTransition`): the union of both revisions and each
 * revision's own layout, with ELK, up front. The result is a pure function of progress, cheap enough to call every
 * frame. An extraction has one layout, so every frame is the same. `schedule` is the comparison's scheduled steps
 * (`RendererProps.schedule`); rows no step places arrive and leave in the unscheduled window.
 *
 * @throws `Error` when ELK cannot lay out the graph with finite geometry.
 * @example
 * ```ts
 * const transition = await createGraphTransition(props.model, props.schedule, {compound: true})
 * const frame = transition(props.progress)
 * ```
 */
export async function createGraphTransition(
  model: ComparisonModel,
  schedule: readonly ScheduledStep[],
  options: GraphTransitionOptions = {},
): Promise<GraphTransition> {
  const orientation = options.orientation ?? 'vertical'
  const axis = orientation === 'horizontal' ? {x: 1, y: 0} : {x: 0, y: 1}
  const include = options.include
  const entities = model.entities.filter(row => !include || include.has(row.id))
  const rows = new Map(entities.map(row => [row.id, row]))
  const timing = transitionTiming(model, schedule, rows)
  const {windows, edgeAliases} = timing
  let layout = stageLayout(model, entities, timing, options)

  const active = new Set(entities.filter(row => row.before).map(row => row.id))
  const finalActive = new Set(entities.filter(row => row.after).map(row => row.id))
  const every = new Set(entities.map(row => row.id))
  /*
   * Three layouts. The union holds every entity and every relationship of
   * either revision; Before and After are each revision's own layout, keeping
   * the union's layers and in-layer order (see `GraphLayoutOptions.hints`), so
   * moving between any two of them never passes one card through another.
   * The first step's move makes room for everything the comparison brings,
   * the steps between hold the union while entities fade in and out where
   * they belong, and the last step's move closes the gaps. Every frame draws
   * routes ELK made for the layout it shows.
   */
  let union = model.mode === 'comparison' ? await layout(every, undefined, undefined, true) : undefined
  // Cards in a layer of the union (an extraction's own layout) share its depth in every layout but the diff's (see
  // `layerBands` and `bandsLayers`).
  const bands = bandsLayers(options) ? layerBands(union ?? (await layout(active, 0)), orientation) : new Map<string, number>()
  if (bands.size) {
    layout = stageLayout(model, entities, timing, options, bands)
    if (union) union = await layout(every, undefined, undefined, true)
  }
  if (options.diffOnly && union) {
    const diff = diffFrame(union, entities, edgeAliases)
    return Object.assign(() => diff, {layouts: [union], diff})
  }
  // A held pane shows one revision: its own layout (placed as the union orders it, so both panes agree) is all it draws.
  // Both revisions' layouts are kept (`GraphTransition.paired`), so the two panes are framed alike and line up.
  if (options.held && union) {
    const paired = await Promise.all([layout(active, 0, union.points, false, union), layout(finalActive, 1, union.points, false, union)])
    const side = paired[options.held === 'before' ? 0 : 1]
    const frame = transitionFrame({entities, timing, stages: [side, union], events: [], axis})
    return Object.assign(frame, {layouts: [side], paired, diff: diffFrame(union, entities, edgeAliases)})
  }
  // Every layout keeps the union's layer gap, so a gap grown for parallel runs never makes the cards jump between steps,
  // and its alignment, so the steps place cards alike.
  const pending: Promise<GraphLayout>[] = [layout(active, 0, union?.points, false, union)]
  const settled = layout(finalActive, 1, union?.points, false, union)
  // Only steps that take time move the layout (`takesTime`): a step of 0 slots changes its rows at one progress, inside
  // a hold, so the first move and the last are the first and last timed steps'. Where no step takes time, the layout
  // changes as the steps do, at once at their progress.
  const timed = windows.filter(entry => takesTime(entry.step))
  const moving = timed.length ? timed : windows
  const moves: {easing: StepWindows['easing']; time: number; radius: number}[] = moving.map(entry => ({
    easing: entry.easing,
    time: entry.move.time,
    radius: entry.move.radius,
  }))
  for (let index = 1; index < moving.length; index++) pending.push(Promise.resolve(union!))
  const changes = [...finalActive].some(id => !active.has(id)) || [...active].some(id => !finalActive.has(id))
  if (moving.length || changes) pending.push(settled)
  // Rows a comparison places in no step still arrive and leave, in the unscheduled window.
  if (!moving.length && changes) moves.push({easing: 'restructure', ...unscheduledWindow})
  const stages = await Promise.all(pending)
  if (union) keepApart(stages, union)
  const ends = new Map<string, Ends>()
  // How the animation draws each route: as its relationship's change, both routes of a rewired one alike.
  const drawn = new Map<string, string>()
  for (const {change, old, next, same} of edgeAliases) {
    const own = classifyChange(change)
    if (same && next) {
      ends.set(change.id, next)
      drawn.set(change.id, own)
    } else {
      if (old) ends.set(`${change.id}:before`, old)
      if (next) ends.set(`${change.id}:after`, next)
      drawn.set(`${change.id}:before`, own).set(`${change.id}:after`, own)
    }
  }
  // How each route looks, as its layout bundles it: its change, then how the renderer draws it (`options.drawn`).
  const looks = new Map<string, string>()
  for (const {change, old, next, same} of edgeAliases) {
    const look = (moment: number) => `${classifyChange(change)}|${options.drawn?.(timing.displayed(change, moment)) ?? ''}`
    if (same && next) looks.set(change.id, look(1))
    else {
      if (old) looks.set(`${change.id}:before`, look(0))
      if (next) looks.set(`${change.id}:after`, look(1))
    }
  }
  // Relationships drawn between the same two cards at both ends of the transition, which present in both revisions:
  // the only ones a move should carry in full rather than fade (`clearMorphs`); any other fades with its own step anyway.
  const kept = new Set(
    edgeAliases
      .filter(({same, next}) => same && next && [next.from, next.to].every(id => rows.get(id)?.before && rows.get(id)?.after))
      .map(({change}) => change.id),
  )
  // How present each route is at a progress, as a frame draws it (`frameEdges`): a relationship whose cards stay is
  // drawn throughout, and one rewired, arriving or leaving fades with its own step.
  const presence = new Map<string, (t: number) => number>()
  for (const {change, old, next, same, oldEvent, nextEvent, oldRadius, nextRadius} of edgeAliases) {
    if (same && next) presence.set(change.id, () => 1)
    else {
      if (old) presence.set(`${change.id}:before`, t => 1 - ramp(t, oldEvent, Math.min(fadeRadius, oldRadius)))
      if (next) presence.set(`${change.id}:after`, t => ramp(t, nextEvent, Math.min(fadeRadius, nextRadius)))
    }
  }
  // How each move draws its routes, once per pair of layouts and move: which it redraws, faded out and in, and which a
  // morph matched turn by turn carries clear of the cards it draws then (`clearMorphs`). The held union's checks and
  // the transition share them.
  const drawings = new Map<GraphLayout, Map<GraphLayout, Map<string, MoveDrawing>>>()
  const drawingOf = (before: GraphLayout, after: GraphLayout, move: MoveWindow & {easing: StepWindows['easing']}): MoveDrawing => {
    const id = `${move.time}:${move.radius}`
    const known = drawings.get(before)?.get(after)?.get(id)
    if (known) return known
    const {redraw, hidden} = crossingMorphs(before, after, ends, axis, drawn)
    // Where the move is in progress at each mix it is read at, worked out once.
    const progresses = new Map<number, number>()
    const progressAt = (mix: number) => {
      const read = progresses.get(mix)
      if (read !== undefined) return read
      const t = moveProgress(move, mix)
      progresses.set(mix, t)
      return t
    }
    const visible = (card: string, mix: number) => cardOpacity(timing, card, progressAt(mix)) > VISIBLE
    const present = (key: string, mix: number) => (presence.get(key)?.(progressAt(mix)) ?? 0) > VISIBLE
    const morphs = clearMorphs({before, after, redraw, hidden, kept, ends, visible, present, axis, looks})
    const found = {redraw: new Set([...redraw].filter(key => !morphs.has(key))), morphs}
    const pairs = drawings.get(before) ?? new Map<GraphLayout, Map<string, MoveDrawing>>()
    pairs.set(after, (pairs.get(after) ?? new Map<string, MoveDrawing>()).set(id, found))
    drawings.set(before, pairs)
    return found
  }
  const redrawn = (before: GraphLayout, after: GraphLayout, move: MoveWindow) =>
    drawingOf(before, after, {...move, easing: moves.find(each => each.time === move.time)?.easing ?? 'restructure'}).redraw
  const frameOf = (laid: readonly GraphLayout[]) =>
    transitionFrame({
      entities,
      timing,
      stages: laid,
      events: moves.map((move, index) => ({
        ...move,
        before: laid[index]!,
        after: laid[index + 1]!,
        ...drawingOf(laid[index]!, laid[index + 1]!, move),
      })),
      axis,
    })
  // Between the first step and the last, the union is held with no card moved one way that the last step moves back.
  if (union) holdUnion(stages, union, ends, axis, moves, looks, frameOf, redrawn)
  // Where a move would redraw a relationship between cards that never move, it keeps one course throughout instead, where
  // that leaves fewer routes redrawn than the held union does.
  steadyRoutes(stages, union, kept, ends, looks, {moves, redrawnBy: redrawn, frame: frameOf})
  const frame = frameOf(stages)
  const diff = union ? diffFrame(union, entities, edgeAliases) : frame(1)
  return Object.assign(frame, {layouts: stages.filter((stage, index) => stages.indexOf(stage) === index), diff})
}

/** How one move draws the routes a plain morph can't carry: redrawn (faded out and in), or morphed turn by turn. */
interface MoveDrawing {
  redraw: ReadonlySet<string>
  morphs: ReadonlyMap<string, RouteMorph>
}

/**
 * ELK lays out each revision in the union's order where it can, but not always (a boundary's place among others, a
 * card whose relationships all leave): a move between two layouts that would pass one card or boundary through
 * another keeps the union's places for its Before or After instead, so the cards there fade in or out where they
 * are and nothing moves through anything else. An end whose boundaries the union doesn't share (a component moving
 * between modules leaves the union none) keeps its own layout, so Before and After always draw their revision.
 */
function keepApart(stages: GraphLayout[], union: GraphLayout): void {
  const replaceable = (layout: GraphLayout) =>
    layout !== union && [...layout.points.keys()].every(id => layout.groups.has(id) === union.groups.has(id))
  for (let index = 0; index + 1 < stages.length; index++) {
    if (!moveCollides(stages[index]!, stages[index + 1]!)) continue
    if (index === 0 && replaceable(stages[0]!)) {
      stages[0] = union
      if (!moveCollides(union, stages[1]!)) continue
    }
    if (replaceable(stages[index + 1]!)) stages[index + 1] = union
  }
}
