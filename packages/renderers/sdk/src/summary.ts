import type {Comparison, Entity, Extraction, Relationship} from '@githubnext/projections-schemas'
import {rendererLimits, type DeclaredNoun, type SummaryItem, type SummaryNoun} from './protocol.js'
import {compareIds} from './order.js'
import {isKindCount, keyedFact, keyedFactId, type SummaryKindCount} from './summary-distinct.js'
import {summaryFigureKey, subsetOrder, type PlacedFigure} from './summary-parents.js'

export type {SummaryKindCount} from './summary-distinct.js'
export {summaryFigureKey} from './summary-parents.js'

/** What a summary counts: one extraction, or a comparison of two (the shape of `InitPayload` and the host's subject). */
export type SummarySubject =
  | {mode: 'extraction'; extraction: Extraction}
  | {mode: 'comparison'; before: Extraction; after: Extraction; comparison: Comparison}

/** The change statuses a summary counts per kind. */
export const summaryDeltas = ['added', 'removed', 'modified'] as const
/** One of `summaryDeltas`. */
export type SummaryDelta = (typeof summaryDeltas)[number]

/** The counts of one extraction kind in one collection: its total (in `after` for a comparison) and, for a comparison, its changes by status. */
export interface SummaryCount {
  /** Whether `kind` names entities or relationships. */
  collection: 'entities' | 'relationships'
  /** The extraction kind, as the extraction spells it. */
  kind: string
  /** Items of the kind in the extraction, or in `after` for a comparison. */
  count: number
  /** For a comparison, added items of the kind (by their `after` item). */
  added?: number
  /** For a comparison, removed items of the kind (by their `before` item). */
  removed?: number
  /** For a comparison, modified items of the kind (by their `after` item). */
  modified?: number
}

/**
 * A renderer's words for kinds: a noun per kind (`DeclaredNoun`, whose `summary: false` names a kind the summary leaves
 * out), `false` to hide a kind's count (leave it out of the summary), or a `SummaryKindCount` to count a kind's items
 * by a key, so items that share one count once. A key may name one collection's kind (`relationships:index`), which
 * wins over the bare kind. As a function (given the kind and its collection), `undefined` keeps the host's words.
 * Either way, the summary shows kinds in count order (`summaryCounts`), whatever order the nouns name them in, except
 * that a count of a subset of another kind comes directly after it: the kind a noun's `parent` names (`SummaryParent`;
 * `false` keeps the count in its own place), else the one the data shows (`summaryItems`).
 */
export type SummaryNouns =
  | Readonly<Record<string, DeclaredNoun | SummaryKindCount | false>>
  | ((kind: string, collection: 'entities' | 'relationships') => DeclaredNoun | SummaryKindCount | false | undefined)

type Collection = 'entities' | 'relationships'

/**
 * Counts each extraction kind of a subject, per collection: its items in the extraction, or in `after` for a
 * comparison, and for a comparison its changes by status (an added or modified change by its `after` item's kind, a
 * removed one by its `before` item's). Kinds come in the order a summary shows them by default: entity kinds, then
 * relationship kinds, each by count (largest first), then name. A kind only `before` has is counted with a total of 0.
 */
export function summaryCounts(subject: SummarySubject): SummaryCount[] {
  const counts = new Map<string, SummaryCount>()
  const entry = (kind: string, collection: Collection) => {
    const key = `${collection}:${kind}`
    let found = counts.get(key)
    if (!found) counts.set(key, (found = {collection, kind, count: 0}))
    return found
  }
  const total = (extraction: Extraction) => {
    for (const collection of ['entities', 'relationships'] as const) {
      for (const item of extraction[collection] as (Entity | Relationship)[]) entry(item.kind, collection).count++
    }
  }
  if (subject.mode === 'extraction') total(subject.extraction)
  else {
    const {before, after, comparison} = subject
    total(after)
    const index = (extraction: Extraction) => ({
      entities: new Map<string, Entity | Relationship>(extraction.entities.map(item => [item.id, item])),
      relationships: new Map<string, Entity | Relationship>(extraction.relationships.map(item => [item.id, item])),
    })
    const sides = {before: index(before), after: index(after)}
    for (const collection of ['entities', 'relationships'] as const) {
      for (const item of before[collection] as (Entity | Relationship)[]) entry(item.kind, collection)
    }
    for (const change of comparison.changes) {
      if (change.status === 'unchanged') continue
      const side = change.status === 'removed' || change.after[0] === undefined ? 'before' : 'after'
      const id = side === 'before' ? change.before[0] : change.after[0]
      const item = id === undefined ? undefined : sides[side][change.collection].get(id)
      if (!item) continue
      const found = entry(item.kind, change.collection)
      found[change.status] = (found[change.status] ?? 0) + 1
    }
  }
  const order = (collection: Collection) =>
    [...counts.values()].filter(item => item.collection === collection).toSorted((a, b) => b.count - a.count || compareIds(a.kind, b.kind))
  return [...order('entities'), ...order('relationships')]
}

const clip = (text: string) => (text.length <= rendererLimits.summaryNoun ? text : `${text.slice(0, rendererLimits.summaryNoun - 1)}…`)

