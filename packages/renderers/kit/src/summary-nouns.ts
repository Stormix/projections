// Looking up and combining a renderer's summary nouns, for the summary helpers (summary.ts).
import {definitionPointer, type SummaryNouns} from '@githubnext/projections-renderer-sdk/presentation'
import {frameMessageLimits, type RendererProjection, type SummaryItem} from '@githubnext/projections-renderer-sdk/protocol'

/** One kind's entry in `nouns`: its collection's key (`entities:index`) first, then the bare kind. */
export function nounEntry(nouns: SummaryNouns, kind: string, collection: 'entities' | 'relationships') {
  if (typeof nouns === 'function') return nouns(kind, collection)
  const key = [`${collection}:${kind}`, kind].find(name => Object.hasOwn(nouns, name))
  if (key === undefined) return undefined
  return nouns[key]
}

/**
 * `nouns` with the definition's words (`presentation.kinds.<kind>.noun`) for each kind it names, as
 * `withDefinitionNouns` words the figures: a kind counted item by item takes them, keeping the rest of its entry (its
 * `parent`); a kind the nouns hide, or count by key, keeps its entry. Wording the kinds before they're placed keeps
 * kinds the definition names alike together (`summaryItems`).
 */
export function definitionNouns(
  nouns: SummaryNouns | undefined,
  kinds: RendererProjection['kinds'],
  worded = new Set<string>(),
): SummaryNouns | undefined {
  if (!kinds) return nouns
  return (kind, collection) => {
    const entry = nouns === undefined ? undefined : nounEntry(nouns, kind, collection)
    const defined = Object.hasOwn(kinds, kind) ? kinds[kind]?.noun : undefined
    if (!defined || entry === false || (entry !== undefined && ('distinct' in entry || entry.summary === false))) return entry
    // Each count it words in the definition's noun, by collection and kind (`withNounReferences`).
    worded.add(countKey(collection, kind))
    return {...entry, singular: defined.singular, plural: defined.plural}
  }
}

/** A count's key among the counts worded in the definition's noun: its collection and kind. */
export function countKey(collection: string | undefined, kind: string): string {
  return `${collection ?? ''}:${kind}`
}

/**
 * Count figures whose noun is the definition's (`presentation.kinds.<kind>.noun`, as `definitionNouns` worded them)
 * with the pointer to it (`SummaryCountNoun.definition`), so a host that reads extended summary nouns words the figure
 * in the viewer's language from the definition's catalogs. A figure in the renderer's own words keeps them.
 */
export function withNounReferences(items: SummaryItem[], worded: ReadonlySet<string>): SummaryItem[] {
  return items.map(item => {
    if (item.type !== 'count' || !item.noun || !worded.has(countKey(item.collection, item.kind))) return item
    const definition = definitionPointer(['presentation', 'kinds', item.kind, 'noun'])
    // A kind whose escaped pointer is longer than the protocol takes keeps its words alone.
    if (definition.length > frameMessageLimits.key) return item
    else return {...item, noun: {...item.noun, definition}}
  })
}
