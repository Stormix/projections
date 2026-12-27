import type {Entity} from '@githubnext/projections-schemas'
import type {EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import {fieldChanges, fieldStatus, namedDataField, sameValue} from './fields.js'
import {nestedFields} from './nested.js'
import {changedPathLimit, changeValueLength} from '../constants.js'
import {formatChange, formatValue, listMembers, valueLiteral, type ListMembers} from './values.js'

export {
  formatChange,
  formatValue,
  listChange,
  listMembers,
  listSigns,
  valueLiteral,
  valueShape,
  type ListChange,
  type ListItem,
  type ListMembers,
} from './values.js'

/** One field change as text, for drawing inline (see `ValueChange` and GraphCanvas `changedFields`). */
export interface FieldLine {
  /** The field's name, or a leaf's path within an object field (`hardwareProfile.vmSize`, `ingress[0].from_port`). */
  key: string
  /**
   * The Before value as written (`formatValue`); `undefined` when only After has the field, which it then shows as
   * added (see `fieldStatus`).
   */
  before?: string | undefined
  /**
   * The After value as written (`formatValue`); `undefined` when only Before has the field, which it then shows as
   * removed (see `fieldStatus`).
   */
  after?: string | undefined
  /**
   * The line only says something changed, in words (`key`, such as `2 other fields changed`), without values: for
   * changes too bulky for a card, which the host's details show.
   */
  summary?: true
  /**
   * The field a summary line names, as written (`payload`, `methods.add.basis`): drawn in the code font before the
   * line's words in `key` (`changed`), so the line reads `payload changed`.
   */
  field?: string
  /**
   * The `data` field a line shows, where its key doesn't say: one named like the item's own field (`fieldLines`' `label`,
   * `kind` or `confidence`, `relationshipLines`' `data.label` or `data.kind`, which can also be one literally named
   * `data.kind`), or the object field a leaf's path is within (`fieldLines`' `object`).
   */
  dataField?: string
  /**
   * The paths within the field's value that changed (`changedDetails`), for two values too deep or long to draw: the
   * line is then a summary that names them after `key` (`summaryText`: `payload details changed: [5].type`).
   */
  details?: ChangedDetails
  /** `key` is in plain words (`test tokens`), drawn as human text rather than as the field's identifier. */
  prose?: true
  /**
   * The declared words joining `key` to the change (`requires`), exactly as declared: the line then reads as one
   * sentence, `key` the card a relationship comes from, `@acme/web requires ^5.1.0 → ^5.2.0` (see
   * `relationshipFieldLines`).
   */
  phrase?: string
  /**
   * A list's change as the members it gained and lost (see `listMembers`), each as written: drawn as those members
   * rather than the two lists whole, where one changed item hides among the rest.
   */
  members?: ListMembers
  /**
   * The items whose change the line shows, when they aren't the card it is drawn on: a relationship into the card (see
   * `GraphCanvasProps.changedRelationshipFields`). Its values are marked as theirs (the SDK's `changedValueOf`).
   */
  of?: readonly string[]
}

/**
 * One field's change as a line (see `FieldLine`), the field presence rule applied (`fieldStatus`): a field only one
 * revision has is added or removed, its one value written and the absent side `undefined`, and a list of strings,
 * numbers or booleans it gained or lost whole lists every member as added or removed (`listMembers`); a field both have
 * is modified, its two values written apart (`formatChange`) with the members its list gained and lost. Two values too
 * deep or long to write (`valueLiteral`) are a summary line naming the paths that changed in them (`changedDetails`:
 * `payload details changed: [5].type`), so no change is ever drawn as JSON; but a list of strings, numbers or booleans
 * whose members say what changed shows them, however long the list, never the index of an item that changed (`[0]`).
 */
export function fieldLine(key: string, before: unknown, after: unknown): FieldLine {
  const status = fieldStatus(before, after)
  if (status === 'added') {
    const members = listMembers([], after)
    return {key, after: formatValue(after), ...(members ? {members} : {})}
  }
  if (status === 'removed') {
    const members = listMembers(before, [])
    return {key, before: formatValue(before), ...(members ? {members} : {})}
  }
  const members = listMembers(before, after)
  const details = members ? undefined : changedDetails(before, after)
  if (details) return {key, before: '', after: '', summary: true, details}
  return {key, ...formatChange(before, after), ...(members ? {members} : {})}
}

/** The paths within a value that changed (`changedDetails`): the first few, and how many more there are. */
export interface ChangedDetails {
  /** Paths within the value, in order (`signatures[0].returns`, `[2].name`), at most `changedPathLimit`. */
  paths: string[]
  /** How many more paths changed than `paths` names. */
  more: number
}

/**
 * What changed within two values too deep or long to write as literals (`valueLiteral`): the paths within them that
 * differ (`leafChanges`: objects by key, lists of one length by index), so the change is named rather than drawn as
 * JSON. Undefined when both values can be written, or when they differ as wholes (a list that changed length, a value
 * that changed type), which their shapes say (`formatValue`: `list of 3 items → list of 4 items`).
 */
export function changedDetails(before: unknown, after: unknown): ChangedDetails | undefined {
  if (before === undefined || after === undefined) return undefined
  if (valueLiteral(before) !== undefined && valueLiteral(after) !== undefined) return undefined
  const lists = Array.isArray(before) && Array.isArray(after) && before.length === after.length
  const changes = lists ? before.flatMap((item, index) => leafChanges(item, after[index], `[${index}]`)) : leafChanges(before, after, '')
  if (!changes.length || changes.some(change => change.key === '')) return undefined
  const paths = changes.map(change => change.key)
  // Whole paths, each that fits in turn, the first always (cut when it alone is too long).
  const shown: string[] = []
  let length = 0
  for (const path of paths.slice(0, changedPathLimit)) {
    if (shown.length && length + path.length > changeValueLength) break
    shown.push(shown.length || path.length <= changeValueLength ? path : `${path.slice(0, changeValueLength - 1)}…`)
    length += path.length + ', '.length
  }
  return {paths: shown, more: paths.length - shown.length}
}

/** A summary line's words: its key, then the paths that changed in its value when it names them (`details`). */
export function summaryText(line: Pick<FieldLine, 'key' | 'details'>): string {
  return line.details ? `${line.key} ${detailsText(line.details)}` : line.key
}

/** What changed within a value in words: `details changed: signatures[0].returns, attributes and 2 more`. */
export function detailsText({paths, more}: ChangedDetails): string {
  return `details changed: ${paths.join(', ')}${more ? ` and ${more} more` : ''}`
}

/** A line's values by how its field changed (`fieldStatus`): the one value an added or removed field has, or both. */
export type FieldLineValues = {status: 'added' | 'removed'; value: string} | {status: 'modified'; before: string; after: string}

/** A line's values by how its field changed (see `FieldLineValues`), read from the sides it has. */
export function fieldLineValues(line: Pick<FieldLine, 'before' | 'after'>): FieldLineValues {
  const {before, after} = line
  if (before === undefined) return {status: 'added', value: after ?? ''}
  if (after === undefined) return {status: 'removed', value: before}
  return {status: 'modified', before, after}
}

/** A list's members lost and gained in words, as a card draws them (`listMembers`): `ruby removed and jruby added`. */
function membersWords({added, removed}: ListMembers): string {
  const parts = [...(removed.length ? [`${removed.join(' and ')} removed`] : []), ...(added.length ? [`${added.join(' and ')} added`] : [])]
  return parts.join(' and ')
}

/**
 * A line's change in words, for an accessible name: `version 1.6 to 1.7`, `aliases localLink added`,
 * `indirect true removed` or, with a phrase, `@acme/web requires ^5.1.0 to ^5.2.0`; a summary line is its words alone,
 * after the field it names (`payload changed`). A modified list whose members the card draws says them
 * (`platforms ruby removed and jruby added`), since its two values may read alike (`list of 5 items`).
 */
export function fieldLineWords(line: FieldLine): string {
  if (line.summary) return line.field === undefined ? summaryText(line) : `${line.field} ${summaryText(line)}`
  const key = line.phrase === undefined ? line.key : `${line.key} ${line.phrase}`
  const values = fieldLineValues(line)
  if (values.status === 'modified' && line.members) return `${key} ${membersWords(line.members)}`
  if (values.status === 'modified') return `${key} ${values.before} to ${values.after}`
  return `${key} ${values.value} ${values.status}`
}

/**
 * What differs between two values, down to the leaves: objects by key
 * (`hardwareProfile.vmSize`) and arrays of the same length by index
 * (`ingress[0].from_port`), in key order; anything else, or arrays whose
 * length changed, whole. An exact number is a leaf (`limits.max`, never
 * `limits.max.exactNumber`).
 */
export function leafChanges(a: unknown, b: unknown, path: string): {key: string; before: unknown; after: unknown}[] {
  if (sameValue(a, b)) return []
  const [x, y] = [nestedFields(a), nestedFields(b)]
  if (x && y) {
    return [...new Set([...Object.keys(x), ...Object.keys(y)])]
      .toSorted()
      .flatMap(key => leafChanges(x[key], y[key], path ? `${path}.${key}` : key))
  }
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length && path) {
    return a.flatMap((value, index) => leafChanges(value, b[index], `${path}[${index}]`))
  }
  return [{key: path, before: a, after: b}]
}

