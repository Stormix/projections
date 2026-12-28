// The annotation badges: one button per annotated item, in an overlay outside the renderer's root, straddling a corner
// of the item where it is visible.
import type {AnchorRect, AnnotationMark} from '../protocol.js'
import {annotationAnchorAttribute, annotationAnchors, annotationAttribute, toggle, type AnnotationAnchor} from './attributes.js'
import {badgeStyle} from './badge-style.js'
import {clipRect} from './geometry.js'
import {annotationName, itemName} from './names.js'
import {badgeCountLimit, badgeGap, badgeOverhang, scopeIdLength, scopeIdRadix} from '../constants.js'
import type {BadgeAnchor} from './entities.js'

interface Badge {
  button: HTMLButtonElement
  mark: AnnotationMark
  /** The item element the accessible name was taken from. */
  named: Element | null
}

export interface BadgeOverlayOptions {
  view: Window
  document: Document
  /** The host's marks, by item; the badges follow them on `update`. */
  marks: ReadonlyMap<string, AnnotationMark>
  /** The item an event target belongs to in the renderer, if any. */
  entityOf: (target: EventTarget | null) => string | null
  /** The person activated the badge of an annotated item. */
  activate: (id: string) => void
  /** The person points at or focuses a badge (its item's ID), or leaves the badges and items (`null`). */
  hover: (id: string | null) => void
}

export interface BadgeOverlay {
  /** Whether a node is the overlay or inside it. */
  contains: (node: Node | null) => boolean
  /** Adds, updates and removes badges to match the marks. */
  update: () => void
  /** Shows the badges of the items visible at `annotated`, positioned on them, and hides the rest. */
  place: (annotated: Map<string, BadgeAnchor>) => void
  /** Releases the overlay, its listeners' targets and its stylesheet. */
  dispose: () => void
}

/** A badge to place: the visible rectangle of its item, its own size, the corner it straddles and where it must stay. */
export interface BadgeSpot {
  rect: AnchorRect
  size: {width: number; height: number}
  corner: AnnotationAnchor
  bounds: AnchorRect
}

/**
 * Where badges go, in CSS px: each straddling `corner` of its item's rectangle and kept inside its `bounds`. Badges at
 * the same corner of the same rectangle (one element's own item and its aliases) line up side by side along the
 * corner's edge into the item, `badgeGap` apart, and are kept inside their bounds as one strip, so they never overlap.
 */
export function badgePositions(spots: readonly BadgeSpot[]): {left: number; top: number}[] {
  const taken = new Map<string, number>()
  const wanted = spots.map(spot => {
    const {rect, size, corner} = spot
    const key = `${corner} ${rect.x} ${rect.y} ${rect.width} ${rect.height}`
    const shift = taken.get(key) ?? 0
    taken.set(key, shift + size.width + badgeGap)
    const x = corner.endsWith('left')
      ? rect.x - size.width * badgeOverhang + shift
      : rect.x + rect.width - size.width * (1 - badgeOverhang) - shift
    const y = corner.startsWith('top') ? rect.y - size.height * badgeOverhang : rect.y + rect.height - size.height * (1 - badgeOverhang)
    return {spot, key, x, y}
  })
  // Each strip of badges at one corner, from its leftmost badge's left side to its rightmost's right side.
  const strips = new Map<string, {left: number; right: number}>()
  for (const {spot, key, x} of wanted) {
    const strip = strips.get(key) ?? {left: Infinity, right: -Infinity}
    strips.set(key, {left: Math.min(strip.left, x), right: Math.max(strip.right, x + spot.size.width)})
  }
  return wanted.map(({spot, key, x, y}) => {
    const {size, bounds} = spot
    const strip = strips.get(key) ?? {left: x, right: x + size.width}
    const left = Math.max(bounds.x, Math.min(bounds.x + bounds.width - (strip.right - strip.left), strip.left))
    return {
      left: Math.round(x + left - strip.left),
      top: Math.round(Math.max(bounds.y, Math.min(bounds.y + bounds.height - size.height, y))),
    }
  })
}

/** The corner an item's badge straddles (its renderer's `annotationAnchorAttribute`, else top left). */
function cornerOf(element: Element | undefined): AnnotationAnchor {
  const anchor = element?.closest(`[${annotationAnchorAttribute}]`)?.getAttribute(annotationAnchorAttribute)
  return annotationAnchors.includes(anchor as AnnotationAnchor) ? (anchor as AnnotationAnchor) : 'top-left'
}

/** The text a badge shows: its count, capped at `99+`, or nothing (a dot). */
function countText(mark: AnnotationMark): string {
  if (mark.count === undefined || mark.count === 0) return ''
  return mark.count > badgeCountLimit ? `${badgeCountLimit}+` : String(mark.count)
}

/** Shows `badge` when its item is visible at a rectangle in `annotated`; returns that rectangle. */
function showBadge(badge: Badge, rect: AnchorRect | undefined): rect is AnchorRect {
  const hidden = !rect
  if (badge.button.hidden !== hidden) badge.button.hidden = hidden
  return !hidden
}

