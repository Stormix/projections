// The blocks of a page a change of scope measures (`captureGlide`, `playGlide`): every element, or, on a page past
// `glideElementLimit`, each block that holds no item without what it holds, which moves with it, but for what the room
// left lets it look inside.
import {ownViewChangeAttribute} from '@githubnext/projections-renderer-sdk/presentation'
import {glideElementLimit} from '../constants/glide-blocks.js'
import {glideGhostAttribute} from '../constants/glide-ghosts.js'

/** An element and the nearest of the page's blocks it sits in. */
export interface Block {
  element: Element
  parent: Element | undefined
}

/** A measured block kept in the DOM but hidden since its old attributes were captured. */
export function becameHidden(element: Element, attributes: ReadonlyMap<Element, readonly (readonly [string, string])[]>): boolean {
  return element.hasAttribute('hidden') && !(attributes.get(element) ?? []).some(([name]) => name === 'hidden')
}

/** A block whose container remains visible, rather than leaving with a hidden ancestor. */
export function visibleHolder(holder: Element | undefined): boolean {
  return holder?.isConnected === true && holder.closest('[hidden]') === null
}

/**
 * The page's blocks under `root`, in document order, each with the block it sits in: every element but what is inside
 * an SVG drawing, a subtree that moves itself (`ownViewChangeAttribute`) or a block `whole` takes as one, which moves
 * what it holds with it. Undefined past `glideElementLimit`.
 */
function blocks(root: Element, whole: (element: Element) => boolean = () => false): Block[] | undefined {
  const found: Block[] = []
  function visitChildren(element: Element, parent: Element | undefined): boolean {
    return [...element.children].every(child => visit(child, parent))
  }
  function visit(element: Element, parent: Element | undefined): boolean {
    if (found.length >= glideElementLimit) return false
    // What a glide draws leaving is no block of the page.
    if (element.hasAttribute(glideGhostAttribute)) return true
    found.push({element, parent})
    if (element instanceof SVGElement || element.hasAttribute(ownViewChangeAttribute) || whole(element)) return true
    return visitChildren(element, element)
  }
  return visitChildren(root, undefined) ? found : undefined
}

/**
 * The elements under `root` that are or hold an item (`data-entity-id`) or a fold that presents items
 * (`data-entity-aliases`): what a person follows across a view change.
 */
function itemHolders(root: Element): Set<Element> {
  const holders = new Set<Element>()
  for (const item of root.querySelectorAll('[data-entity-id], [data-entity-aliases]')) {
    for (let element: Element | null = item; element && element !== root && !holders.has(element); element = element.parentElement) {
      holders.add(element)
    }
  }
  return holders
}

/** The page's blocks a glide measures (`pageBlocks`), and the blocks it measured without what they hold. */
export interface PageBlocks {
  found: Block[]
  whole: ReadonlySet<Element>
}

/** What the old view's measure took whole (`whole`) and looked inside (`opened`), for the glide to the next view. */
export interface Measured {
  whole: ReadonlySet<Element>
  opened: Pick<ReadonlySet<Element>, 'has'>
}

/**
 * Which of `whole`, the blocks a measure takes whole, and of what they hold, it can look inside too with `room` blocks
 * to spare: level by level, in document order, each whose children fit in what is left.
 */
function widen(whole: ReadonlySet<Element>, room: number): Set<Element> {
  const opened = new Set<Element>()
  const queue = [...whole]
  let left = room
  for (const block of queue) {
    const inside = [...block.children]
    if (!inside.length || inside.length > left) continue
    left -= inside.length
    opened.add(block)
    queue.push(...inside.filter(child => !(child instanceof SVGElement) && !child.hasAttribute(ownViewChangeAttribute)))
  }
  return opened
}

/**
 * The page's blocks under `root` that a glide measures: every block, or, on a page past `glideElementLimit`, each block
 * that holds no item without what it holds (a card's fields, a label's runs), which moves with it, so a large page
 * still glides every item; with the room left, it looks inside those blocks too (`widen`). The glide to the next view
 * (`previous`) looks inside what the old view's measure did, and takes whole what it took whole unless that now holds
 * an item, which it looks inside for, as an item there is new. Undefined when that is still past the limit.
 */
export function pageBlocks(root: Element, previous?: Measured): PageBlocks | undefined {
  let holders: Set<Element> | undefined
  const holds = (element: Element) => (holders ??= itemHolders(root)).has(element)
  let whole = new Set<Element>()
  const take = (element: Element) => {
    whole.add(element)
    return true
  }
  const walk = (opened: Pick<ReadonlySet<Element>, 'has'>) => {
    whole = new Set()
    return blocks(root, element => !holds(element) && !opened.has(element) && take(element))
  }
  const every = blocks(root, element => previous !== undefined && previous.whole.has(element) && !holds(element) && take(element))
  if (every) return {found: every, whole}
  const again = previous && walk(previous.opened)
  if (again) return {found: again, whole}
  const narrow = walk(new Set())
  if (!narrow) return undefined
  const taken = whole
  if (previous) return {found: narrow, whole: taken}
  const wide = walk(widen(taken, glideElementLimit - narrow.length))
  if (!wide) return {found: narrow, whole: taken}
  return {found: wide, whole}
}

/**
 * What a capture measured without: the blocks it took whole (`pageBlocks`), and everything they held then. The glide
 * to the next view takes those blocks whole too, as what they hold has no box in the old view to move from, and moves
 * what they held then with them where one now holds an item, as only what is new there arrives.
 */
export interface Unmeasured {
  whole: ReadonlySet<Element>
  within: WeakSet<Element>
}

/** What `whole`, the blocks a capture took whole, held then. */
export function unmeasured(whole: ReadonlySet<Element>): Unmeasured {
  const within = new WeakSet<Element>()
  for (const block of whole) for (const element of block.querySelectorAll('*')) within.add(element)
  return {whole, within}
}

/** What each capture measured without (`unmeasured`), for the glide to the next view. */
export const heldWhole = new WeakMap<object, Unmeasured>()
