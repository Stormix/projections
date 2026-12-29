// The kit's words inside a renderer: the shell provides them, the renderer's replacements (`MountOptions.messages`)
// applied, and every component reads them here.
import {createContext, createElement, Fragment, isValidElement, use, useMemo, type CSSProperties, type ReactNode} from 'react'
import {
  formatKitMessageParts,
  kitMessageIds,
  kitMessages,
  type KitMessageArguments,
  type KitMessages,
  type KitMessageWithArguments,
  type KitWordId,
} from '../messages.js'
import {formatMessage, formatMessageParts, keyed, type MessagePiece} from '@githubnext/projections-renderer-sdk/presentation'
import {kitMessagesLocale} from '../constants/messages.js'
import {statusLabels, statusMessageIds, type StatusPart} from '../emphasis.js'
import {wideCharacterAdvance} from '../constants/react.js'

/** The kit's words for the components inside a renderer; the English defaults outside one. */
export const KitMessagesContext = createContext<KitMessages>(kitMessages)

/**
 * One of the kit's fixed words (`kitMessages`), as the renderer says it: its replacement from `MountOptions.messages`,
 * else its English default. A message with arguments (`KitMessageArguments`) takes them, typed by its ID, and is
 * formatted with them (`formatKitMessage`): `useKitMessage('fold.unchanged', {count: 12, noun})`.
 */
export function useKitMessage(id: KitWordId): string
export function useKitMessage<Id extends KitMessageWithArguments>(id: Id, args: KitMessageArguments[Id]): string
export function useKitMessage(id: KitWordId | KitMessageWithArguments, args?: KitMessageArguments[KitMessageWithArguments]): string {
  const messages = use(KitMessagesContext)
  if (args === undefined) return messages[id]
  else return formatMessage(messages[id], kitMessagesLocale, args)
}

/**
 * One of the kit's messages with arguments in pieces (`formatKitMessageParts`): its text, and each argument given as an
 * element as itself, for a component that draws elements inside a message.
 */
export function useKitMessageParts<Id extends KitMessageWithArguments>(id: Id, args: KitMessageArguments[Id]): MessagePiece[] {
  return formatKitMessageParts(id, args, use(KitMessagesContext))
}

/**
 * A message's pieces (`useKitMessageParts`) as React nodes: its text, and each element argument as given. Any other
 * value is left out.
 */
export function messageNodes(pieces: readonly MessagePiece[]): ReactNode[] {
  return keyed(pieces, piece => (piece.type === 'text' ? `text:${piece.value}` : 'value')).map(([key, piece]) => {
    if (piece.type === 'text') return createElement(Fragment, {key}, piece.value)
    else return isValidElement(piece.value) ? createElement(Fragment, {key}, piece.value) : null
  })
}

/** The words of `id` in `messages` around `values`, if each appears once, in order; else undefined. */
function gapsAround(source: string, values: readonly string[]): string[] | undefined {
  // A value stands for an element drawn on its own: each its own marker, so the pieces say which is where.
  const markers = values.map(name => ({name}))
  const args = Object.fromEntries(values.map((name, index) => [name, markers[index]]))
  const gaps: string[] = []
  let gap = ''
  const seen: unknown[] = []
  for (const piece of formatMessageParts(source, kitMessagesLocale, args, {isolate: false})) {
    if (piece.type === 'value') {
      seen.push(piece.value)
      gaps.push(gap)
      gap = ''
    } else gap += piece.value
  }
  const inOrder = seen.length === markers.length && seen.every((value, index) => value === markers[index])
  return inOrder ? [...gaps, gap] : undefined
}

/**
 * The text of one of the kit's messages around values drawn on their own, for assistive technology: the text before
 * the first value, between each two, and after the last, as `formatKitMessageParts` says it, spoken and so without
 * isolates. A component puts each in a visually hidden span beside the values it draws, in their order, so a message
 * that doesn't say each of `values` once, in that order, says its English instead.
 */
