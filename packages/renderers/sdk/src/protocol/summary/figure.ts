// The parts every summary figure shares: its noun and its counts.
import {frameMessageLimits} from '../../constants.js'
import {rendererLimits} from '../frame.js'
import {isPropertyPath, record, keys, label} from '../validation.js'

/** A noun of the renderer's domain, for one item and for any other count: `{singular: 'workspace', plural: 'workspaces'}`. */
export interface SummaryNoun {
  /** The word for exactly one item, 1 to `rendererLimits.summaryNoun` characters. */
  singular: string
  /** The word for zero or several items, 1 to `rendererLimits.summaryNoun` characters. */
  plural: string
}

/**
 * A count's noun as a renderer reports it: its words, and, to a host that reads extended summary nouns
 * (`InitPayload.extendedNouns`), the definition's noun it is (`definition`, a JSON Pointer into the definition such as
 * `/presentation/kinds/table/noun`), which the host words in the viewer's language from the definition's catalogs. The
 * words stay the English fallback.
 */
export interface SummaryCountNoun extends SummaryNoun {
  /** The JSON Pointer to the definition's noun these words are, 2 to `frameMessageLimits.key` characters. */
  definition?: string
}

/**
 * A kind's declared noun: its words, and `summary: false` for a kind a renderer draws and names (a fold of them reads
 * `14 triggers removed`) but never counts in the summary bar. `parent` places the kind's count in the summary bar
 * directly after another kind's (`SummaryParent`).
 */
export type DeclaredNoun = SummaryNoun & {summary?: false; parent?: SummaryParent}

/**
 * The kind whose count a kind's count follows in the summary bar, as a count of a subset of it: a kind, or a collection
 * and a kind (`relationships:precedes`), as `DeclaredNouns` keys name them (a bare kind names the entity kind when
 * there is one). `false` keeps the count in its own place even where the summary would derive a parent for it
 * (`summaryItems`). A kind the bar has no count of is no parent: the count keeps its own place.
 */
export type SummaryParent = string | false

/**
 * A renderer's static words for every kind it draws, by `kind` or `collection:kind` (`entities:index`): a
 * `DeclaredNoun`, or `false` for a kind it never draws (a relationship or structure kind). Plain literals, so the
 * built-ins projection reads them as source; a renderer's `nounsOf` only refines them for one document.
 */
export type DeclaredNouns = Readonly<Record<string, DeclaredNoun | false>>

/** Whether a value is a summary count: a non-negative safe integer. */
export const summaryCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

/** Validates a figure's noun: exactly `singular` and `plural`, each a short label. */
export function summaryNoun(value: unknown): SummaryNoun | undefined {
  if (!record(value) || !keys(value, ['singular', 'plural'])) return undefined
  if (!label(value.singular, rendererLimits.summaryNoun) || !label(value.plural, rendererLimits.summaryNoun)) return undefined
  return {singular: value.singular, plural: value.plural}
}

/**
 * Whether `value` points at a definition's noun: an RFC 6901 JSON Pointer (`isPropertyPath`, each `~` escaping `0` or
 * `1`) of more than `/` and at most `frameMessageLimits.key` characters.
 */
function nounPointer(value: unknown): value is string {
  return isPropertyPath(value) && value.length > 1 && value.length <= frameMessageLimits.key
}

/** Validates a count's noun (`SummaryCountNoun`): a figure's noun, and the definition's noun it is, if it says. */
export function summaryCountNoun(value: unknown): SummaryCountNoun | undefined {
  if (!record(value)) return undefined
  const {definition, ...words} = value
  const noun = summaryNoun(words)
  if (!noun) return undefined
  else if (definition === undefined) return noun
  else if (nounPointer(definition)) return {...noun, definition}
  else return undefined
}

export type Fields = Record<string, unknown>
type Deltas = Partial<Record<'added' | 'removed' | 'modified', number>>

/** An item's change counts, each a non-negative integer when present. */
export function summaryChanges(item: Fields): Deltas | undefined {
  const deltas: Deltas = {}
  for (const name of ['added', 'removed', 'modified'] as const) {
    if (item[name] === undefined) continue
    if (!summaryCount(item[name])) return undefined
    deltas[name] = item[name]
  }
  return deltas
}
