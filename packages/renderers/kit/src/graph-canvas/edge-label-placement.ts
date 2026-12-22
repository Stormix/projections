// Edge labels (#739): each label placed on its route, clear of cards, other labels, lines and outlines.
import type {Point} from '../edge-arrows.js'
import {sampleSpline, type Spline} from '../splines.js'
import {edgeLabelMetrics, routeMiddle} from '../constants/react.js'
import type {EdgeLabel} from './edge-labels.js'
import {anywhereCentres, centres, hangPoints} from './edge-label-runs.js'
import {pointAlong} from './route-share.js'
import {lineCrosses} from './line-box.js'

/** A box in layout units. */
export interface LabelBox {
  /** Its left edge. */
  x: number
  /** Its top edge. */
  y: number
  /** Its width. */
  width: number
  /** Its height. */
  height: number
}

/** A label placed on its route as a pill. */
export interface PlacedEdgeLabel {
  /** The label placed. */
  label: EdgeLabel
  /** Its pill's box. */
  box: LabelBox
  /** Where its text is centered: on its route, or beside it for a pill hung from its first letter. */
  centre: Point
  /** The point of its route it is drawn at: its center, or, for a hung pill, the point under its first letter. */
  anchor: Point
  /**
   * How far it hangs off its route (`hangShift`): 0 centered on it, 1 hung from its first letter, and between while a
   * move carries it from one to the other.
   */
  hang: number
  /**
   * Whether it is drawn hung where it has no room, as a transition that hangs it at both ends does in the frames between
   * (`EdgeLabelObstacles.hung`), rather than jumping to another place mid-reflow.
   */
  crowded?: true
}

/** Where a pill sits along its arrow: how far along, as a share of its length (`shareAlong`), and how far it hangs. */
export interface PillAlong {
  /** How far along its route its anchor is, 0 at its start to 1 at its end. */
  share: number
  /** How far it hangs off its route (`PlacedEdgeLabel.hang`). */
  hang: number
}

/** Measures the pill's text, in layout units. */
export type TextMeasure = (text: string) => number

/** The kit's estimate of the pill's text width: the prose advance per character (`edgeLabelMetrics`). */
const estimate: TextMeasure = text => text.length * edgeLabelMetrics.advance

const measures = new Map<string, TextMeasure>()

/**
 * The pill's text width as the page draws it: measured on a canvas in the theme's extra-small sans, once per font,
 * else (outside a browser) the kit's estimate.
 */
export function canvasTextMeasure(): TextMeasure {
  if (typeof document === 'undefined') return estimate
  const style = getComputedStyle(document.documentElement)
  const size = style.getPropertyValue('--projections-font-size-xs').trim() || '12px'
  const font = `${size} ${style.getPropertyValue('--projections-font-family').trim() || 'sans-serif'}`
  const known = measures.get(font)
  if (known) return known
  const context = document.createElement('canvas').getContext('2d')
  if (!context) return estimate
  const measure: TextMeasure = text => {
    context.font = font
    return context.measureText(text).width
  }
  measures.set(font, measure)
  return measure
}

/**
 * How much larger than `edgeLabelMetrics.fontSize` the theme's extra-small text is, which the pill's height and its
 * text's baseline grow by; 1 outside a browser, or for a size that isn't in pixels.
 */
export function canvasTextScale(): number {
  if (typeof document === 'undefined') return 1
  const size = getComputedStyle(document.documentElement).getPropertyValue('--projections-font-size-xs').trim()
  const pixels = size.endsWith('px') ? Number.parseFloat(size) : Number.NaN
  return Number.isFinite(pixels) && pixels > 0 ? pixels / edgeLabelMetrics.fontSize : 1
}

/**
 * A pill's size for its text: whole units, so its box's edges land on whole pixels at 1×. Its height grows with the
 * text's size (`scale`, `canvasTextScale`), so the glyphs stay inside the box collisions are checked against.
 */
export function pillSize(label: Pick<EdgeLabel, 'parts'>, measure: TextMeasure = estimate, scale = 1): {width: number; height: number} {
  const {inset, height} = edgeLabelMetrics
  const text = label.parts.reduce((width, part) => width + measure(part.text), 0)
  return {width: Math.ceil(text + inset * 2), height: Math.ceil(height * scale)}
}

/**
 * How far right of its anchor a hung pill's center sits: so its first letter's middle is on the line, its text starting
 * `edgeLabelMetrics.inset` in from its left end; none for a pill narrower than that.
 */
export function hangShift(label: Pick<EdgeLabel, 'parts'>, size: {width: number}, measure: TextMeasure = estimate): number {
  const first =
    label.parts
      .find(part => part.text.trim())
      ?.text.trimStart()
      .charAt(0) ?? ''
  return Math.max(0, size.width / 2 - edgeLabelMetrics.inset - measure(first) / 2)
}