export function spokenGaps<Id extends KitMessageWithArguments>(
  id: Id,
  values: readonly (keyof KitMessageArguments[Id] & string)[],
  messages: KitMessages,
): string[] {
  return gapsAround(messages[id], values) ?? gapsAround(kitMessages[id], values) ?? []
}

/**
 * What assistive technology hears around changed values drawn on their own (`spokenGaps`), in the renderer's words: a
 * value and the value that replaced it (`value.was-now`), one side alone (`value.was`, `value.now`), and a list's
 * member it gained or lost (`value.added`, `value.removed`).
 */
export function useValueWords(): Record<'wasNow' | 'was' | 'now' | 'added' | 'removed', string[]> {
  const messages = use(KitMessagesContext)
  return useMemo(
    () => ({
      wasNow: spokenGaps('value.was-now', ['before', 'after'], messages),
      was: spokenGaps('value.was', ['before'], messages),
      now: spokenGaps('value.now', ['after'], messages),
      added: spokenGaps('value.added', ['value'], messages),
      removed: spokenGaps('value.removed', ['value'], messages),
    }),
    [messages],
  )
}

/** Every one of the kit's words, for the kit's framework-free helpers that word a change (`statusParts`, `describeChange`). */
export function useKitMessages(): KitMessages {
  return use(KitMessagesContext)
}

/**
 * `parts` worded in `messages`: each part the kit worded (its English word for its status, `statusLabels`, as
 * `statusParts` gives it) takes the renderer's word for that status; a domain's own wording (`Replace`) and an
 * explanation (`StatusPart.explainsChange`) stay as they are.
 */
export function inKitWords(parts: readonly StatusPart[], messages: KitMessages): readonly StatusPart[] {
  if (messages === kitMessages) return parts
  return parts.map(part =>
    !part.explainsChange && part.label === statusLabels[part.status] ? {...part, label: messages[statusMessageIds[part.status]]} : part,
  )
}

/** The changes whose word a status shows. */
const wordedStatuses = ['added', 'removed', 'modified', 'renamed'] as const

/** The characters drawn about twice as wide as a Latin letter. */
const wideCharacter = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff60\uffe0-\uffe6]/u

/** About how many `ch` `word` takes: one a character, `wideCharacterAdvance` a wide one. */
function wordAdvance(word: string): number {
  return Array.from(word).reduce((sum, character) => sum + (wideCharacter.test(character) ? wideCharacterAdvance : 1), 0)
}

/** About how many `ch` the widest status word takes in `messages`. */
function longestStatusWord(messages: KitMessages): number {
  return Math.max(...wordedStatuses.map(status => wordAdvance(messages[statusMessageIds[status]])))
}

/**
 * About how many `ch` wider the renderer's widest status word is than the kit's English one (0 when it isn't), counting
 * a wide character as `wideCharacterAdvance`, which the status cells' reserved width (`--pk-status-width`) grows by, so
 * a status column fits its words before any shows.
 */
export function statusWordsExtra(messages: KitMessages): number {
  return Math.max(0, longestStatusWord(messages) - longestStatusWord(kitMessages))
}

/** The IDs of the words a status line may say: every status word but the volatile marker's name. */
const statusLineIds = kitMessageIds.filter(id => id.startsWith('status.') && id !== 'status.varied-beyond-tolerance')

/** Whether `messages` words a status the kit draws its own way (`status.added`, `status.renamed-and-modified`, …). */
function ownStatusWords(messages: KitMessages): boolean {
  return statusLineIds.some(id => messages[id] !== kitMessages[id])
}

/**
 * What the renderer's root says of its words for status cells: the room they keep beyond the English status words
 * (`--pk-status-extra`, `statusWordsExtra`), and whether the renderer words the kit's words itself (`data-kit-words`),
 * which a table's Change column widens for only so far (status.css).
 */
export function statusRoom(messages: KitMessages): {style?: CSSProperties & Record<'--pk-status-extra', string>; 'data-kit-words'?: 'own'} {
  if (!ownStatusWords(messages)) return {}
  const extra = statusWordsExtra(messages)
  return {...(extra > 0 ? {style: {'--pk-status-extra': `${extra}ch`}} : {}), 'data-kit-words': 'own'}
}
