// Where a schema that opens zoomed starts: on the item the host asked it to focus, or on its first change when the host
// asks for a comparison's changes, so a change is in view even when it is far from the top; otherwise on its first
// table.
import {contentStart, type ContentBox} from '@githubnext/projections-renderer-kit'
import {diffStartMargin} from './constants.js'

/**
 * The scroll offsets, at `scale`, that put the first change (the topmost, then leftmost, of the cards, rows, tags and links it
 * marks with `data-change`, a link at the row it leaves) at the view's top left, `diffStartMargin` clear of it: read from
 * `drawn` (the drawn schema, scaled by a transform) in content units, so the start is the same at every scale. The
 * hidden copies tags are measured from don't count, and a tag waiting for its slot counts as the tag block. Nothing
 * without a change.
 */
export function changesStart(
  scroller: HTMLElement | null,
  drawn: HTMLElement | null,
  scale: number,
): {left: number; top: number} | undefined {
  if (!scroller || !drawn || drawn.offsetWidth === 0) return {left: 0, top: 0}
  const box = drawn.getBoundingClientRect()
  const unit = box.width / drawn.offsetWidth
  const marked = [...drawn.querySelectorAll('[data-change]')].filter(element => !element.closest('.database-tags-measure'))
  const places = marked
    .map(element => corner(element))
    .filter(place => place !== undefined)
    .map(place => ({x: (place.x - box.left) / unit, y: (place.y - box.top) / unit}))
  if (!places.length) return undefined
  const first = places.reduce((best, place) => (place.y < best.y || (place.y === best.y && place.x < best.x) ? place : best))
  // Content that overflows the view (the only kind a start places) starts after the view's padding.
  const style = getComputedStyle(scroller)
  return {
    left: Number.parseFloat(style.paddingLeft) + first.x * scale - diffStartMargin,
    top: Number.parseFloat(style.paddingTop) + first.y * scale - diffStartMargin,
  }
}

/**
 * Where a schema that opens zoomed starts when the host asks it to open on one item (`RendererFocus.id`; `useMassFolds`
 * moves a folded item's request onto its fold): that item centred in the view along each axis where it fits there, else
 * `diffStartMargin` clear of its start. Read from `drawn` in content units, as `changesStart` is. Nothing when no element draws
 * the item.
 */
export function focusStart(
  scroller: HTMLElement | null,
  drawn: HTMLElement | null,
  id: string,
  view: {scale: number; width: number; height: number},
): {left: number; top: number} | undefined {
  if (!scroller || !drawn || drawn.offsetWidth === 0) return undefined
  const element = [...drawn.querySelectorAll(`[data-entity-id="${CSS.escape(id)}"]`)].find(each => !each.closest('.database-tags-measure'))
  if (!element) return undefined
  const box = drawn.getBoundingClientRect()
  const unit = box.width / drawn.offsetWidth
  const rect = element.getBoundingClientRect()
  const style = getComputedStyle(scroller)
  const along = (start: number, size: number, room: number) =>
    size * view.scale + 2 * diffStartMargin <= room ? (start + size / 2) * view.scale - room / 2 : start * view.scale - diffStartMargin
  return {
    left: Number.parseFloat(style.paddingLeft) + along((rect.left - box.left) / unit, rect.width / unit, view.width),
    top: Number.parseFloat(style.paddingTop) + along((rect.top - box.top) / unit, rect.height / unit, view.height),
  }
}

/** Where a marked element begins on screen: a link where it leaves its row, a tag in its slot (else the tag block). */
function corner(element: Element): {x: number; y: number} | undefined {
  if (element.closest('svg')) {
    const link = element.querySelector<SVGPathElement>('path.database-link')
    const matrix = link?.getScreenCTM()
    if (!link || !matrix || !link.getTotalLength()) return undefined
    const start = link.getPointAtLength(0)
    const point = new DOMPoint(start.x, start.y).matrixTransform(matrix)
    return {x: point.x, y: point.y}
  }
  const slot = element.closest('.database-tag-slot')
  const shown = slot && getComputedStyle(slot).visibility === 'hidden' ? slot.closest('.database-tags')! : element
  const rect = shown.getBoundingClientRect()
  return rect.width > 0 || rect.height > 0 ? {x: rect.left, y: rect.top} : undefined
}

/**
 * Where a schema that opens zoomed starts when it isn't a diff: on its top row of tables, the leftmost whole in view
 * (the kit's `contentStart`, `tables` and `bounds` in content units), rather than at its top left: stacked at a narrow
 * width, the left of a large schema is the gutter its links run in, which can be wider than the view and hold no table.
 */
export function tablesStart(
  scroller: HTMLElement | null,
  tables: readonly ContentBox[],
  bounds: ContentBox,
): (view: {scale: number; width?: number; height?: number}) => {left: number; top: number} {
  return view => {
    // The content is drawn after the view's padding.
    const style = scroller ? getComputedStyle(scroller) : undefined
    const inset = {x: Number.parseFloat(style?.paddingLeft ?? '') || 0, y: Number.parseFloat(style?.paddingTop ?? '') || 0}
    return contentStart(tables, bounds, inset)(view)
  }
}
