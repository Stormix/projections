// What a change of scope takes off the page, drawn leaving: the browser has already removed it when the glide plays, so
// each block the new view drops is drawn again as a ghost, where the old view had it, fading out (`departureFrames`).
// A ghost is the block's own elements, copied, under copies of what it sat in as the old view drew it (`display:
// contents`, so the page's styles still reach it), among hidden stand-ins for its old siblings, clipped as it was, and
// each of its own blocks placed where the old view had it, so it looks as it did.
/* eslint-disable logical/inline-styles -- layout coordinates: each ghost is placed at the pixel position the old view measured. */
import {departureFrames, type GlideBox} from '../scope-glide.js'
import {clipOf, clipTo, type MaskAt} from './ghost-clips.js'
import {becameHidden, visibleHolder} from './glide-blocks.js'
import {ghostLayerStyle, glideGhostIdPrefix, glideGhostLimit} from '../constants/glide-ghosts.js'

/** What a ghost needs of the old view (`GlideCapture`). */
export interface GhostCapture {
  boxes: ReadonlyMap<Element, GlideBox>
  parents: ReadonlyMap<Element, Element>
  children: ReadonlyMap<Element, readonly Element[]>
  attributes: ReadonlyMap<Element, readonly (readonly [name: string, value: string])[]>
  clips: ReadonlySet<Element>
  opacities: ReadonlyMap<Element, number>
}

/** A ghost drawn, and its frames over the change: as `departureFrames`, `x` and `y` from where it was, on screen. */
export interface Ghost {
  element: Element
  /** As `departureFrames`, with where its mask is in each, where it is clipped as it moves (`MaskAt`). */
  frames: {offset: number; x: number; y: number; opacity: number; maskPosition?: string}[]
}

/** Attributes a ghost doesn't copy: an element's `id` is its own, and a copy isn't focused, announced or selected. */
const uncopied = new Set(['id', 'tabindex', 'role', 'aria-label', 'aria-labelledby', 'aria-describedby', 'data-entity-aliases'])

/** The nearest block `element` sat in that draws a box: through any between that draws none (`display: contents`). */
function boxedHolder(captured: GhostCapture, element: Element): Element | undefined {
  let holder = captured.parents.get(element)
  while (holder && !captured.boxes.has(holder) && captured.parents.has(holder)) holder = captured.parents.get(holder)
  return holder
}

/**
 * The blocks the old view drew that the new one doesn't (`captured`): each removed from the page while the nearest
 * block it sat in that draws a box stays, outermost first, up to `glideGhostLimit`, those in `view` first. One whose
 * holder left too is drawn with it.
 */
export function departedBlocks(captured: GhostCapture, view?: {width: number; height: number}): Element[] {
  const departed = [...captured.boxes.keys()].filter(
    element => (!element.isConnected || becameHidden(element, captured.attributes)) && visibleHolder(boxedHolder(captured, element)),
  )
  if (departed.length <= glideGhostLimit || !view) return departed.slice(0, glideGhostLimit)
  // Past the limit, those in view first: one out of view going at once is seen by no one.
  const seen = (element: Element) => {
    const box = captured.boxes.get(element)
    return box !== undefined && box.x < view.width && box.x + box.width > 0 && box.y < view.height && box.y + box.height > 0
  }
  return [...departed.filter(seen), ...departed.filter(element => !seen(element))].slice(0, glideGhostLimit)
}

/**
 * A layer to draw ghosts in under `root`, standing in for it: its tag and classes as the old view drew it (`captured`),
 * so styles that read the root by
 * them (`.page > .row`) still reach a ghost row in it, but none of its other attributes, which may name it to the host
 * or a check (`data-renderer`); drawing nothing itself, taking no room or pointer, hidden from assistive technology.
 */
export function layerOf(root: Element, captured: Pick<GhostCapture, 'attributes'>): HTMLElement | SVGElement {
  const layer = root.ownerDocument.createElementNS(root.namespaceURI, root.localName)
  // As the old view drew the root: the new scope may have changed its classes since.
  const was = captured.attributes.get(root)?.find(([name]) => name === 'class')
  const classes = was ? was[1] : root.getAttribute('class')
  if (classes) layer.setAttribute('class', classes)
  layer.setAttribute('aria-hidden', 'true')
  if (!(layer instanceof HTMLElement || layer instanceof SVGElement)) {
    throw new TypeError(`A ${root.localName} can't hold a scope switch's ghosts`)
  }
  layer.setAttribute('style', ghostLayerStyle)
  return layer
}

