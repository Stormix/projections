// Keep a table's horizontal scroll box around its rows while they glide to a new scope.
import {viewChangeAnimationId} from '@githubnext/projections-renderer-sdk/presentation'
import {glideKeyframes, glideLeastMovePx, viewChangeArrives} from '../constants.js'
import {glideMixes} from '../glide-reveal.js'
import type {GlideBox, GlideItem, GlideStep} from '../scope-glide.js'
import {drawnScale, layoutSize} from './layout-size.js'
import {clipHolders, following, most, type ClipHolder} from './table-glide-around.js'

/**
 * A DataTable's scroll box that the glide draws a different height at some frame (the new view's, or its rows' as they
 * glide), measured before the glide draws anything.
 */
export interface TableClip {
  /** The scroll box, which clips the rows down as well as across. */
  scroll: HTMLElement
  /** The frame around it, whose layout height later content is placed by. */
  frame: HTMLElement
  /** The scroll box's box in the old view, on screen. */
  was: GlideBox
  /** Its box in the new view, on screen. */
  now: GlideBox
  /** Its `height` in the new view, CSS px. */
  height: number
  /** How much larger than its layout it is drawn, down (a zoomed stage, say). */
  scale: number
  /** The frame's `height` in the new view. */
  frameHeight: string
  /** How tall it is drawn at each of the glide's frames (`glideMixes`), on screen. */
  heights: number[]
  /** How far above its bottom edge it clips its rows, on screen: its bottom border, and a scrollbar that takes room. */
  inset: number
  /** How much taller than its eased height it is drawn at each frame, on screen, to hold a row that wraps taller. */
  grown: number[]
  /** The kit frames around the table that clip what they hold, which the box may run past as it glides. */
  holders: ClipHolder[]
}

/** How far above a box's bottom edge it clips what it holds, in its layout's px: its bottom border and scrollbar. */
function bottomInset(element: HTMLElement): number {
  const style = getComputedStyle(element)
  const [top, bottom] = [Number.parseFloat(style.borderTopWidth) || 0, Number.parseFloat(style.borderBottomWidth) || 0]
  const scrollbar = Math.max(0, element.offsetHeight - element.clientHeight - top - bottom)
  return bottom + scrollbar
}

/**
 * The tables among `items` whose scroll box the glide draws a different height at some frame, and how tall each is drawn at each
 * frame of a glide `duration` ms long: from its old height to its new one, on the view change clock, and never so
 * short that it cuts a row both views draw as the row glides (a row that wraps differently in the new view is taller,
 * yet starts where its shorter self was). Measure them before the glide animates anything: a cell drawn where it was
 * can overflow the box across and give it a scrollbar, and a height read then would include it.
 */
export function tableClips(items: readonly GlideItem<Element>[], duration: number): TableClip[] {
  const clips: TableClip[] = []
  const mixes = glideMixes(duration)
  for (const {key, was, now} of items) {
    if (!(key instanceof HTMLElement) || !key.classList.contains('pk-table-scroll') || !was) continue
    const frame = key.parentElement
    if (!frame?.classList.contains('pk-table-frame')) continue
    const layout = layoutSize(key).height
    const scale = layout > 0 ? now.height / layout : 1
    const height = Number.parseFloat(getComputedStyle(key).height)
    const inset = bottomInset(key) * scale
    const rows = items.filter(item => item.was && item.key.classList.contains('pk-table-row') && key.contains(item.key))
    const eased = mixes.map(mix => now.height - (now.height - was.height) * (1 - mix))
    const heights = mixes.map((mix, index) => {
      const rest = 1 - mix
      const top = now.y + (was.y - now.y) * rest
      let least = eased[index] ?? now.height
      for (const row of rows) {
        const bottom = row.now.y + row.now.height + ((row.was?.y ?? row.now.y) - row.now.y) * rest
        least = Math.max(least, bottom - top + inset)
      }
      return least
    })
    const grown = heights.map((drawn, index) => drawn - (eased[index] ?? drawn))
    // A table its rows' glide never draws taller than it eases (as most whose height doesn't change) needs nothing.
    if (was.height === now.height && Math.max(...grown) < glideLeastMovePx) continue
    const bottoms = mixes.map((mix, index) => now.y + (was.y - now.y) * (1 - mix) + (heights[index] ?? now.height))
    const holders = clipHolders(frame, bottoms, mixes, items)
    const frameHeight = getComputedStyle(frame).height
    clips.push({scroll: key, frame, was, now, height, scale, frameHeight, heights, inset, grown, holders})
  }
  return clips
}

