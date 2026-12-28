// The page's glide across a change of scope: the shell measures every block of the page as the host's new scope
// arrives (`captureGlide`), then, once the new scope is drawn, plays each block from where it was to where it is
// (`playGlide`), so a renderer whose lists fold with the kit gets it without code of its own.
import {ownViewChangeAttribute, viewChangeAnimationId} from '@githubnext/projections-renderer-sdk/presentation'
import {entityAliasesAttribute} from '@githubnext/projections-renderer-sdk/interactions'
import {glideFrames, planGlide, type GlideBox, type GlideItem} from '../scope-glide.js'
import {waitingFrames} from '../glide-reveal.js'
import {viewMorphLeastFrames} from '../constants.js'
import {glideGhostAttribute} from '../constants/glide-ghosts.js'
import {heldWhole, pageBlocks, unmeasured} from './glide-blocks.js'
import {drawGhosts, layerOf} from './scope-ghosts.js'
import {dropReturning, glides, leaving, stopMoves} from './glide-stop.js'
import {holdAnchor} from './glide-anchor.js'
import {drawnScale} from './layout-size.js'
import {tableClipAnimations, tableClips, tableReveals} from './table-glide.js'

export {stopGlide} from './glide-stop.js'

/** The page's blocks as the old view drew them: each element's box, its item, and what each closed fold presented. */
export interface GlideCapture {
  /** Each element's box. */
  boxes: ReadonlyMap<Element, GlideBox>
  /** Each element's `data-entity-id`: an element drawn for another item since is another block. */
  ids: ReadonlyMap<Element, string | null>
  /** The box of the closed fold that presented each item (`data-entity-aliases`), which the item opens out of. */
  folds: ReadonlyMap<string, GlideBox>
  /**
   * The element each block sat in, a block without a box (`display: contents`) included: what a block the new view
   * drops is drawn leaving under (`drawGhosts`).
   */
  parents: ReadonlyMap<Element, Element>
  /** The blocks in each block (and the root), in order: a ghost is drawn among stand-ins for its old siblings. */
  children: ReadonlyMap<Element, readonly Element[]>
  /** Each block's attributes, and the root's, as the old view drew it: a ghost and what it sits in are drawn as they were. */
  attributes: ReadonlyMap<Element, readonly (readonly [name: string, value: string])[]>
  /** The blocks that clipped what they held (`overflow`): a ghost is clipped to their old boxes, as it was. */
  clips: ReadonlySet<Element>
  /** How present each block was drawn: its opacity, as it was then, times that of each block it sat in. */
  opacities: ReadonlyMap<Element, number>
}

const box = (element: Element): GlideBox | undefined => {
  const {x, y, width, height} = element.getBoundingClientRect()
  return width || height ? {x, y, width, height} : undefined
}

