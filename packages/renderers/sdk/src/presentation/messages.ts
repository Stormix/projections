// Messages with arguments: Unicode MessageFormat 2 (decision 0099), formatted by the `messageformat` library until
// browsers ship `Intl.MessageFormat`, with the functions of the `kit` namespace (`messageFunctions`). The kit and the
// host format every message here, so both choose a noun's form, and join a list, the same way.
import {MessageFormat, parseMessage, validate, type MessagePart} from 'messageformat'
import {messageFunctions} from './messages/functions.js'
import {textOf} from './messages/values.js'

export {messageFunctions, messageWord, MessageWord, type MessageNoun, type NounData} from './messages/functions.js'
export {
  isLocaleTag,
  localeChain,
  messageResolver,
  type MessageCatalog,
  type MessageCatalogs,
  type ResolvedMessage,
} from './messages/catalogs.js'

/** One piece of a formatted message (`formatMessageParts`): its own text, or an argument's value as it was given. */
export type MessagePiece = {type: 'text'; value: string} | {type: 'value'; value: unknown}

/**
 * How a message is formatted: `isolate: false` for words that are spoken, never drawn (an accessible name, text for
 * assistive technology), which have no bidirectional reordering to guard against.
 */
export interface MessageFormatting {
  /** Whether each data argument is wrapped in first-strong isolates (U+2068, U+2069); true by default. */
  isolate?: boolean
}

/** Each message's formatter, by locale, isolation and source: a catalog's messages are few, and each is formatted often. */
const formatters = new Map<string, MessageFormat<string>>()

/** Messages that already warned of an error, so each warns once. */
const warned = new Set<string>()

/** `source` ready to format in `locale`, made once. */
function formatter(source: string, locale: string, {isolate = true}: MessageFormatting): MessageFormat<string> {
  const key = `${locale}\u0000${String(isolate)}\u0000${source}`
  const made = formatters.get(key)
  if (made) return made
  const bidiIsolation = isolate ? 'default' : 'none'
  const created = new MessageFormat<string>(locale, source, {functions: {...messageFunctions}, bidiIsolation})
  formatters.set(key, created)
  return created
}

/** Warns once of an error formatting `source`; the message still says what it can, `{$name}` for an argument it lacks. */
function warnOnce(source: string): (error: unknown) => void {
  return error => {
    if (warned.has(source)) return
    warned.add(source)
    const reason = error instanceof Error ? error.message : textOf(error)
    // eslint-disable-next-line no-console -- a message's author's mistake the page would otherwise only show as `{$name}`
    console.warn(`Message "${source}": ${reason}`)
  }
}

/**
 * `source`, a MessageFormat 2 message, formatted in `locale` with `args`, and the `kit` functions (`messageFunctions`).
 * Each argument but a word of a known language (`:kit:noun`, `:kit:list`, a number, a `MessageWord`) is wrapped in Unicode's
 * first-strong isolates (U+2068 and U+2069), so a right-to-left label can't reorder the sentence around it, unless
 * `formatting.isolate` is false, for words that are only spoken.
 */
export function formatMessage(
  source: string,
  locale: string,
  args: Readonly<Record<string, unknown>> = {},
  formatting: MessageFormatting = {},
): string {
  const text = formatter(source, locale, formatting).format({...args}, warnOnce(source))
  return formatting.isolate === false ? unisolated(text) : text
}

/** A text piece of `value`, none when it is empty. */
function textPiece(value: string): MessagePiece[] {
  return value ? [{type: 'text', value}] : []
}

/** Unicode's directional isolates and their end (U+2066 to U+2069), which a list puts around its data. */
const isolates = /[\u2066-\u2069]/gu

/** `text` without directional isolates: words that are spoken, never drawn, have no reordering to guard against. */
function unisolated(text: string): string {
  return text.replaceAll(isolates, '')
}

/** The text of a formatted part's own parts: a number's digits and separators. */
function innerText(parts: readonly {value?: unknown}[]): string {
  return parts.map(inner => textOf(inner.value)).join('')
}

/** The first-strong isolate (U+2068) and its end (U+2069) around an element among a list's items. */
const isolateStart: MessagePiece = {type: 'text', value: '\u2068'}
const isolateEnd: MessagePiece = {type: 'text', value: '\u2069'}

/** A formatted part's pieces: a list's items and literals, an argument given as anything but text as itself, else text. */
function partPieces(part: MessagePart<string>, isolate: boolean): MessagePiece[] {
  const parts = 'parts' in part && Array.isArray(part.parts) ? part.parts : undefined
  if (part.type === 'kit:list' && parts) {
    // An element among the items is data, isolated as any other argument is, unless the words are spoken.
    const around = (value: MessagePiece): MessagePiece[] => (isolate ? [isolateStart, value, isolateEnd] : [value])
    return parts.flatMap((piece): MessagePiece[] =>
      piece.type === 'element' && typeof piece.value === 'object' && piece.value !== null
        ? around({type: 'value', value: piece.value})
        : [{type: 'text', value: textOf(piece.value)}],
    )
  }
  if (part.type === 'unknown' && 'value' in part) return [{type: 'value', value: part.value}]
  // An argument it couldn't resolve, said as its placeholder (`{$name}`), as `formatMessage` says it.
  if (part.type === 'fallback' && 'source' in part) return [{type: 'text', value: `{${part.source}}`}]
  if ('value' in part && part.value !== undefined) return [{type: 'text', value: textOf(part.value)}]
  else return [{type: 'text', value: parts ? innerText(parts) : ''}]
}

/**
 * `formatMessage`'s pieces: the message's text, and each argument given as anything but text (an element) as itself,
 * in order, so a component can draw elements inside a message. An element is isolated as any other argument is, by the
 * first-strong isolates in the text around it: an inline element is no bidirectional boundary of its own.
 */
export function formatMessageParts(
  source: string,
  locale: string,
  args: Readonly<Record<string, unknown>> = {},
  formatting: MessageFormatting = {},
): MessagePiece[] {
  const parts = formatter(source, locale, formatting).formatToParts({...args}, warnOnce(source))
  const pieces: MessagePiece[] = []
  for (const part of parts) {
    for (const piece of partPieces(part, formatting.isolate !== false)) {
      const last = pieces.at(-1)
      if (piece.type === 'text' && last?.type === 'text') pieces[pieces.length - 1] = {type: 'text', value: last.value + piece.value}
      else pieces.push(piece)
    }
  }
  if (formatting.isolate !== false) return pieces
  else return pieces.flatMap(piece => (piece.type === 'text' ? textPiece(unisolated(piece.value)) : [piece]))
}

/**
 * The arguments `source` takes, by name (`count` and `noun` for `{$count} unchanged {$noun :kit:noun}`), not the names
 * it declares itself (`.local`). Throws a `MessageSyntaxError` when `source` isn't a MessageFormat 2 message.
 */
export function messageArguments(source: string): ReadonlySet<string> {
  return validate(parseMessage(source)).variables
}
