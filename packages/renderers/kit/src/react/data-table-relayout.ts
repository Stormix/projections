// Lays a data table's rows out again once what it draws changes, for WebKit, whose subgrid rows keep their old layout.
import {useLayoutEffect, useRef, type RefObject} from 'react'

/** A style that changes no box's place or size, set and taken back to make WebKit lay the whole grid out again. */
const relayoutStyle = {property: 'contain', value: 'layout'} as const

/**
 * Lays the grid `table` out again whenever what it draws (`content`) changes after it first drew, before anything
 * reads it in that commit (a scope switch's glide measures the new view then). Each row is a subgrid of the table's
 * columns, and when a change of rows changes the columns' widths, WebKit lays out the cells of the rows both views draw
 * at their new widths but leaves what is in them as it was laid out at the old ones: a row whose text now wraps onto
 * another line keeps its old height until the next frame, and some keep it until something else lays them out. Any
 * change to the grid's style that WebKit lays out lays them out again; `contain: layout` moves nothing, and is taken
 * back at once.
 */
export function useSubgridRelayout(table: RefObject<HTMLElement | null>, content: unknown): void {
  const drawn = useRef(false)
  useLayoutEffect(() => {
    const element = table.current
    if (!element) return
    if (!drawn.current) {
      drawn.current = true
      return
    }
    const {property, value} = relayoutStyle
    const own = element.style.getPropertyValue(property)
    const priority = element.style.getPropertyPriority(property)
    element.style.setProperty(property, value)
    // Laid out with the style, so taking it back lays the grid out again, not nothing.
    element.getBoundingClientRect()
    if (own) element.style.setProperty(property, own, priority)
    else element.style.removeProperty(property)
  }, [table, content])
}
