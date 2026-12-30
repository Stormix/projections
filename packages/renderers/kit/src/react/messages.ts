// The kit's words inside a renderer: the shell provides them, the renderer's replacements (`MountOptions.messages`)
// applied, and every component reads them here.
import {createContext, createElement, Fragment, isValidElement, use, useMemo, type CSSProperties, type ReactNode} from 'react'
import {
  argumentsProblem,
  formatKitMessageParts,
  resolveKitMessages,
  type KitMessageId,
  localeOf,
  kitMessageIds,
  kitMessages,
  type KitMessageArguments,
  type KitMessages,
  type KitMessageWithArguments,
  type KitWordId,
} from '../messages.js'
import {
  formatMessage,
  formatMessageParts,
  keyed,
  localeChain,
  messageResolver,
  type MessagePiece,
  type ResolvedMessage,
} from '@githubnext/projections-renderer-sdk/presentation'
import type {FrameMessages} from '@githubnext/projections-renderer-sdk/protocol'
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
  else return formatMessage(messages[id], localeOf(messages, id), args)
}

/** A renderer's own words for a frame: each of its messages, resolved (`useFrameMessages`). */
export type RendererMessages = (id: string) => ResolvedMessage | undefined

/** No renderer words: outside a renderer, a renderer's words are its English (`defineMessages`). */
const noRendererMessages: RendererMessages = () => undefined

/** The renderer's own words for its components (`defineMessages`' `useMessage`). */
export const RendererMessagesContext = createContext<RendererMessages>(noRendererMessages)

/** Replacements of a renderer's words that already reported their problem, so each reports once. */
const reported = new Set<string>()

/** Whether `override` may replace `english`: MessageFormat 2 taking the same arguments, else reported once. */
function sameArguments(english: string, override: unknown, where: string): override is string {
  if (typeof override !== 'string' || override.trim() === '') return false
  const problem = argumentsProblem(english, override)
  if (problem === undefined) return true
  if (!reported.has(`${where}\u0000${override}`)) {
    reported.add(`${where}\u0000${override}`)
    // eslint-disable-next-line no-console -- a renderer author's mistake: the message says its English instead
    console.error(`${where} ${problem}; the English is used instead.`)
  }
  return false
}

/**
 * A renderer's own `words` (its English, `MountOptions.words`) for a frame of `locale`: each message's override
 * (`messages`) if it has one, else the first locale of the chain whose catalog has it (the definition's, as the host
 * sends them, before the renderer's `catalogs`), else its English.
 */
export function rendererMessages(
  words: RendererWords | undefined,
  overrides: Readonly<Record<string, string | undefined>> | undefined,
  catalogs: Readonly<Record<string, Readonly<Record<string, string | undefined>>>> | undefined,
  locale: string | undefined,
  definition?: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
): RendererMessages {
  if (!words) return noRendererMessages
  const own = (catalog: Readonly<Record<string, unknown>> | undefined, where: string) =>
    Object.fromEntries(
      Object.entries(words).flatMap(([id, english]) =>
        sameArguments(english, catalog?.[id], `${where}['${id}']`) ? [[id, catalog[id]]] : [],
      ),
    )
  const replaced = own(overrides, 'MountOptions.messages')
  const translated = Object.fromEntries(
    Object.entries(catalogs ?? {}).map(([tag, catalog]) => [tag, own(catalog, `MountOptions.catalogs.${tag}`)]),
  )
  const defined = Object.fromEntries(
    Object.entries(definition ?? {}).map(([tag, catalog]) => [tag, own(catalog, `messages.definition.${tag}`)]),
  )
  const resolve = messageResolver(localeChain(locale), [defined, translated, {[kitMessagesLocale]: words}])
  return id => {
    const override = Object.hasOwn(replaced, id) ? replaced[id] : undefined
    return override === undefined ? resolve(id) : {source: override, locale: kitMessagesLocale}
  }
}

/** The words and catalogs a renderer mounts with (`MountOptions`), as `useFrameMessages` reads them. */
interface FrameWords {
  messages?: Readonly<Record<string, string | undefined>> | undefined
  catalogs?: Readonly<Record<string, Readonly<Record<string, string | undefined>>>> | undefined
  words?: RendererWords | undefined
}

