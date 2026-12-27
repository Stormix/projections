// A relationship's changes as text lines, as `fieldLines` gives an entity's.
import type {Relationship} from '@githubnext/projections-schemas'
import {sameValue} from './fields.js'
import {fieldLine, type FieldLine} from './lines.js'

/** The label line `relationshipLines` left out, by each line it gave that repeats the label's change. */
const repeatedLabels = new WeakMap<FieldLine, FieldLine>()

/**
 * A relationship's changes between two versions as text lines, as `fieldLines` gives an entity's: its label, its kind,
 * then each `data` field by name (`data.kind` for one named like either of those; or only `fields`, in that order), each one added, removed or modified (`fieldLine`): values verbatim (`formatChange`: as JSON where two would read alike), and a list of
 * strings, numbers or booleans with the members it gained and lost (`listMembers`). A relationship that only moved
 * between items (its ends changed) has none: the diff draws its old and new routes instead. A label that only repeats
 * a data field's change (a dependency labelled with its version range) is left to that field. Pass `presentation` (the
 * row's fields from `presentationFields`) to leave out `data` fields whose differences are never a change. A line keyed
 * `data.label` or `data.kind` names the data field it shows (`FieldLine.dataField`).
 */
export function relationshipLines(
  row: {before?: Relationship | undefined; after?: Relationship | undefined},
  options: {fields?: readonly string[]; exclude?: readonly string[]; presentation?: ReadonlySet<string>} = {},
): FieldLine[] {
  const {before, after} = row
  if (!before || !after) return []
  const exclude = new Set(options.exclude ?? [])
  // Its own label and kind, then its data fields, a data field named like one of them told apart (`data.kind`).
  const own = (name: string) => (relationship: Relationship) => {
    if (name === 'label') return relationship.label
    return name === 'kind' ? relationship.kind : relationship.data?.[name]
  }
  const data = (name: string) => (relationship: Relationship) => relationship.data?.[name]
  const dataKeys = [...new Set([...Object.keys(before.data ?? {}), ...Object.keys(after.data ?? {})])].toSorted()
  const named = (name: string) => name === 'label' || name === 'kind'
  // Each with the data field it reads, by its own name (`dataField`): none for the relationship's own label and kind.
  const fields: {key: string; read: (relationship: Relationship) => unknown; dataField?: string}[] = options.fields
    ? options.fields
        .filter(name => named(name) || !options.presentation?.has(name))
        .map(name => (named(name) ? {key: name, read: own(name)} : {key: name, read: own(name), dataField: name}))
    : [
        {key: 'label', read: own('label')},
        {key: 'kind', read: own('kind')},
        ...dataKeys
          .filter(name => !options.presentation?.has(name))
          .map(name => ({key: named(name) ? `data.${name}` : name, read: data(name), dataField: name})),
      ]
  // A key that reads like a data field named like the relationship's label or kind (`data.kind`) says which field it is:
  // that one, or one literally named `data.kind`.
  const ambiguous = (key: string) => key === 'data.label' || key === 'data.kind'
  const lines = fields
    .filter(field => !exclude.has(field.key) && !sameValue(field.read(before), field.read(after)))
    .map(field => {
      const line = fieldLine(field.key, field.read(before), field.read(after))
      return ambiguous(field.key) && field.dataField !== undefined ? {...line, dataField: field.dataField} : line
    })
  const label = lines.find(line => line.key === 'label')
  const repeats = (line: FieldLine) => line !== label && line.before === label?.before && line.after === label?.after
  if (!label || !lines.some(repeats)) return lines
  const kept = lines.filter(line => line !== label)
  for (const line of kept) if (repeats(line)) repeatedLabels.set(line, label)
  return kept
}

/**
 * The relationship's label line `relationshipLines` left out because `line`, one of the lines it gave, repeats that
 * change: for a caller that drops `line` (a presentation field it wasn't given) to keep the label's change.
 */
export function repeatedLabel(line: FieldLine): FieldLine | undefined {
  return repeatedLabels.get(line)
}