/**
 * A subject's summary, as a renderer posts it: a count figure (`type: 'count'`) per kind and collection (`summaryCounts`), worded with `nouns` where it gives
 * a noun and without one otherwise (the host writes the kind as written, `kindCountText`), leaving out the kinds it maps to `false` and counting by key
 * the kinds it maps to a `SummaryKindCount` as a fact in the kind's place (`keyedFact`). It leaves out the kinds
 * whose noun says `summary: false` too. In count order, except that a count of a subset of another kind's items comes
 * directly after that kind's count (`subsetOrder`): the parent a noun declares (`parent`), else the one the data shows.
 * Counts named alike, which hosts draw as one figure, stay together. At most `rendererLimits.summaryItems` figures.
 */
export function summaryItems(subject: SummarySubject, nouns?: SummaryNouns): SummaryItem[] {
  const counts = summaryCounts(subject)
  const own = (key: string) => (nouns && typeof nouns === 'object' && Object.hasOwn(nouns, key) ? nouns[key] : undefined)
  const lookup = (count: SummaryCount) =>
    typeof nouns === 'function' ? nouns(count.kind, count.collection) : (own(`${count.collection}:${count.kind}`) ?? own(count.kind))
  // Items are built only for the figures kept: a keyed fact reads every item of its kind.
  const figures: PlacedFigure<() => SummaryItem>[] = []
  for (const count of counts) {
    const entry = lookup(count)
    if (entry === false || (!isKindCount(entry) && entry?.summary === false) || count.kind.length > rendererLimits.summaryKind) continue
    const words = isKindCount(entry) ? entry.noun : entry
    const noun = words && {singular: clip(words.singular), plural: clip(words.plural)}
    const placed = {count, parent: entry?.parent}
    if (isKindCount(entry) && noun && keyedFactId(count).length <= rendererLimits.summaryKind) {
      const {distinct} = entry
      const item = () => keyedFact(subject, count, distinct, noun)
      figures.push({...placed, item, group: summaryFigureKey({type: 'fact', id: keyedFactId(count), count: 0, noun}), distinct})
    } else {
      const item: SummaryItem = {type: 'count', ...count, ...(noun ? {noun} : {})}
      figures.push({...placed, item: () => item, group: summaryFigureKey(item)})
    }
  }
  return subsetOrder(subject, figures)
    .slice(0, rendererLimits.summaryItems)
    .map(item => item())
}

/**
 * `count` items of `kind`, as every count of Projections says it: in the kind's declared words (`noun`), `3 packages`;
 * else the kind exactly as written with the count after it, `service (3)`. Nothing derives a plural from a kind's name.
 */
export function kindCountText(count: number, kind: string, noun: SummaryNoun | undefined, locale?: string): string {
  const number = count.toLocaleString(locale)
  return noun ? `${number} ${count === 1 ? noun.singular : noun.plural}` : `${kind} (${number})`
}

/**
 * A figure's total in words, in the locale's digits: `1 workspace`, `12 workspaces`; a count figure without a noun,
 * its `kind` as written, `service (3)` (`kindCountText`). A noun that may be absent needs the kind to write instead.
 */
export function summaryCountText(count: number, noun: SummaryNoun, locale?: string): string
export function summaryCountText(count: number, noun: SummaryNoun | undefined, locale: string | undefined, kind: string): string
export function summaryCountText(count: number, noun: SummaryNoun | undefined, locale?: string, kind = ''): string {
  return kindCountText(count, kind, noun, locale)
}

/** The sign before each kind of change count: plus, a minus sign (U+2212), or a tilde. */
const deltaSigns: Record<SummaryDelta, string> = {added: '+', removed: '\u2212', modified: '~'}

/** A change count as a summary bar shows it: `+2` added, `−1` removed (a minus sign), `~3` modified. */
export function summaryDeltaText(delta: SummaryDelta, count: number, locale?: string): string {
  return `${deltaSigns[delta]}${count.toLocaleString(locale)}`
}

/** A change count in words, for accessible names: `2 added`, `1 removed`, `3 modified`. */
export function summaryDeltaWords(delta: SummaryDelta, count: number, locale?: string): string {
  return `${count.toLocaleString(locale)} ${delta}`
}

/**
 * The summary as one sentence, the same words the summary bar shows: `12 workspaces · 18 dependencies` for one
 * revision, `12 workspaces +1 −1 · 18 dependencies +2` for a comparison (changes that didn't happen are left out).
 */
export function summarySentence(
  items: readonly {
    noun?: SummaryNoun | undefined
    kind?: string | undefined
    count: number
    added?: number | undefined
    removed?: number | undefined
    modified?: number | undefined
  }[],
  locale?: string,
): string {
  return items
    .map(item =>
      [
        summaryCountText(item.count, item.noun, locale, item.kind ?? ''),
        ...summaryDeltas.filter(delta => (item[delta] ?? 0) > 0).map(delta => summaryDeltaText(delta, item[delta]!, locale)),
      ].join(' '),
    )
    .join(' · ')
}
