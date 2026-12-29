// Where a renderer opens outside its zoomable canvases: the scroll containers away from their start, and the changes in
// view (`opening`).
import type {OpeningMeasurement} from '../types.js'
import {visuallyHidden, visible, describe} from './paint.js'
import {clippedRect} from './in-view.js'
import {openingListed} from '../constants.js'

/**
 * The scroll containers at and under `root` (a body that scrolls itself included), other than the document and a
 * zoomable canvas (`data-zoom`, which `opening` measures), scrolled more than a pixel away from their start, described
 * with their offsets (at most a few).
 */
export function scrolledAway(root: Element): string[] {
  return [root, ...root.querySelectorAll('*')]
    .filter(element => element !== document.scrollingElement && !element.closest('[data-zoom]'))
    .filter(element => Math.abs(element.scrollTop) > 1 || Math.abs(element.scrollLeft) > 1)
    .slice(0, openingListed)
    .map(element => `${describe(element)} scrolled to [${Math.round(element.scrollLeft)}, ${Math.round(element.scrollTop)}]`)
}

/**
 * The changed entities drawn under `root` outside a zoomable canvas, each the nearest entity (`data-entity-id`) round a
 * `data-change` mark, or marked itself (a card's status tab or a changed value's pill marks its card): how many, and
 * how many show in part, in the viewport and in every box round them that clips or scrolls its overflow.
 */
export function documentChanges(root: Element): OpeningMeasurement['changes'] {
  const changed = new Set(
    [...root.querySelectorAll('[data-change]')]
      .filter(mark => !mark.closest('[data-zoom]'))
      .map(mark => mark.closest('[data-entity-id]'))
      .filter((entity): entity is Element => entity !== null && visible(entity) && !visuallyHidden(entity, getComputedStyle(entity))),
  )
  // Shown in part: its box, cut to every box round it that clips or scrolls its overflow, then to the viewport.
  const inView = [...changed].filter(entity => {
    const [left, top, right, bottom] = clippedRect(entity.getBoundingClientRect(), entity.parentElement)
    return Math.min(right, innerWidth) > Math.max(left, 0) && Math.min(bottom, innerHeight) > Math.max(top, 0)
  })
  return {count: changed.size, inView: inView.length}
}

/**
 * Whether a changed entity drawn in a zoomable canvas shows, in part (`inView`) and whole: its box (`rect`), cut to every
 * box round it that clips or scrolls its overflow (the canvas and anything clipping it), within the canvas's visible
 * `area`. A pixel of slack for whole.
 */
export function changeShown(entity: Element, rect: DOMRect, area: readonly number[]): {inView: boolean; whole: boolean} {
  const [left, top, right, bottom] = clippedRect(rect, entity.parentElement)
  const [areaLeft = 0, areaTop = 0, areaRight = 0, areaBottom = 0] = area
  const inView = Math.min(right, areaRight) > Math.max(left, areaLeft) && Math.min(bottom, areaBottom) > Math.max(top, areaTop)
  const uncut = left <= rect.left + 1 && top <= rect.top + 1 && right >= rect.right - 1 && bottom >= rect.bottom - 1
  const within = rect.left >= areaLeft - 1 && rect.top >= areaTop - 1 && rect.right <= areaRight + 1 && rect.bottom <= areaBottom + 1
  return {inView, whole: uncut && within}
}