/** A box grown by `by` on every side. */
function grown(box: LabelBox, by: number): LabelBox {
  return {x: box.x - by, y: box.y - by, width: box.width + by * 2, height: box.height + by * 2}
}

/** Whether two boxes come within `gap` of each other. */
function near(a: LabelBox, b: LabelBox, gap: number): boolean {
  return a.x < b.x + b.width + gap && b.x < a.x + a.width + gap && a.y < b.y + b.height + gap && b.y < a.y + a.height + gap
}

/** Whether a box lies wholly inside another. */
function within(a: LabelBox, b: LabelBox): boolean {
  return a.x >= b.x && a.y >= b.y && a.x + a.width <= b.x + b.width && a.y + a.height <= b.y + b.height
}

/** Whether a point lies inside a box. */
function inside(point: Point, box: LabelBox): boolean {
  return point.x > box.x && point.x < box.x + box.width && point.y > box.y && point.y < box.y + box.height
}

/** What `placeEdgeLabels` places: a label and the route of the relationship that carries it. */
export interface EdgeLabelRequest {
  /** The label to place. */
  label: EdgeLabel
  /** The route of the relationship that carries it, as drawn. */
  route: Spline
}

/** What a label must keep clear of (`placeEdgeLabels`). */
export interface EdgeLabelObstacles {
  /** Cards' boxes: a label keeps `edgeLabelMetrics.gap` from each. */
  cards: readonly LabelBox[]
  /** Every drawn relationship's route, by key: a label covers no line but its own. */
  lines: ReadonlyMap<string, Spline>
  /** Boundaries' outlines: a label lies wholly inside or wholly outside each, never across its outline. */
  outlines?: readonly LabelBox[]
  /** The drawing's bounds: a pill lies wholly inside them, so the view never cuts it off; with no room there, none. */
  frame?: LabelBox
  /** Measures the pill's text (`canvasTextMeasure`); the kit's estimate by default. */
  measure?: TextMeasure
  /** How much larger than `edgeLabelMetrics.fontSize` the pill's text is (`canvasTextScale`); 1 by default. */
  scale?: number
  /**
   * Labels, by key, left out throughout a transition (`endpointHidden`), so a label doesn't appear and vanish as room
   * opens and closes while cards reflow.
   */
  hidden?: ReadonlySet<string>
  /**
   * Labels, by key, shown throughout a move because both its ends show them (`moveLabels`): one with no place free of
   * the rest for a frame is drawn at its route's first place all the same, so it never blinks out and back.
   */
  kept?: ReadonlySet<string>
  /**
   * Labels, by key, a move carries along their routes: each pill drawn at this share of the way along its route
   * (`shareAlong`), hung off it this far (`PillAlong`), wherever that is, so it travels with its arrow rather than
   * hopping between free places.
   */
  pinned?: ReadonlyMap<string, PillAlong>
  /**
   * Labels, by key, hung from their arrows at both ends of a transition (`transitionHung`): placed in the second pass,
   * hung wherever they can be, and with no room hung all the same (`PlacedEdgeLabel.crowded`), so one never hops
   * between centered and hung, or out, while cards reflow.
   */
  hung?: ReadonlySet<string>
}

/**
 * Places each label on its route as a pill that may cover its own line, never another's or a card. First, as before,
 * each label is centered on its route's longest straight run, sliding along it and then trying shorter runs (or, on a
 * route with no straight run long enough, points along its curve from the middle out), at the first place where it
 * keeps `edgeLabelMetrics.gap` from every card and every label already placed, covers no other relationship's line and
 * crosses no boundary's outline. Then each label with no such place gets a second pass, against every pill the first
 * placed, so a label placed before is never pushed out: centered anywhere on its route, however far it reaches past a
 * short run, then hung from a steep stretch of it with its first letter on the line (`hangShift`), clear of the
 * route's ends and keeping its border (`edgeLabelMetrics.borderClearance`) off every other line. Labels are placed by
 * key, so a frame places them the same way every time. A label with no place in either pass is never shrunk: it is left
 * out (`hidden`), and the drawing says so; but one a move keeps (`EdgeLabelObstacles.kept`) is drawn at its first
 * place, and one it carries (`EdgeLabelObstacles.pinned`) where it carries it.
 */
