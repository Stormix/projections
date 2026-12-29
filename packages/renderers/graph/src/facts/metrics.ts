import type {Entity} from '@githubnext/projections-schemas'
import {isExactNumber} from '@githubnext/projections-renderer-sdk/presentation'
import {isCardIconName, type CardMetric, type ComparisonModel} from '@githubnext/projections-renderer-kit'
import {fieldPointer, numberValue, pointerField} from './fields.js'
import {compactNumbers} from './numbers.js'
import {toldApartReason} from '../constants.js'

/** A numeric field named in `rendererOptions.metrics`, resolved from its pointer to a data key. */
export interface MetricField extends Omit<CardMetric, 'value'> {
  field: string
}

/** Read only top-level field pointers. An unknown icon leaves the number and its unit intact. */
export function metricFields(options: unknown): MetricField[] {
  if (!Array.isArray(options)) return []
  return options.flatMap((entry: unknown) => {
    if (entry === null || typeof entry !== 'object' || !('field' in entry) || !('unit' in entry)) return []
    const field = typeof entry.field === 'string' ? pointerField(entry.field) : undefined
    if (field === undefined || typeof entry.unit !== 'string' || !entry.unit.trim()) return []
    const icon = 'icon' in entry && isCardIconName(entry.icon) ? {icon: entry.icon} : {}
    return [{field, unit: entry.unit.trim(), ...icon}]
  })
}

/**
 * Suppress a metric's or the size's field change only when its values can actually be represented in the header: never
 * an exact number, whose header value is only its nearest double, so its change line says it exactly.
 */
export function shownMetrics(
  row: {before?: Entity | undefined; after?: Entity | undefined},
  fields: readonly Pick<MetricField, 'field'>[],
) {
  const represented = (side: Entity, field: string) => numberValue(side, field) !== undefined && !isExactNumber(side.data?.[field])
  return fields
    .filter(({field}) => [row.before, row.after].every(side => side?.data?.[field] === undefined || represented(side, field)))
    .map(({field}) => field)
}

/**
 * How each card writes a number: compactly (`12K`), and for an item whose number changed, as precisely
 * as it takes to tell its two values apart (`1.8T → 1.83T`), both revisions alike (`told`). `alone` writes it as the
 * entity's revision alone would, in an unchanged comparison: where the two differ, the card's form is taken over both
 * revisions (`numberUnionForm`).
 */
function formattedNumber(model: ComparisonModel, field: string, locale: string | undefined) {
  const plain = compactNumbers([], locale)
  const changed = new Map<string, (value: number) => string>()
  // By value too, for a card the canvas draws for items that changed alike (a group of identical changes): it holds
  // their values, under an ID of its own. One format tells every changed value apart, so no pair's change reads as none.
  const changedValues = new Set<number>()
  for (const {before, after} of model.entities) {
    const values = [before && numberValue(before, field), after && numberValue(after, field)]
    if (!before || !after || values[0] === undefined || values[1] === undefined || values[0] === values[1]) continue
    const format = compactNumbers([values[0], values[1]], locale)
    changed.set(before.id, format).set(after.id, format)
    changedValues.add(values[0]).add(values[1])
  }
  const anyChanged = compactNumbers([...changedValues], locale)
  const told = (entity: Entity) => {
    const value = numberValue(entity, field)
    if (value === undefined) return undefined
    // Only synthetic cards can borrow precision by value. An unchanged entity keeps its own format.
    const synthetic = !model.entityRow.before.has(entity.id) && !model.entityRow.after.has(entity.id)
    const format = changed.get(entity.id) ?? (synthetic && changedValues.has(value) ? anyChanged : plain)
    return format(value)
  }
  const alone = (entity: Entity) => {
    const value = numberValue(entity, field)
    return value === undefined ? undefined : plain(value)
  }
  return {told, alone}
}

/** Each header number's two writings, `told` and `alone` (see `formattedNumber`). */
type Writings = ReturnType<typeof formattedNumber>

/**
 * Why a row's card is drawn in a form both revisions share (`GraphCanvasProps.unionForm`): when a number on it is
 * written more precisely than either revision alone writes it (`2.893K → 2.89K`, each `2.9K` alone), every frame of an
 * animated comparison shows that precision, endpoints included, so the number keeps one form and changes once.
 */
function numberUnionForm(readings: readonly Writings[]) {
  return (row: {before?: Entity | undefined; after?: Entity | undefined}) => {
    const sides = [row.before, row.after].filter((side): side is Entity => side !== undefined)
    const extended = readings.some(read => sides.some(side => read.told(side) !== read.alone(side)))
    return extended ? toldApartReason : undefined
  }
}

/** A definition's named measurements replace Size by and its legend, even on cards without those fields. */
export function headerNumbers(model: ComparisonModel, fields: readonly MetricField[] = [], sizeBy = 'none', locale?: string) {
  if (!fields.length) {
    const sizeField = pointerField(sizeBy)
    if (sizeField === undefined) return {sizeField, header: {}}
    const read = formattedNumber(model, sizeField, locale)
    return {sizeField, header: {detail: read.told, unionForm: numberUnionForm([read])}}
  }
  const columns = fields.map(({field, ...metric}) => ({
    metric: {...metric, path: fieldPointer(field)},
    read: formattedNumber(model, field, locale),
  }))
  const metrics = (entity: Entity) =>
    columns.flatMap(({metric, read}) => {
      const value = read.told(entity)
      return value === undefined ? [] : [{...metric, value}]
    })
  return {sizeField: undefined, header: {metrics, unionForm: numberUnionForm(columns.map(({read}) => read))}}
}

/** Each row's reason from `told` (a header number told apart), else from `shared` (the presentation's own cards). */
export function eitherUnionForm<Row>(
  told: ((row: Row) => string | undefined) | undefined,
  shared: ((row: Row) => string | undefined) | undefined,
): ((row: Row) => string | undefined) | undefined {
  if (!told) return shared
  if (!shared) return told
  return (row: Row) => told(row) ?? shared(row)
}
