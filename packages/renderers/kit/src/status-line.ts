// A change's status as it is drawn: one icon and one string (decision 0076).
import type {StatusPart} from './emphasis.js'
import {formatKitMessage, isKitMessageId, kitMessages, kitWord, type KitMessages} from './messages.js'

/**
 * Status words as one string, joined by the kit's `status.joined` in `messages` (its English by default): in English, in
 * sentence case, one as it is, two joined with "and" (`Superseded and modified`), more with commas before the last
 * "and" (`Moved, replace and import`), each word after the first lower-cased unless it starts an acronym (`MCP`). A word
 * repeated is said once.
 */
export function joinStatusLabels(labels: readonly string[], messages: KitMessages = kitMessages): string {
  const parts = [...new Set(labels)]
  const [first] = parts
  if (first === undefined) return ''
  if (parts.length === 1) return first
  // A status's words, which the list says as words rather than isolating them as data.
  else return formatKitMessage('status.joined', {parts: parts.map(kitWord)}, messages)
}

/** Whether `statusLine`'s second argument is the kit's words (`KitMessages`), not an index. */
function isWords(given: unknown): given is KitMessages {
  return typeof given === 'object' && given !== null
}

/**
 * The kit's whole message for `parts` when they are its own renamed and changed parts, worded in `messages`
 * (`status.renamed-and-modified`): never two of its words put together.
 */
function renamedAnd(parts: readonly StatusPart[], messages: KitMessages): string | undefined {
  const [renamed, changed] = parts
  if (parts.length !== 2 || renamed?.status !== 'renamed' || changed === undefined) return undefined
  const word = `status.${changed.status}`
  const whole = `status.renamed-and-${changed.status}`
  if (!isKitMessageId(word) || !isKitMessageId(whole)) return undefined
  if (renamed.label !== messages['status.renamed'] || changed.label !== messages[word]) return undefined
  return messages[whole]
}

/**
 * A status as it is drawn: one icon and one string. A lone part is itself; several (a renamed and modified item, a
 * domain's own two words) become one, with the last part's change (its hue), icon and glyph, which says what happened
 * to the item's content, as `ChangeGlyph` shows it, and its words: the kit's whole message for its own renamed and
 * changed parts in `messages` (the kit's English by default), else every part's words joined (`joinStatusLabels`, by
 * `status.joined`). It
 * explains the change when any part does. Undefined for none.
 */
export function statusLine(parts: readonly StatusPart[]): StatusPart | undefined
// eslint-disable-next-line @typescript-eslint/unified-signatures -- one optional parameter would refuse `statuses.map(statusLine)`
export function statusLine(parts: readonly StatusPart[], messages: KitMessages): StatusPart | undefined
export function statusLine(parts: readonly StatusPart[], given?: unknown): StatusPart | undefined {
  // Passed straight to `Array.map`, it is given the index there, not words: English.
  const messages = isWords(given) ? given : kitMessages
  const last = parts.at(-1)
  if (last === undefined || parts.length === 1) return last
  else {
    return {
      status: last.status,
      glyph: last.glyph,
      icon: last.icon,
      label:
        renamedAnd(parts, messages) ??
        joinStatusLabels(
          parts.map(part => part.label),
          messages,
        ),
      ...(parts.some(part => part.explainsChange) ? {explainsChange: true} : {}),
    }
  }
}
