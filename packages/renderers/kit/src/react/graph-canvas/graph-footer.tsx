// The graph's footer strip: the focused item's label or caption, the menu of shared dependencies, and the relationships
// an edge label's arrow draws.
import {useLayoutEffect, useRef, useState, type RefObject} from 'react'
import type {TransitionEdge, TransitionNode} from '../../graph-transition.js'
import {Interactive, useStageInsetBottom} from '../shell/frame.js'
import {useKitMessages} from '../messages.js'
import {formatKitMessage} from '../../messages.js'
import {displayed} from './cards.js'

/**
 * The footer strip floats over the stage's foot, above what the host overlays there (`stage-inset-bottom`), as the
 * host's own overlays do: the stage and its dot grid run under it to the frame's bottom edge, and the drawing scrolls
 * under it. The drawing keeps clear of it as it does of them (`onRoom`, which `LaidOutGraph` pads the drawing's foot by).
 * It takes room when it has something to say: the focused item's label or the shared dependencies. A renderer that can
 * focus items (it passes GraphCanvas `focus`, if only as `undefined`) has the strip from the start, so focusing never
 * changes the drawing's room and its fit. Until something is focused, the strip is blank and paints nothing
 * (`data-blank`): the stage shows through it, and the pointer reaches the drawing under it. In a view where nothing can
 * be selected (`RendererEnvironment.selectable`), the strip is never drawn, in every pane alike. Whenever it isn't
 * drawn, its status stays mounted, visually hidden, so a focus is still announced.
 */
