import {useEffect, useRef, useState, type CSSProperties} from 'react'
import type {ComparisonMode} from '../modes.js'
import {stageLayout, type PaneEdge} from './layout.js'

/** How a pane is laid out: the mode it shows in and, in side by side, whether the panes are stacked. */
export interface PaneShape {
  mode: ComparisonMode
  stacked: boolean
}

/**
 * The before pane as it last showed, kept once side by side or swipe opened it: its shape and its size (CSS px, its
 * border box), so while one frame shows it keeps the layout it had, and shows again without one.
 */
export interface KeptPane extends PaneShape {
  size?: {width: number; height: number} | undefined
}

const sameSize = (size: KeptPane['size'], box: ResizeObserverSize) => size?.width === box.inlineSize && size.height === box.blockSize

/**
 * The before pane `StageBody` keeps while one frame shows, once side by side or swipe has shown it with the renderer's
 * modes known, and only while the view compares: `undefined` while it shows (`paired`) or isn't kept. Kept, it keeps its renderer, so showing it again
 * needs no new frame, no loading and no layout (`keptPaneStyle`). `section` is its section, measured while it shows.
 */
export function useKeptPane({
  paired,
  comparing,
  modesKnown,
  shape,
}: {
  paired: boolean
  comparing: boolean
  modesKnown: boolean
  shape: PaneShape
}) {
  const section = useRef<HTMLElement>(null)
  const [kept, setKept] = useState<KeptPane>()
  // Only once the renderer's modes are known: side by side shown while they aren't, before a renderer that opens in diff
  // declares it, was never chosen, and a pane kept from it would only cost a frame.
  if (paired && modesKnown && (kept?.mode !== shape.mode || kept.stacked !== shape.stacked)) setKept({...kept, ...shape})
  if (!comparing && kept) setKept(undefined)
  // Its size while it shows, which it keeps while hidden.
  useEffect(() => {
    const element = section.current
    if (!element || !paired) return undefined
    const observer = new ResizeObserver(([entry]) => {
      const box = entry?.borderBoxSize[0]
      if (!box) return
      setKept(previous =>
        previous && !sameSize(previous.size, box) ? {...previous, size: {width: box.inlineSize, height: box.blockSize}} : previous,
      )
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [paired])
  return {section, kept: paired || !comparing ? undefined : kept}
}

/**
 * The before pane while one frame shows (`StageBody` keeps it so side by side and swipe show again at once): out of the
 * flow, at the size it last had, so its renderer keeps its layout and shows again without one, and above the stage,
 * where it can't add to the page's scrollable area; never painted or hit. Its height is its own unless the stage fills.
 */
export function keptPaneStyle(size: {width: number; height: number} | undefined, fill: boolean): CSSProperties {
  return {
    position: 'absolute',
    gridArea: 'auto',
    insetInlineStart: 0,
    insetBlockEnd: '100%',
    ...(size ? {width: size.width} : {}),
    ...(size && fill ? {height: size.height} : {}),
    visibility: 'hidden',
    pointerEvents: 'none',
  }
}

/**
 * The section of a kept before pane: laid out as in the shape it last showed in, but hidden (`keptPaneStyle`), and
 * inert, so nothing in it is focusable or in the accessibility tree.
 */
export function keptSection(kept: KeptPane, layout: {fill: boolean; percent: string; paneEdge: PaneEdge; bleed: number}) {
  const {sectionClass, sectionStyle} = stageLayout({...kept, ...layout})
  return {
    className: sectionClass('before'),
    style: {...sectionStyle('before'), ...keptPaneStyle(kept.size, layout.fill)},
    'data-pane-kept': '',
    inert: true,
    'aria-hidden': true,
  } as const
}
