// The check that a switch between the Changes scope and All moves the picture from one view to the other, rather than
// drawing the new view at once: every item both views draw in view passes through frames between where it was and
// where it goes.
import {limit, type Checks} from '../support.js'
import type {MotionFrame} from '../../types.js'
import {
  MS_PER_SECOND,
  motionBetween,
  motionJumpMs,
  motionLeastMovePx,
  boxSides,
  namedItems,
  scopeLandingTimeoutMs,
} from '../../constants.js'
import {blinkingLabels, hoppingLabels} from './scope-labels.js'
import {vanishedItems} from './scope-departures.js'
import {recordSwitch, scopeSwitches, switchable} from './switches.js'

export {blinkingLabels, hoppingLabels, type Blink, type Hop} from './scope-labels.js'
export {vanishedItems, type Vanish} from './scope-departures.js'

type Box = readonly [number, number, number, number]

/** An item that jumped: its key, how far it went, CSS px, and how long it took, ms. */
export interface Jump {
  /** The item, by its recording key (`MotionFrame.items`). */
  item: string
  /** How far its corner moved, or how much its width or height changed, CSS px. */
  px: number
  /** How long it took to go from where it was to where it goes, ms: 0 when it was drawn back after arriving. */
  ms: number
}

/**
 * A step in which a measure of an item crossed from where it was to where it goes (`crossings`): how long it took, ms
 * (0 when it was drawn where it goes before a later frame drew it back), and the recording's frame it was drawn across
 * in, so two of an item's measures can be told to cross in the same step or in different ones.
 */
interface Crossing {
  ms: number
  frame: number
}

/**
 * How one measure of `item` (a corner's place along an axis, or a side's length) crossed from `was` to `now` in a
 * recording: every step it crossed in (see `crossings`), none if it moved through the frames between.
 */
function measureCrossings(
  frames: readonly MotionFrame[],
  item: string,
  measure: (box: Box) => number,
  was: number,
  now: number,
): Crossing[] {
  const path = frames.flatMap((frame, index) => {
    const box = frame.items[item]
    const fading = frame.fading?.includes(item) ?? false
    return box ? [[frame.ms, (measure(box) - was) / (now - was), index, fading] as const] : []
  })
  return crossings(path)
}

/** The crossing a measure is read by: drawn there and back if it ever was, else its first jump. */
const firstCrossing = (found: readonly Crossing[]): Crossing | undefined => found.find(crossing => crossing.ms === 0) ?? found[0]

/**
 * How `item`'s top left corner crossed its path from `was` to `now`, along the axis it moves farther on: how far it
 * went, CSS px, and how long it took, ms, if it jumped; undefined if it moved, or moved less than `motionLeastMovePx`.
 *
 * The box goes there at once only when its far side along that axis (its right, or its bottom) crosses in the same
 * step, where that side moves at least `motionLeastMovePx`: a box whose sides move apart is changing shape, and its
 * near side alone needn't be where the item is. An arrow from a fixed start whose other end sweeps past the start's
 * side is drawn in a box whose near side is the nearer of its two ends: that side stops at the start as the end crosses
 * it, a few px in a frame of a move that takes the whole view change, while the far side follows the end the rest of
 * the way, crossing its own way in other steps if quickly.
 */
function placeJump(frames: readonly MotionFrame[], item: string, was: Box, now: Box): {px: number; ms: number} | undefined {
  const [dx, dy] = [now[0] - was[0], now[1] - was[1]]
  if (Math.max(Math.abs(dx), Math.abs(dy)) < motionLeastMovePx) return undefined
  const axis = Math.abs(dx) >= Math.abs(dy) ? 0 : 1
  const near = firstCrossing(measureCrossings(frames, item, box => box[axis], was[axis], now[axis]))
  if (near === undefined) return undefined
  const far = (box: Box) => box[axis] + box[boxSides[axis]]
  if (Math.abs(far(now) - far(was)) >= motionLeastMovePx) {
    const together = measureCrossings(frames, item, far, far(was), far(now)).some(
      crossing => crossing.frame === near.frame && crossing.ms === near.ms,
    )
    if (!together) return undefined
  }
  return {px: Math.round(Math.hypot(dx, dy)), ms: Math.round(near.ms)}
}

/**
 * How `item`'s width or height changed from `was` to `now`, each read on its own: by how much, CSS px, and how long
 * it took, ms, for the first that changed at once; undefined if each grew or shrank through the frames between, or
 * changed less than `motionLeastMovePx`.
 */