export function GraphFooter(props: {
  caption: string
  /**
   * When the strip is drawn: `reserved`, from the start, blank while there is nothing to say; `needed`, only while
   * there is something to say; `none`, never.
   */
  strip: 'reserved' | 'needed' | 'none'
  shared: readonly TransitionEdge[]
  nodeById: ReadonlyMap<string, TransitionNode>
  sharedOpen: boolean
  setSharedOpen: (open: boolean | ((open: boolean) => boolean)) => void
  onSelect: (id: string) => void
  /** Told the room the strip takes at the stage's foot (`StripRoom`) whenever it changes. */
  onRoom: (room: StripRoom) => void
  /** The relationships of the arrow being inspected, when it draws more than one (an edge label's, `DrawnLink.members`). */
  picked?: readonly {id: string; name: string}[] | undefined
  /** Closes the list of `picked` relationships, once one is chosen. */
  onPicked?: () => void
}) {
  const {caption, strip, shared, nodeById, sharedOpen, setSharedOpen, onSelect, onRoom, picked, onPicked} = props
  const speaks = caption !== '' || shared.length > 0 || picked !== undefined
  const messages = useKitMessages()
  const drawn = strip === 'reserved' || (strip === 'needed' && speaks)
  // A reserved strip with no shared dependencies to offer is blank until something is focused. An arrow's relationships
  // listed in it don't change that, so opening and closing the list never moves the drawing.
  const blankUnfocused = strip === 'reserved' && shared.length === 0
  const element = useRef<HTMLDivElement>(null)
  useStripRoom(element, drawn, blankUnfocused, onRoom)
  const choices = useRef<HTMLUListElement>(null)
  // Its relationships name the list: another arrow's list (opened straight from this one) is focused too.
  useFocusOnOpen(choices, picked?.map(member => member.id).join('\n'))
  const text = useRef<HTMLSpanElement>(null)
  const truncated = useTruncated(text, caption)
  return (
    <div ref={element} className={drawn ? 'graph-footer' : 'sr-only'} {...(speaks ? {} : {'data-blank': ''})}>
      <span ref={text} role="status" {...(caption ? {title: caption} : {})} {...(truncated ? {'data-truncated': ''} : {})}>
        {caption}
      </span>
      {shared.length > 0 && (
        <Interactive>
          <div className="shared-routes">
            <button type="button" aria-expanded={sharedOpen} onClick={() => setSharedOpen(open => !open)} data-projections-control="">
              <span className="pk-label">{formatKitMessage('graph.inspect-shared', {count: shared.length}, messages)}</span>
            </button>
            {sharedOpen && (
              <ul className="shared-routes-list" aria-label={messages['graph.shared-dependencies']}>
                {shared.map(edge => (
                  <li key={edge.key}>
                    <button
                      type="button"
                      onClick={() => {
                        setSharedOpen(false)
                        onSelect(edge.id)
                      }}
                    >
                      <span className="pk-label">
                        {displayed(nodeById.get(edge.fromId)!).label} → {displayed(nodeById.get(edge.toId)!).label}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Interactive>
      )}
      {picked && (
        // Its choices select one relationship of an arrow a person picked, which no still image has.
        <Interactive>
          <div className="shared-routes picked-routes">
            <ul ref={choices} className="shared-routes-list" aria-label={messages['graph.one-arrow-relationships']}>
              {picked.map(member => (
                <li key={member.id}>
                  <button
                    type="button"
                    onClick={() => {
                      onPicked?.()
                      onSelect(member.id)
                    }}
                  >
                    <span className="pk-label">{member.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </Interactive>
      )}
    </div>
  )
}

/**
 * Moves focus to the first choice in `list` when it opens, or shows another arrow's choices (`shown`, what names them;
 * `undefined` while closed), so a keyboard reaches the choices at once.
 */
function useFocusOnOpen(list: RefObject<HTMLUListElement | null>, shown: string | undefined): void {
  useLayoutEffect(() => {
    if (shown !== undefined) list.current?.querySelector<HTMLButtonElement>('button')?.focus({preventScroll: true})
  }, [list, shown])
}

/**
 * Returns focus to the arrow whose relationships were listed (`picking`, its drawn key) once the list closes, whether
 * one was chosen or the arrow was activated again, so a keyboard keeps its place in the drawing. Only while the list or
 * the arrow had the focus: a list the host closed (its Relationships control) leaves the focus where the person put it.
 */
export function useFocusBackOnClose(scroller: RefObject<HTMLElement | null>, picking: string | null): void {
  const listed = useRef<string | null>(null)
  useLayoutEffect(() => {
    const closed = listed.current
    listed.current = picking
    if (picking !== null || closed === null) return
    const arrow = scroller.current?.querySelector<SVGElement>(`.graph-link[data-edge-key="${CSS.escape(closed)}"] .edge-hit`)
    const document = arrow?.ownerDocument
    if (!arrow || !document?.hasFocus()) return
    // The list's chosen button went with it (the focus is on the body), or the arrow itself was activated.
    const active = document.activeElement
    if (active === null || active === document.body || active === arrow) arrow.focus({preventScroll: true})
  }, [scroller, picking])
}

/** The room the footer strip takes at the stage's foot, CSS px. */
export interface StripRoom {
  /** How far the strip reaches up from the stage's bottom edge; 0 while it isn't drawn. */
  reach: number
  /**
   * The strip's own height where it is blank until something is focused (reserved, with no shared dependencies to
   * offer), so that until then the stage shows through it; else 0. `useGraphPadding` centres the unfocused drawing
   * across it.
   */
  blank: number
}

/** No footer strip. */
export const noStrip: StripRoom = {reach: 0, blank: 0}

/**
 * Measures how far the strip (`element`) reaches up from the bottom edge of the stage it floats over (its parent) while
 * it is `drawn`, and its height where it is blank until something is focused (`blankUnfocused`), and tells `onRoom`;
 * `noStrip` while it isn't drawn. It is measured again whenever the strip, the stage (which a notice under it shortens)
 * or the frame resizes, and when the host's `stage-inset-bottom`, which places it, changes.
 */
function useStripRoom(
  element: RefObject<HTMLDivElement | null>,
  drawn: boolean,
  blankUnfocused: boolean,
  onRoom: (room: StripRoom) => void,
): void {
  const insetBottom = useStageInsetBottom()
  useLayoutEffect(() => {
    const strip = element.current
    const stage = strip?.parentElement
    if (!drawn || !strip || !stage) {
      onRoom(noStrip)
      return undefined
    }
    let last = noStrip
    const measure = () => {
      const box = strip.getBoundingClientRect()
      const reach = Math.max(0, Math.ceil(stage.getBoundingClientRect().bottom - box.top))
      const blank = blankUnfocused ? Math.min(reach, Math.round(box.height)) : 0
      if (reach === last.reach && blank === last.blank) return
      last = {reach, blank}
      onRoom(last)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(strip)
    observer.observe(stage)
    observer.observe(strip.ownerDocument.documentElement)
    return () => observer.disconnect()
  }, [element, drawn, blankUnfocused, onRoom, insetBottom])
}

/**
 * Whether the caption (`element`, showing `caption`) is cut short by its ellipsis, measured again whenever it resizes:
 * a truncated caption takes the pointer, so its title shows the whole of it on hover.
 */
function useTruncated(element: RefObject<HTMLSpanElement | null>, caption: string): boolean {
  // Measured with the caption it was measured for, so a new or cleared caption is never taken for a cut one.
  const [measured, setMeasured] = useState<{caption: string; cut: boolean}>()
  useLayoutEffect(() => {
    const text = element.current
    if (!text || !caption) return undefined
    const measure = () => setMeasured({caption, cut: text.scrollWidth > text.clientWidth})
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(text)
    return () => observer.disconnect()
  }, [element, caption])
  return caption !== '' && measured?.caption === caption && measured.cut
}
