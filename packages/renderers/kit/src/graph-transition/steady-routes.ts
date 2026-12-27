// One course, kept through every layout of a transition, for a relationship between cards that never move that a move
// would otherwise redraw.
import type {GraphLayout} from '../layout.js'
import {steadyTrials} from './constants.js'
import type {Ends} from './timing.js'
import {coursesOf, fits, stillIn, withCourse, type Course} from './steady-courses.js'
import {framesOnce, linesClash, moveSamples, type Moves, type Picks} from './steady-moves.js'

/** Whether any move redraws a route in `after` that it doesn't in `before` (both by move). */
const newlyRedrawn = (after: readonly ReadonlySet<string>[], before: readonly ReadonlySet<string>[]) =>
  after.some((redrawn, index) => [...redrawn].some(key => !before[index]?.has(key)))

/**
 * Steadies `stages` in place: a relationship drawn alike at both ends (`kept`, by route key) between cards that never
 * move, which a move would redraw (`redrawnBy`, the routes one of `moves` redraws between the stages either side of
 * it), keeps one course through every layout, when one fits them all. The router lays out each stage alone, so a card
 * arriving elsewhere can send such a route round the other side of a card that stays put: no morph carries a route
 * across a card, so it would fade out on one course and in on the other while nothing it joins moved. Courses are kept
 * only where then no move redraws one of them or a route it didn't, and no frame across a move draws one through a card
 * or along another (`moveSamples`, `linesClash`, read from the transition's `frame`), so the routes redrawn only ever get fewer. Every
 * relationship's first course that fits (`coursesOf`, the union's first) is tried at once; failing that, each
 * relationship's courses in turn, in key order, for at most `steadyTrials` trials in all, as each reads the moves anew
 * (each reads at most `steadyFrames` frames).
 * One no course is kept for keeps the router's courses.
 */
export function steadyRoutes(
  stages: GraphLayout[],
  union: GraphLayout | undefined,
  kept: ReadonlySet<string>,
  ends: ReadonlyMap<string, Ends>,
  looks: ReadonlyMap<string, string>,
  transition: Moves,
): void {
  const {moves, redrawnBy} = transition
  // The routes each move redraws, between the stages either side of it.
  const redrawn = (laid: readonly GraphLayout[]) =>
    moves.map((move, index) => {
      const [from, to] = [laid[index], laid[index + 1]]
      return from && to ? redrawnBy(from, to, move) : new Set<string>()
    })
  const original = [...new Set(stages)]
  if (original.length < 2) return
  const steady = (key: string) => {
    const edge = ends.get(key)
    if (!edge || !kept.has(key)) return false
    if (original.some(layout => !layout.routes.has(key) || layout.shared.has(key))) return false
    return stillIn(original, edge.from) && stillIn(original, edge.to)
  }
  let layouts = original
  let current = stages
  let redraws = redrawn(current)
  let trials = steadyTrials
  // Keeps `picks` on their courses, when that redraws none of them and nothing newly, and clashes nowhere mid-move.
  const attempt = (picks: Picks): boolean => {
    trials--
    let trial = layouts
    for (const [key, course] of picks) trial = withCourse(trial, key, course)
    const replacement = new Map(layouts.map((layout, index) => [layout, trial[index] ?? layout]))
    const tried = current.map(stage => replacement.get(stage) ?? stage)
    const after = redrawn(tried)
    if (after.some(each => [...picks.keys()].some(key => each.has(key))) || newlyRedrawn(after, redraws)) return false
    const frames = {tried: framesOnce(transition.frame(tried)), current: transition.frame(current)}
    const at = moveSamples(picks, tried, looks, transition, ends, frames.tried)
    if (!at || linesClash(picks, tried, at, looks, frames)) return false
    layouts = trial
    current = tried
    redraws = after
    return true
  }
  const fitting = (key: string, laid: readonly GraphLayout[]) => {
    const edge = ends.get(key)
    if (!edge) return []
    return coursesOf(key, edge, laid, union).filter(course => laid.every(layout => fits(layout, key, course, looks)))
  }
  const keys = [...new Set(redraws.flatMap(each => [...each]))].filter(steady).toSorted()
  // Each relationship's first course that fits every layout beside those picked before it.
  const firsts = new Map<string, Course>()
  let fitted = layouts
  for (const key of keys) {
    const [course] = fitting(key, fitted)
    if (!course) continue
    firsts.set(key, course)
    fitted = withCourse(fitted, key, course)
  }
  if (firsts.size && !attempt(firsts)) {
    for (const key of keys) {
      if (trials <= 0) break
      for (const course of fitting(key, layouts)) {
        if (trials <= 0 || attempt(new Map([[key, course]]))) break
      }
    }
  }
  stages.splice(0, stages.length, ...current)
}