function sizeJump(frames: readonly MotionFrame[], item: string, was: Box, now: Box): {px: number; ms: number} | undefined {
  for (const side of boxSides) {
    if (Math.abs(now[side] - was[side]) < motionLeastMovePx) continue
    const crossing = firstCrossing(measureCrossings(frames, item, box => box[side], was[side], now[side]))
    if (crossing !== undefined) return {px: Math.round(Math.abs(now[side] - was[side])), ms: Math.round(crossing.ms)}
  }
  return undefined
}

const inView = (box: Box, viewport: {width: number; height: number}) =>
  box[0] + box[2] > 0 && box[0] < viewport.width && box[1] + box[3] > 0 && box[1] < viewport.height

/**
 * How an item crossed its path in a recording, as `[ms, share, frame, fading]` (its share of the way along its longer
 * axis, in the recording's frame `frame`, and whether it is drawn fading): each step between two frames drawn within
 * `motionJumpMs` of each other (but for one drawn fading out where it was and fading back in where it goes, in no frame
 * between, which is drawn again, not moved), from where it was (`motionBetween.from` of
 * the way, or less) to where it goes (`motionBetween.to`, or more), with the gap between them, ms; and, with 0 ms, each
 * frame that draws it back where it was after it was drawn where it goes (the new view shown at rest for a frame before
 * the move). None when it moved through the frames between, or crossed only between frames too far apart to tell. A step
 * across from one end to the other is a jump only when it is as much of the way it travels in all: one that overshoots
 * where it goes (an arrow's end swinging past its place and back) crosses between them at its usual pace.
 */
function crossings(path: readonly (readonly [number, number, number, boolean])[]): Crossing[] {
  const found: Crossing[] = []
  let arrived = false
  // How far it travels in all, as shares of the way: more than once along a path that overshoots where it goes and
  // comes back, where a step between its ends is no more than its travel's pace.
  const travel = path.reduce((sum, [, share], index) => sum + Math.abs(share - (path[index - 1]?.[1] ?? share)), 0)
  const least = (motionBetween.to - motionBetween.from) * Math.max(travel, 1)
  for (const [index, [ms, share, frame, fading]] of path.entries()) {
    const previous = path[index - 1]
    // Faded out where it was and back in where it goes, drawn in no frame between: drawn again, not moved. Where it had
    // got to on its old course (past where it goes, say) is no arrival its new one comes back from.
    const redrawn = previous !== undefined && frame - previous[2] > 1 && previous[3] && fading
    if (redrawn) arrived = false
    if (arrived && share <= motionBetween.from) {
      found.push({ms: 0, frame})
      continue
    }
    if (share >= motionBetween.to) arrived = true
    if (!previous || redrawn || previous[1] > motionBetween.from || share < motionBetween.to || ms - previous[0] > motionJumpMs) continue
    if (share - previous[1] < least) continue
    found.push({ms: ms - previous[0], frame})
  }
  return found
}

/** The items a recording draws inside a picture the renderer moves itself (`MotionFrame.own`), in any frame. */
const ownItems = (frames: readonly MotionFrame[]): Set<string> => new Set(frames.flatMap(frame => frame.own ?? []))

/**
 * The items a recorded view change (`frames`, its first drawn before the change and its last once it rests) moves
 * or resizes without moving through the frames between: each both ends draw, in `viewport` at either end, whose top
 * left corner moves at least `motionLeastMovePx` from where it was to where it goes from one frame to the next
 * (`crossings`), its far side with it (`placeJump`), or is drawn where it goes before a later frame draws it back; and, in `resized`, each inside a picture
 * the renderer moves itself whose width or height changes as much at once (the kit's page glide moves what it lays
 * out by where it is, not by how big). Frames too far apart to tell (a machine that paints few) don't count, so a
 * quick move drawn on a slow machine isn't read as a jump. Farthest first.
 */
export function jumpedItems(frames: readonly MotionFrame[], viewport: {width: number; height: number}): {moved: Jump[]; resized: Jump[]} {
  const first = frames[0]?.items ?? {}
  const last = frames.at(-1)?.items ?? {}
  const own = ownItems(frames)
  const moved: Jump[] = []
  const resized: Jump[] = []
  for (const [item, was] of Object.entries(first)) {
    const now = last[item]
    if (!now || !(inView(was, viewport) || inView(now, viewport))) continue
    const place = placeJump(frames, item, was, now)
    const size = own.has(item) ? sizeJump(frames, item, was, now) : undefined
    if (place) moved.push({item, ...place})
    if (size) resized.push({item, ...size})
  }
  const farthest = (a: Jump, b: Jump) => b.px - a.px
  return {moved: moved.toSorted(farthest), resized: resized.toSorted(farthest)}
}

