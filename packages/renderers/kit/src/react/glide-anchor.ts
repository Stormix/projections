// Holding the page out of the browser's scroll anchoring while its glide across a change of scope plays
// (react/scope-glide.ts), so the browser doesn't scroll the page under blocks the glide has placed.

/** The scroll anchoring hold overlapping glides under one root share: how many hold it, and the inline style it replaced. */
const anchorHolds = new WeakMap<Element, {count: number; value: string; priority: string}>()

/**
 * Takes the page under `root` out of the browser's scroll anchoring (`overflow-anchor: none`) until the returned
 * release is called by each glide that held it. A glide measures each block where the new view draws it, at the scroll
 * it finds; anchoring on a block the new view moved would scroll the page before the first frame is painted, and every
 * block would jump by as much. The page's inline value comes back with the last release, unless something else set
 * another since.
 */
export function holdAnchor(root: Element): () => void {
  if (!(root instanceof HTMLElement || root instanceof SVGElement)) return () => undefined
  const {style} = root
  let hold = anchorHolds.get(root)
  if (!hold) {
    hold = {count: 0, value: style.getPropertyValue('overflow-anchor'), priority: style.getPropertyPriority('overflow-anchor')}
    anchorHolds.set(root, hold)
    style.setProperty('overflow-anchor', 'none', 'important')
  }
  const held = hold
  held.count++
  return () => {
    held.count--
    if (held.count) return
    anchorHolds.delete(root)
    if (style.getPropertyValue('overflow-anchor') !== 'none' || style.getPropertyPriority('overflow-anchor') !== 'important') return
    if (held.value) style.setProperty('overflow-anchor', held.value, held.priority)
    else style.removeProperty('overflow-anchor')
  }
}
