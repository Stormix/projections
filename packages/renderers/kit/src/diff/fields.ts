import type {Entity} from '@githubnext/projections-schemas'

/** One field that differs between two versions of an entity (see `fieldChanges`); values are as extracted. */
export interface FieldChange {
  /** `label`, `kind`, `confidence` or a `data` field's name. */
  key: string
  /**
   * Whose field it is: the entity's own (`label`, `kind`, `confidence`) or one of its `data` fields. A `data` field may
   * share an entity field's name (`data.label`), so read `source` with `key` to tell a renamed entity from a changed
   * field.
   */
  source: 'entity' | 'data'
  /** The field's value in Before; `undefined` when that version lacks the `data` field. */
  before: unknown
  /** The field's value in After; `undefined` when that version lacks the `data` field. */
  after: unknown
  /** Whether the field was added, removed or its value modified (see `fieldStatus`). */
  status: FieldStatus
}

/** How one field changed between two revisions (see `fieldStatus`). */
export type FieldStatus = 'added' | 'removed' | 'modified'

/**
 * The field presence rule: a field only one revision has is an addition (only After has it) or a removal (only Before
 * has it), never a value changed from or to `null`; a field both have whose value differs is `modified`. Absent is
 * `undefined`. An extracted `null` is a value like any other, so `null` to `3` is a modification.
 */
export function fieldStatus(before: unknown, after: unknown): FieldStatus {
  if (before === undefined) return 'added'
  if (after === undefined) return 'removed'
  return 'modified'
}

/** Structural equality of extracted JSON values; object key order never matters. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) {
    const other = b as unknown[]
    return a.length === other.length && a.every((value, index) => sameValue(value, other[index]))
  }
  const left = a as Record<string, unknown>,
    right = b as Record<string, unknown>
  const keys = new Set([...Object.keys(left), ...Object.keys(right)])
  return [...keys].every(key => sameValue(left[key], right[key]))
}

const entityFields = ['label', 'kind', 'confidence'] as const

/**
 * The `data` field a change shows (`FieldLine.dataField`), where its key, named like one of the entity's own fields,
 * doesn't say: `{dataField: 'label'}` for a `data.label`, nothing for any other.
 */
export function namedDataField(change: FieldChange): {dataField?: string} {
  const named = change.source === 'data' && (entityFields as readonly string[]).includes(change.key)
  return named ? {dataField: change.key} : {}
}

/**
 * What differs between two versions of an entity: its label, kind and
 * confidence, then each `data` field (by name, so the order is stable), each
 * with its `source`. Pass `fields` to compare only those, in that order: the
 * entity's own fields by name, the rest `data` fields. Pass `data` instead to
 * compare only those `data` fields, whatever their names, so a `data.label`
 * is never read as the entity's label. Pass `presentation` (the pair's
 * fields from `presentationFields`) to leave out `data` fields whose
 * differences are never a change.
 */
export function fieldChanges(
  before: Entity | undefined,
  after: Entity | undefined,
  options: {fields?: readonly string[]; data?: readonly string[]; presentation?: ReadonlySet<string>} = {},
): FieldChange[] {
  if (!before || !after) return []
  const changes: FieldChange[] = []
  if (!options.data) {
    for (const key of entityFields) {
      if (options.fields && !options.fields.includes(key)) continue
      if (!sameValue(before[key], after[key])) {
        changes.push({key, source: 'entity', before: before[key], after: after[key], status: fieldStatus(before[key], after[key])})
      }
    }
  }
  const keys =
    options.data ??
    (options.fields
      ? options.fields.filter(key => !(entityFields as readonly string[]).includes(key))
      : [...new Set([...Object.keys(before.data ?? {}), ...Object.keys(after.data ?? {})])].toSorted())
  for (const key of keys) {
    if (options.presentation?.has(key)) continue
    const a = before.data?.[key],
      b = after.data?.[key]
    if (!sameValue(a, b)) changes.push({key, source: 'data', before: a, after: b, status: fieldStatus(a, b)})
  }
  return changes
}
