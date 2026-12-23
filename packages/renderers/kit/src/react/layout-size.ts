// An element's layout size, fractional: `offsetWidth` and `offsetHeight` round it to whole pixels.

/** One side of a border box, from its computed `size` and the padding and border widths along it. */
function borderBox(size: string, edges: readonly string[], boxSizing: string): number {
  const content = Number.parseFloat(size)
  if (boxSizing === 'border-box') return content
  return edges.reduce((sum, edge) => sum + Number.parseFloat(edge), content)
}

/**
 * An element's layout size (its border box), unscaled and fractional, as its style computes it; its rounded
 * `offsetWidth` and `offsetHeight` where the style doesn't say (an inline element's `auto`).
 */
export function layoutSize(element: HTMLElement): {width: number; height: number} {
  const style = getComputedStyle(element)
  const width = borderBox(
    style.width,
    [style.paddingLeft, style.paddingRight, style.borderLeftWidth, style.borderRightWidth],
    style.boxSizing,
  )
  const height = borderBox(
    style.height,
    [style.paddingTop, style.paddingBottom, style.borderTopWidth, style.borderBottomWidth],
    style.boxSizing,
  )
  return {
    width: Number.isFinite(width) ? width : element.offsetWidth,
    height: Number.isFinite(height) ? height : element.offsetHeight,
  }
}

/**
 * How much larger than its layout an element is drawn, across and down: 1 unless it or what it sits in is scaled. Its
 * fractional layout size, not its rounded `offsetHeight`, which would read a 100.4 px box as scaled by 1.004, and a box
 * under half a pixel tall as having no size at all.
 */
export function drawnScale(element: Element | null): {x: number; y: number} {
  if (!(element instanceof HTMLElement)) return {x: 1, y: 1}
  const layout = layoutSize(element)
  if (!layout.width || !layout.height) return {x: 1, y: 1}
  const {width, height} = element.getBoundingClientRect()
  return {x: width / layout.width || 1, y: height / layout.height || 1}
}
