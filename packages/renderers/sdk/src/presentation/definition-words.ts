// A definition's own text in the viewer's language (decision 0099): the host sends the definition's catalogs for the
// frame's locale chain (`RendererEnvironment.messages`), keyed by JSON Pointer into the definition, and each reader
// takes the first locale of the chain that words it, else the projection's English.
import {parseFrameMessages, type CatalogNoun, type FrameCatalog, type FrameMessages} from '../protocol/frame-messages.js'
import type {RendererEnvironment, RendererKind, RendererProjection} from '../protocol/frame.js'
import {entryFinder, isLocaleTag, localeChain, type FoundEntry} from './messages/catalogs.js'
import type {NounData} from './messages/functions.js'

/** One reference token of a JSON Pointer (RFC 6901): `segment` with `~` written `~0` and `/` written `~1`. */
function pointerToken(segment: string): string {
  return segment.replaceAll('~', '~0').replaceAll('/', '~1')
}

/** The JSON Pointer (RFC 6901) to a definition's field at `path`: `['presentation', 'kinds', 'a/b']` is `/presentation/kinds/a~1b`. */
export function definitionPointer(path: readonly string[]): string {
  return path.map(segment => `/${pointerToken(segment)}`).join('')
}

/** A catalog's noun (`CatalogNoun`) as a message words it (`NounData`), in the `locale` its entry was found in. */
export function catalogNounData(noun: CatalogNoun, locale: string): NounData {
  const {forms, cases, variants, gender, traits} = noun
  return {singular: forms.one ?? forms.other, plural: forms.other, forms, cases, variants, gender, traits, locale}
}

/** Whether a catalog's entry is text: a title or a phrase. */
const isText = (entry: string | CatalogNoun): entry is string => typeof entry === 'string'

/** Whether a catalog's entry is a noun. */
const isNoun = (entry: string | CatalogNoun): entry is CatalogNoun => typeof entry !== 'string'

/** A finder of the definition's words for one frame: an entry by its pointer, in the first locale of the chain that has it. */
type Finder = <T extends string | CatalogNoun>(
  key: string,
  accepts: (entry: string | CatalogNoun) => entry is T,
) => FoundEntry<T> | undefined

/** The noun at `pointer` in the frame's language (`catalogNounData`), else `english`. */
function nounAt(find: Finder, pointer: string, english: NounData): NounData {
  const found = find(pointer, isNoun)
  return found ? catalogNounData(found.entry, found.locale) : english
}

/** One kind's presentation (`RendererKind`) with its noun and its fields' phrases in the frame's language. */
function localizedKind(find: Finder, kind: string, presented: RendererKind): LocalizedKind {
  const base = ['presentation', 'kinds', kind]
  const noun = presented.noun && nounAt(find, definitionPointer([...base, 'noun']), presented.noun)
  const fields =
    presented.fields &&
    Object.fromEntries(
      Object.entries(presented.fields).map(([field, entry]) => {
        const phrase = find(definitionPointer([...base, 'fields', field, 'phrase']), isText)
        return [field, phrase ? {...entry, phrase: phrase.entry} : entry]
      }),
    )
  return {...presented, ...(noun ? {noun} : {}), ...(fields ? {fields} : {})}
}

/** One kind's presentation in a frame's language (`LocalizedProjection.kinds`): its noun with its grammar. */
export interface LocalizedKind extends Omit<RendererKind, 'noun'> {
  /** The kind's noun, with the forms, grammar and locale a catalog gave it (`catalogNounData`), else its English. */
  noun?: NounData
}

/** A projection with the definition's own text in a frame's language (`localizedProjection`). */
export interface LocalizedProjection extends Omit<RendererProjection, 'noun' | 'kinds'> {
  /** The BCP 47 locale its title was found in, when a catalog worded it; absent for the definition's English. */
  titleLocale?: string
  /** What the projection tracks, with the forms, grammar and locale a catalog gave it, else its English. */
  noun?: NounData
  /** Each kind's presentation, its noun in the frame's language. */
  kinds?: Record<string, LocalizedKind>
}