export function placeEdgeLabels(
  requests: readonly EdgeLabelRequest[],
  obstacles: EdgeLabelObstacles,
): {placed: PlacedEdgeLabel[]; hidden: EdgeLabel[]} {
  const {gap, sampleSpacing, endClearance, borderClearance} = edgeLabelMetrics
  const measure = obstacles.measure ?? estimate
  const outlines = obstacles.outlines ?? []
  const samples = [...obstacles.lines].map(([key, route]) => ({key, points: sampleSpline(route, sampleSpacing)}))
  const placed: PlacedEdgeLabel[] = []
  const order = requests.toSorted((a, b) => a.label.key.localeCompare(b.label.key))
  const {frame} = obstacles
  const fits = (box: LabelBox, own: ReadonlySet<string>, clearance = 0) =>
    (!frame || within(box, frame)) &&
    !obstacles.cards.some(card => near(box, card, gap)) &&
    !placed.some(other => near(box, other.box, gap)) &&
    outlines.every(outline => within(box, outline) || !near(box, outline, 0)) &&
    !samples.some(line => !own.has(line.key) && lineCrosses(line.points, grown(box, clearance)))
  const pending: EdgeLabelRequest[] = []
  for (const request of order) {
    if (obstacles.hidden?.has(request.label.key)) continue
    // One hung at either end of a transition waits for the second pass, where it hangs first.
    const settled = obstacles.pinned?.has(request.label.key) === true || obstacles.kept?.has(request.label.key) === true
    if (obstacles.hung?.has(request.label.key) && !settled) {
      pending.push(request)
      continue
    }
    const own = new Set(request.label.members)
    const at = pillAt(request.label, measure, obstacles.scale)
    const along = obstacles.pinned?.get(request.label.key)
    const carried = along === undefined ? undefined : pointAlong(request.route, along.share)
    // A label a move keeps sits at its route's middle when the route is too short to offer a place.
    const kept = obstacles.kept?.has(request.label.key) === true
    const midpoint = kept ? pointAlong(request.route, routeMiddle) : undefined
    const places = carried && along ? [at(carried, along.hang)] : centres(request.route, at.size).map(centre => at(centre, 0))
    const candidates = places.length || !midpoint ? places : [at(midpoint, 0)]
    // A pill a move carries along its route, or keeps, is drawn where it goes whether or not that place is free.
    const held = carried !== undefined || kept
    const pill = candidates.find(candidate => fits(candidate.box, own)) ?? (held ? candidates[0] : undefined)
    if (pill) placed.push({label: request.label, ...pill})
    else pending.push(request)
  }
  const hidden: EdgeLabel[] = []
  for (const request of pending) {
    const own = new Set(request.label.members)
    const at = pillAt(request.label, measure, obstacles.scale)
    const clear = (box: LabelBox) => [request.route[0], request.route.at(-1)].every(end => !end || !inside(end, grown(box, endClearance)))
    const centered = [...centres(request.route, at.size), ...anywhereCentres(request.route)].map(point => at(point, 0))
    const hung = hangPoints(request.route).map(point => at(point, 1))
    const free = (candidate: Omit<PlacedEdgeLabel, 'label'>) => clear(candidate.box) && fits(candidate.box, own, borderClearance)
    // A label a transition hangs at both ends hangs in every frame between: where it can, else where it first could.
    const settledHang = obstacles.hung?.has(request.label.key) === true && hung.length > 0
    const crowded = settledHang ? (hung.find(candidate => clear(candidate.box)) ?? hung[0]) : undefined
    const pill = settledHang ? hung.find(free) : [...centered, ...hung].find(free)
    if (pill) placed.push({label: request.label, ...pill})
    else if (crowded) placed.push({label: request.label, ...crowded, crowded: true})
    else hidden.push(request.label)
  }
  const keyed = (a: {key: string}, b: {key: string}) => a.key.localeCompare(b.key)
  return {
    placed: placed.toSorted((a, b) => keyed(a.label, b.label)),
    hidden: [...order.filter(request => obstacles.hidden?.has(request.label.key)).map(request => request.label), ...hidden].toSorted(keyed),
  }
}

/**
 * A label's pill drawn at a point of its route (`anchor`), hung off it `hang` of the way (`hangShift`): its size, and its
 * center and box there, on whole units.
 */
function pillAt(
  label: Pick<EdgeLabel, 'parts'>,
  measure: TextMeasure,
  scale: number | undefined,
): ((anchor: Point, hang: number) => Omit<PlacedEdgeLabel, 'label'>) & {size: {width: number; height: number}} {
  const size = pillSize(label, measure, scale)
  const shift = hangShift(label, size, measure)
  const at = (anchor: Point, hang: number) => {
    const centre = {x: anchor.x + shift * hang, y: anchor.y}
    const box = {x: Math.round(centre.x - size.width / 2), y: Math.round(centre.y - size.height / 2), ...size}
    return {centre, anchor, hang, box}
  }
  return Object.assign(at, {size})
}

/**
 * The labels left out at either of a transition's endpoint layouts (`placeEdgeLabels` at progress 0 and 1), as
 * `EdgeLabelObstacles.hidden`: one left out at either end is left out throughout.
 */
export function endpointHidden(endpoints: readonly {hidden: readonly EdgeLabel[]}[]): Set<string> {
  return new Set(endpoints.flatMap(({hidden}) => hidden.map(label => label.key)))
}