/**
 * The kit's words and the renderer's own for a frame: the renderer's overrides (`messages`), the definition's catalogs
 * the host sends (`environment.messages.definition`) and the renderer's (`catalogs`), resolved in the chain of the
 * frame's locale (`environment`'s, else `init`'s), over the kit's English and the renderer's (`words`).
 */
export function useFrameMessages(
  options: FrameWords,
  environment: FrameLocale | undefined,
  init: FrameLocale | undefined,
): {messages: KitMessages; rendererWords: RendererMessages} {
  // The host's latest environment says the frame's locale and the definition's catalogs, else its `init`.
  const {locale, messages: sent} = environment ?? init ?? {}
  const definition = sent?.definition
  const {messages: overrides, catalogs, words} = options
  const messages = useMemo(() => resolveKitMessages(overrides, {locale, catalogs, definition}), [overrides, catalogs, locale, definition])
  const rendererWords = useMemo(
    () => rendererMessages(words, overrides, catalogs, locale, definition),
    [words, overrides, catalogs, locale, definition],
  )
  return {messages, rendererWords}
}

/** What a host's `init` or `environment` says of a frame's words: its locale, and the catalogs above the renderer's. */
interface FrameLocale {
  locale?: string | undefined
  messages?: FrameMessages | undefined
}

/** A renderer's own English messages by ID, declared as `kitMessages` is: what `defineMessages` takes. */
export type RendererWords = Readonly<Record<string, string>>

/** No words of a renderer's own: a renderer that words only the kit's IDs. */
// eslint-disable-next-line @typescript-eslint/no-generated-empty-object-type -- no IDs, so a catalog takes only the kit's
export type NoRendererWords = Readonly<Record<never, string>>

/**
 * One language's catalog for a renderer whose own words are `W`: some of the kit's words and some of the renderer's,
 * typed by their English, so an ID neither has fails to type-check.
 */
export type RendererCatalog<W extends RendererWords = NoRendererWords> = Partial<Record<KitMessageId | (keyof W & string), string>>

/**
 * A renderer's own words: `words`, its English messages by stable ID (MessageFormat 2), declared once as the kit's are,
 * and `useMessage(id, args?)`, typed by them, which says one in the frame's language: an override
 * (`MountOptions.messages`), else a catalog of the viewer's locale chain (`MountOptions.catalogs`), else its English,
 * formatted in the locale it was found in. Mount the renderer with `words`, so the host's catalogs can translate them.
 *
 * ```tsx
 * export const {words, useMessage} = defineMessages({'tools.heading': 'Tools', 'tools.count': '{$count :integer} tools'})
 * mountRenderer(View, {name: 'tools', capabilities, words, catalogs: {fr: {'tools.heading': 'Outils'}}})
 * ```
 */
export function defineMessages<const W extends RendererWords>(
  words: W,
): {words: W; useMessage: (id: keyof W & string, args?: Readonly<Record<string, unknown>>) => string} {
  const useMessage = (id: keyof W & string, args: Readonly<Record<string, unknown>> = {}): string => {
    const found = use(RendererMessagesContext)(id) ?? {source: words[id] ?? id, locale: kitMessagesLocale}
    return formatMessage(found.source, found.locale, args)
  }
  return {words, useMessage}
}

/**
 * `useKitMessage` as `kit/react` exported it in 0.13.0, for renderers that read one of the kit's words.
 *
 * @deprecated The kit's components read its words themselves: give its helpers the kit's words with
 * `useKitMessages()`, and say a renderer's own words with `defineMessages`' `useMessage`. Its removal is tracked in
 * githubnext/projections#2006.
 */
export const exportedUseKitMessage = useKitMessage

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
function gapsAround(source: string, locale: string, values: readonly string[]): string[] | undefined {
  // A value stands for an element drawn on its own: each its own marker, so the pieces say which is where.
  const markers = values.map(name => ({name}))
  const args = Object.fromEntries(values.map((name, index) => [name, markers[index]]))
  const gaps: string[] = []
  let gap = ''
  const seen: unknown[] = []
  for (const piece of formatMessageParts(source, locale, args, {isolate: false})) {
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
  return gapsAround(messages[id], localeOf(messages, id), values) ?? gapsAround(kitMessages[id], kitMessagesLocale, values) ?? []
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
