// Where content that overflows its opening view starts: its top row, with no card cut at the view's left edge.
import {contentStartMargin, cutCardMargin, pixelTolerance} from './constants.js'

/** A box in content units, by its top-left corner. */
export interface ContentBox {
  /** The box's left side. */
  x: number
  /** The box's top side. */
  y: number
  /** The box's width. */
  width: number
  /** The box's height. */
  height: number
}

/**
 * The reading start of content whose bounds are `bounds` (content units), drawn after `inset` CSS px of padding (or
 * `{x, y}`, across and down, with `top` above the content when it differs from `y`):
 * the scroll offsets that put the content's top row of boxes (those whose top is within the smallest box's height
 * of the topmost) at the viewport's top left, from its leftmost box, `margin` units clear of it. So content whose
 * bounds start with empty room (a wide layout whose top row is at the right) opens on cards, never on empty
 * canvas. It depends only on the boxes, the scale and the viewport's size, never on highlighting, and the view is
 * placed again as a frame settles to its height. The scroll range clamps it where the content ends.
 *
 * Its left edge runs between boxes, never through one, counting the boxes the viewport reaches (by its height when
 * given) that hold no other (cards, not the groups around them): where it would cut one, it moves to the nearest edge,
 * `margin` clear of a box and within the scroll range, that cuts none and keeps the top row's leftmost box whole in
 * view (by the viewport's width), else at least that box's left side; where there is none, the start is the
 * drawing's own left side.
 *
 * `align: 'centre'` puts the top row's horizontal middle at the viewport's instead, for a layout that reads from its
 * top row outward (a graph laid out top to bottom), so the row is cut evenly on both sides even when it sits to one
 * side of the content (cards placed beside it, or another moment of a transition, widen the bounds). A row too wide
 * for the viewport opens from its leftmost box instead, as `'left'` does, never cut at the left.
 *
 * `align: 'top-left'` opens on the drawing's top left instead: the leftmost box's left side and the top of the topmost
 * box the view reaches across (by its width when given), each `margin` clear, for a layout that reads from its left
 * column across (a graph laid out left to right), whose top row is usually in a middle column: `'left'` would open
 * on that row with the first columns past the view's left edge. So a first column far down a tall drawing never
 * opens on empty canvas above it. Neither edge cuts a box the view reaches, as none starts before them. Where that would
 * leave the top row above the view (a first column far down a drawing taller than the view), it opens on the
 * drawing's top instead when the first column's top box is still whole in view from there, else on the top row as
 * `'left'` does: the start of the content is always in view.
 *
 * `clear` keeps that many more CSS px clear at the view's left, beside `margin`, reaching into the padding: content
 * drawn flush with a host's stage inset (`inset.x` and `clear` the same) opens with its leftmost box that inset from
 * the view's edge, on the host's column.
 */
export function contentStart(
  boxes: readonly ContentBox[],
  bounds: ContentBox,
  inset: number | {x: number; y: number; top?: number} = 0,
  margin = contentStartMargin,
  align: 'left' | 'centre' | 'top-left' = 'left',
  clear = 0,
): (view: {scale: number; width?: number; height?: number}) => {left: number; top: number} {
  if (!boxes.length) return () => ({left: 0, top: 0})
  const pad = typeof inset === 'number' ? {x: inset, y: inset} : inset
  const above = typeof inset === 'number' ? inset : (inset.top ?? inset.y)
  const top = Math.min(...boxes.map(box => box.y))
  if (align !== 'top-left') return rowStart(boxes, bounds, pad, above, margin, align, clear)
  // Only an opening whose first column is far down falls back to the top row's, so it is made once one does.
  let row: ReturnType<typeof rowStart> | undefined
  const fromRow = (view: {scale: number; width?: number; height?: number}) =>
    (row ??= rowStart(boxes, bounds, pad, above, margin, 'left', clear))(view)
  const leftmost = Math.min(...boxes.map(box => box.x))
  return view => {
    const {scale, width = 0, height = Infinity} = view
    if (!scale) return {left: 0, top: 0}
    const x = Math.max(bounds.x - Math.min(pad.x, clear) / scale, leftmost - margin - clear / scale)
    const span = width ? width / scale : Infinity
    const reached = boxes.filter(box => box.x < x + span && box.x + box.width > x)
    const first = (reached.length ? reached : boxes).reduce((upper, box) => (box.y < upper.y ? box : upper))
    let y = Math.max(bounds.y, first.y - margin)
    if (top < y - pixelTolerance) {
      // The top row is above the view. The drawing's top, where the first column's top box is still whole in view;
      // else the top row, from its leftmost box, as `'left'` opens it.
      const highest = Math.max(bounds.y, top - margin)
      if (first.y + first.height + margin > highest + height / scale) return fromRow(view)
      y = highest
    }
    return {left: (x - bounds.x) * scale + pad.x, top: (y - bounds.y) * scale + above}
  }
}

