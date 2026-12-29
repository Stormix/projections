// Whether an item the boxes that scroll it cut would fit there whole, so a reader scrolls to see it (for the probe's
// `statusText`, see `in-view.ts`).
import {scaleOf} from './ellipsis.js'

/** Whether an overflow value lets the reader scroll (`auto` or `scroll`). */
const scrollable = (overflow: string) => overflow === 'auto' || overflow === 'scroll'

/** One axis of a box: across (left to right) or down (top to bottom). */
type Axis = 'across' | 'down'

/** The least and the most an item can be moved on one axis, on screen, in pixels. */
type Shifts = [number, number]

/**
 * Whether a box scrolls on an axis from its end rather than its start (right to left, or a reversed flex box), so its
 * offsets run from minus its range up to 0. Right to left in a reversed row, the two cancel: it scrolls from its start.
 */
function fromEnd(style: CSSStyleDeclaration, axis: Axis): boolean {
  const flex = style.display.endsWith('flex')
  if (axis === 'across') return (style.direction === 'rtl') !== (flex && style.flexDirection === 'row-reverse')
  else return flex && style.flexDirection === 'column-reverse'
}

/**
 * How far, on screen, the reader can move what a box holds on an axis by scrolling it, from where it is now: nothing
 * if the box doesn't scroll there. Scrolling to a larger offset moves what it holds up or to the left.
 */
function reach(node: Element, style: CSSStyleDeclaration, axis: Axis, scale: number): Shifts {
  if (!scrollable(axis === 'across' ? style.overflowX : style.overflowY)) return [0, 0]
  const range = Math.max(0, axis === 'across' ? node.scrollWidth - node.clientWidth : node.scrollHeight - node.clientHeight)
  const at = axis === 'across' ? node.scrollLeft : node.scrollTop
  const start = at < 0 || fromEnd(style, axis) ? -range : 0
  return [(at - start - range) * scale, (at - start) * scale]
}

/**
 * Whether some box round `element` cuts it at that box's padding edge, and the reader can scroll so that no box does: on
 * each axis, some offsets every box that scrolls round it can reach (from 0 to its scroll range) together move the item
 * inside every box that clips round it at once. Every box out to the page counts, not only the nearest that scrolls: a
 * card whose footer an outer canvas's foot cuts, inside a box that scrolls across but doesn't cut it, is the reader's
 * to scroll to. A box's scrolling moves the item within that box and every box further out, not within the boxes
 * inside it. An item wider or taller than a box that cuts it (a table row whose status column a box that scrolls across
 * leaves out), one cut on an axis no box out to the one that cuts it scrolls (`overflow-x: hidden` beside
 * `overflow-y: auto`, or a box that only clips inside a scroller), or one inside a box that scrolls too little to bring
 * it within a box that clips further out, can't be seen whole however it scrolls, so it isn't. A pixel of slack.
 */
export function scrollsWhole(element: Element): boolean {
  const box = element.getBoundingClientRect()
  // On each axis, how far the boxes that scroll so far can move the item while keeping it inside every box so far.
  const shifts: Record<Axis, Shifts> = {across: [0, 0], down: [0, 0]}
  let cut = false
  for (let node = element.parentElement; node && node !== document.documentElement; node = node.parentElement) {
    const style = getComputedStyle(node)
    const clips = {across: style.overflowX !== 'visible', down: style.overflowY !== 'visible'}
    if (!clips.across && !clips.down) continue
    const outer = node.getBoundingClientRect()
    // Its padding edge as drawn: client sizes are its layout's, which a transform may scale.
    const [sx, sy] =
      node instanceof HTMLElement ? [scaleOf(outer.width, node.offsetWidth), scaleOf(outer.height, node.offsetHeight)] : [1, 1]
    const edges: Record<Axis, [number, number, number, number]> = {
      across: [outer.left + node.clientLeft * sx, node.clientWidth * sx, box.left, box.right],
      down: [outer.top + node.clientTop * sy, node.clientHeight * sy, box.top, box.bottom],
    }
    for (const axis of ['across', 'down'] as const) {
      const [moveLeast, moveMost] = reach(node, style, axis, axis === 'across' ? sx : sy)
      let [least, most] = [shifts[axis][0] + moveLeast, shifts[axis][1] + moveMost]
      if (clips[axis]) {
        const [start, size, itemStart, itemEnd] = edges[axis]
        cut ||= itemStart < start - 1 || itemEnd > start + size + 1
        least = Math.max(least, start - itemStart - 1)
        most = Math.min(most, start + size - itemEnd + 1)
      }
      if (least > most) return false
      shifts[axis] = [least, most]
    }
  }
  return cut
}
