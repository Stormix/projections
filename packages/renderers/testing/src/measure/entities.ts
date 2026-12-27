// Entities as drawn: samples, texts, fonts, the content's top and legends.
import type {ContentTop, EntityLabels, EntitySample, EntityText, IdentifierMeasurement} from '../types.js'
import {canvasContext, visuallyHidden, effectiveOpacity, visible, describe, paintOf, type OpacityCache} from './paint.js'
import {hiddenWithin, outOfViewStatus} from './in-view.js'
import {opacityQuoteScale, proportionalReported, quotedWords, roughPxQuoteScale, stagePadding} from '../constants.js'
import {offSystem} from './off-system.js'

/** Every visible entity element, as painted. */
export function entitySamples(root: Element = document.body): EntitySample[] {
  const seen = new Map<string, number>()
  const samples: EntitySample[] = []
  // Read in one go, changing nothing: each element's opacity is read once.
  const opacities: OpacityCache = new Map()
  const scrolls: ScrollCache = new Map()
  for (const element of root.querySelectorAll('[data-entity-id]')) {
    if (!visible(element, opacities)) continue
    const id = element.getAttribute('data-entity-id') ?? ''
    const count = seen.get(id) ?? 0
    seen.set(id, count + 1)
    const box = element.getBoundingClientRect()
    const round = (value: number) => Math.round(value * 2) / 2
    samples.push({
      key: count ? `${id}#${count}` : id,
      id,
      box: [round(box.left), round(box.top), round(box.width), round(box.height)],
      placed: placedAt(element, box, scrolls),
      opacity: Math.round(effectiveOpacity(element, opacities) * opacityQuoteScale) / opacityQuoteScale,
      ...paintOf(element, opacities),
      status: statusTexts(element, opacities),
      parts: [...new Set([...element.querySelectorAll('[data-entity-id]')].map(part => part.getAttribute('data-entity-id')!))],
      aliases: aliasesOf(element),
      ...unionFormOf(element),
    })
  }
  return samples
}

/** How far each element and those around it are scrolled, summed, by element: read once per sampling. */
type ScrollCache = Map<Element, [number, number]>

/** How far `element` and every element around it are scrolled, summed: across, then down. */
function scrolledWithin(element: Element | null, cache: ScrollCache): [number, number] {
  if (!element) return [0, 0]
  const known = cache.get(element)
  if (known) return known
  const [x, y] = scrolledWithin(element.parentElement, cache)
  const sum: [number, number] = [x + element.scrollLeft, y + element.scrollTop]
  cache.set(element, sum)
  return sum
}

/** Where a box's corner sits in what scrolls around its element: with the scroll of every element around it added back. */
function placedAt(element: Element, box: DOMRect, cache: ScrollCache): [number, number] {
  const [x, y] = scrolledWithin(element.parentElement, cache)
  return [Math.round((box.left + x) * 2) / 2, Math.round((box.top + y) * 2) / 2]
}

/** Why an element, or the unit around it, is drawn in a form both revisions share (the kit's `unionFormMark`). */
function unionFormOf(element: Element): {unionForm?: string} {
  const reason = element.closest('[data-projections-union-form]')?.getAttribute('data-projections-union-form')
  return reason ? {unionForm: reason} : {}
}

/** An element's `data-entity-aliases`, the SDK's JSON array of IDs; none when absent or unreadable. */
function aliasesOf(element: Element): string[] {
  try {
    const aliases: unknown = JSON.parse(element.getAttribute('data-entity-aliases') ?? '[]')
    return Array.isArray(aliases) ? aliases.filter((alias): alias is string => typeof alias === 'string') : []
  } catch {
    return []
  }
}

/** Parts that state a change's status: the kit's status words (`data-change-status`), badges, status lines and tabs. */
const statusMarks = '[data-change-status], .badge, .pk-status-text, .pk-status-tab, .pk-svg-status, .pk-change-status'

/**
 * The visible text of each status part of an entity element, outermost parts only and not its nested entities'. The
 * element itself is never one, whatever its class: its text is its name; nor is a nested entity.
 */
function statusTexts(element: Element, opacities: OpacityCache): string[] {
  return statusParts(element)
    .map(part => paintOf(part, opacities).text)
    .filter(text => text !== '')
}

/** An entity element's status parts, outermost only and not its nested entities', that aren't for assistive technology. */
function statusParts(element: Element): Element[] {
  return [...element.querySelectorAll(statusMarks)].filter(
    part =>
      !part.hasAttribute('data-entity-id') &&
      part.parentElement?.closest(`${statusMarks}, [data-entity-id]`) === element &&
      !hiddenWithin(part, element),
  )
}

/**
 * IDs of visible entities: nested ones (parts) first, then units. `selectable` leaves out those that are their own
 * action (`data-projections-action`), such as a fold that presents the items it folds and opens them when activated.
 */
export function visibleEntities(root: Element = document.body, selectable = false): string[] {
  const all = [...root.querySelectorAll('[data-entity-id]')].filter(
    element => visible(element) && !(selectable && element.closest('[data-projections-action]')),
  )
  const nested = all.filter(element => element.parentElement?.closest('[data-entity-id]'))
  return [...new Set([...nested, ...all].map(element => element.getAttribute('data-entity-id')!))]
}

/**
 * Visible identifier elements (`data-projections-identifier`) and those whose
 * computed font isn't monospace. A font is monospace when narrow and wide
 * glyphs measure the same in it, so the check needs no list of font names.
 * They are measured unhinted (`geometricPrecision`): an engine that grid-fits
 * an unhinted font without subpixel positioning, such as headless Chromium on
 * Linux, rounds each glyph's advance its own way, a pixel either side.
 */
