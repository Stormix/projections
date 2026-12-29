// The view a kit renderer opens on when its host asks for a focus: the first item it names scrolled into view, placed
// again for the frame's final size until the view is moved otherwise (`useOpeningReveal`), its lifecycle
// `openingMachine`'s. Without a focus request nothing here runs, and the view opens at its start.
import {useEffect, useMemo, type RefObject} from 'react'
import {createActor} from '@githubnext/projections-machine'
import {afterPaint, type RendererClient} from '@githubnext/projections-renderer-sdk/client'
import {openingRevealDepth} from '../../constants.js'
import {placedAttribute} from '../../focus.js'
import {inputEvents, scrollKeys} from '../scroll-input.js'
import {aliasesOf} from './focus.js'
import {openingMachine, openingStart, type OpeningEvent} from './opening-lifecycle.js'
import type {ScopeSwitchSubscriber} from './scope-glide.js'

/** What ends an opening: the person's scrolling input (`inputEvents`), or a focus moving into the document. */
const takeovers = [...inputEvents, 'focusin'] as const

/** What a renderer hears from its host: here, whether the host scrolls its view (scroll sync) or reveals a selection. */
export type HostMessages = Pick<RendererClient, 'subscribe'>

/**
 * Opens a list on what the host's focus request names (`ids`: an item, or a comparison's changes when it asks for
 * them; see `focusedIds`), and on nothing without one: once a document (or a new focus request) is painted, the first focused
 * element in document order that is out of view is scrolled to, a fifth of the way down its scroll container, so the
 * rows before it give it context. Where no focused item is drawn, the first of `containers` that is (`focusContainers`:
 * the items that hold a focused one, nearest first) is scrolled to instead. Content in a container that places its own
 * view (`placedAttribute`) is left alone.
 *
 * Until the view is moved otherwise (the person scrolls it, as `useScrollAnchor` counts their input, or moves the focus
 * in it, the host scrolls it to mirror another pane or reveals a selection in it, as `host` says, or the host switches
 * between Changes and All once the page is painted, as `switches` says, after which the switch's glide moves it), it
 * is placed again whenever the frame settles to another size: from where the opening found it, for the size it has
 * now. So it depends only on the size it ends at: a frame still short as it loads (a host that sizes it later, or a
 * hugging card before its renderer asks for its height) hides a row its final size shows, and a scroll made for the
 * short frame, clamped as the frame grew, left the list opened at its end. `openingMachine` is its lifecycle.
 */
export function useOpeningReveal(
  root: RefObject<HTMLElement | null>,
  ids: ReadonlySet<string> | undefined,
  key: unknown,
  containers: readonly string[] = [],
  host?: HostMessages,
  switches?: ScopeSwitchSubscriber,
): void {
  const wanted = useMemo(() => (ids ? [...ids].toSorted().join('\n') : ''), [ids])
  const fallback = containers.join('\n')
  useEffect(() => {
    const element = root.current
    const view = element?.ownerDocument.defaultView
    if (!element || !view || !wanted) return undefined
    // Each container a placement has looked at, and where it was before the first one, kept for the whole opening.
    const origins: Origins = new Map()
    const actor = createActor(openingMachine, {
      state: openingStart,
      effects: {place: () => place(element, wanted, fallback, origins)},
      activities: {
        paint: (_paint, {send}) => afterPaint(() => send({type: 'painted'}), view),
        watch: (_watch, {send}) => watchOpening(element, view, host, switches, send),
      },
    })
    actor.start()
    return () => actor.stop()
  }, [root, wanted, fallback, key, host, switches])
}

/**
 * Places the view under `element` (see `useOpeningReveal`): each container back where the opening found it
 * (`origins`), then the first item `wanted` names, or the first of `fallback`'s containers, scrolled into view.
 */
function place(element: HTMLElement, wanted: string, fallback: string, origins: Origins): void {
  for (const [scroller, from] of origins) {
    scroller.scrollTop = from.top
    scroller.scrollLeft = from.left
  }
  const items = [...element.querySelectorAll('[data-entity-id]')].filter(item => !item.closest(`[${placedAttribute}]`))
  // An item a fold presents (`data-entity-aliases`) is found on the fold. Each item is read once, against sets.
  const focused = new Set(wanted.split('\n'))
  const named = (item: Element) =>
    focused.has(item.getAttribute('data-entity-id') ?? '') || aliasesOf(item).some(alias => focused.has(alias))
  const target = items.find(named) ?? nearestContainer(items, fallback)
  if (target) scrollOpen(target, origins)
}

