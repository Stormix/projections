// The words a host sends a frame from catalogs above the renderer's own (decision 0099): a definition's, by locale, for
// the frame's locale chain. A malformed entry is a presentation hint gone wrong: it is dropped, never the environment.
import {isLocaleTag} from '../presentation/messages/catalogs.js'
import {frameMessageLimits} from '../constants.js'
import {record} from './validation.js'

export {frameMessageLimits}

/** A noun's forms by CLDR plural category in its language (`one`, `few`, `many`, `other`); `other` is required. */
export type NounForms = Readonly<Partial<Record<Intl.LDMLPluralRule, string>>> & {readonly other: string}

/** One set of a noun's forms: by plural category, and by each case its language's messages use (`accusative`). */
export interface NounVariant {
  /** Its forms by plural category: the nominative, where the language has cases. */
  forms: NounForms
  /** Its forms in each other case, by the case's name; a case it doesn't list says `forms`. */
  cases?: Readonly<Record<string, NounForms>>
}

/**
 * A noun as a catalog words it, with the grammar its language's messages need: its forms and cases, its gender
 * (`:kit:gender`), named variants such as a Swedish definite noun (`:kit:noun variant=definite`), and other traits
 * messages select on, such as animacy (`:kit:trait name=animacy`).
 */
export interface CatalogNoun extends NounVariant {
  /** Its grammatical gender, as its language's messages name it (`masculine`, `feminine`). */
  gender?: string
  /** Other named sets of its forms; a variant it doesn't list says its own `forms`. */
  variants?: Readonly<Record<string, NounVariant>>
  /** Other properties its language's grammar selects on, by name: `{animacy: 'animate'}`. */
  traits?: Readonly<Record<string, string>>
}

/**
 * One owner's words in one locale, as a frame receives them. A key that starts with `/` is a JSON Pointer to a
 * definition's own text (`/title`, `/presentation/kinds/secret/noun`, `/presentation/kinds/dependency/fields/version/phrase`),
 * worded as plain text or, for a noun, as a `CatalogNoun`. Any other key is a kit or renderer message ID the definition
 * rewords for its own projection, worded in MessageFormat 2.
 */
export type FrameCatalog = Readonly<Record<string, string | CatalogNoun>>

/**
 * The words a host sends a frame from catalogs above the renderer's own (`RendererEnvironment.messages`), each a map
 * from a BCP 47 locale to a catalog, for the locales of the frame's chain (`localeChain`) only. The kit finishes the
 * resolution in the frame: an override in `MountOptions.messages` first, then, for each locale of the chain, the
 * definition's catalog, the renderer's and the kit's. The protocol's English (`RendererProjection`) stays the fallback.
 */
export interface FrameMessages {
  /** The definition's catalogs: its own text, and the kit's and renderer's messages it rewords for its projection. */
  definition?: Readonly<Record<string, FrameCatalog>>
}

/** The first `limit` entries of `value` that `parse` takes, parsed, in order: it parses none past them. */
function firstWellFormed<T>(
  value: Record<string, unknown>,
  parse: (key: string, entry: unknown) => T | undefined,
  limit: number,
): [string, T][] {
  const kept: [string, T][] = []
  for (const [key, entry] of Object.entries(value)) {
    if (kept.length >= limit) break
    const parsed = parse(key, entry)
    if (parsed !== undefined) kept.push([key, parsed])
  }
  return kept
}

/**
 * Whether `entry` is a message ID's blank wording, which its owner decides about (a blank `legend.entity-kinds` leaves
 * the legend untitled): a definition's own text, under a pointer, is never blank.
 */
function blankMessage(key: string, entry: unknown): entry is string {
  return !key.startsWith('/') && typeof entry === 'string' && entry.trim().length === 0 && entry.length <= frameMessageLimits.text
}

/** Whether `value` is text a catalog may hold: not blank, and at most `frameMessageLimits.text` code points. */
function catalogText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && Array.from(value).length <= frameMessageLimits.text
}

