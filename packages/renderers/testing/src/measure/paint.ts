// What an element paints, and whether it is visible.
import {pseudoPaints} from './pseudo.js'
import {appendCanonically, scaledValue, type ScaledMark, type Sink} from './ordered.js'
import {effectiveOpacity, type OpacityCache} from './opacity.js'
import {normalizeColors} from './colors.js'
import {stripeReading} from './stripe.js'
import {paintedAlpha} from '../constants.js'
import {drawnApart} from './apart.js'

export {effectiveOpacity, type OpacityCache} from './opacity.js'
export {canvasContext, colorAlpha, normalizeColors} from './colors.js'

// checks/comparison/support.ts names these, in this order, when a paint differs; keep the two lists together.
const paintProperties = [
  'color',
  'background-color',
  'background-image',
  'border-top-color',
  'border-right-color',
  'border-bottom-color',
  'border-left-color',
  'outline-style',
  'outline-color',
  'outline-width',
  'box-shadow',
  'fill',
  'stroke',
  'stroke-width',
  'stroke-dasharray',
  'filter',
  'text-decoration',
  'font-weight',
]

/** A size to the half pixel, as samples record boxes. */
const round = (value: number) => Math.round(value * 2) / 2

/** A text decoration as seen: none when its line is transparent. */
function decoration(style: CSSStyleDeclaration): string {
  const line = style.getPropertyValue('text-decoration-line')
  const color = normalizeColors(style.getPropertyValue('text-decoration-color'))
  return line === 'none' || /rgba\([^)]*, 0(?:\.00)?\)$/u.test(color) ? 'none' : `${line} ${color}`
}

/** Content only assistive technology perceives (`sr-only` and friends) is not painted. */
export function visuallyHidden(element: Element, style: CSSStyleDeclaration): boolean {
  const box = element.getBoundingClientRect()
  return (
    (box.width <= 1 && box.height <= 1 && style.overflow === 'hidden') ||
    style.clipPath.includes('inset(50%)') ||
    /rect\(0(?:px)?,? 0(?:px)?,? 0(?:px)?,? 0(?:px)?\)/u.test(style.getPropertyValue('clip'))
  )
}

export function visible(element: Element, cache?: OpacityCache): boolean {
  const box = element.getBoundingClientRect()
  return (
    (box.width > 0 || box.height > 0) &&
    getComputedStyle(element).visibility !== 'hidden' &&
    effectiveOpacity(element, cache) > paintedAlpha
  )
}

export function describe(element: Element): string {
  const id = element.getAttribute('data-entity-id')
  const classes = (element.getAttribute('class') ?? '').trim().split(/\s+/u).filter(Boolean).slice(0, 2)
  return `${element.tagName.toLowerCase()}${classes.map(name => `.${name}`).join('')}${id === null ? '' : `[data-entity-id="${id}"]`}`
}

/** A categorical part's colours, as `paintOf` records them: its background and fill. */
const categoricalColors = (style: CSSStyleDeclaration) =>
  ['background-color', 'fill'].map(name => normalizeColors(style.getPropertyValue(name))).join('|')

/**
 * Paint and visible text of an entity element and its parts, excluding nested entity elements; what each draws in its
 * `::before` and `::after` included. A part marked
 * `data-projections-category` paints a categorical colour: its fill and background, and its pseudo-elements', are
 * recorded by key instead (`key::before`, `key::after`). Generated text counts as text. An element with marks sized
 * by a shared scale (`data-projections-scale`) or a list in the union's order (`data-projections-order`) is read
 * again as it compares across revisions (`across`): each mark's sizes by scale, its size-bearing paint without its
 * lengths, and the list's items in a canonical order; so is one holding text about the view around it
 * (`data-projections-context`), which that reading leaves out, and a striped item (`data-projections-stripe`), whose
 * neutral surface it reads as `stripe`: the raised, subtle, or transparent background and any part's opaque
 * background the same as its own. The plain reading keeps the order, paint and context as drawn, for comparisons
 * within one revision. What the renderer draws of the entity in a layer apart from its element (`drawnApart`) is
 * read with it.
 */
export type {ScaledMark} from './ordered.js'

/** How an entity element reads across revisions (see `paintOf`). */
export interface AcrossRevisions {
  paint: string
  text: string
  scaled: ScaledMark[]
}

const marked = '[data-projections-scale], [data-projections-order], [data-projections-context], [data-projections-stripe]'

export function paintOf(
  element: Element,
  cache: OpacityCache = new Map(),
): {
  paint: string
  text: string
  categories: Record<string, string>
  across?: AcrossRevisions
} {
  const plain = read(element, false, ['data-entity-id'], cache)
  const across =
    element.matches(marked) || element.querySelector(marked)
      ? read(element, true, ['data-entity-id', 'data-projections-context'], cache)
      : undefined
  return {
    paint: plain.paint,
    text: plain.text,
    categories: plain.categories,
    ...(across
      ? {
          across: {
            paint: across.paint,
            text: across.text,
            scaled: across.scaled,
          },
        }
      : {}),
  }
}

/** The ground a heading drawn apart stands on, painted round its letters (`drawnApart`): not the heading's paint. */
const haloGround = 'pk-group-halo'

