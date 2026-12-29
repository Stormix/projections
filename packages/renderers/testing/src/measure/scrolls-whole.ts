// Whether an item the box that scrolls it cuts would fit there whole, so a reader scrolls to see it (for the probe's
// `statusText`, see `in-view.ts`).
import {scaleOf} from './ellipsis.js'

/** Whether an overflow value lets the reader scroll (`auto` or `scroll`). */
const scrollable = (overflow: string) => overflow === 'auto' || overflow === 'scroll'

/**
 * Whether the nearest box round `element` that scrolls cuts it at that box's padding edge, though the item would fit
 * there whole, only on axes the reader can scroll: the reader scrolls to see it all. An item wider or taller than the
 * box (a table row whose status column a box that scrolls across leaves out), or one cut on an axis the box only clips
 * (`overflow-x: hidden` beside `overflow-y: auto`), can't be seen whole however it scrolls, so it isn't. A pixel of
 * slack.
 */
export function scrollsWhole(element: Element): boolean {
  for (let node = element.parentElement; node && node !== document.documentElement; node = node.parentElement) {
    const style = getComputedStyle(node)
    if (!scrollable(style.overflowX) && !scrollable(style.overflowY)) continue
    const outer = node.getBoundingClientRect()
    const [sx, sy] =
      node instanceof HTMLElement ? [scaleOf(outer.width, node.offsetWidth), scaleOf(outer.height, node.offsetHeight)] : [1, 1]
    const [left, top] = [outer.left + node.clientLeft * sx, outer.top + node.clientTop * sy]
    const [right, bottom] = [left + node.clientWidth * sx, top + node.clientHeight * sy]
    const box = element.getBoundingClientRect()
    const fits = box.width <= right - left + 1 && box.height <= bottom - top + 1
    const cutAcross = box.left < left - 1 || box.right > right + 1
    const cutDown = box.top < top - 1 || box.bottom > bottom + 1
    const reachable = (!cutAcross || scrollable(style.overflowX)) && (!cutDown || scrollable(style.overflowY))
    return fits && (cutAcross || cutDown) && reachable
  }
  return false
}
