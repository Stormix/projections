// The `kit` namespace's MessageFormat 2 functions (decision 0099): a noun's form for a count, its gender and other
// traits a language selects on, a list joined as a language joins one, and the case a word starts with.
import {DefaultFunctions, getLocaleDir, type MessageFunction, type MessageValue} from 'messageformat/functions'
import {nounLocale} from '../../constants.js'
import type {NounForms, NounVariant} from '../../protocol/frame-messages.js'
import {list} from './list.js'
import {formOf} from './noun-forms.js'
import {numberOf, plainOf, textOf} from './values.js'
import {MessageWord, messageWord} from './word.js'

export {MessageWord, messageWord} from './word.js'
export type {ListPiece} from './list.js'

/** A noun's words and grammar, as a message reads them (see `MessageNoun`). */
export interface NounData {
  /** Its form for one item, CLDR's `one`. */
  singular: string
  /** Its form for any other count, CLDR's `other`. */
  plural: string
  /**
   * Its forms by CLDR plural category in its language (`one`, `few`, `many`, `other`), where it has more than English's
   * two: `:kit:noun` says `forms[category] ?? forms.other`, and `singular` and `plural` aren't read.
   */
  forms?: NounForms | undefined
  /** Its forms in each case its language's messages use (`:kit:noun case=accusative`); a case it doesn't list says `forms`. */
  cases?: Readonly<Record<string, NounForms>> | undefined
  /** Other named sets of its forms (`:kit:noun variant=definite`); a variant it doesn't list says its own forms. */
  variants?: Readonly<Record<string, NounVariant>> | undefined
  /** Its grammatical gender, as the language's messages name it (`masculine`, `feminine`). */
  gender?: string | undefined
  /** Any other property its language's grammar selects on, by name: `{animacy: 'animate'}`. */
  traits?: Readonly<Record<string, string>> | undefined
  /**
   * The BCP 47 locale its words are in, whose plural rules choose its form for a count: a noun keeps the language its
   * entry came from, so a Japanese message with only an English noun says `1 workflow`. English by default.
   */
  locale?: string | undefined
}

/**
 * A noun a message words (`:kit:noun`): its form for one item and for any other count, and, where the language has
 * them, its grammatical gender (`:kit:gender`) and other traits its grammar selects on, such as animacy (`:kit:trait`).
 * A string is a noun with one form for every count.
 */
export type MessageNoun = string | NounData

/** Whether `value` holds a noun's words. */
function isNounData(value: unknown): value is NounData {
  if (typeof value !== 'object' || value === null) return false
  return 'singular' in value && typeof value.singular === 'string' && 'plural' in value && typeof value.plural === 'string'
}

/** A noun's data, from a noun (`MessageNoun`) or a message's resolved value of one. */
function nounOf(input: unknown): NounData {
  const value = plainOf(input)
  if (isNounData(value)) return value
  const word = textOf(value)
  return {singular: word, plural: word}
}

/** A word's resolved value: said as `text`, in `locale`'s direction, so a word in the message's own language isn't isolated. */
function wordValue(type: string, text: string, locale: string): MessageValue<string> {
  const dir = getLocaleDir(locale)
  const known = dir === 'auto' ? {} : {dir}
  return {type, dir, toParts: () => [{type, locale, value: text, ...known}], toString: () => text, valueOf: () => text}
}

/**
 * `:kit:noun`: a noun's form for `count` (its plural category in the noun's own `locale`, by `Intl.PluralRules`), else its
 * form for one, as a noun stands before another word (`No workflow changes`). `case` (`accusative`) and `variant`
 * (`definite`) choose other forms a language builds its sentences with, where the noun has them (`cases`,
 * `variants`); a noun without them says its own forms, or its `singular` and `plural`, CLDR's `one` and `other`.
 */
const noun: MessageFunction<string> = (_context, options, input) => {
  const word = nounOf(input)
  const locale = word.locale ?? nounLocale
  const count = numberOf(options.count)
  const category = count === undefined ? 'one' : new Intl.PluralRules(locale).select(count)
  const kase = textOf(plainOf(options.case))
  const variant = textOf(plainOf(options.variant))
  return wordValue('kit:noun', formOf(word, category, kase, variant), locale)
}

/** A selector's value: never said, it selects the variant whose key is `key` (the catch-all `*` when none is). */
function selector(type: string, key: string | undefined): MessageValue<string> {
  return {type, selectKey: keys => (key !== undefined && keys.has(key) ? key : null), toString: () => key ?? ''}
}

