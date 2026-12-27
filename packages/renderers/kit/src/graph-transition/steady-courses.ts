// The courses a relationship between cards that never move could keep through every layout of a transition, and
// whether a layout can draw one (see `steadyRoutes`).
import type {Point} from '../edge-arrows.js'
import type {GraphLayout, RoutePorts} from '../layout.js'
import {sampleSpline, type Spline} from '../splines.js'
import {samePoint} from '../tolerance.js'
import {pixelTolerance} from '../constants.js'
import {extentOf, linesAlong} from './held-lines.js'
import {passedThrough} from './held-crossings.js'
import {blockOf, sameBlock, samePorts, sameRoute} from './held-routes.js'
import type {Ends} from './timing.js'

/** A course a relationship could keep throughout, with its ports, from the layout that routed it. */
export interface Course {
  route: Spline
  ports: RoutePorts | undefined
  from: GraphLayout
}

/** How long a course is, sampled as the checks read it: the shorter of two courses is tried first. */
function courseLength(route: Spline): number {
  let length = 0
  let previous: Point | undefined
  for (const point of sampleSpline(route)) {
    if (previous) length += Math.hypot(point.x - previous.x, point.y - previous.y)
    previous = point
  }
  return length
}

/**
 * Whether a card is the same in every layout: in the same place, as large, not a boundary, and in the same block in
 * each if in one (whose routes are the block's, shared by every card in it).
 */
export function stillIn(layouts: readonly GraphLayout[], id: string): boolean {
  const [first] = layouts
  const point = first?.points.get(id),
    size = first?.sizes.get(id)
  if (!first || !point || !size) return false
  const block = blockOf(first, id)
  return layouts.every(layout => {
    const there = layout.points.get(id),
      sized = layout.sizes.get(id)
    if (!there || !sized || layout.groups.has(id) || !samePoint(there, point)) return false
    if (Math.abs(sized.width - size.width) >= pixelTolerance || Math.abs(sized.height - size.height) >= pixelTolerance) return false
    const own = blockOf(layout, id)
    if (!block) return own === undefined
    return sameBlock(block, own)
  })
}

/** Whether `layout` places and sizes the card `id` as `reference` does. */
function placedAlike(layout: GraphLayout, reference: GraphLayout, id: string): boolean {
  const [point, there] = [reference.points.get(id), layout.points.get(id)]
  const [size, sized] = [reference.sizes.get(id), layout.sizes.get(id)]
  if (!point || !there || !size || !sized || !samePoint(point, there)) return false
  return Math.abs(sized.width - size.width) < pixelTolerance && Math.abs(sized.height - size.height) < pixelTolerance
}

/**
 * Whether a layout can draw `key` along `course` as it stands: inside the drawing, through none of its cards, and along
 * no route drawn differently (`looks`) that neither its own course for `key` nor the course's own layout already runs
 * along (see `linesAlong`).
 */
export function fits(layout: GraphLayout, key: string, course: Course, looks: ReadonlyMap<string, string>): boolean {
  const points = sampleSpline(course.route)
  const extent = extentOf(points)
  if (extent.left < 0 || extent.top < 0 || extent.right > layout.width || extent.bottom > layout.height) return false
  const cards = [...layout.points].flatMap(([id, point]) => {
    const size = layout.sizes.get(id)
    return size && !layout.groups.has(id) ? [{id, ...point, ...size}] : []
  })
  if (passedThrough(points, cards).length) return false
  const runs = (routes: ReadonlyMap<string, Spline>) => linesAlong(routes, [key], looks).get(key) ?? new Set<string>()
  const allowed = new Set([...runs(layout.routes), ...runs(course.from.routes)])
  return [...runs(new Map(layout.routes).set(key, course.route))].every(other => allowed.has(other))
}

/** `layouts` with `key` drawn along `course`, with its ports, in each: a frame draws a route that is one S from its ports. */
export function withCourse(layouts: readonly GraphLayout[], key: string, course: Course): GraphLayout[] {
  return layouts.map(layout => {
    const route = layout.routes.get(key)
    if (route && sameRoute(route, course.route) && samePorts(layout.ports.get(key), course.ports)) return layout
    const ports = new Map(layout.ports)
    if (course.ports) ports.set(key, course.ports)
    else ports.delete(key)
    return {...layout, routes: new Map(layout.routes).set(key, course.route), ports}
  })
}

/**
 * The courses `key` (between the cards `edge`) could keep throughout, the union's first (laid out from both revisions,
 * so a comparison and its mirror pick alike), then the stages' own, shortest first: each from a layout that places both
 * cards as the stages do, so it reaches them.
 */
export function coursesOf(key: string, edge: Ends, layouts: readonly GraphLayout[], union: GraphLayout | undefined): Course[] {
  // Only a layout that places both cards where every stage does routed a course that reaches them there.
  const course = (layout: GraphLayout): Course[] => {
    const route = layout.routes.get(key)
    const reference = layouts[0]
    if (!route || !reference || ![edge.from, edge.to].every(id => placedAlike(layout, reference, id))) return []
    return [{route, ports: layout.ports.get(key), from: layout}]
  }
  const own = layouts
    .flatMap(course)
    .map(each => ({...each, length: courseLength(each.route)}))
    .toSorted((a, b) => a.length - b.length || JSON.stringify(a.route).localeCompare(JSON.stringify(b.route)))
  const courses: Course[] = []
  for (const each of [...(union ? course(union) : []), ...own]) {
    if (!courses.some(known => sameRoute(known.route, each.route))) courses.push(each)
  }
  return courses
}