/** A shallow copy of `element` as the old view drew it (`captured`), with `style` after its own. */
function copyOf(element: Element, captured: GhostCapture, style: string): Element {
  const copy = element.ownerDocument.createElementNS(element.namespaceURI, element.localName)
  const attributes = captured.attributes.get(element) ?? [...element.attributes].map(({name, value}) => [name, value] as const)
  for (const [name, value] of attributes) if (!uncopied.has(name)) copy.setAttribute(name, value)
  copy.setAttribute('style', `${copy.getAttribute('style') ?? ''};${style}`)
  return copy
}

/**
 * Copies of what ghosts sit in, as the old view drew it: each block's copy draws no box (`display: contents`), so the
 * page's styles reach what it holds, and holds hidden stand-ins for each of its old blocks, with their attributes, in
 * their order, so styles that read a ghost's place among its siblings (`:nth-child(even of .row)`) read it as they did.
 * A ghost, or a copy of a block it sits in, takes its stand-in's place. Built once for all the ghosts of a change.
 */
class GhostFrames {
  private readonly captured: GhostCapture
  private readonly copies = new Map<Element, Element>()
  private readonly standIns = new Map<Element, Element>()

  constructor(captured: GhostCapture, root: Element, layer: Element) {
    this.captured = captured
    this.copies.set(root, layer)
    this.fill(layer, root)
  }

  /** The copy `element`'s ghost goes in: the copy of the block it sat in, made with those it sat in, if not made yet. */
  holder(element: Element): Element | undefined {
    const parent = this.captured.parents.get(element)
    return parent && this.copy(parent)
  }

  /** Puts `copy` where `original` sat in `holder`: in its stand-in's place. */
  seat(holder: Element, original: Element, copy: Element): void {
    const standIn = this.standIns.get(original)
    if (standIn) standIn.replaceWith(copy)
    else holder.appendChild(copy)
  }

  private copy(element: Element): Element | undefined {
    const made = this.copies.get(element)
    if (made) return made
    const holder = this.holder(element)
    if (!holder) return undefined
    const copy = copyOf(element, this.captured, 'display:contents')
    this.seat(holder, element, copy)
    this.copies.set(element, copy)
    this.fill(copy, element)
    return copy
  }

  private fill(copy: Element, element: Element): void {
    for (const child of this.captured.children.get(element) ?? []) {
      const standIn = copyOf(child, this.captured, 'display:none')
      // A placeholder for its place, not the item: nothing finds it as one.
      standIn.removeAttribute('data-entity-id')
      copy.appendChild(standIn)
      this.standIns.set(child, standIn)
    }
  }
}

let ghostIds = 0

/** `value` with each reference to an ID `fresh` renames (`#id`, `url(#id)`) pointed at the new ID. */
function renamed(value: string, fresh: ReadonlyMap<string, string>): string {
  return value.replaceAll(/#([^\s"')]+)/gu, (whole, id: string) => {
    const name = fresh.get(id)
    return name === undefined ? whole : `#${name}`
  })
}

/**
 * Every element under `element`, it included, without what is not its own or makes it focusable. An ID that something
 * in the copy refers to (an SVG `textPath`'s arc, a mask, a clip) is renamed, fresh, with each reference to it, so the
 * copy draws as the block did; every other ID goes.
 */
