import {useLayoutEffect, type RefObject} from 'react'

/**
 * How much the transforms around `element` scale it as drawn: 1 unless a page scales the stage (a picture of it, or a
 * stage drawn larger than its room and shown smaller). The product of each ancestor's `transform` and `scale`.
 */
export function drawnScale(element: HTMLElement): number {
  let scale = 1
  for (let above = element.parentElement; above; above = above.parentElement) {
    const style = getComputedStyle(above)
    if (style.transform && style.transform !== 'none') {
      const matrix = new DOMMatrixReadOnly(style.transform)
      scale *= Math.hypot(matrix.a, matrix.b)
    }
    if (style.scale && style.scale !== 'none') scale *= Number.parseFloat(style.scale) || 1
  }
  return scale
}

/**
 * Keeps an element the stage floats over its frames (the utility bar, a pane chip) on whole pixels: a stage that rests
 * at a fractional offset in its page (under a host's header), a centred bar, or a sticky one the page scrolls under,
 * would otherwise draw its edges between pixels. It nudges the element by the fraction, measured again as it, its parent
 * or the page resizes, as the page scrolls, and as fonts finish loading: one laid out in the flow (`position: static`,
 * the summary bar's foot) by a relative offset, which the boxes inside it follow on whole pixels too, where a
 * fractional transform would set every one of them half a pixel off (an icon's straight stroke over two pixels at half
 * ink); one placed already (absolute, sticky), whose `left` and `top` are its place, by `translate`. Under a page's transform that
 * scales the stage, a CSS pixel isn't a screen pixel and the element's box as drawn isn't its box as laid out, so there
 * are no whole pixels to keep it on: it is left as laid out.
 */
export function useWholePixels(ref: RefObject<HTMLElement | null>, {width: round = false}: {width?: boolean} = {}): void {
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return undefined
    const inFlow = getComputedStyle(element).position === 'static'
    // Relative throughout, so a nudge never changes what its placed descendants are placed in.
    if (inFlow) element.style.position = 'relative'
    const nudge = (x: string, y: string) => {
      if (!inFlow) {
        element.style.translate = x || y ? `${x} ${y}` : ''
        return
      }
      // eslint-disable-next-line logical/inline-styles -- layout coordinates: the nudge is a measured fraction of a device pixel on each axis
      element.style.left = x
      // eslint-disable-next-line logical/inline-styles -- layout coordinates: the nudge is a measured fraction of a device pixel on each axis
      element.style.top = y
    }
    const align = () => {
      nudge('', '')
      if (Math.abs(drawnScale(element) - 1) > 1e-6) {
        if (round) element.style.width = ''
        return
      }
      // A width its text decides can be fractional, which leaves one edge between pixels however it's nudged: `width`
      // takes the next whole pixel, for an element whose size only its text changes (a chip), measured again when it does.
      if (round) {
        element.style.width = ''
        const width = element.getBoundingClientRect().width
        if (Math.abs(Math.ceil(width) - width) > 0.01) element.style.width = `${Math.ceil(width)}px`
      }
      const {left, top} = element.getBoundingClientRect()
      const x = Math.round(left) - left,
        y = Math.round(top) - top
      if (Math.abs(x) > 0.01 || Math.abs(y) > 0.01) nudge(`${x}px`, `${y}px`)
    }
    align()
    // Observers report after layout and before paint, and the page's scroll once a frame, so aligning straight away
    // lands in the same frame; the nudge changes no size, so it doesn't report again.
    const observer = new ResizeObserver(align)
    observer.observe(element)
    if (element.parentElement) observer.observe(element.parentElement)
    observer.observe(element.ownerDocument.documentElement)
    const text = new MutationObserver(align)
    if (round) text.observe(element, {subtree: true, childList: true, characterData: true})
    const view = element.ownerDocument.defaultView
    view?.addEventListener('scroll', align, {capture: true, passive: true})
    // A face that loads after the element was measured changes its text's width but not its fixed box, which no observer
    // reports: measured again once fonts finish loading.
    const fonts = element.ownerDocument.fonts as FontFaceSet | undefined
    fonts?.addEventListener('loadingdone', align)
    void fonts?.ready.then(align)
    return () => {
      if (inFlow) {
        nudge('', '')
        element.style.position = ''
      }
      observer.disconnect()
      text.disconnect()
      view?.removeEventListener('scroll', align, {capture: true})
      fonts?.removeEventListener('loadingdone', align)
    }
  }, [ref, round])
}
