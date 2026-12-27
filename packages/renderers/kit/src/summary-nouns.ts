// Looking up and combining a renderer's summary nouns, for the summary helpers (summary.ts).
import type {SummaryNouns} from '@githubnext/projections-renderer-sdk/presentation'
import type {RendererProjection} from '@githubnext/projections-renderer-sdk/protocol'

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
export function definitionNouns(nouns: SummaryNouns | undefined, kinds: RendererProjection['kinds']): SummaryNouns | undefined {
  if (!kinds) return nouns
  return (kind, collection) => {
    const entry = nouns === undefined ? undefined : nounEntry(nouns, kind, collection)
    const defined = Object.hasOwn(kinds, kind) ? kinds[kind]?.noun : undefined
    if (!defined || entry === false || (entry !== undefined && ('distinct' in entry || entry.summary === false))) return entry
    return {...entry, singular: defined.singular, plural: defined.plural}
  }
}