export function identifierFonts(root: Element = document.body): IdentifierMeasurement {
  const context = canvasContext()
  const proportional: string[] = []
  let count = 0
  const rendering = context?.textRendering
  if (context) context.textRendering = 'geometricPrecision'
  const exempt = offSystem(root)
  for (const element of root.querySelectorAll('[data-projections-identifier]')) {
    if (exempt(element) || !visible(element) || !element.textContent.trim()) continue
    count++
    const style = getComputedStyle(element)
    if (!context) continue
    context.font = `${style.fontStyle} ${style.fontWeight} 40px ${style.fontFamily}`
    const narrow = context.measureText('iiiiiiiiii').width,
      wide = context.measureText('MMMMMMMMMM').width
    if (Math.abs(narrow - wide) > 1 && proportional.length < proportionalReported) {
      proportional.push(`${describe(element)} "${element.textContent.trim().slice(0, quotedWords)}" is in ${style.fontFamily}`)
    }
  }
  if (context && rendering) context.textRendering = rendering
  return {count, proportional}
}

/**
 * Where the renderer's content starts: the top of its first visible entity
 * (`data-entity-id`), outermost SVG canvas, or region it marks as content
 * (`data-projections-content`, for content that isn't an entity, such as an
 * axis, a table head or a plan's summary). A zoomable canvas (`data-zoom`)
 * counts as a whole: it opens fitted (or at the text floor) and centres its drawing, so what it draws
 * may start below its top. Anything a renderer draws above that, such as a
 * title, schema or counts header, pushes it down. It may start the stage padding below the top, or the host's `stage-inset-top` where that is more (`allowance`).
 */
export function contentTop(root: Element = document.body): ContentTop {
  const tokens = getComputedStyle(document.documentElement)
  const inset = Number.parseFloat(tokens.getPropertyValue('--projections-stage-inset'))
  const overlaid = Number.parseFloat(tokens.getPropertyValue('--projections-stage-inset-top'))
  const allowance = Math.max(Number.isFinite(inset) && inset >= 0 ? inset : stagePadding, Number.isFinite(overlaid) ? overlaid : 0)
  let best: ContentTop = {top: Infinity, element: 'nothing', allowance}
  for (const element of root.querySelectorAll('[data-entity-id], svg, [data-projections-content], [data-zoom]')) {
    if (element instanceof SVGSVGElement && element.parentElement?.closest('svg')) continue
    if (!element.matches('[data-zoom]') && element.parentElement?.closest('[data-zoom]')) continue
    if (!visible(element) || visuallyHidden(element, getComputedStyle(element))) continue
    const box = element.getBoundingClientRect()
    if (box.height < 1 || box.width < 1) continue
    if (box.top < best.top) best = {top: Math.round(box.top * roughPxQuoteScale) / roughPxQuoteScale, element: describe(element), allowance}
  }
  return best
}

/**
 * The text of each status part `element` marks as its own (`data-change-status`), or its `aria-label`; not its nested
 * entities', and not an unchanged part (a badge's `Unchanged`), which states no change.
 */
function markedStatus(element: Element): string[] {
  return [...element.querySelectorAll('[data-change-status]:not([data-change-status="unchanged"])')]
    .filter(part => part.parentElement?.closest('[data-entity-id]') === element)
    .map(part => {
      const text = part.textContent.trim()
      return text === '' ? (part.getAttribute('aria-label')?.trim() ?? '') : text
    })
    .filter(text => text !== '')
}

/**
 * Every entity element's text, `aria-label`s and `title`s (its own and its descendants'), whether painted or not, and
 * its status words drawn out of view, its name read by its labels in `names` (by ID, see `outOfViewStatus`), and the
 * text of the status parts it marks (`data-change-status`).
 */
export function entityTexts(root: Element = document.body, names: EntityLabels = {}): EntityText[] {
  return [...root.querySelectorAll('[data-entity-id]')].map(element => {
    // Text nodes one by one, so adjacent words (a name and its badge) stay separate.
    const words: string[] = []
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.textContent?.trim()) words.push(node.textContent.trim())
    const labels = [element, ...element.querySelectorAll('*')].flatMap(node => [
      node.getAttribute('aria-label'),
      node.getAttribute('title'),
    ])
    const id = element.getAttribute('data-entity-id') ?? ''
    const outOfView = outOfViewStatus(element, statusParts(element), (Object.hasOwn(names, id) ? names[id] : undefined) ?? [])
    const marked = markedStatus(element)
    return {
      id,
      text: [...labels.filter(Boolean), ...words].join(' '),
      ...(outOfView.length ? {outOfView} : {}),
      ...(marked.length ? {marked} : {}),
    }
  })
}

/**
 * Visible legends the renderer draws in its own frame: `data-projections-legend`, `.kind-legend`, or a region labelled
 * as a legend. An entity is content, never a legend, even when its name says legend (a file `legend.ts`).
 */
export function legends(): string[] {
  return [...document.querySelectorAll('[data-projections-legend], .kind-legend, [aria-label]')]
    .filter(
      element =>
        element.matches('[data-projections-legend], .kind-legend') ||
        (/legend/iu.test(element.getAttribute('aria-label') ?? '') && !element.closest('[data-entity-id]')),
    )
    .filter(element => !element.parentElement?.closest('[data-projections-legend], .kind-legend'))
    .filter(element => visible(element))
    .map(describe)
}
