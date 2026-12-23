// What a change of scope draws leaving (react/scope-ghosts.ts).

/**
 * At most how many blocks a change of scope draws leaving (`drawGhosts`): past it, the rest go at once, so a page that
 * drops thousands of rows doesn't copy them all.
 */
export const glideGhostLimit = 400
/** Marks the layer a change of scope draws what leaves in: not a block of the page, so no later glide moves or copies it. */
export const glideGhostAttribute = 'data-projections-glide-ghosts'
/** The prefix of the fresh IDs a ghost gives what its own copy refers to (an SVG arc, mask or clip): unique in the page. */
export const glideGhostIdPrefix = 'projections-ghost-'
/**
 * A ghost layer's own style: taking no room or pointer. Its left and width are set to the document's scrollable area
 * when it is added. Clip horizontally, but not vertically, so a wide ghost cannot zoom out a phone's viewport.
 */
export const ghostLayerStyle =
  'position:absolute;left:0;top:0;width:0;height:0;margin:0;padding:0;border:0;background:none;transform:none;display:block;overflow-x:clip;overflow-y:visible;pointer-events:none'