/** Whether `value` is a name a noun's grammar uses for a case, variant, gender or trait (`accusative`, `definite`). */
function grammarName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && Array.from(value).length <= frameMessageLimits.grammarName
}

/** `value`'s forms by plural category, keeping each well-formed one; undefined without a well-formed `other`. */
function parseForms(value: unknown): NounForms | undefined {
  if (!record(value) || !nounWord(value.other)) return undefined
  const categories: readonly Intl.LDMLPluralRule[] = ['zero', 'one', 'two', 'few', 'many']
  const forms: Partial<Record<Intl.LDMLPluralRule, string>> = {}
  for (const category of categories) {
    const form = value[category]
    if (nounWord(form)) forms[category] = form
  }
  return {...forms, other: value.other}
}

/** Whether `value` is one of a noun's forms: not blank, and at most `frameMessageLimits.nounWord` code points. */
function nounWord(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && Array.from(value).length <= frameMessageLimits.nounWord
}

/** The well-formed entries of a map by grammar name (`cases`, `variants`, `traits`), parsed by `parse`. */
function parseNamed<T>(value: unknown, parse: (entry: unknown) => T | undefined): Readonly<Record<string, T>> | undefined {
  if (!record(value)) return undefined
  const named = firstWellFormed(value, (name, entry) => (grammarName(name) ? parse(entry) : undefined), frameMessageLimits.grammarNames)
  // Own entries whatever their names, `__proto__` included, which an assignment would take as the prototype.
  if (named.length) return Object.fromEntries(named)
  else return undefined
}

/** One set of a noun's forms (`NounVariant`), or undefined without well-formed `forms`. */
function parseVariant(value: unknown): NounVariant | undefined {
  if (!record(value)) return undefined
  const forms = parseForms(value.forms)
  if (!forms) return undefined
  const cases = parseNamed(value.cases, parseForms)
  return {forms, ...(cases ? {cases} : {})}
}

/** A catalog's noun (`CatalogNoun`), keeping its well-formed grammar; undefined without well-formed `forms`. */
function parseNoun(value: unknown): CatalogNoun | undefined {
  const variant = parseVariant(value)
  if (!variant || !record(value)) return undefined
  const variants = parseNamed(value.variants, parseVariant)
  const traits = parseNamed(value.traits, entry => (grammarName(entry) ? entry : undefined))
  return {
    ...variant,
    ...(grammarName(value.gender) ? {gender: value.gender} : {}),
    ...(variants ? {variants} : {}),
    ...(traits ? {traits} : {}),
  }
}

/** One catalog's well-formed entries: text or a noun under a key of at most `frameMessageLimits.key` characters. */
function parseCatalog(value: unknown): FrameCatalog | undefined {
  if (!record(value)) return undefined
  const entries = Object.entries(value)
    .slice(0, frameMessageLimits.entries)
    .flatMap(([key, entry]): [string, string | CatalogNoun][] => {
      if (!key || key.length > frameMessageLimits.key) return []
      if (catalogText(entry) || blankMessage(key, entry)) return [[key, entry]]
      const noun = parseNoun(entry)
      if (noun) return [[key, noun]]
      else return []
    })
  if (entries.length) return Object.fromEntries(entries)
  else return undefined
}

/** An owner's catalogs by BCP 47 locale, keeping at most `frameMessageLimits.locales` well-formed ones. */
function parseCatalogs(value: unknown): Readonly<Record<string, FrameCatalog>> | undefined {
  if (!record(value)) return undefined
  const catalogs = firstWellFormed(
    value,
    (locale, catalog) => (isLocaleTag(locale) ? parseCatalog(catalog) : undefined),
    frameMessageLimits.locales,
  )
  if (catalogs.length) return Object.fromEntries(catalogs)
  else return undefined
}

/** A frame's words from catalogs (`FrameMessages`), keeping only well-formed entries; undefined when none are. */
export function parseFrameMessages(value: unknown): FrameMessages | undefined {
  if (!record(value)) return undefined
  const definition = parseCatalogs(value.definition)
  if (definition) return {definition}
  else return undefined
}
