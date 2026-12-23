// Boxed values in a unit (chips, pills, tags) and the ones that touch (probe call `craft`).
import {familyOf, type familyHues} from '../accents/hues.js'
import {colorAlpha, describe, px} from '../paint.js'
import {changeMark, shown} from './shared.js'
import {facingOverlap, paintedAlpha, pillLines, pillWidthShare, roughPxQuoteScale, touchingGap} from '../../constants.js'
import {offSystem} from '../off-system.js'

/** What isn't a value box although it may look like one: table cells and controls (what they hold still counts). */
const notAValue = 'td, th, [role="cell"], [role="gridcell"], [role="columnheader"], [role="rowheader"], input, select, textarea'
/** What holds no value boxes: status words, badges and icons. */
const noValues = '.pk-status-tab, .pk-status-part, .badge, svg, [role="status"]'
/**
 * Boxes the kit draws as part of a value, not chips an author added: a route's method pill (`HttpMethod`, `[GET]
 * /api/orders`). They are still boxes, which may not touch, but `chip-density` doesn't count them.
 */
export const valueParts = '.pk-http-verb'

/** Whether a hue family is a change's: not the accent, and not a neutral. */
const changeHue = (family: string | undefined) => family !== undefined && family !== 'accent'

/** Whether an element draws a frame of its own around text: an edge on all four sides, or a rounded fill unlike its parent's. */
export function frameOf(element: HTMLElement, style: CSSStyleDeclaration): 'bordered' | 'filled' | undefined {
  const sides = ['top', 'right', 'bottom', 'left'] as const
  const edged = sides.every(
    side =>
      px(style.getPropertyValue(`border-${side}-width`)) > 0 &&
      style.getPropertyValue(`border-${side}-style`) !== 'none' &&
      colorAlpha(style.getPropertyValue(`border-${side}-color`)) > paintedAlpha,
  )
  if (edged) return 'bordered'
  if (colorAlpha(style.backgroundColor) > paintedAlpha && px(style.borderTopLeftRadius) > 0) {
    const parent = element.parentElement
    const behind = parent ? getComputedStyle(parent).backgroundColor : ''
    if (style.backgroundColor !== behind) return 'filled'
  }
  return undefined
}

export interface Box {
  element: HTMLElement
  frame: 'bordered' | 'filled'
  rect: DOMRect
  changed: boolean
  /** A word highlight: a fill in a change's hue on words in running text, which may abut the next. */
  highlight: boolean
  selectable: boolean
}

/** The outermost small boxes around text in a unit (chips, pills, tags), outside subtrees off the design system. */
export function boxesIn(unit: Element, hues: ReturnType<typeof familyHues>): Box[] {
  const width = unit.getBoundingClientRect().width
  const found: Box[] = []
  const exempt = offSystem(unit)
  for (const element of unit.querySelectorAll<HTMLElement>('*')) {
    if (!(element instanceof HTMLElement) || element.matches(notAValue) || element.closest(noValues) || exempt(element)) continue
    if (found.some(box => box.element.contains(element))) continue
    if (!element.textContent.trim() || !shown(element)) continue
    const style = getComputedStyle(element)
    const rect = element.getBoundingClientRect()
    // A pill is about a line tall (a line and its padding) and narrower than the unit; a row or a panel is neither.
    if (rect.height > px(style.fontSize) * pillLines || rect.width >= width * pillWidthShare) continue
    const frame = frameOf(element, style)
    if (!frame) continue
    const hued = frame === 'filled' && changeHue(familyOf(style.backgroundColor, hues))
    found.push({
      element,
      frame,
      rect,
      // A change mark of its own (a changed chip, a value change's pill, a word highlight), not a box inside a changed card.
      changed:
        element.matches(changeMark) ||
        !!element.querySelector(changeMark) ||
        !!element.parentElement?.closest('.pk-value-change') ||
        // A word highlight filled in a change's hue, drawn without its attribute.
        hued,
      highlight: hued && !element.matches('.pk-chip, [data-chip-change]') && !element.closest('.pk-value-change'),
      selectable: element.matches('button, a, [tabindex]'),
    })
  }
  return found
}

/** Pairs of boxes that face each other with less than a hairline between them, or overlap. */
export function touching(boxes: readonly Box[]): {a: string; b: string; gap: number}[] {
  const pairs: {a: string; b: string; gap: number}[] = []
  // Word highlights may abut; changed chips and pills are boxes like any other.
  const candidates = boxes.filter(box => !box.highlight)
  for (const [i, first] of candidates.entries()) {
    for (const second of candidates.slice(i + 1)) {
      const a = first.rect
      const b = second.rect
      const across = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
      const along = Math.min(a.right, b.right) - Math.max(a.left, b.left)
      const sideways = Math.max(a.left, b.left) - Math.min(a.right, b.right)
      const upright = Math.max(a.top, b.top) - Math.min(a.bottom, b.bottom)
      // A value change's two pills stand together by design, though each is still checked against other boxes.
      const change = first.element.closest('.pk-value-change')
      if (change && change === second.element.closest('.pk-value-change')) continue
      const facingGap = () => {
        if (across > facingOverlap) return sideways
        return along > facingOverlap ? upright : Number.POSITIVE_INFINITY
      }
      const gap = facingGap()
      if (gap < touchingGap) {
        pairs.push({a: describe(first.element), b: describe(second.element), gap: Math.round(gap * roughPxQuoteScale) / roughPxQuoteScale})
      }
    }
  }
  return pairs
}

/**
 * The boxes that sit nearer than a hairline to the inside of the unit's frame, or cross it: a chip flush against a
 * card's border. Only a unit that frames itself (`frameOf`) and is taller than a pill has an inside to keep clear.
 */
export function edgeTouching(unit: Element, boxes: readonly Box[]): {box: string; side: string; gap: number}[] {
  if (!(unit instanceof HTMLElement)) return []
  const style = getComputedStyle(unit)
  const rect = unit.getBoundingClientRect()
  // The rectangles are drawn, scaled with any zoomed or fitted canvas around the unit; its computed lengths aren't.
  const scale = unit.offsetWidth > 0 ? rect.width / unit.offsetWidth : 1
  const length = (value: string) => px(value) * scale
  if (!frameOf(unit, style) || rect.height <= length(style.fontSize) * pillLines) return []
  const inside = {
    top: rect.top + length(style.borderTopWidth),
    right: rect.right - length(style.borderRightWidth),
    bottom: rect.bottom - length(style.borderBottomWidth),
    left: rect.left + length(style.borderLeftWidth),
  }
  const found: {box: string; side: string; gap: number}[] = []
  for (const {element, rect: box, highlight} of boxes) {
    if (highlight) continue
    // Scrolled out of the card, or drawn outside it on purpose: not inside its frame at all.
    if (box.right <= inside.left || box.left >= inside.right || box.bottom <= inside.top || box.top >= inside.bottom) continue
    const gaps = {
      top: box.top - inside.top,
      right: inside.right - box.right,
      bottom: inside.bottom - box.bottom,
      left: box.left - inside.left,
    }
    const nearest = Object.entries(gaps).toSorted((a, b) => a[1] - b[1])[0]
    if (nearest && nearest[1] < touchingGap) {
      found.push({box: describe(element), side: nearest[0], gap: Math.round(nearest[1] * roughPxQuoteScale) / roughPxQuoteScale})
    }
  }
  return found
}