/**
 * Field changes between two versions as text lines (see `fieldChanges`),
 * `data` fields only unless `fields` names others, each one added, removed or
 * modified (`fieldLine`): values as the kit writes them (`formatValue`), and a list of
 * strings, numbers or booleans with the members it gained and lost
 * (`listMembers`). Pass `object` to compare the fields of one object-valued
 * `data` field instead, such as a resource's `values`, down to the leaves
 * that changed (see `leafChanges`), so a nested setting reads as its own path
 * (`properties.hardwareProfile.vmSize`) rather than the whole object twice.
 * Pass `presentation` (the row's fields from `presentationFields`) to leave
 * out `data` fields whose differences are never a change. A line says which
 * `data` field it shows (`FieldLine.dataField`) where its key doesn't: a leaf's,
 * and one named like the entity's own label, kind or confidence.
 */
export function fieldLines(
  row: EntityChange<Entity>,
  options: {fields?: readonly string[]; exclude?: readonly string[]; object?: string; presentation?: ReadonlySet<string>} = {},
): FieldLine[] {
  const {before, after} = row
  if (!before || !after) return []
  const exclude = new Set(options.exclude ?? [])
  const {object} = options
  if (object) {
    if (options.presentation?.has(object)) return []
    const of = (entity: Entity) => {
      const value = entity.data?.[object]
      return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
    }
    return leafChanges(of(before), of(after), '')
      .filter(change => !exclude.has(change.key.split(/[.[]/u)[0]!))
      .map(change => ({...fieldLine(change.key, change.before, change.after), dataField: object}))
  }
  // Only `data` fields unless `fields` names the entity's own: a `data.label` stays a field, never the entity's label.
  const compared = options.fields
    ? {fields: options.fields}
    : {data: [...new Set([...Object.keys(before.data ?? {}), ...Object.keys(after.data ?? {})])].toSorted()}
  return fieldChanges(before, after, {...compared, ...(options.presentation ? {presentation: options.presentation} : {})})
    .filter(change => !exclude.has(change.key))
    .map(change => ({...fieldLine(change.key, change.before, change.after), ...namedDataField(change)}))
}