/** `element` read within one revision or across them (see `paintOf`), leaving out the parts marked with any of `skipped`. */
function read(
  element: Element,
  acrossRevisions: boolean,
  skipped: readonly string[],
  cache: OpacityCache,
): AcrossRevisions & {categories: Record<string, string>} {
  // Where a part's paint, text and scaled marks go: the sample's, or (in an ordered list) its item's, to sort.
  let sink: Sink = {paint: [], text: [], scaled: []}
  const sample = sink
  const categories: Record<string, string> = {}
  // Across revisions, a striped item's neutral surface reads as the stripe (`stripeReading`).
  const striped = stripeReading(element, acrossRevisions)
  const visit = (node: Element, root: boolean) => {
    const {paint, text} = sink
    // A nested entity is read as its own. What describes the view around the item rather than the item (the SDK's
    // `contextAttribute`) differs between views of one revision as what they show differs: it is read within one
    // revision, as it holds or changes there, but not across revisions, even when it is the element read.
    if (skipped.some(name => node.hasAttribute(name) && !(root && name === 'data-entity-id'))) return
    if (node.classList.contains(haloGround)) return
    // Tooltips, metadata and SVG definitions aren't painted themselves.
    if (
      [
        'title',
        'desc',
        'metadata',
        'script',
        'style',
        'template',
        'defs',
        'clipPath',
        'mask',
        'pattern',
        'linearGradient',
        'radialGradient',
        'symbol',
        'marker',
      ].includes(node.localName)
    ) {
      return
    }
    const opacity = effectiveOpacity(node, cache)
    if (opacity <= paintedAlpha) return
    const style = getComputedStyle(node)
    if (visuallyHidden(node, style)) return
    // A collapsed HTML part (a zero-height slot) paints nothing; SVG lines may be zero-height.
    const box = node.getBoundingClientRect()
    if (
      !root &&
      !(node instanceof SVGElement) &&
      (box.width === 0 || box.height === 0) &&
      (!node.children.length || style.overflow !== 'visible')
    ) {
      return
    }
    if (style.visibility !== 'hidden') {
      const category = node.getAttribute('data-projections-category')
      const categorical = (name: string) => category !== null && (name === 'background-color' || name === 'fill')
      const scale = acrossRevisions ? node.getAttribute('data-projections-scale') : null
      // A mark sized by a shared scale draws its value in its box, a gradient's stops or a ring's dash: across
      // revisions those are recorded by scale, for the endpoint checks to compare by one factor per scale.
      const mark: ScaledMark | undefined = scale === null ? undefined : {scale, size: [round(box.width), round(box.height)], lengths: []}
      if (mark) sink.scaled.push(mark)
      const scaled = (property: string, value: string) => {
        if (!mark) return value
        const taken = scaledValue(property, value)
        mark.lengths.push(...taken.lengths.map(round))
        return taken.paint
      }
      // Categorical text (a name in its category's color) keeps a color of its own, apart from its category's fill.
      if (category !== null) categories[node instanceof SVGTextContentElement ? `${category}::text` : category] = categoricalColors(style)
      const valueOf = (property: string, painted: CSSStyleDeclaration, own: boolean) => {
        if (categorical(property)) return `category(${category})`
        if (property === 'text-decoration') return decoration(painted)
        const value = normalizeColors(painted.getPropertyValue(property))
        if (own && striped(node, property, value)) return 'stripe'
        return scaled(property, value)
      }
      const line = (name: string, painted: CSSStyleDeclaration, alpha: number, own = true) =>
        `${name}:${paintProperties.map(property => valueOf(property, painted, own)).join('|')}|${alpha.toFixed(2)}`
      paint.push(line(node.tagName, style, opacity))
      // What it draws in its `::before` and `::after` (an overlaid edge, a stripe, a marker) is its paint too.
      if (!(node instanceof SVGElement)) {
        for (const {pseudo, painted, alpha, generated} of pseudoPaints(node, opacity)) {
          paint.push(line(`${node.tagName}-${pseudo}`, painted, alpha, false))
          if (category !== null) categories[`${category}::${pseudo}`] = categoricalColors(painted)
          if (generated) text.push(generated)
        }
      }
      for (const child of node.childNodes) {
        if (child.nodeType === Node.TEXT_NODE && child.textContent?.trim()) text.push(child.textContent.trim())
      }
    }
    if (!acrossRevisions || !node.hasAttribute('data-projections-order')) {
      for (const child of node.children) visit(child, false)
      return
    }
    // A list in the union's order (`data-projections-order`): its items are read in a canonical order, so the same
    // items read the same whichever revision's order they stand in.
    const outer = sink
    const items = [...node.children].map(child => {
      sink = {paint: [], text: [], scaled: []}
      visit(child, false)
      return sink
    })
    sink = outer
    appendCanonically(sink, items)
  }
  visit(element, true)
  const {labels, categorical} = drawnApart(element)
  for (const label of labels) visit(label, false)
  // A part painted in its category elsewhere gives that category's colour; its paint and text are the layout's.
  sink = {paint: [], text: [], scaled: []}
  for (const part of categorical) visit(part, false)
  return {
    paint: sample.paint.join(';'),
    text: sample.text.join(' '),
    categories,
    scaled: sample.scaled,
  }
}

export const px = (value: string) => Number.parseFloat(value) || 0