function strip(element: Element): void {
  const all = [element, ...element.querySelectorAll('*')]
  const ids = new Set(all.flatMap(each => each.getAttribute('id') ?? []))
  const fresh = new Map<string, string>()
  for (const each of all) {
    for (const {value} of each.attributes) {
      for (const [, id] of value.matchAll(/#([^\s"')]+)/gu)) {
        if (id && ids.has(id) && !fresh.has(id)) fresh.set(id, `${glideGhostIdPrefix}${(ghostIds += 1)}`)
      }
    }
  }
  for (const each of all) {
    const id = each.getAttribute('id')
    for (const name of uncopied) each.removeAttribute(name)
    const name = id === null ? undefined : fresh.get(id)
    if (name !== undefined) each.setAttribute('id', name)
    if (!fresh.size) continue
    for (const {name: attribute, value} of each.attributes) {
      if (attribute !== 'id' && value.includes('#')) each.setAttribute(attribute, renamed(value, fresh))
    }
  }
}

/** A copy placed, the box it is drawn at on screen, and how much larger than its own px what it sits in is drawn. */
type Placed = readonly [element: HTMLElement | SVGElement, box: GlideBox, unit: {x: number; y: number}]

/** Where a ghost is drawn from: its layer's top left on screen, and how much larger than its layout the layer is drawn. */
interface Ground {
  origin: {x: number; y: number}
  scale: {x: number; y: number}
}

/** Places `element` at `box`, on screen, as drawn in a layer at `ground`. */
function place(element: HTMLElement | SVGElement, box: GlideBox, {origin, scale}: Ground): void {
  Object.assign(element.style, {
    position: 'absolute',
    left: `${(box.x - origin.x) / scale.x}px`,
    top: `${(box.y - origin.y) / scale.y}px`,
    width: `${box.width / scale.x}px`,
    height: `${box.height / scale.y}px`,
    margin: '0',
    boxSizing: 'border-box',
  })
}

/**
 * Draws each copy placed (`placed`) that its own transform draws at another size than its box at that box: its box
 * was measured with the transform, which the copy keeps. Resized, then moved by its offset on screen in the px of what
 * it sits in (`unit`, how much larger than them it is drawn), all copies at once each time.
 */
function untransform(placed: readonly Placed[]): void {
  const skewed = placed.filter(([element]) => getComputedStyle(element).transform !== 'none')
  const drawn = skewed.map(([element]) => element.getBoundingClientRect())
  skewed.forEach(([element, box], index) => {
    const {width, height} = drawn[index] ?? box
    if (width > 0) element.style.width = `${Number.parseFloat(element.style.width) * (box.width / width)}px`
    if (height > 0) element.style.height = `${Number.parseFloat(element.style.height) * (box.height / height)}px`
  })
  const resized = skewed.map(([element]) => element.getBoundingClientRect())
  skewed.forEach(([element, box, unit], index) => {
    const at = resized[index]
    if (!at) return
    element.style.left = `${Number.parseFloat(element.style.left) + (box.x - at.x) / unit.x}px`
    element.style.top = `${Number.parseFloat(element.style.top) + (box.y - at.y) / unit.y}px`
  })
}

/** Whether `element` holds text of its own, beside its child elements: then they flow with it, as they did. */
const holdsText = (element: Element) =>
  [...element.childNodes].some(node => node.nodeType === Node.TEXT_NODE && (node.textContent?.trim() ?? '') !== '')

const placeable = (element: Node | undefined): element is HTMLElement | SVGElement =>
  element instanceof HTMLElement || element instanceof SVGElement

/**
 * Copies `element` into the copy of what it sat in (`frames`), in its place among its siblings, clipped as it was, and
 * places it where the old view had it. Returns the copy and its box.
 */
function copyBlock(
  element: Element,
  was: GlideBox,
  frames: GhostFrames,
  captured: GhostCapture,
  ground: Ground,
  moves: boolean,
): [HTMLElement | SVGElement, MaskAt | undefined] | undefined {
  const holder = frames.holder(element)
  if (!holder) return undefined
  const ghost = element.cloneNode(true)
  if (!placeable(ghost)) return undefined
  if (becameHidden(element, captured.attributes)) ghost.removeAttribute('hidden')
  strip(ghost)
  ghost.setAttribute('aria-hidden', 'true')
  ghost.setAttribute('inert', '')
  frames.seat(holder, element, ghost)
  place(ghost, was, ground)
  const clip = clipOf(element, captured)
  if (!clip) return [ghost, undefined]
  // How far what made the clip has moved, as the page now draws it: the clip moves with it.
  const [then, now] = [captured.boxes.get(clip.holder), clip.holder.isConnected ? clip.holder.getBoundingClientRect() : undefined]
  const moved = moves && then && now ? {x: now.x - then.x, y: now.y - then.y} : undefined
  return [ghost, clipTo(ghost, was, clip.box, ground.scale, moves ? (moved ?? {x: 0, y: 0}) : undefined)]
}

/** `element`'s own transform, about its origin, in its own px: identity when it has none. */
function ownTransform(element: Element): DOMMatrix {
  const style = getComputedStyle(element)
  if (style.transform === 'none' || style.transform === '') return new DOMMatrix()
  const [x = 0, y = 0] = style.transformOrigin.split(' ').map(Number.parseFloat)
  return new DOMMatrix().translate(x, y).multiply(new DOMMatrix(style.transform)).translate(-x, -y)
}

/**
 * Places the copies of `element`'s own blocks in its ghost (`ghost`, already drawn where it was) where the old view had
 * them, so a row of a grid or a table keeps its cells' places: each box, measured on screen through the ghost's own
 * transform, read back into the ghost's own px inside its border. Returns them, each with its box and how much larger
 * than their own px they are drawn.
 */
function placeChildren(ghost: HTMLElement | SVGElement, element: Element, captured: GhostCapture, ground: Ground): Placed[] {
  const style = getComputedStyle(ghost)
  const inverse = ownTransform(ghost).inverse()
  const [left, top] = [Number.parseFloat(ghost.style.left), Number.parseFloat(ghost.style.top)]
  const [borderLeft, borderTop] = [Number.parseFloat(style.borderLeftWidth || '0'), Number.parseFloat(style.borderTopWidth || '0')]
  const local = (x: number, y: number) =>
    inverse.transformPoint(new DOMPoint((x - ground.origin.x) / ground.scale.x - left, (y - ground.origin.y) / ground.scale.y - top))
  const drawn = ownTransform(ghost)
  const unit = {x: ground.scale.x * Math.hypot(drawn.a, drawn.b), y: ground.scale.y * Math.hypot(drawn.c, drawn.d)}
  const copies = [...ghost.children]
  return [...element.children].flatMap((original, index): Placed[] => {
    const box = captured.boxes.get(original)
    const child = copies[index]
    if (!box || !placeable(child)) return []
    const [start, end] = [local(box.x, box.y), local(box.x + box.width, box.y + box.height)]
    Object.assign(child.style, {
      position: 'absolute',
      left: `${Math.min(start.x, end.x) - borderLeft}px`,
      top: `${Math.min(start.y, end.y) - borderTop}px`,
      width: `${Math.abs(end.x - start.x)}px`,
      height: `${Math.abs(end.y - start.y)}px`,
      margin: '0',
      boxSizing: 'border-box',
    })
    return [[child, box, unit]]
  })
}

/**
 * Draws each block `captured` had that the new view drops (`departedBlocks`) as a ghost in `layer`: where the old view
 * had it, as present as it was drawn, under copies of what it sat in up to `root`, its own blocks where they were. Each
 * leaves for the fold that now presents it (`folds`, by its `data-entity-id`), where there is one. Returns the ghosts
 * with their frames over `duration`.
 */
export function drawGhosts(
  root: Element,
  layer: HTMLElement | SVGElement,
  captured: GhostCapture,
  folds: ReadonlyMap<string, GlideBox>,
  duration: number,
  scale: {x: number; y: number},
): Ghost[] {
  const view = root.ownerDocument.defaultView
  const departed = departedBlocks(captured, view ? {width: view.innerWidth, height: view.innerHeight} : undefined)
  if (!departed.length) return []
  const {x, y} = layer.getBoundingClientRect()
  const ground = {origin: {x, y}, scale}
  const placed: Placed[] = []
  const holders = new GhostFrames(captured, root, layer)
  const copies: (readonly [HTMLElement | SVGElement, Element])[] = []
  const ghosts = departed.flatMap(element => {
    const was = captured.boxes.get(element)
    if (!was) return []
    const id = element.getAttribute('data-entity-id')
    const into = id === null ? undefined : folds.get(id)
    const [ghost, maskAt] = copyBlock(element, was, holders, captured, ground, into !== undefined) ?? []
    if (!ghost) return []
    placed.push([ghost, was, scale])
    copies.push([ghost, element])
    const presence = captured.opacities.get(element) ?? 1
    const frames = departureFrames(was, into, duration).map(each => ({
      ...each,
      opacity: each.opacity * presence,
      ...(maskAt ? {maskPosition: maskAt(each.x, each.y, each.mix)} : {}),
    }))
    return [{element: ghost, frames}]
  })
  untransform(placed)
  // Then each ghost's own blocks, read through its transform as now drawn, and then theirs.
  const children = copies.flatMap(([ghost, element]) => (holdsText(element) ? [] : placeChildren(ghost, element, captured, ground)))
  untransform(children)
  return ghosts
}