/** `:kit:gender`: selects on a noun's grammatical gender (`.match $gender feminine {{…}}`); a noun without one takes `*`. */
const gender: MessageFunction<string> = (_context, _options, input) => selector('kit:gender', nounOf(input).gender)

/** `:kit:trait name=animacy`: selects on any other property a noun's grammar has, by its name; a noun without it takes `*`. */
const trait: MessageFunction<string> = (_context, options, input) => {
  const name = textOf(plainOf(options.name))
  return selector('kit:trait', name ? nounOf(input).traits?.[name] : undefined)
}

/** Whether `text` starts with an acronym (`MCP tool`), whose capitals a change of case keeps. */
function startsAcronym(text: string): boolean {
  return /^\p{Lu}\p{Lu}/u.test(text)
}

/** `text` with its first letter lower-cased in `locale`, unless it starts an acronym. */
function lowerStart(text: string, locale: string): string {
  if (startsAcronym(text)) return text
  const [first = ''] = text
  return `${first.toLocaleLowerCase(locale)}${text.slice(first.length)}`
}

/** `text` with its first letter upper-cased in `locale`. */
function upperStart(text: string, locale: string): string {
  const [first = ''] = text
  return `${first.toLocaleUpperCase(locale)}${text.slice(first.length)}`
}

/** How `:kit:case` starts one word: by the word's text, its place in a list and the message's locale. */
type CaseStyle = (text: string, index: number, locale: string) => string

/** How `:kit:case` starts each word it is given: by its `style`, and by the word's place in a list. */
const caseStyles: Record<string, CaseStyle> = {
  lower: (text, _index, locale) => lowerStart(text, locale),
  upper: (text, _index, locale) => upperStart(text, locale),
  sentence: (text, index, locale) => (index === 0 ? text : lowerStart(text, locale)),
}

/**
 * One word `:kit:case` starts in its `style` (`caseStyles`) at `index` of a list: a string, or a word (`MessageWord`)
 * that keeps its language; anything else as given.
 */
function casedItem(item: unknown, index: number, locale: string, style: CaseStyle | undefined): unknown {
  if (!style) return item
  else if (item instanceof MessageWord) return messageWord(style(item.toString(), index, locale), item.locale)
  else if (typeof item === 'string') return style(item, index, locale)
  else return item
}

/** A word's text: a word's (`MessageWord`) or a string's, else `textOf`'s. */
function wordOrText(item: unknown): string {
  if (item instanceof MessageWord) return item.toString()
  else return textOf(item)
}

/**
 * `:kit:case style=…`: the case a word starts with, in the message's locale, for a word (a string or a noun's form) or
 * each word of a list. `lower` starts each lower-case, unless it starts an acronym (`MCP`); `upper` starts each with a
 * capital (a noun that starts a sentence); `sentence` keeps the first as it is and lower-cases the start of each after
 * it, a list read as one sentence (English's joined status: `Moved, replace and import`). A language that keeps each
 * word's case leaves it out.
 */
const kase: MessageFunction<string> = (context, options, input) => {
  const given = plainOf(input)
  const locale = context.locales[0] ?? nounLocale
  const style = caseStyles[textOf(plainOf(options.style))]
  const start = (item: unknown, index: number) => casedItem(item, index, locale, style)
  const value: unknown = Array.isArray(given) ? given.map(start) : start(given, 0)
  const text = Array.isArray(value) ? value.map(wordOrText).join(' ') : wordOrText(value)
  const dir = getLocaleDir(locale)
  const known = dir === 'auto' ? {} : {dir}
  return {
    type: 'kit:case',
    dir,
    toParts: () => [{type: 'kit:case', locale, value: text, ...known}],
    toString: () => text,
    valueOf: () => value,
  }
}

/** MF2's `:string`, which also formats an unannotated text argument, with a `MessageWord`'s direction its language's. */
const string: MessageFunction<string> = (context, options, input) => {
  const base = DefaultFunctions.string(context, options, input)
  if (input instanceof MessageWord && !context.dir) return {...base, dir: getLocaleDir(input.locale)}
  else return base
}

/**
 * The `kit` namespace's message functions, which every message the kit or a host formats may use: `:kit:noun`,
 * `:kit:gender`, `:kit:trait`, `:kit:list` and `:kit:case`, and MF2's `:string`, which knows a `MessageWord`'s direction.
 */
export const messageFunctions: Readonly<Record<string, MessageFunction<string>>> = {
  string,
  'kit:noun': noun,
  'kit:gender': gender,
  'kit:trait': trait,
  'kit:list': list,
  'kit:case': kase,
}
