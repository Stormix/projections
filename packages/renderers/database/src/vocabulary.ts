import type {Entity} from '@githubnext/projections-schemas'

/** Tables and views are both cards of columns; an enum is a card of its values. */
export const isTable = (entity: Entity | undefined) => entity?.kind === 'table' || entity?.kind === 'view'
export const isEnum = (entity: Entity | undefined) => entity?.kind === 'enum'
export const isCard = (entity: Entity | undefined) => isTable(entity) || isEnum(entity)
export const isColumn = (entity: Entity | undefined) => entity?.kind === 'column'

/** Whether a value is an object of fields: not null, and not an array. */
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** A declared item's name: the item itself when it is a string, else its `name` when it is an object with one. */
function itemName(item: unknown): string[] {
  if (typeof item === 'string') return [item]
  if (isRecord(item) && typeof item.name === 'string') return [item.name]
  return []
}

export function names(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

/** Column names a key or index declares: `data.columns`, or Prisma's `data.fields` (`[{name}]`). */
export function keyColumnNames(entity: Entity): string[] {
  const columns = names(entity.data?.columns)
  if (columns.length) return columns
  const fields = entity.data?.fields
  return Array.isArray(fields) ? fields.flatMap(itemName) : []
}

/**
 * What a key that names no columns is on: an expression index's or a check's `data.expression`
 * (`lower((name)::text)`, `total_cents >= 0`), as the extractor read it.
 */
export function keyExpression(entity: Entity): string | undefined {
  const expression = entity.data?.expression
  return typeof expression === 'string' && expression.trim() ? expression : undefined
}

/**
 * A column's sort direction in a key or index, as each extractor declares it: Rails' `order` (one direction for every
 * column, or one per column by name), Prisma's `sortOrder` on each of its `fields`, or Django's `orders` (one per
 * column, in order). Ascending is every database's default, so it is left unsaid.
 */
function sortDirection(data: NonNullable<Entity['data']>, name: string, index: number): string | undefined {
  const {order, orders, fields} = data
  const field: unknown = Array.isArray(fields) ? fields.find(item => isRecord(item) && item.name === name) : undefined
  const declared = declaredOrder(order, orders, field, name, index)
  const direction = typeof declared === 'string' ? declared.trim().toLowerCase() : ''
  return direction && direction !== 'asc' ? direction : undefined
}

/** The order declared for one column, in whichever of Rails', Django's or Prisma's shapes the extractor uses. */
function declaredOrder(order: unknown, orders: unknown, field: unknown, name: string, index: number): unknown {
  if (typeof order === 'string') return order
  if (isRecord(order)) return order[name]
  if (Array.isArray(orders)) return orders[index]
  if (isRecord(field)) return field.sortOrder
  return undefined
}

/** The columns a key or index declares, each with its sort direction when it isn't ascending: `created_at desc`. */
export function keyColumnsShown(entity: Entity): string[] {
  return keyColumnNames(entity).map((name, index) => {
    const direction = entity.data ? sortDirection(entity.data, name, index) : undefined
    return direction ? `${name} ${direction}` : name
  })
}

/** Kinds other extractors name differently: EF Core's `unique-key` and `check-constraint`. */
const keyAliases: Record<string, string> = {'unique-key': 'unique', 'check-constraint': 'check'}

/**
 * A key's kind: a constraint's `data.type` (`primary-key`, `unique`…), or the entity kind itself (`index`,
 * `primary-key`, EF Core's `unique-key`), with EF Core's names read as the kinds they are (`unique`, `check`).
 */
export function keyType(entity: Entity): string {
  const declared = entity.data?.type
  const type = (entity.kind === 'constraint' || entity.kind === 'key') && typeof declared === 'string' ? declared : entity.kind
  return keyAliases[type] ?? type
}
export const isPrimaryKey = (entity: Entity | undefined) => entity !== undefined && keyType(entity) === 'primary-key'

export const keyKinds: Record<string, [marker: string, title: string]> = {
  'primary-key': ['PK', 'Primary key'],
  'foreign-key': ['FK', 'Foreign key'],
  unique: ['UK', 'Unique'],
  index: ['IX', 'Index'],
  check: ['CK', 'Check'],
}
export const keyOrder = Object.keys(keyKinds)

/** An enum's values: `data.values`, as strings or `{name}` objects. */
export function enumValues(entity: Entity): string[] {
  const values = entity.data?.values
  return Array.isArray(values) ? values.flatMap(itemName) : []
}

/** The row ID of an enum's value: stable across revisions, so a value that stays keeps its row. */
export const enumValueId = (enumId: string, value: string) => `${enumId}\u0000value:${value}`
