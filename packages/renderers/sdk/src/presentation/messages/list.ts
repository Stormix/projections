// `:kit:list`: a list argument's items joined as the message's locale joins them (`Intl.ListFormat`), its data isolated.
import {getLocaleDir, type MessageFunction} from 'messageformat/functions'
import {nounLocale, pairLength, serialListLength} from '../../constants.js'
import {plainOf, textOf} from './values.js'
import {MessageWord} from './word.js'

/** Whether `value` is a type of list `Intl.ListFormat` makes. */
function isListType(value: unknown): value is Intl.ListFormatType {
  return value === 'conjunction' || value === 'disjunction' || value === 'unit'
}

/** Whether `value` is a style of list `Intl.ListFormat` makes. */
function isListStyle(value: unknown): value is Intl.ListFormatStyle {
  return value === 'long' || value === 'short' || value === 'narrow'
}

/** A list's pieces: each item as given (`element`), and the literal text between them. */
export interface ListPiece {
  type: 'element' | 'literal'
  value: unknown
}

/** What `Intl.ListFormat` reads for an item it can't read: Unicode's object replacement character. */
const opaqueItem = '\uFFFC'

/** An item's text, as `Intl.ListFormat` reads it to choose its words (Spanish's `e` before `Italia`). */
function itemText(item: unknown): string {
  const text = typeof item === 'string' ? item : ''
  return text === '' ? opaqueItem : text
}

/**
 * `items`' pieces as `format` lists them: each item in its place, whatever its value (an element too). The format reads
 * each text item's own text, since a language's joining word may depend on it.
 */
function formatted(format: Intl.ListFormat, items: readonly unknown[]): ListPiece[] {
  let next = 0
  return format.formatToParts(items.map(itemText)).map(part => {
    if (part.type === 'literal') return {type: 'literal', value: part.value}
    const item = items[next]
    next += 1
    return {type: 'element', value: item}
  })
}

/**
 * `items` as a list in `locale` (`Intl.ListFormat` with `options`): with `serial` false, the literal before the last of
 * three or more items is the one the language puts between the last two alone, so English says `a, b and c`, not
 * `a, b, and c`.
 */
function listPieces(items: readonly unknown[], locale: string, options: Intl.ListFormatOptions, serial: boolean): ListPiece[] {
  const format = new Intl.ListFormat(locale, options)
  const pieces = formatted(format, items)
  const last = pieces.findLastIndex(piece => piece.type === 'literal')
  // Only English's serial comma: another language's last separator stays its own (Thai's space before และ).
  if (serial || items.length < serialListLength || last < 0 || new Intl.Locale(locale).language !== nounLocale) return pieces
  const pair = formatted(format, items.slice(-pairLength)).find(piece => piece.type === 'literal')
  if (pair === undefined) return pieces
  else return pieces.with(last, pair)
}

/** Whether a list keeps English's serial comma: unless `serial` is `false`, as a literal or a boolean argument. */
function serialList(serial: unknown): boolean {
  return serial !== 'false' && serial !== false
}

/** `:kit:list`'s options for `Intl.ListFormat`, from the message's: its `type` and `style` where they are valid. */
function listOptions(options: Record<string, unknown>): Intl.ListFormatOptions {
  const type = plainOf(options.type)
  const style = plainOf(options.style)
  return {...(isListType(type) ? {type} : {}), ...(isListStyle(style) ? {style} : {})}
}

/**
 * `:kit:list`: a list argument's items joined as the message's locale joins them (`Intl.ListFormat`, with its `type`,
 * `conjunction` by default, and `style`, `long` by default). `serial=false` drops English's serial comma
 * (`a, b and c`). An item may be any value, which keeps its place in the message's parts; `:kit:case` sets the case its
 * words start with.
 */
export const list: MessageFunction<string> = (context, options, input) => {
  const given = plainOf(input)
  const locale = context.locales[0] ?? nounLocale
  const items: readonly unknown[] = Array.isArray(given) ? given : [given]
  // The list reads each item's own text to choose its words (Spanish's `e` before `Italia`), then isolates its data.
  const listed = listPieces(items.map(wordOf), locale, listOptions(options), serialList(plainOf(options.serial)))
  const pieces = isolatedItems(listed, items, locale)
  const text = pieces.map(piece => textOf(piece.value)).join('')
  const dir = getLocaleDir(locale)
  const known = dir === 'auto' ? {} : {dir}
  return {
    type: 'kit:list',
    dir,
    toParts: () => [{type: 'kit:list', locale, parts: pieces, ...known}],
    toString: () => text,
    valueOf: () => items,
  }
}

/**
 * A list item as a list in `locale` says it: a string is data, in first-strong isolates (a path, a name); a word
 * (`MessageWord`) is its text, isolated only where its language's direction isn't the list's, so neither can reorder
 * the punctuation around it; anything else (an element) as given.
 */
function wordText(item: unknown, text: unknown, locale: string): unknown {
  if (typeof item === 'string') return `\u2068${item}\u2069`
  else if (!(item instanceof MessageWord)) return text
  else if (getLocaleDir(item.locale) === getLocaleDir(locale)) return item.toString()
  else return `\u2068${item.toString()}\u2069`
}

/** An item as the list reads it: a word (`MessageWord`) as its text, anything else as given. */
function wordOf(item: unknown): unknown {
  if (item instanceof MessageWord) return item.toString()
  else return item
}

/** A list's `pieces` with each item (`items`, in order) said as `wordText` says it in `locale`. */
function isolatedItems(pieces: readonly ListPiece[], items: readonly unknown[], locale: string): ListPiece[] {
  let index = 0
  return pieces.map(piece => {
    if (piece.type !== 'element') return piece
    const item = items[index]
    index += 1
    return {...piece, value: wordText(item, piece.value, locale)}
  })
}
