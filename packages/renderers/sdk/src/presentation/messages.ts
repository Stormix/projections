// Messages with arguments: Unicode MessageFormat 2 (decision 0095), formatted by the `messageformat` library until
// browsers ship `Intl.MessageFormat`, with the functions of the `kit` namespace (`messageFunctions`). The kit and the
// host format every message here, so both choose a noun's form, and join a list, the same way.
import {MessageFormat, parseMessage, validate, type MessagePart} from 'messageformat'
import {messageFunctions} from './messages/functions.js'
import {textOf} from './messages/values.js'

export {messageFunctions, messageWord, MessageWord, type MessageNoun, type NounData} from './messages/functions.js'

/** One piece of a formatted message (`formatMessageParts`): its own text, or an argument's value as it was given. */
export type MessagePiece = {type: 'text'; value: string} | {type: 'value'; value: unknown}

/** Each message's formatter, by locale and source: a catalog's messages are few, and each is formatted often. */
const formatters = new Map<string, MessageFormat<string>>()

/** Messages that already warned of an error, so each warns once. */
const warned = new Set<string>()

/** `source` ready to format in `locale`, made once. */
function formatter(source: string, locale: string): MessageFormat<string> {
  const key = `${locale}\u0000${source}`
  const made = formatters.get(key)
  if (made) return made
  const created = new MessageFormat<string>(locale, source, {functions: {...messageFunctions}})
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
 * first-strong isolates (U+2068 and U+2069), so a right-to-left label can't reorder the sentence around it.
 */
export function formatMessage(source: string, locale: string, args: Readonly<Record<string, unknown>> = {}): string {
  return formatter(source, locale).format({...args}, warnOnce(source))
}

/** The text of a formatted part's own parts: a number's digits and separators. */
function innerText(parts: readonly {value?: unknown}[]): string {
  return parts.map(inner => textOf(inner.value)).join('')
}

/** The first-strong isolate (U+2068) and its end (U+2069) around an element among a list's items. */
const isolateStart: MessagePiece = {type: 'text', value: '\u2068'}
const isolateEnd: MessagePiece = {type: 'text', value: '\u2069'}

/** A formatted part's pieces: a list's items and literals, an argument given as anything but text as itself, else text. */
function partPieces(part: MessagePart<string>): MessagePiece[] {
  const parts = 'parts' in part && Array.isArray(part.parts) ? part.parts : undefined
  if (part.type === 'kit:list' && parts) {
    // An element among the items is data, isolated as any other argument is.
    return parts.flatMap((piece): MessagePiece[] =>
      piece.type === 'element' && typeof piece.value === 'object' && piece.value !== null
        ? [isolateStart, {type: 'value', value: piece.value}, isolateEnd]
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
export function formatMessageParts(source: string, locale: string, args: Readonly<Record<string, unknown>> = {}): MessagePiece[] {
  const parts = formatter(source, locale).formatToParts({...args}, warnOnce(source))
  const pieces: MessagePiece[] = []
  for (const part of parts) {
    for (const piece of partPieces(part)) {
      const last = pieces.at(-1)
      if (piece.type === 'text' && last?.type === 'text') pieces[pieces.length - 1] = {type: 'text', value: last.value + piece.value}
      else pieces.push(piece)
    }
  }
  return pieces
}

/**
 * The arguments `source` takes, by name (`count` and `noun` for `{$count} unchanged {$noun :kit:noun}`), not the names
 * it declares itself (`.local`). Throws a `MessageSyntaxError` when `source` isn't a MessageFormat 2 message.
 */
export function messageArguments(source: string): ReadonlySet<string> {
  return validate(parseMessage(source)).variables
}
