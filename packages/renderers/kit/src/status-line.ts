// A change's status as it is drawn: one icon and one string (decision 0076).
import type {StatusPart} from './emphasis.js'
import {isKitMessageId, kitMessages, type KitMessages} from './messages.js'

/** A later word in a joined status, its capital dropped unless it is an acronym's (`MCP`) and so stays. */
function continued(label: string): string {
  if (/^\p{Lu}\p{Lu}/u.test(label)) return label
  else return `${label.charAt(0).toLowerCase()}${label.slice(1)}`
}

/**
 * Status words as one string in sentence case: one as it is, two joined with "and" (`Superseded and modified`), more
 * with commas before the last "and" (`Moved, replace and import`). A word repeated is said once.
 */
export function joinStatusLabels(labels: readonly string[]): string {
  const [first, ...rest] = [...new Set(labels)]
  if (first === undefined) return ''
  if (!rest.length) return first
  const later = rest.map(continued)
  return `${[first, ...later.slice(0, -1)].join(', ')} and ${later.at(-1) ?? ''}`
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
 * changed parts in `messages` (the kit's English by default), else every part's words joined (`joinStatusLabels`). It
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
      label: renamedAnd(parts, messages) ?? joinStatusLabels(parts.map(part => part.label)),
      ...(parts.some(part => part.explainsChange) ? {explainsChange: true} : {}),
    }
  }
}
