import {diffCardSpacing, fieldLines, statusParts, type FieldLine} from '@githubnext/projections-renderer-kit'
import type {EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import type {Comparison, Entity} from '@githubnext/projections-schemas'
import type {InitPayload} from '@githubnext/projections-renderer-sdk/protocol'
import {cardChanges} from '../facts/changes.js'
import {fieldPointer} from '../facts/fields.js'
import {recordedReasons} from './recorded-reasons.js'

type Row = EntityChange<Entity>
type Phrase = (kind: string, field: string) => string | undefined

/**
 * A mechanical reason: its words, and whether a diff card's body already shows what it names (the field it names is
 * among the lines the body lists, see `listedFields`; a changed implementation and a kind never are).
 */
interface Reason {
  text: string
  shown: boolean
}

/**
 * The data fields a modified card's diff body lists: its field changes as the body words and orders them
 * (`cardChanges`, an implementation digest left out and `leading` first), up to `diffCardSpacing.fieldLineLimit`
 * lines. A line names its field by its key as written, as a summary (`config` `changed`) or as a place in it
 * (`ports[1]`).
 */
function listedFields(row: Row, keys: readonly string[], leading: readonly string[], presentation: ReadonlySet<string>): Set<string> {
  const lines = cardChanges(row, ['implementationDigest'], undefined, leading, [], presentation).slice(0, diffCardSpacing.fieldLineLimit)
  // A line names a field by its key as written: its own (`deployment_region`), a summary's (`config` `changed`), or a
  // place in it (`ports[1]`, `payload.Ordering.API`).
  const named = (line: FieldLine) => line.field ?? line.key
  const lists = (key: string) =>
    lines.some(line => named(line) === key || named(line).startsWith(`${key}[`) || named(line).startsWith(`${key}.`))
  return new Set(keys.filter(lists))
}

function reason(row: Row, phrase: Phrase, leading: readonly string[], presentation: ReadonlySet<string>): Reason | undefined {
  const {before, after} = row
  if (!before || !after) return undefined
  const fields = fieldLines(row, {presentation}).filter(
    line => !row.varied?.some(item => item.within && item.path === fieldPointer(line.key)),
  )
  // The definition's own words for a field's change are kept, as a comparator's are.
  for (const {key} of fields) {
    const declared = phrase(after.kind, key)
    if (declared) return {text: `Modified · ${declared}`, shown: false}
  }
  const listed = listedFields(
    row,
    fields.map(line => line.key),
    leading,
    presentation,
  )
  const said = (text: string, key?: string): Reason => ({text, shown: key === undefined || listed.has(key)})
  const signature = fields.find(({key}) => key === 'signature' || key === 'parameters')
  if (signature) return said(signature.key === 'signature' ? 'Signature changed' : 'Parameters changed', signature.key)
  const implementation = fields.some(line => line.key === 'implementationDigest')
  if (implementation) {
    if (before.data?.implementationDigest === undefined || after.data?.implementationDigest === undefined) {
      return said('Implementation tracking changed', 'implementationDigest')
    }
    return said('Code changed', 'implementationDigest')
  }
  const field = fields[0]
  if (field?.key === 'icon') return said('Icon changed', 'icon')
  if (field?.key === 'replicas') return said('Replicas changed', 'replicas')
  if (field?.key === 'folds') return said('Folds changed', 'folds')
  if (field) return said(`Field ${field.key} changed`, field.key)
  if (before.label !== after.label) return said('Name changed')
  if (before.kind !== after.kind) return said('Kind changed', 'kind')
  return undefined
}

export function comparisonOf(init: InitPayload) {
  return init.mode === 'comparison' ? init.comparison : undefined
}

/** Where a card's status is drawn: whether in the diff, which rows draw no field body there, and its leading fields. */
export interface StatusContext {
  /** The diff, where a modified card's body lists its changed fields. */
  diff?: boolean
  /** Rows drawn without a field body even in the diff (an expanded boundary, drawn as a heading). */
  bodyless?: (row: Row) => boolean
  /** The fields a modified card lists first (`FactGraph`'s `leadingFields`). */
  leading?: readonly string[] | undefined
  /** A row's presentation fields (`presentationFields`), which never explain a change. */
  presentation?: ((row: Row) => ReadonlySet<string>) | undefined
}

/**
 * Keep the comparator's status and any rename. A derived fact alone never promotes an unchanged row. A modified card's
 * status explains its change: in the comparator's words, the definition's, or a mechanical reason. In the diff, where a
 * modified card's body lists its changed fields, a mechanical reason naming one it lists is left out, so the status
 * says only `Modified` rather than repeating the body.
 */
export function architectureStatus(phrase: Phrase, comparison?: Comparison, context: StatusContext = {}) {
  const recorded = recordedReasons(comparison)
  const {diff = false, bodyless = () => false, leading = [], presentation = () => new Set<string>()} = context
  return (row: Row) => {
    if (row.status === 'unchanged') return undefined
    const authored = recorded(row)
    const found = !authored && row.status === 'modified' ? reason(row, phrase, leading, presentation(row)) : undefined
    const repeats = diff && found?.shown === true && !bodyless(row)
    const mechanical = repeats ? undefined : found?.text
    if (!authored && !mechanical) return undefined
    return statusParts(row).map(part => {
      if (part.status !== row.status) return part
      return {...part, label: mechanical ?? `${part.label} · ${authored}`, explainsChange: true}
    })
  }
}
