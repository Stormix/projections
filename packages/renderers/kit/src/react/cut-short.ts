// Whether a status's words are cut short in the room it has, for its tooltip.
import {useLayoutEffect, useState, type RefObject} from 'react'

/**
 * Whether a status showing `words` in `element` is cut short: running past its room, or, once cut (`data-status-cut`),
 * a word ending in an ellipsis. Measured again whenever it resizes; never while `words` is empty.
 */
export function useCutShort(element: RefObject<HTMLSpanElement | null>, words: string): boolean {
  // Measured with the words it was measured for, so new words are never taken for cut ones.
  const [measured, setMeasured] = useState<{words: string; cut: boolean}>()
  useLayoutEffect(() => {
    const text = element.current
    if (!text || !words) return undefined
    const cut = (box: Element) => box.scrollWidth > box.clientWidth
    const measure = () => setMeasured({words, cut: cut(text) || [...text.querySelectorAll('.pk-label')].some(cut)})
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(text)
    return () => observer.disconnect()
  }, [element, words])
  return words !== '' && measured?.words === words && measured.cut
}