/**
 * How far through the change (0 to 1) each row that arrives in a growing table may begin to show (`waitingFrames`):
 * not before the scroll box has grown over the whole row, above its scrollbar, at one of the frames its height is
 * written at, so no row fades in cut by the box's bottom. Only the rows that wait past `viewChangeArrives` are listed.
 */
export function tableReveals(
  clips: readonly TableClip[],
  items: readonly GlideItem<Element>[],
  steps: readonly GlideStep<Element>[],
  duration: number,
): Map<Element, number> {
  const reveals = new Map<Element, number>()
  const growing = clips.filter(({was, now}) => now.height > was.height)
  if (!growing.length) return reveals
  const boxes = new Map(items.map(item => [item.key, item.now]))
  const mixes = glideMixes(duration)
  for (const step of steps) {
    if (!step.arrives || step.opens) continue
    const clip = growing.find(({scroll}) => scroll !== step.key && scroll.contains(step.key))
    const box = boxes.get(step.key)
    if (!clip || !box) continue
    // How far below the box's top the row ends, and the first frame at which the box shows all of it.
    const bottom = box.y + box.height - clip.now.y
    const index = clip.heights.findIndex(height => height - clip.inset >= bottom)
    const shows = index < 0 ? 1 : (mixes[index] ?? 1)
    if (shows > viewChangeArrives) reveals.set(step.key, shows)
  }
  return reveals
}

/**
 * A DataTable's horizontal scroll box also clips vertically. Keep its bottom with the rows gliding to their new places,
 * shrinking or growing, even if a switch reverses partway (`TableClip.heights`). Hold the frame's final layout height
 * while it moves, so later content keeps its own glide, moved down as far as a row that wraps taller draws the box past
 * its eased height (`TableClip.grown`). Let the kit frames around the table clip as far below it as the box reaches
 * (`TableClip.holders`), and keep a growing box, shorter than its rows until it lands, from scrolling down: a vertical
 * scrollbar would narrow the columns the rows were measured in. A shrinking box is never shorter than its rows, so it
 * keeps its own overflow (WebKit lays it out once without its scrollbar's room if that changes).
 */
export function tableClipAnimations(clips: readonly TableClip[], items: readonly GlideItem<Element>[], duration: number): Animation[] {
  const timing = {duration, id: viewChangeAnimationId}
  const animations: Animation[] = []
  // What several tables reach, one animation each: the most any of them needs at each frame, so none cuts another's.
  const holders = new Map<HTMLElement, ClipHolder>()
  const pushes = new Map<Element, number[]>()
  for (const {scroll, frame, was, now, height, scale, frameHeight, heights, grown, holders: around} of clips) {
    const overflow = now.height > was.height ? {overflowY: 'hidden'} : {}
    animations.push(
      frame.animate([{height: frameHeight}, {height: frameHeight}], timing),
      scroll.animate(
        heights.map((drawn, index) => ({
          offset: index / glideKeyframes,
          height: `${height + (drawn - now.height) / scale}px`,
          ...overflow,
        })),
        timing,
      ),
    )
    for (const holder of around) {
      const known = holders.get(holder.element)
      holders.set(holder.element, known ? {...known, past: most(known.past, holder.past)} : holder)
    }
    if (Math.max(...grown) < glideLeastMovePx) continue
    for (const block of following(frame, now, items)) pushes.set(block, most(pushes.get(block) ?? [], grown))
  }
  // A kit frame around a table clips no further up than its box reaches, by a clip of its own rather than its height,
  // so what follows it keeps its place.
  for (const {element, past, margin, radius} of holders.values()) {
    const keyframes = past.map((by, index) => ({
      offset: index / glideKeyframes,
      overflow: 'visible',
      clipPath: `inset(${-margin}px ${-margin}px ${-margin - by}px ${-margin}px round ${radius + margin}px)`,
    }))
    animations.push(element.animate(keyframes, timing))
  }
  for (const [block, grown] of pushes) {
    // The push is on screen; a translate is drawn at the scale of what the block sits in, as the glide's own are.
    const {y: sy} = drawnScale(block.parentElement)
    const pushed = grown.map((by, index) => ({offset: index / glideKeyframes, translate: `0px ${by / sy}px`}))
    animations.push(block.animate(pushed, {...timing, composite: 'add'}))
  }
  return animations
}
