// Whether the page has been painted since a component mounted, or since it began drawing what it shows: a view change
// before then (a host's scope replayed just after its first message) was never seen, so is drawn at once rather than moved to.
import {useEffect, useRef, type RefObject} from 'react'

/**
 * A ref that turns true once the page has been painted since this component mounted and `drawing` (what it shows, not a
 * placeholder for it) became true: two animation frames on, the first of which comes before the paint. It is false
 * while `drawing` is. A view change while it is false is drawn at once.
 */
export function usePainted(drawing = true): RefObject<boolean> {
  const painted = useRef(false)
  useEffect(() => {
    painted.current = false
    if (!drawing) return undefined
    let second = 0
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        painted.current = true
      })
    })
    return () => {
      cancelAnimationFrame(first)
      cancelAnimationFrame(second)
    }
  }, [drawing])
  return painted
}