/**
 * Watches what moves an opening on, sending it as events until the returned cleanup runs: `element` or its window
 * resizing; the person's input anywhere in the document, which a kit list scrolls (a key on its body included), as
 * `useScrollAnchor` counts it, a key that scrolls and never another; a focus moving in the document, after which placing
 * the view again would scroll the focused control out of it; the host scrolling the view or revealing a selection; and
 * the host switching between Changes and All (`switches`: never the scope it replays before the first paint).
 */
function watchOpening(
  element: HTMLElement,
  view: Window,
  host: HostMessages | undefined,
  switches: ScopeSwitchSubscriber | undefined,
  send: (event: OpeningEvent) => void,
) {
  const resized = () => send({type: 'resized'})
  const observer = new ResizeObserver(resized)
  observer.observe(element)
  view.addEventListener('resize', resized)
  const document = element.ownerDocument
  const onInput = (event: Event) => {
    if (event.type === 'focusin') send({type: 'focused'})
    else if (!(event instanceof KeyboardEvent) || scrollKeys.has(event.key)) send({type: 'scrolled'})
  }
  for (const type of takeovers) document.addEventListener(type, onInput, {capture: true, passive: true})
  const unsubscribe = host?.subscribe(message => {
    if (message.type === 'scroll' || (message.type === 'select' && message.id !== null)) send({type: 'hostMoved'})
  })
  const unswitch = switches?.(() => send({type: 'switched'}))
  return () => {
    observer.disconnect()
    view.removeEventListener('resize', resized)
    for (const type of takeovers) document.removeEventListener(type, onInput, {capture: true})
    unsubscribe?.()
    unswitch?.()
  }
}

/** The scroll containers an opening has looked at, and where each was before it first did. */
type Origins = Map<Element, {top: number; left: number}>

/**
 * The first drawn item, in `containers`' order (nearest first, newline-separated), that holds what a focus names:
 * each container's items found in one pass.
 */
function nearestContainer(items: readonly Element[], containers: string): Element | undefined {
  if (!containers) return undefined
  const order = containers.split('\n')
  const drawn = new Map<string, Element>()
  const wanted = new Set(order)
  for (const item of items) {
    for (const id of [item.getAttribute('data-entity-id') ?? '', ...aliasesOf(item)]) {
      if (wanted.has(id) && !drawn.has(id)) drawn.set(id, item)
    }
  }
  return order.map(id => drawn.get(id)).find(item => item !== undefined)
}

/**
 * Scrolls each container that hides `target` so it sits a fifth of the way down (and in view across), recording in
 * `origins` where each container it looks at was, the first time it does.
 */
function scrollOpen(target: Element, origins: Origins): void {
  const document = target.ownerDocument
  const view = document.defaultView
  if (!view) return
  for (
    let scroller = scrollerOf(view, target);
    scroller;
    scroller = scroller === document.scrollingElement ? null : scrollerOf(view, scroller)
  ) {
    const rect = target.getBoundingClientRect()
    const port =
      scroller === document.scrollingElement
        ? {top: 0, left: 0, width: view.innerWidth, height: view.innerHeight}
        : (() => {
            const box = scroller.getBoundingClientRect()
            return {
              top: box.top + scroller.clientTop,
              left: box.left + scroller.clientLeft,
              width: scroller.clientWidth,
              height: scroller.clientHeight,
            }
          })()
    if (!origins.has(scroller)) origins.set(scroller, {top: scroller.scrollTop, left: scroller.scrollLeft})
    if (rect.top < port.top || rect.bottom > port.top + port.height) {
      scroller.scrollTop += rect.top - port.top - port.height * openingRevealDepth
    }
    if (rect.left < port.left || rect.right > port.left + port.width) {
      scroller.scrollLeft += rect.left - port.left - port.width * openingRevealDepth
    }
  }
}

/** The nearest ancestor that scrolls, up to the document's scrolling element. */
function scrollerOf(view: Window, element: Element): Element | null {
  const document = element.ownerDocument
  for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
    const style = view.getComputedStyle(parent)
    const scrolls = (value: string) => value === 'auto' || value === 'scroll'
    if (
      (scrolls(style.overflowY) && parent.scrollHeight > parent.clientHeight + 1) ||
      (scrolls(style.overflowX) && parent.scrollWidth > parent.clientWidth + 1)
    ) {
      return parent
    }
  }
  return document.scrollingElement
}