const presents = (element: Element): readonly string[] => {
  const aliases = element.getAttribute(entityAliasesAttribute)
  if (!aliases) return []
  try {
    const parsed: unknown = JSON.parse(aliases)
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

/**
 * Where a block the old view held unmeasured was: where it is, as far from it as the block that carries it (`carrier`)
 * moves, with which it moved. Undefined when that block arrives, so it arrives with it.
 */
function movedWith(now: GlideBox, carrier: GlideItem<Element> | undefined): GlideBox | undefined {
  if (!carrier) return now
  if (!carrier.was) return undefined
  return {...now, x: now.x + carrier.was.x - carrier.now.x, y: now.y + carrier.was.y - carrier.now.y}
}

/** Measures the page under `root` as drawn now, mid-glide included, for the glide to the next view (`playGlide`). */
export function captureGlide(root: Element): GlideCapture | undefined {
  const page = pageBlocks(root)
  if (!page) return undefined
  const {found} = page
  const boxes = new Map<Element, GlideBox>()
  const ids = new Map<Element, string | null>()
  const folds = new Map<string, GlideBox>()
  const parents = new Map<Element, Element>()
  const children = new Map<Element, Element[]>()
  const attributes = new Map<Element, (readonly [string, string])[]>()
  const clips = new Set<Element>()
  const opacities = new Map<Element, number>()
  for (const {element, parent} of found) {
    const holder = parent ?? root
    parents.set(element, holder)
    const siblings = children.get(holder) ?? []
    siblings.push(element)
    children.set(holder, siblings)
    attributes.set(
      element,
      [...element.attributes].map(({name, value}) => [name, value] as const),
    )
    const style = getComputedStyle(element)
    if (style.overflowX !== 'visible' || style.overflowY !== 'visible') clips.add(element)
    opacities.set(element, Number(style.opacity) * (opacities.get(holder) ?? 1))
    const drawn = box(element)
    if (!drawn) continue
    boxes.set(element, drawn)
    ids.set(element, element.getAttribute('data-entity-id'))
    for (const id of presents(element)) folds.set(id, drawn)
  }
  attributes.set(
    root,
    [...root.attributes].map(({name, value}) => [name, value] as const),
  )
  const capture = {boxes, ids, folds, parents, children, attributes, clips, opacities}
  heldWhole.set(capture, unmeasured(page.whole))
  return capture
}

/** A layer under `root`, clipped to the document's horizontal scroll range, to draw what leaves over the page. */
function ghostLayer(root: Element, captured: GlideCapture): HTMLElement | SVGElement {
  const doc = root.ownerDocument
  const left = doc.documentElement.getBoundingClientRect().left
  const width = doc.scrollingElement?.scrollWidth ?? doc.documentElement.clientWidth
  const layer = layerOf(root, captured)
  layer.setAttribute(glideGhostAttribute, '')
  root.appendChild(layer)
  // Measure the layer itself: offsetWidth rounds fractional roots and can make the layer extend past the document.
  layer.style.width = `${width}px`
  const drawn = layer.getBoundingClientRect()
  const scale = drawn.width / width || 1
  // eslint-disable-next-line logical/inline-styles -- layout coordinates: the layer is placed at the pixel position measured for it
  layer.style.left = `${(left - drawn.left) / scale}px`
  layer.style.width = `${width / scale}px`
  return layer
}

/**
 * Moves the page under `root` from the view `captured` measured to the one drawn now: each block both draw from its old
 * box to its new one, and each block only the new view draws fading in where it goes, or out of the fold that presented
 * it (`planGlide`), all on the view change clock. A block keeps its own translate, transform and opacity: the glide adds
 * its offset to its translate (before its transform, so the block's own scale doesn't scale it) and ends on its opacity.
 * The animations carry `viewChangeAnimationId`, so a check can wait for them. While they play, the browser's scroll
 * anchoring leaves the page where the glide measured it.
 */
export function playGlide(root: Element, captured: GlideCapture): void {
  stopMoves(root)
  dropReturning(root)
  const held = heldWhole.get(captured)
  const page = pageBlocks(root, held && {whole: held.whole, opened: captured.children})
  if (!page) return
  const {found} = page
  const items: GlideItem<Element>[] = []
  const drawn = new Map<Element, GlideItem<Element>>()
  // A block without a box (`display: contents`, an empty element) passes its parent on to what it holds.
  const parents = new Map<Element, Element | undefined>()
  for (const {element, parent} of found) {
    const carrier = parent === undefined || drawn.has(parent) ? parent : parents.get(parent)
    parents.set(element, carrier)
    const now = box(element)
    if (!now) continue
    const id = element.getAttribute('data-entity-id')
    const same = captured.ids.has(element) && captured.ids.get(element) === id
    let was = same ? captured.boxes.get(element) : undefined
    // What a block the old view took whole held then, now that the block holds an item: only that item is new.
    if (!same && id === null && held?.within.has(element)) was = movedWith(now, carrier && drawn.get(carrier))
    const item: GlideItem<Element> = {
      key: element,
      parent: carrier,
      was,
      now,
      from: was || id === null ? undefined : captured.folds.get(id),
      own: element.hasAttribute(ownViewChangeAttribute),
    }
    drawn.set(element, item)
    items.push(item)
  }
  const {steps, duration} = planGlide(items)
  // The tables whose box changes height, measured before anything is drawn moving; a row that arrives in a growing one
  // waits until its box has grown over it.
  const tables = tableClips(items, duration)
  const reveals = tableReveals(tables, items, steps, duration)
  // Each block the new view drops, drawn leaving: into the fold that now presents it, where one does.
  const folds = new Map<string, GlideBox>()
  for (const {key, now} of items) for (const id of presents(key)) folds.set(id, now)
  const layer = ghostLayer(root, captured)
  const ghosts = drawGhosts(root, layer, captured, folds, duration, drawnScale(root))
  if (!ghosts.length) layer.remove()
  if (!steps.length && !ghosts.length) return
  const animations: Animation[] = []
  for (const {element, frames} of ghosts) {
    const {x: sx, y: sy} = drawnScale(root)
    const animation = element.animate(
      frames.map(({offset, x, y, opacity, maskPosition}) => ({
        offset,
        translate: `${x / sx}px ${y / sy}px`,
        opacity,
        ...(maskPosition === undefined ? {} : {maskPosition}),
      })),
      // Held at its end once finished, gone, until its layer is removed: unfilled, it would be drawn whole a frame.
      {duration, id: viewChangeAnimationId, fill: 'forwards'},
    )
    leaving.add(animation)
    animations.push(animation)
  }
  // What it drew leaving goes once it has left, or its glide is stopped.
  if (ghosts.length) {
    void Promise.allSettled(animations.slice(0, ghosts.length).map(animation => animation.finished)).then(() => layer.remove())
  }
  for (const step of steps) {
    const own = step.arrives ? Number(getComputedStyle(step.key).opacity) : 1
    const shows = reveals.get(step.key)
    const glided = glideFrames(step, duration, own)
    const frames = shows === undefined ? glided : waitingFrames(glided, duration, shows, own)
    const timing = {duration, id: viewChangeAnimationId}
    if (step.offset.x || step.offset.y) {
      // The offset is on screen; a translate is drawn at the scale of what the block sits in (a zoomed stage, say), and,
      // as the `translate` property, before the block's own transform, so its own scale or rotation leaves it whole.
      const {x: sx, y: sy} = drawnScale(step.key.parentElement)
      animations.push(
        step.key.animate(
          frames.map(({offset, x, y}) => ({offset, translate: `${x / sx}px ${y / sy}px`})),
          {...timing, composite: 'add'},
        ),
      )
    }
    if (step.arrives) {
      animations.push(
        step.key.animate(
          frames.map(({offset, opacity}) => ({offset, opacity})),
          timing,
        ),
      )
    }
  }
  animations.push(...tableClipAnimations(tables, items, duration))
  if (!animations.length) return
  // Until every animation it started, what it draws leaving included, has finished or been cancelled (stopped,
  // replaced or dropped), so no hold outlives the glide.
  const release = holdAnchor(root)
  void Promise.allSettled(animations.map(animation => animation.finished)).then(release)
  playClocked(animations, duration)
}

/**
 * Plays a glide's `animations` on the view change clock, as `useViewMorph` plays its moves: drawn at their start until
 * the first frame that draws them, then stepped once a frame, each frame at most `viewMorphLeastFrames`th of `duration`
 * on. An engine resolves a just-made animation's start from its frame clock, which a busy frame leaves behind (the
 * time its task or frame began, before the commit that made the glide), and a frame clock that falls behind catches
 * up in a leap: run on that clock, a glide can be all but over by its first painted frame, or cross the page between
 * two frames. Each animation ends finished, so what waits for it (`finished`) waits for the glide.
 */
function playClocked(animations: readonly Animation[], duration: number): void {
  for (const animation of animations) {
    glides.add(animation)
    animation.pause()
    animation.currentTime = 0
  }
  const most = duration / viewMorphLeastFrames
  let last: number | undefined
  let elapsed = 0
  const step = (now: number) => {
    // A glide stopped (`stopGlide`) or replaced by the next one has cancelled its animations: they drop out.
    const playing = animations.filter(animation => animation.playState === 'paused')
    if (!playing.length) return
    elapsed = Math.min(duration, elapsed + (last === undefined ? 0 : Math.min(now - last, most)))
    last = now
    if (elapsed < duration) {
      for (const animation of playing) animation.currentTime = elapsed
      requestAnimationFrame(step)
      return
    }
    for (const animation of playing) animation.finish()
  }
  requestAnimationFrame(step)
}