/** The first `namedItems` jumps, each with how far and how fast it went, and an ellipsis for the rest. */
function named(jumps: readonly Jump[]): string {
  const shown = jumps.slice(0, namedItems).map(({item, px, ms}) => `${item} (${px} px ${ms ? `in ${ms} ms` : 'there and back'})`)
  return `${shown.join(', ')}${jumps.length > namedItems ? ', …' : ''}`
}

/**
 * What a recorded switch draws badly, one line each: items that jump or resize at once (`jumpedItems`) or vanish
 * (`vanishedItems`), and labels that blink
 * (`blinkingLabels`) or hop (`hoppingLabels`).
 */
function switchLines(where: string, recording: {frames: readonly MotionFrame[]; viewport: {width: number; height: number}}): string[] {
  const lines: string[] = []
  const {moved, resized} = jumpedItems(recording.frames, recording.viewport)
  if (moved.length) {
    lines.push(
      `Switching ${where}, ${moved.length} ${moved.length === 1 ? 'item jumps' : 'items jump'} to the new view's place in one frame rather than moving there: ${named(moved)}. ` +
        "Lists folded with the kit (useFolds, DataTable, useMassFolds) glide on their own; a picture the renderer lays out itself moves with the kit's useScopeMorph or useViewMorph, and one that draws the new scope after the switch's render holds the glide until then with useScopeLanding.",
    )
  }
  if (resized.length) {
    lines.push(
      `Switching ${where}, ${resized.length} ${resized.length === 1 ? 'item changes' : 'items change'} size in one frame rather than growing or shrinking with the move: ${named(resized)}. ` +
        "In a picture the renderer moves itself, morph each item's size between the two views as well as its place (a box, a boundary's outline, a route), or draw it again with a fade.",
    )
  }
  const vanished = vanishedItems(recording.frames, recording.viewport)
  if (vanished.length) {
    const items = vanished
      .slice(0, namedItems)
      .map(({item, ms}) => `${item} (at ${ms} ms)`)
      .join(', ')
    lines.push(
      `Switching ${where}, ${vanished.length} ${vanished.length === 1 ? 'item vanishes' : 'items vanish'} in one frame rather than fading out: ${items}${vanished.length > namedItems ? ', …' : ''}. ` +
        "Lists folded with the kit fade out what the new view leaves out as they glide; a picture the renderer lays out itself keeps what only the old view draws where it was, fading out with the kit's departurePresence.",
    )
  }
  const blinks = blinkingLabels(recording.frames)
  if (blinks.length) {
    const labels = blinks
      .slice(0, namedItems)
      .map(({label, changes}) => `${label} (shown or hidden ${changes} times)`)
      .join(', ')
    lines.push(
      `Switching ${where}, ${blinks.length} ${blinks.length === 1 ? 'label blinks' : 'labels blink'}, hidden and shown again mid-move: ${labels}${blinks.length > namedItems ? ', …' : ''}. ` +
        "Settle each label once for the move, from both of its ends, as the kit's graph canvas does: one with room at both ends stays shown throughout, and one without at either end stays hidden.",
    )
  }
  const hops = hoppingLabels(recording.frames)
  if (hops.length) {
    const labels = hops
      .slice(0, namedItems)
      .map(({label, px, ms}) => `${label} (${px} px at ${ms} ms)`)
      .join(', ')
    lines.push(
      `Switching ${where}, ${hops.length} ${hops.length === 1 ? 'label hops' : 'labels hop'} along ${hops.length === 1 ? 'its arrow' : 'their arrows'} in one frame rather than travelling with ${hops.length === 1 ? 'it' : 'them'}: ${labels}${hops.length > namedItems ? ', …' : ''}. ` +
        "Carry each label's pill the same share of the way along its arrow through the move, from where it sat to where it lands, as the kit's graph canvas does.",
    )
  }
  return lines
}

export const scopeSwitchChecks: Pick<Checks, 'scope-switch'> = {
  async 'scope-switch'(driver, subject, {modes}) {
    const filter = await switchable(driver, subject, modes)
    const failures: string[] = []
    for (const [where, to] of scopeSwitches) {
      const recording = await recordSwitch({...driver, filter}, to)
      if (!recording) {
        failures.push(
          `Switching ${where}, the renderer still draws the new scope busy after ${scopeLandingTimeoutMs / MS_PER_SECOND} s: the switch never lands, so it can't be read.`,
        )
        break
      }
      failures.push(...switchLines(where, recording))
      if (failures.length >= limit) break
    }
    return failures
  },
}
