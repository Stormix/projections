// A card's field lines in words, for its accessible name: the kit's messages for a field's change (`field.modified`,
// `field.added`, `field.removed`, `field.members`).
import {formatKitMessage, kitMessages, type KitMessages} from '../messages.js'
import {fieldLineValues, summaryText, type FieldLine} from './lines.js'
import type {ListMembers} from './values.js'

/** Which of a list's members a line says: those it lost, those it gained, or both (`field.members`). */
function membersChange({added, removed}: ListMembers): 'both' | 'removed' | 'added' {
  if (added.length && removed.length) return 'both'
  else if (removed.length) return 'removed'
  else return 'added'
}

/** Whether a line's words helper was given the kit's words (`KitMessages`), not an index (`lines.map(fieldLineWords)`). */
function isWords(given: unknown): given is KitMessages {
  return typeof given === 'object' && given !== null
}

/**
 * A line's change in words, for an accessible name, in the kit's `messages` (its English by default):
 * `version 1.6 to 1.7` (`field.modified`), `aliases localLink added` (`field.added`), `indirect true removed`
 * (`field.removed`) or, with a phrase, `@acme/web requires ^5.1.0 to ^5.2.0`; a summary line is its words alone, after
 * the field it names (`payload changed`). A modified list whose members the card draws says them
 * (`platforms ruby removed and jruby added`, `field.members`), since its two values may read alike (`list of 5 items`).
 * Spoken, never drawn, so nothing in it is isolated.
 */
export function fieldLineWords(line: FieldLine): string
// eslint-disable-next-line @typescript-eslint/unified-signatures -- one optional parameter would refuse `lines.map(fieldLineWords)`
export function fieldLineWords(line: FieldLine, messages: KitMessages): string
export function fieldLineWords(line: FieldLine, given?: unknown): string {
  const messages = isWords(given) ? given : kitMessages
  if (line.summary) return line.field === undefined ? summaryText(line) : `${line.field} ${summaryText(line)}`
  const field = line.phrase === undefined ? line.key : `${line.key} ${line.phrase}`
  const values = fieldLineValues(line)
  const spoken = {isolate: false}
  if (values.status === 'modified' && line.members) {
    const {added, removed} = line.members
    return formatKitMessage('field.members', {field, added, removed, change: membersChange(line.members)}, messages, spoken)
  }
  if (values.status === 'modified') {
    return formatKitMessage('field.modified', {field, before: values.before, after: values.after}, messages, spoken)
  }
  const id = values.status === 'added' ? 'field.added' : 'field.removed'
  return formatKitMessage(id, {field, value: values.value}, messages, spoken)
}