/**
 * `projection` with the definition's own text in the frame's language: its title, its noun and each kind's noun as the
 * first locale of the frame's chain (`localeChain(environment.locale)`) words them in the definition's catalogs
 * (`environment.messages.definition`), and each field's phrase. A noun keeps the locale it was found in, so a message
 * says its form by that language's plural rules, with its gender, cases and variants. Text no catalog of the chain has
 * stays the projection's English, and a frame without catalogs gets `projection` itself. A title a catalog words says
 * the locale it was found in (`titleLocale`), so it is drawn in that language's direction.
 */
export function localizedProjection(
  projection: RendererProjection,
  environment: Pick<RendererEnvironment, 'locale' | 'messages'> | undefined,
): LocalizedProjection {
  const catalogs: Readonly<Record<string, FrameCatalog>> | undefined = environment?.messages?.definition
  if (!environment || !catalogs) return projection
  const find: Finder = entryFinder(localeChain(environment.locale), catalogs)
  const title = find('/title', isText)
  const noun = projection.noun && nounAt(find, '/presentation/noun', projection.noun)
  const kinds =
    projection.kinds &&
    Object.fromEntries(Object.entries(projection.kinds).map(([kind, presented]) => [kind, localizedKind(find, kind, presented)]))
  const titled = title ? {title: title.entry, titleLocale: title.locale} : {}
  return {...projection, ...titled, ...(noun ? {noun} : {}), ...(kinds ? {kinds} : {})}
}

/**
 * The definition's noun at `pointer` (`/presentation/kinds/table/noun`) as the first locale of the chain of
 * `environment.locale` words it in the definition's catalogs (`catalogNounData`), keeping that locale; undefined when
 * none does. A host words a summary figure that names the definition's noun this way (`SummaryCountNoun.definition`).
 */
export function definitionNoun(environment: Pick<RendererEnvironment, 'locale' | 'messages'>, pointer: string): NounData | undefined {
  const catalogs = environment.messages?.definition
  if (!catalogs) return undefined
  const found = entryFinder(localeChain(environment.locale), catalogs)(pointer, isNoun)
  return found && catalogNounData(found.entry, found.locale)
}

/**
 * What a frame of `locale` is sent of the definition's `catalogs` (`RendererEnvironment.messages`): for each locale of
 * its chain in order (`pt-BR`, `pt`, `en`), the first `frameMessageLimits.locales` catalogs that have usable entries,
 * each under its full canonical tag, extensions included (`en-u-nu-arab`, whose numbers the frame formats in), merged
 * from every tag that canonicalizes to it (`pt-br` and `pt-BR`); none of any other locale. Undefined when it has none.
 * A host finds the definition's words in the same catalogs (`definitionNoun`), so it says what the frame says.
 */
export function frameMessages(catalogs: Readonly<Record<string, FrameCatalog>> | undefined, locale: string): FrameMessages | undefined {
  // By base locale, which the chain names, then by full canonical tag.
  const byLocale = new Map<string, Map<string, FrameCatalog>>()
  for (const [tag, catalog] of Object.entries(catalogs ?? {})) {
    if (!isLocaleTag(tag)) continue
    const [base = tag] = localeChain(tag)
    const full = new Intl.Locale(tag).toString()
    const tags = byLocale.get(base) ?? new Map<string, FrameCatalog>()
    tags.set(full, {...tags.get(full), ...catalog})
    byLocale.set(base, tags)
  }
  const kept = localeChain(locale).flatMap((base): [string, FrameCatalog][] => [...(byLocale.get(base) ?? [])])
  // Bounded as the frame bounds them (`parseFrameMessages`), so the host and the frame read the same entries.
  if (kept.length) return parseFrameMessages({definition: Object.fromEntries(kept)})
  else return undefined
}
