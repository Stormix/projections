// Catalogs and resolution (decision 0099): a message is taken from the first locale of the viewer's chain that has it in
// any catalog, the most specific owner first, and keeps the locale it was found in, so a fallback reads as correct
// English rather than English words under another language's rules.
import {nounLocale} from '../../constants.js'

/** One owner's messages in one locale: MessageFormat 2 sources by message ID. */
export type MessageCatalog = Readonly<Record<string, string>>

/** One owner's catalogs, by BCP 47 locale (`en`, `pt-BR`). */
export type MessageCatalogs = Readonly<Record<string, MessageCatalog>>

/** A message as resolved (`resolveMessage`): its source, and the locale it was found in, which it is formatted in. */
export interface ResolvedMessage {
  /** The message's MessageFormat 2 source. */
  source: string
  /** The BCP 47 locale it was found in, which it is formatted in. */
  locale: string
}

/** `tag` in its canonical case (`pt-BR`, not `PT-br`), without extensions; undefined when it isn't a BCP 47 tag. */
function canonical(tag: string): string | undefined {
  try {
    return new Intl.Locale(tag).baseName
  } catch {
    return undefined
  }
}

/** Whether `tag` is a BCP 47 locale tag (`pt-BR`, `en-u-nu-latn`), one a catalog may be keyed by. */
export function isLocaleTag(tag: string): boolean {
  return canonical(tag) !== undefined
}

/** Each shorter tag of `tag`, longest first: `zh-Hant-TW`, `zh-Hant`, `zh`. */
function shorter(tag: string): string[] {
  const parts = tag.split('-')
  return parts.map((_part, index) => parts.slice(0, parts.length - index).join('-'))
}

/**
 * The locales a viewer of `locale` reads, in order: the locale, each shorter tag of it, then English, the language
 * every message has (`pt-BR`, `pt`, `en`). Each tag is canonical and said once; a tag that isn't BCP 47 is left out.
 */
export function localeChain(locale: string | undefined): string[] {
  const tag = locale === undefined ? undefined : canonical(locale)
  const chain = tag === undefined ? [] : shorter(tag)
  return [...new Set([...chain, nounLocale])]
}

/** One catalog under the locale it is keyed by: its full canonical tag, extensions included (`en-u-nu-arab`). */
interface TaggedCatalog<T> {
  tag: string
  catalog: Readonly<Record<string, T>>
}

/**
 * `catalogs` by each key's canonical base locale, so `pt-br` finds `pt-BR` and `en-u-nu-arab` finds `en`, each keeping
 * its full canonical tag, which a message found in it is formatted in (its numbering system included); in the order
 * given. A key that isn't a BCP 47 tag is left out.
 */
function byCanonicalLocale<T>(
  catalogs: Readonly<Record<string, Readonly<Record<string, T>>>>,
): ReadonlyMap<string, readonly TaggedCatalog<T>[]> {
  const found = new Map<string, TaggedCatalog<T>[]>()
  for (const [key, catalog] of Object.entries(catalogs)) {
    const base = canonical(key)
    if (base !== undefined) found.set(base, [...(found.get(base) ?? []), {tag: new Intl.Locale(key).toString(), catalog}])
  }
  return found
}

/**
 * A resolver of messages for a viewer's `chain` (`localeChain`) over owners' catalogs, the most specific owner first
 * (a repository's, a definition's, a renderer's, then the message's own owner's): for each message, the first locale
 * of the chain that any owner has it in, and within that locale, the first owner that has it. Undefined for an ID no
 * owner has in any locale of the chain.
 */
export function messageResolver(chain: readonly string[], owners: readonly MessageCatalogs[]): (id: string) => ResolvedMessage | undefined {
  const layers = owners.map(byCanonicalLocale)
  return id => {
    for (const locale of chain) {
      for (const layer of layers) {
        for (const {tag, catalog} of layer.get(locale) ?? []) {
          const source = Object.hasOwn(catalog, id) ? catalog[id] : undefined
          if (typeof source === 'string') return {source, locale: tag}
        }
      }
    }
    return undefined
  }
}

/** An entry of a catalog as found for a viewer (`entryFinder`): the entry, and the locale it was found in. */
export interface FoundEntry<T> {
  /** The catalog's entry. */
  entry: T
  /** The BCP 47 locale whose catalog had it. */
  locale: string
}

/**
 * A finder of entries for a viewer's `chain` in one owner's `catalogs` (by locale): for a key, the first locale of the
 * chain whose catalog has an entry of its own under it that `accepts` takes. Undefined when none does.
 */
export function entryFinder<C>(
  chain: readonly string[],
  catalogs: Readonly<Record<string, Readonly<Record<string, C>>>>,
): <T extends C>(key: string, accepts: (entry: C) => entry is T) => FoundEntry<T> | undefined {
  const layer = byCanonicalLocale(catalogs)
  return <T extends C>(key: string, accepts: (entry: C) => entry is T) => {
    for (const locale of chain) {
      for (const {tag, catalog} of layer.get(locale) ?? []) {
        const entry = Object.hasOwn(catalog, key) ? catalog[key] : undefined
        if (entry !== undefined && accepts(entry)) return {entry, locale: tag}
      }
    }
    return undefined
  }
}
