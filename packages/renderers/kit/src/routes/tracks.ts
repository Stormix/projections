// Separate tracks for S routes whose crossing runs share a gap.
import type {Point} from '../edge-arrows.js'
import {routeRadius, sTurn} from './s-bend.js'
import {frame} from './vector.js'
import {sBendMargin, trackSpacing} from '../constants.js'
import {samePoint} from '../tolerance.js'
export {trackSpacing} from '../constants.js'

/** One S for `routeTracks`: the arguments it will be drawn with (see `sBend`). */
export interface TrackRun {
  /** Where the S starts. */
  start: Point
  /** Where the S ends: the arrowhead's tip when `lead` is set. */
  end: Point
  /** The unit direction the S leaves and arrives along (see `sBend`); only runs along the same axis share tracks. */
  axis: Point
  /** Whether the S ends with the arrowhead's lead-in (`RouteOptions.lead`); default true. */
  lead?: boolean
  /** Where along `axis` the S may turn, as distances from `start` (`RouteOptions.band`). */
  band?: readonly [number, number]
}

/**
 * Tracks (`RouteOptions.track`) for S routes drawn together, so no two
 * crossing runs lie on one another: runs in one gap whose spans across the
 * axis overlap are spread up to `trackSpacing` apart about their common middle,
 * ordered so they cross as little as possible (of two routes heading the same
 * way, the one leaving later turns first, clear of the other's first leg).
 * Routes leaving one point the same way share their first stretch, as a
 * trunk. A run that shares its place with none turns as early as its band
 * allows when it leaves within `trackSpacing` of where another run in its gap
 * arrives, so its first leg ends before the other's last begins, and as late
 * as it allows when it arrives beside where another leaves; otherwise it
 * takes 0.
 */
export function routeTracks(runs: readonly TrackRun[], spacing = trackSpacing): number[] {
  const info = runs.map(run => {
    const turn = sTurn(run.start, run.end, run.axis, run)
    if (!turn || Math.abs(turn.across) < 2) return undefined
    const f = frame(run.axis)
    const start = f.along(run.start)
    return {
      along: start + turn.middle,
      middle: start + (turn.band[0] + turn.band[1]) / 2,
      first: start + turn.band[0] + sBendMargin,
      last: start + turn.band[1] - sBendMargin,
      low: Math.min(f.across(run.start), f.across(run.end)),
      high: Math.max(f.across(run.start), f.across(run.end)),
      sign: Math.sign(turn.across),
      leaving: f.across(run.start),
      arriving: f.across(run.end),
      freedom: Math.max(0, (turn.band[1] - turn.band[0]) / 2 - routeRadius),
      axis: `${run.axis.x},${run.axis.y}`,
    }
  })
  const tracks = runs.map(() => 0)
  const parent = runs.map((_, index) => index)
  const root = (index: number): number => (parent[index] === index ? index : (parent[index] = root(parent[index]!)))
  for (let i = 0; i < runs.length; i++) {
    for (let j = i + 1; j < runs.length; j++) {
      const p = info[i],
        q = info[j]
      if (!p || p.axis !== q?.axis) continue
      const a = runs[i]!,
        b = runs[j]!
      // Routes leaving one port the same way are one trunk: always together, on one track.
      if (p.sign === q.sign && samePoint(a.start, b.start)) {
        parent[root(i)] = root(j)
        continue
      }
      if (Math.abs(p.along - q.along) < spacing && Math.min(p.high, q.high) - Math.max(p.low, q.low) > 2) parent[root(i)] = root(j)
    }
  }
  const groups = new Map<number, number[]>()
  runs.forEach((_, index) => {
    if (info[index]) groups.set(root(index), [...(groups.get(root(index)) ?? []), index])
  })
  for (const group of groups.values()) {
    // Runs leaving one point the same way are one bundle on one track: a trunk.
    const bundles = new Map<string, number[]>()
    let first = -Infinity
    let last = Infinity
    for (const index of group) {
      const run = runs[index]!
      const turn = info[index]!
      first = Math.max(first, turn.first)
      last = Math.min(last, turn.last)
      const id = `${run.start.x.toFixed(1)},${run.start.y.toFixed(1)},${turn.sign}`
      bundles.set(id, [...(bundles.get(id) ?? []), index])
    }
    // A lone run keeps clear of the runs beside its legs; a lone trunk still lines its members up on one run.
    if (bundles.size < 2 && group.length < 2) {
      const [index] = group
      const run = index === undefined ? undefined : info[index]
      if (index === undefined || !run) continue
      const near = (other: (typeof info)[number], from: number, to: number) =>
        !!other && other !== run && other.axis === run.axis && Math.abs(other.along - run.along) < spacing && Math.abs(from - to) < spacing
      const early = info.some(other => near(other, run.leaving, other?.arriving ?? Number.NaN)),
        late = info.some(other => near(other, run.arriving, other?.leaving ?? Number.NaN))
      if (early !== late) tracks[index] = (early ? -1 : 1) * run.freedom
      continue
    }
    const key = (bundle: number[]) => {
      const run = info[bundle[0]!]!
      return [run.sign > 0 ? 0 : 1, run.sign > 0 ? -run.leaving : run.leaving] as const
    }
    const order = [...bundles.values()].toSorted((a, b) => key(a)[0] - key(b)[0] || key(a)[1] - key(b)[1] || a[0]! - b[0]!)
    // Fit the tracks together before sBend clamps two outer runs onto the same line.
    const gaps = order.length - 1
    const shared = gaps > 0 && last > first
    const step = shared ? Math.min(spacing, (last - first) / gaps) : spacing
    const half = (gaps * step) / 2
    const mean = group.reduce((sum, index) => sum + info[index]!.along, 0) / group.length
    const centre = shared ? Math.max(first + half, Math.min(last - half, mean)) : mean
    order.forEach((bundle, position) => {
      for (const index of bundle) tracks[index] = centre - half + position * step - info[index]!.middle
    })
  }
  return tracks
}
