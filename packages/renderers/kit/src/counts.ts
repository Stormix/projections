// Counts and kinds in words.
import type {SummaryNoun} from '@githubnext/projections-renderer-sdk/protocol'
import {formatKitMessage, kitMessages, type KitMessages} from './messages.js'

/** `count` and its noun, in the locale's digits: `1 package`, `3 packages`. Both words are the caller's: none is derived. */
export function countText(count: number, singular: string, plural: string, locale?: string): string {
  return `${count.toLocaleString(locale)} ${count === 1 ? singular : plural}`
}

/** `count` items of `kind`, as every count of Projections says it (the SDK's `kindCountText`). */
export {kindCountText} from '@githubnext/projections-renderer-sdk/presentation'

/**
 * `count` items of `kind` in the kit's `messages` (its English by default): in the kind's declared words (`noun`),
 * `3 packages` (`count.noun`), else the kind as written, `service (3)` (`count.kind`); in English, what `kindCountText`
 * says.
 */
export function kindCountWords(count: number, kind: string, noun: SummaryNoun | undefined, messages: KitMessages = kitMessages): string {
  if (noun) return formatKitMessage('count.noun', {count, noun}, messages)
  else return formatKitMessage('count.kind', {count, kind}, messages)
}

/**
 * The attribute of an element whose header shows how many items it lists, with that count (`Group`'s `count`): the
 * `header-counts` renderer check holds it to the items it visibly lists (`listedAttribute`).
 */
export const countedAttribute = 'data-projections-count'

/**
 * The attribute of a counted element whose items aren't inside it, naming them by ID as a JSON array: a graph tray, whose
 * cards are drawn over it. The `header-counts` check counts those of them drawn (by `data-entity-id`, or a graph's
 * synthetic card's `data-graph-synthetic`).
 */
export const countOfAttribute = 'data-projections-count-of'

/**
 * The attribute of a counted element whose list is cut (a limit draws only some of its items), with how many items it
 * is cut from (`GroupCount.source`); its header then reads `500 of 600`. The `header-counts` check holds it to the
 * items it names (`countSourceAttribute`), each one the documents have.
 */
export const countTotalAttribute = 'data-projections-count-total'

/** The attribute naming, by row ID as a JSON array (an ID may hold spaces), every item a counted element's list is cut from. */
export const countSourceAttribute = 'data-projections-count-source'

/** The attribute of the element in a counted header that shows the count, whose text the check reads it in. */
export const countLabelAttribute = 'data-projections-count-label'

/**
 * The attribute of one thing a counted element lists, with how many of its items it stands for: 1 for a row or card,
 * a closed fold's count, and 0 for an open fold, whose items follow it (`listedMark`).
 */
export const listedAttribute = 'data-projections-listed'

/**
 * The attributes of one thing a list draws, standing for `items` of what its header counts: 1 for a row or card (the
 * kit's `EntityCard` marks itself), a closed fold's count and 0 for an open one (the kit's `Fold` marks itself).
 */
export function listedMark(items = 1): {'data-projections-listed': string} {
  return {'data-projections-listed': String(items)}
}
