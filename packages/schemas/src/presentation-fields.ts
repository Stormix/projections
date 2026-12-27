import {dataRules, type DataRule} from './domains.js'
import type {Extraction} from './index.js'

/** An item's kind: what decides which presentation fields apply to it. */
interface Kinded {
  kind: string
}

/**
 * Which `data` fields a comparison never counts as changed (decision 0074): those an extractor supplies in its
 * ecosystem's own idiom for presentation, beside the structured fields a comparison judges. Show them like any data;
 * just don't report a difference in one as a change.
 */
export interface PresentationFields {
  /**
   * The presentation fields of one matched pair of `collection`: those presentation for both versions, each marked by
   * the schema's data rules or declared in its own extraction's `presentation` list. An item on one side only has none:
   * its addition or removal is the change.
   */
  of: (collection: 'entities' | 'relationships', before: Kinded | undefined, after: Kinded | undefined) => ReadonlySet<string>
}

const rules = dataRules as readonly DataRule[]

/** The fields the schema marks for an item of one extraction (its vocabularies declared). */
function marked(extraction: Extraction, collection: string, item: Kinded): string[] {
  return rules
    .filter(
      rule =>
        rule.schema === extraction.schema &&
        (rule.vocabulary === undefined || (extraction.vocabularies ?? []).includes(rule.vocabulary)) &&
        rule.collection === collection &&
        (rule.kinds === undefined || rule.kinds.includes(item.kind)),
    )
    .flatMap(rule => Object.entries(rule.fields).flatMap(([name, field]) => (field.presentation ? [name] : [])))
}

/** The fields an extraction declares for an item. */
function declared(extraction: Extraction, collection: string, item: Kinded): string[] {
  return (extraction.presentation ?? [])
    .filter(
      declaration =>
        (declaration.collection ?? 'entities') === collection && (declaration.kinds === undefined || declaration.kinds.includes(item.kind)),
    )
    .map(declaration => declaration.field)
}

/** The presentation fields of one version of an item: marked by its schema or declared by its extraction. */
function side(extraction: Extraction, collection: string, item: Kinded): Set<string> {
  return new Set([...marked(extraction, collection, item), ...declared(extraction, collection, item)])
}

/**
 * The presentation fields of a comparison's two extractions (`before` and `after`; the same one twice for a single
 * extraction), by the Engine's rule: a field is presentation for a pair when it is for both versions.
 */
export function presentationFields(sides: {before: Extraction; after: Extraction}): PresentationFields {
  return {
    of(collection, before, after) {
      if (!before || !after) return new Set()
      const old = side(sides.before, collection, before)
      return new Set([...side(sides.after, collection, after)].filter(field => old.has(field)))
    },
  }
}