const badgeId = (target: EventTarget | null) =>
  target instanceof Element ? (target.closest(`[${annotationAttribute}]`)?.getAttribute(annotationAttribute) ?? null) : null

/** The annotation badges for one controller, in an overlay it creates on first use. */
export function createBadgeOverlay(options: BadgeOverlayOptions): BadgeOverlay {
  const {view, document, marks} = options
  const badges = new Map<string, Badge>()
  const scope = `projections-annotations-${Math.random()
    .toString(scopeIdRadix)
    .slice(2, 2 + scopeIdLength)}`
  let overlay: HTMLDivElement | null = null
  let stylesheet: HTMLStyleElement | null = null

  function onClick(event: MouseEvent) {
    const id = badgeId(event.target)
    if (!id || !marks.has(id)) return
    event.preventDefault()
    event.stopPropagation()
    options.activate(id)
  }
  function onOver(event: Event) {
    const id = badgeId(event.target)
    if (id) options.hover(id)
  }
  const onLeave = () => options.hover(null)
  function onOut(event: FocusEvent) {
    if (!badgeId(event.relatedTarget) && !options.entityOf(event.relatedTarget)) options.hover(null)
  }

  function ensureOverlay(): HTMLDivElement {
    if (overlay) return overlay
    stylesheet = document.createElement('style')
    stylesheet.textContent = badgeStyle(scope)
    document.head.append(stylesheet)
    overlay = document.createElement('div')
    overlay.className = scope
    // Host chrome drawn on the host's behalf; renderer checks don't hold it to the renderer's styling rules.
    overlay.setAttribute('data-projections-host-overlay', '')
    overlay.addEventListener('click', onClick)
    overlay.addEventListener('pointerover', onOver)
    overlay.addEventListener('pointerleave', onLeave)
    overlay.addEventListener('focusin', onOver)
    overlay.addEventListener('focusout', onOut)
    document.body.append(overlay)
    return overlay
  }

  function badgeFor(mark: AnnotationMark): Badge {
    const existing = badges.get(mark.id)
    if (existing) return existing
    const button = document.createElement('button')
    button.type = 'button'
    button.hidden = true
    button.setAttribute(annotationAttribute, mark.id)
    const badge = {button, mark, named: null}
    badges.set(mark.id, badge)
    return badge
  }

  /**
   * Names each shown badge from its mark and the accessible name of the item's element it sits on (a rewired
   * relationship's other route names its own ends), when either changed.
   */
  function name(shown: [Badge, BadgeAnchor][]) {
    for (const [badge, {element}] of shown) {
      if (badge.named === element && badge.button.hasAttribute('aria-label')) continue
      badge.named = element
      const label = annotationName(badge.mark, itemName(element))
      badge.button.setAttribute('aria-label', label)
      badge.button.title = label
    }
  }

  return {
    contains: node => !!overlay && !!node && overlay.contains(node),
    update() {
      for (const [id, badge] of badges) {
        if (marks.has(id)) continue
        badge.button.remove()
        badges.delete(id)
      }
      if (!marks.size) return
      const container = ensureOverlay()
      for (const mark of marks.values()) {
        const badge = badgeFor(mark)
        const {button} = badge
        badge.mark = mark
        badge.named = null
        button.dataset.tone = mark.tone ?? 'neutral'
        button.dataset.shape = mark.shape ?? 'round'
        const count = countText(mark)
        if (button.textContent !== count) button.textContent = count
        toggle(button, 'data-dot', !count)
        // Moving a badge would take focus from it, so only new ones are inserted.
        if (!button.isConnected) container.append(button)
      }
    },
    place(annotated) {
      const shown: [Badge, BadgeAnchor][] = []
      for (const [id, badge] of badges) {
        const anchor = annotated.get(id)
        showBadge(badge, anchor?.rect)
        if (anchor) shown.push([badge, anchor])
      }
      // Write names first and read sizes after, so layout is computed once.
      name(shown)
      // Straddle the item's corner (top-left unless the renderer names another, so it doesn't cover the kit's change
      // markers at the top right), and stay inside the item's clipping containers and the viewport.
      // Each takes its corner and clipping from the element its point is in (a rewired relationship's other route).
      const spots = shown.map(([badge, {rect, element}]): BadgeSpot => ({
        rect,
        size: {width: badge.button.offsetWidth, height: badge.button.offsetHeight},
        corner: cornerOf(element),
        bounds: clipRect(view, element) ?? {x: 0, y: 0, width: view.innerWidth, height: view.innerHeight},
      }))
      badgePositions(spots).forEach((position, index) => {
        const button = shown[index]?.[0].button
        const left = `${position.left}px`,
          top = `${position.top}px`
        // eslint-disable-next-line logical/inline-styles -- layout coordinates: each badge is placed at the pixel position measured for it
        if (button && button.style.left !== left) button.style.left = left
        // eslint-disable-next-line logical/inline-styles -- layout coordinates: each badge is placed at the pixel position measured for it
        if (button && button.style.top !== top) button.style.top = top
      })
    },
    dispose() {
      overlay?.remove()
      stylesheet?.remove()
      badges.clear()
    },
  }
}
