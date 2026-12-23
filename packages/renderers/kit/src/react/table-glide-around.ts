// What lies around a table whose box glides (react/table-glide.ts): the kit frames that clip it, and what flows below it.
import {glideLeastMovePx} from '../constants.js'
import type {GlideBox, GlideItem} from '../scope-glide.js'
import {drawnScale} from './layout-size.js'

/** A kit frame (`Group`, `Frame`) around a table that clips what it holds, measured before the glide draws anything. */
export interface ClipHolder {
  element: HTMLElement
  /** How far past its bottom the box is drawn at each of the glide's frames, in its own units: 0 where it isn't. */
  past: number[]
  /** How far outside its border box it clips, its own units (`overflow-clip-margin`), and its corners' radius. */
  margin: number
  radius: number
}

/**
 * The kit frames around `frame` (a `Group` or `Frame`, which clip what they hold) that the table's box, its bottom
 * drawn at `bottoms` on screen at each of the glide's frames (`mixes`), runs past: each frame is laid out as the new
 * view has it, as the table's frame is held, so a box shrinking from the old view's height would be cut by it.
 */
export function clipHolders(
  frame: HTMLElement,
  bottoms: readonly number[],
  mixes: readonly number[],
  items: readonly GlideItem<Element>[],
): ClipHolder[] {
  const holders: ClipHolder[] = []
  for (let element = frame.parentElement; element; element = element.parentElement) {
    if (!element.matches('.pk-group, .pk-frame')) continue
    const style = getComputedStyle(element)
    if (style.overflowY === 'visible' && style.clipPath === 'none') continue
    const now = element.getBoundingClientRect()
    const was = items.find(item => item.key === element)?.was
    const {y: scale} = drawnScale(element)
    const past = mixes.map((mix, index) => {
      const top = now.y + ((was?.y ?? now.y) - now.y) * (1 - mix)
      return Math.max(0, (bottoms[index] ?? 0) - (top + now.height)) / scale
    })
    if (Math.max(...past) < glideLeastMovePx) continue
    const margin = style.overflowY === 'clip' ? Number.parseFloat(style.overflowClipMargin) || 0 : 0
    holders.push({element, past, margin, radius: Number.parseFloat(style.borderTopLeftRadius) || 0})
  }
  return holders
}

/**
 * The blocks among `items` that flow after a table's frame, below its box (`box`, on screen) and across from it,
 * outermost only (what they hold moves with them): what a box drawn taller than its eased height would run into. A
 * block beside the table, or before it, is left with all it holds, though it start lower down; only what holds the
 * table is looked inside.
 */
export function following(frame: HTMLElement, box: GlideBox, items: readonly GlideItem<Element>[]): Element[] {
  const outermost: Element[] = []
  // The blocks decided with all they hold: moved, or not after the table.
  const decided = new Set<Element>()
  for (const {key, parent, now} of items) {
    if (parent !== undefined && decided.has(parent)) {
      decided.add(key)
      continue
    }
    if (key !== frame && key.contains(frame)) continue
    decided.add(key)
    if (frame.contains(key) || !(frame.compareDocumentPosition(key) & Node.DOCUMENT_POSITION_FOLLOWING)) continue
    const below = now.y >= box.y + box.height - glideLeastMovePx
    const across = now.x < box.x + box.width && now.x + now.width > box.x
    if (below && across) outermost.push(key)
  }
  return outermost
}

/** The larger of `a` and `b` at each frame. */
export function most(a: readonly number[], b: readonly number[]): number[] {
  return Array.from({length: Math.max(a.length, b.length)}, (_, index) => Math.max(a[index] ?? 0, b[index] ?? 0))
}