/** `contentStart`'s `'left'` and `'centre'` openings, on the top row of `boxes`. */
function rowStart(
  boxes: readonly ContentBox[],
  bounds: ContentBox,
  pad: {x: number; y: number},
  above: number,
  margin: number,
  align: 'left' | 'centre',
  clear: number,
): (view: {scale: number; width?: number; height?: number}) => {left: number; top: number} {
  const top = Math.min(...boxes.map(box => box.y))
  const band = Math.min(...boxes.map(box => box.height))
  const row = boxes.filter(box => box.y <= top + band)
  const first = row.reduce((leftmost, box) => (box.x < leftmost.x ? box : leftmost))
  const middle = (first.x + Math.max(...row.map(box => box.x + box.width))) / 2
  const y = Math.max(bounds.y, top - margin)
  // Boxes that hold no other: cards, not the groups around them, whose frames the view may cross.
  const inside = (inner: ContentBox, outer: ContentBox) =>
    inner !== outer &&
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  const cards = boxes.filter(box => !boxes.some(other => inside(other, box)))
  return ({scale, width = 0, height = Infinity}) => {
    if (!scale) return {left: 0, top: 0}
    // Clear of a box across: `margin`, and `clear` CSS px more, which may reach into the padding before `bounds.x`.
    const across = margin + clear / scale,
      least = bounds.x - Math.min(pad.x, clear) / scale
    const x = Math.max(least, first.x - across)
    // The view's left edge in content units, within the scroll range: the row's left, or its middle centred where the
    // row fits.
    // The scroll range is the bounds and `inset` on each side; an edge at `bounds.x` scrolls by `inset`.
    const end = width ? bounds.x + bounds.width + (pad.x - width) / scale : Infinity
    const within = (edge: number) => Math.max(least, Math.min(end, edge))
    const start = within(align === 'centre' ? Math.min(x, middle - width / scale / 2) : x)
    const reached = cards.filter(box => box.y < y + height / scale)
    const cuts = (edge: number) => reached.some(box => box.x < edge - pixelTolerance && edge + pixelTolerance < box.x + box.width)
    const edges = [start, ...reached.flatMap(box => [box.x - across, box.x + box.width + across]).map(within)].filter(edge => !cuts(edge))
    const nearest = (from: number, to: number) =>
      edges.filter(edge => edge >= from && edge <= to).toSorted((a, b) => Math.abs(a - start) - Math.abs(b - start))[0]
    // The nearest edge that cuts no box and keeps the row's leftmost box whole, else at least its left side in view,
    // else the drawing's own left side.
    const span = width ? width / scale : Infinity,
      most = Math.max(start, first.x - across)
    const left = nearest(first.x + first.width - span, most) ?? nearest(first.x - span + 1, most) ?? least
    return {left: (left - bounds.x) * scale + pad.x, top: (y - bounds.y) * scale + above}
  }
}

/**
 * Part of the content a view opens on: `cards` (a diff's changes with the cards at the ends of its changed
 * relationships, or what a host focuses on), and among them the `changed` ones, the changes themselves, which an
 * opening that can't hold every card holds as many of as it can first.
 */
export interface FocusCards {
  /** Every card the view opens on. */
  cards: readonly ContentBox[]
  /** The changed cards among `cards`, held first (default none). */
  changed?: readonly ContentBox[]
}

