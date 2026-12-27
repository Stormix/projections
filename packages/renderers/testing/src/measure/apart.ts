// What a renderer draws of an entity in a layer apart from its element, which its paint samples read as its own.

/** What a renderer draws of an entity apart from its element (see `drawnApart`). */
export interface DrawnApart {
  /** The heading the kit draws over a boundary's relationships (`data-label-of`): read as the entity's paint and text. */
  labels: Element[]
  /**
   * Parts painted in the entity's category in another layer (`data-projections-category-of`, the SDK's `categoryOf`),
   * such as a circle's name above every circle: read for their category's colour only, since their text and size follow
   * the layout (a name cut to its circle's room).
   */
  categorical: Element[]
}

/**
 * What a renderer draws of an entity in a layer apart from its element (`DrawnApart`), whose copy in the element is
 * unseen. A part inside the element, or inside another part read here, is read once. A heading's halo
 * (`haloGround`), the ground drawn round its letters, is left out.
 */
export function drawnApart(element: Element): DrawnApart {
  const id = element.getAttribute('data-entity-id')
  if (id === null) return {labels: [], categorical: []}
  const scope = element.closest('svg') ?? element.ownerDocument
  const labels = [...scope.querySelectorAll(`[data-label-of="${CSS.escape(id)}"]`)]
  const parts = [...scope.querySelectorAll(`[data-projections-category-of="${CSS.escape(id)}"]`)]
  const seen = (part: Element) => element.contains(part) || labels.some(label => label.contains(part))
  return {labels, categorical: parts.filter(part => !seen(part) && !parts.some(other => other !== part && other.contains(part)))}
}
