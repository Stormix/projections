// Whether a line, sampled as points, passes through a box: read whole between its samples (see `placeEdgeLabels`).
import type {Point} from '../edge-arrows.js'

/** A box by its top left corner and size. */
interface Box {
  x: number
  y: number
  width: number
  height: number
}

/** Whether a point lies in a box's interior. */
const inside = (point: Point, box: Box) => point.x > box.x && point.x < box.x + box.width && point.y > box.y && point.y < box.y + box.height

/**
 * Whether the straight piece from `a` to `b` passes through a box's interior: either end inside it, or the piece crossing
 * it (clipped to it, Liang–Barsky), so a line sampled a few units apart is read whole between its samples.
 */
function crosses(a: Point, b: Point, box: Box): boolean {
  if (inside(a, box) || inside(b, box)) return true
  const [dx, dy] = [b.x - a.x, b.y - a.y]
  let [low, high] = [0, 1]
  const edges: [number, number][] = [
    [-dx, a.x - box.x],
    [dx, box.x + box.width - a.x],
    [-dy, a.y - box.y],
    [dy, box.y + box.height - a.y],
  ]
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q <= 0) return false
      continue
    }
    const t = q / p
    if (p < 0) low = Math.max(low, t)
    else high = Math.min(high, t)
    if (low >= high) return false
  }
  return true
}

/** Whether a sampled line passes through a box's interior anywhere along it, between its samples too. */
export function lineCrosses(points: readonly Point[], box: Box): boolean {
  const [first] = points
  if (points.length === 1 && first) return inside(first, box)
  return points.some((point, index) => {
    const before = points[index - 1]
    return before !== undefined && crosses(before, point, box)
  })
}
