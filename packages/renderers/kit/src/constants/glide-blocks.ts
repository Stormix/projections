// What a change of scope measures of the page (react/glide-blocks.ts).

/**
 * The most elements a page's view change measures, as measuring every element of it would hold up the frame the change
 * starts in. Past it, a block that holds no item (`data-entity-id`) is measured without what it holds, which moves with
 * it, but for what the room left under the limit lets it look inside, so a large page still glides every item; a page
 * still past it lands at once.
 */
export const glideElementLimit = 4000
