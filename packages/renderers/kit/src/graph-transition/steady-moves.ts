// How a transition's moves read relationships kept on one course (see `steadyRoutes`): when, and whether a route moving
// past one lies along it mid-move.
import type {GraphLayout} from '../layout.js'
import type {GraphFrame} from '../graph-transition.js'
import {samePoint} from '../tolerance.js'
import {heldEaseSlope, heldLineApart, heldLineSweepMost, heldSweepMost, heldSweepStep, heldUnionSamples} from '../constants.js'
import {steadyFrames} from './constants.js'
import {extentOf, linesTravel, type Extent} from './held-lines.js'
import type {MoveWindow} from './held-crossings.js'
import {heldLinesDrawn, heldLinesSettled, mergeLines} from './held-routes.js'
import type {Course} from './steady-courses.js'
import type {Ends} from './timing.js'

/** What a transition needs to read its moves: its moves, which routes each redraws, and its frames. */
export interface Moves {
  moves: readonly MoveWindow[]
  redrawnBy: (before: GraphLayout, after: GraphLayout, move: MoveWindow) => ReadonlySet<string>
  frame: (stages: readonly GraphLayout[]) => (progress: number) => GraphFrame
}

/** Whether two extents overlap or touch. */
const meet = (a: Extent, b: Extent) => a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top

/** An extent grown by `margin` on every side. */
const grown = (extent: Extent, margin: number): Extent => ({
  left: extent.left - margin,
  right: extent.right + margin,
  top: extent.top - margin,
  bottom: extent.bottom + margin,
})

/**
 * How far the cards that move from `from` to `to` passing within `heldLineApart` of one of `reach` (kept courses'
 * extents) travel, at most: the others never come near them.
 */
function nearSweep(from: GraphLayout, to: GraphLayout, reach: readonly Extent[]): number {
  let furthest = 0
  for (const [id, point] of from.points) {
    const [next, size] = [to.points.get(id), to.sizes.get(id) ?? from.sizes.get(id)]
    if (!next || !size || from.groups.has(id) || samePoint(point, next)) continue
    const swept = grown(
      {
        left: Math.min(point.x, next.x) - size.width / 2,
        right: Math.max(point.x, next.x) + size.width / 2,
        top: Math.min(point.y, next.y) - size.height / 2,
        bottom: Math.max(point.y, next.y) + size.height / 2,
      },
      heldLineApart,
    )
    const meets = reach.some(each => meet(each, swept))
    if (meets) furthest = Math.max(furthest, Math.hypot(next.x - point.x, next.y - point.y))
  }
  return furthest
}

/** How far the cards at either end of a relationship (`edge`) move from `from` to `to`, at most. */
function carried(from: GraphLayout, to: GraphLayout, edge: Ends): number {
  return Math.max(
    ...[edge.from, edge.to].map(id => {
      const [was, will] = [from.points.get(id), to.points.get(id)]
      return was && will ? Math.hypot(will.x - was.x, will.y - was.y) : 0
    }),
  )
}

/**
 * How far the routes drawn during a move (`drawn`) that it doesn't morph travel near one of `reach` (kept courses'
 * extents), at most: one the move redraws (`redrawn`), or only one layout has, keeps one layout's course and moves with
 * its cards (`ends`, each route's cards by its key). Those it morphs are `linesTravel`'s; the kept ones (`picks`) stand
 * still.
 */
function carriedSweep(
  from: GraphLayout,
  to: GraphLayout,
  reach: readonly Extent[],
  routes: {drawn: ReadonlySet<string>; redrawn: ReadonlySet<string>; picks: Picks; ends: ReadonlyMap<string, Ends>},
): number {
  let furthest = 0
  for (const key of routes.drawn) {
    const [a, b, edge] = [from.routes.get(key), to.routes.get(key), routes.ends.get(key)]
    if (!edge || routes.picks.has(key) || (a && b && !routes.redrawn.has(key))) continue
    const courses = [a, b].flatMap(course => course ?? [])
    const distance = carried(from, to, edge)
    if (!distance || !courses.length) continue
    const swept = grown(extentOf(courses), distance + heldLineApart)
    if (reach.some(each => meet(each, swept))) furthest = Math.max(furthest, distance)
  }
  return furthest
}

/** Courses to keep relationships on, by route key. */
export type Picks = ReadonlyMap<string, Course>