/**
 * The opening on part of the content, `focus.cards` (what a host's focus names: an item, or a comparison's changes): `contentStart`'s on
 * them, with its `inset`, `margin` and `align`, where the view holds them all from there; else the corner of the window
 * of the view's size that holds the most of them whole, the most of `focus.changed` first (`busiestWindow`, by
 * `orientation`). So changes a focus asks for, spread wider or taller than the view (a column
 * of jobs beside the trigger that starts them, on a phone) open on the most of them, not on the corner of all of them,
 * which can be empty canvas.
 */
export function focusStart(
  focus: FocusCards,
  bounds: ContentBox,
  inset: number | {x: number; y: number; top?: number},
  margin: number,
  align: 'left' | 'centre' | 'top-left',
  orientation: 'vertical' | 'horizontal',
): (view: {scale: number; width?: number; height?: number}) => {left: number; top: number} {
  const {cards} = focus
  const opening = contentStart(cards, bounds, inset, margin, align)
  const pad = typeof inset === 'number' ? {x: inset, y: inset} : inset
  const above = typeof inset === 'number' ? inset : (inset.top ?? inset.y)
  return view => {
    const at = opening(view)
    const {scale, width = 0, height = 0} = view
    if (!scale || !width || !height || !cards.length) return at
    const span = {width: width / scale, height: height / scale}
    const x = bounds.x + (at.left - pad.x) / scale,
      y = bounds.y + (at.top - above) / scale
    const held = (card: ContentBox) =>
      card.x >= x && card.y >= y && card.x + card.width <= x + span.width && card.y + card.height <= y + span.height
    if (cards.every(held)) return at
    const corner = busiestWindow(focus, span, orientation)
    return {left: (corner.x - bounds.x) * scale + pad.x, top: (corner.y - bounds.y) * scale + above}
  }
}

/**
 * The top left corner, content units, of a window of `size` that holds the most of the changed cards whole
 * (`focus.changed`), then the most of all its cards (`focus.cards`, the cards at the ends of changed relationships too):
 * each card's corner (less a margin, as much of it as the window has room for beside the card, so a card about as wide
 * as the window still fits it whole from its own corner) is a candidate on each axis. A window of only unchanged cards
 * at the ends of changed relationships shows no change; one with a changed card in it does. Of equally full ones, the
 * one where the most cards start (their top left corner in it: cards wider than the window, as on a phone, start in
 * view though none is whole), then the first along the layers (down a layout of `orientation` `'vertical'`, across one
 * of `'horizontal'`), then across them. A view that opens on part of its content (the changes a focus asks for) opens there.
 */
export function busiestWindow(
  focus: FocusCards,
  size: {width: number; height: number},
  orientation: 'vertical' | 'horizontal',
): {x: number; y: number} {
  const {cards, changed = []} = focus
  const corner = (start: number, extent: number, room: number) => start - Math.min(cutCardMargin, Math.max(0, room - extent))
  const xs = [...new Set(cards.map(card => corner(card.x, card.width, size.width)))],
    ys = [...new Set(cards.map(card => corner(card.y, card.height, size.height)))]
  let best = {x: xs[0] ?? 0, y: ys[0] ?? 0, own: -1, count: -1, starts: -1}
  const earlier = (x: number, y: number) =>
    orientation === 'vertical' ? y < best.y || (y === best.y && x < best.x) : x < best.x || (x === best.x && y < best.y)
  for (const x of xs) {
    for (const y of ys) {
      const starts = (card: ContentBox) => card.x >= x && card.y >= y && card.x < x + size.width && card.y < y + size.height
      const whole = (card: ContentBox) => starts(card) && card.x + card.width <= x + size.width && card.y + card.height <= y + size.height
      const started = cards.filter(starts)
      const own = changed.filter(whole).length,
        count = started.filter(whole).length
      const fuller = own - best.own || count - best.count || started.length - best.starts
      if (fuller > 0 || (fuller === 0 && earlier(x, y))) best = {x, y, own, count, starts: started.length}
    }
  }
  return {x: best.x, y: best.y}
}
