// A changed file's ring, the gap of ground inside it and the fill they leave uncovered, which its status is placed on,
// and the flag dots kept clear of them.
import {flagDotMetrics, flagLimit, offsetRing, offsetRingShare, ringClearance, ringUnderlay} from './constants.js'

/**
 * The room a change ring and its gap take inside a circle's edge (less on a small circle). Every file's flag dots keep
 * clear of it, changed or not, so they sit in the same place at every step and in every comparison.
 */
export const ringRoom = (r: number) => Math.min(offsetRing.width + offsetRing.gap, r * offsetRingShare)

/**
 * How far in from a changed file's edge its fill shows: past the change ring and the gap of ground color drawn over the
 * fill inside it (`gapRing`), so the ring stands apart from the fill (less on a small circle); none for anything else.
 * The fill itself is always the whole circle, so nothing moves or resizes when status appears.
 */
export function fillInset(r: number, {folder, changed}: {folder: boolean; changed: boolean}): number {
  return folder || !changed ? 0 : ringRoom(r)
}

/**
 * The radius of a file's fill its change ring and gap leave uncovered (`fillInset`, at least the ring and its underlay),
 * where its name and status lie on its fill; the whole circle for anything unchanged.
 */
export function visibleFill(r: number, drawn: {folder: boolean; changed: boolean}): number {
  const inset = fillInset(r, drawn)
  return inset === 0 ? r : Math.max(0, r - Math.max(inset, offsetRing.width + ringUnderlay))
}

/**
 * The gap of ground color between a changed file's ring and its fill, as a stroke: its radius and width. However small
 * the circle, it is at least `ringUnderlay` wide, so the ring never touches the fill; where the ring leaves less fill
 * than that, the gap covers all of it. None for an unchanged file (`inset` 0) or where the ring covers the whole circle.
 */
export function gapRing(r: number, inset: number): {r: number; width: number} | undefined {
  const inside = r - offsetRing.width
  if (inset <= 0 || inside <= 0) return undefined
  const width = Math.min(Math.max(inset - offsetRing.width, ringUnderlay), inside)
  return {r: inside - width / 2, width}
}

/**
 * Where a circle's flag dots go: a centred row near the bottom, inside the change ring, as many as fit (the
 * accessible name lists every flag); none on tiny circles. They keep `inset` in from its edge, clear of where a change
 * ring and its gap go (`ringRoom`), but whether it carries any is the whole circle's size.
 */
export function flagDots(r: number, count: number, inset = 0): {x: number; y: number; r: number}[] {
  const {leastRadius, least, most, share, spacing, reach: reachShare, lift} = flagDotMetrics
  if (!count || r < leastRadius) return []
  const inner = r - inset
  const dot = Math.max(least, Math.min(most, inner * share))
  const step = dot * spacing
  const reach = inner - ringClearance - dot
  let shown = Math.min(count, flagLimit)
  while (shown > 1 && ((shown - 1) / 2) * step > reach * reachShare) shown--
  const half = ((shown - 1) / 2) * step
  const y = Math.min(inner - dot * lift, Math.sqrt(reach * reach - half * half))
  return Array.from({length: shown}, (_, index) => ({x: (index - (shown - 1) / 2) * step, y, r: dot}))
}