/** A transition's frames, each read once however often it is asked for. */
export function framesOnce(frame: (progress: number) => GraphFrame): (progress: number) => GraphFrame {
  const read = new Map<number, GraphFrame>()
  return progress => {
    const known = read.get(progress)
    if (known) return known
    const drawn = frame(progress)
    read.set(progress, drawn)
    return drawn
  }
}

/**
 * The progress values at which to read the moves between `tried` (the stages with `picks` kept on their courses) for a
 * route moving along one of them, or a card moving through one: each move as `heldSamples` reads the held union's, but
 * only for the cards and routes that move near a kept course (the rest can't reach it): the routes it morphs
 * (`linesTravel`) and those its cards carry (`carriedSweep`), of those drawn at either end of it (each fades in or out
 * once, so one drawn at neither isn't drawn in it). A move with none is not read. Undefined when a move is too long to
 * read closely enough, or reading them (`drawnAt`, the trial's frames, and the transition's as it was at each sample)
 * would read more than `steadyFrames` frames in all: nothing is kept then.
 */
export function moveSamples(
  picks: Picks,
  tried: readonly GraphLayout[],
  looks: ReadonlyMap<string, string>,
  {moves, redrawnBy}: Moves,
  ends: ReadonlyMap<string, Ends>,
  drawnAt: (progress: number) => GraphFrame,
): number[] | undefined {
  const near = [...picks].map(([key, course]) => ({route: course.route, look: looks.get(key) ?? ''}))
  const reach = near.map(line => extentOf(line.route))
  const moveEnds = new Set<number>()
  const keysAt = (progress: number) => {
    const at = Math.min(1, Math.max(0, progress))
    moveEnds.add(at)
    return new Set(drawnAt(at).edges.map(edge => edge.key))
  }
  const samples = new Set<number>()
  for (const [index, move] of moves.entries()) {
    const [from, to] = [tried[index], tried[index + 1]]
    if (!from || !to || from === to) continue
    const drawn = new Set([...keysAt(move.time - move.radius), ...keysAt(move.time + move.radius)])
    const redrawn = redrawnBy(from, to, move)
    const unmorphed = new Set([...from.routes.keys()].filter(key => redrawn.has(key) || !drawn.has(key)))
    const sweep = nearSweep(from, to, reach),
      travel = Math.max(linesTravel(from, to, near, looks, unmorphed), carriedSweep(from, to, reach, {drawn, redrawn, picks, ends}))
    if (!sweep && !travel) continue
    const [cards, lines] = [Math.ceil((sweep * heldEaseSlope) / heldSweepStep), Math.ceil((travel * heldEaseSlope) / heldLineApart)]
    if (cards > heldSweepMost || lines > heldLineSweepMost) return undefined
    const count = Math.max(heldUnionSamples, cards, lines)
    const start = move.time - move.radius,
      end = move.time + move.radius
    for (let step = 0; step <= count; step++) samples.add(Math.min(1, Math.max(0, start + ((end - start) * step) / count)))
  }
  // Every frame a trial may read: the moves' ends, read here, and each sample, with the stages as they were too.
  const reads = new Set([...moveEnds, ...samples]).size + samples.size
  return reads > steadyFrames ? undefined : [...samples].toSorted((a, b) => a - b)
}

/**
 * Whether, kept on their courses (`picks`, in `tried`, the stages with them), a relationship is drawn through a card or
 * along a route drawn differently (`looks`) at any of the progress values `at` (in `frames.tried`, read once each) that
 * the transition as it was (`frames.current`) doesn't already draw it along, or at rest: a route moving past it mid-move can lie along it though every layout keeps them
 * apart, as `heldLinesDrawn` reads the held union.
 */
export function linesClash(
  picks: Picks,
  tried: readonly GraphLayout[],
  at: readonly number[],
  looks: ReadonlyMap<string, string>,
  frames: {tried: (progress: number) => GraphFrame; current: (progress: number) => GraphFrame},
): boolean {
  if (!at.length) return false
  const keys = new Set(picks.keys())
  const [first, last] = [tried[0], tried.at(-1)]
  const settled = first && last ? heldLinesSettled(first, last, keys, looks) : new Map<string, Set<string>>()
  // What the transition already drew them along only matters once the trial draws them along something.
  if (!heldLinesDrawn(frames.tried, keys, at, looks, settled).crossing.size) return false
  const passing = mergeLines(settled, ...heldLinesDrawn(frames.current, keys, at, looks).along)
  return heldLinesDrawn(frames.tried, keys, at, looks, passing).crossing.size > 0
}
