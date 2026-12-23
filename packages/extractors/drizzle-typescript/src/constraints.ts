import {itemId, label, namedId, namespace} from './ids.ts'
import {isObject, names, optionalString} from './json.ts'
import type {Constraint, Dialect, Row, Table} from './model.ts'
import {unqualified} from './sql.ts'

function constraint(
  table: Table,
  row: Row,
  data: Constraint['data'],
  name?: string | null,
  key = JSON.stringify(data.columns),
): Constraint {
  return {
    id: itemId('constraint', table.id, data.type, key),
    label: name ?? `${data.type} (${data.columns.join(', ')})`,
    at: row.at,
    data: {table: table.id, ...data},
  }
}

export function primaryKey(table: Table, row: Row) {
  return constraint(table, row, {type: 'primary-key', columns: names(row.columns)})
}

export function check(dialect: Dialect, table: Table, row: Row) {
  if (typeof row.value !== 'string') throw new TypeError(`Missing expression for check ${row.name}`)
  const expression = unqualified(dialect, table.name, row.value)
  return constraint(table, row, {type: 'check', columns: [], expression}, row.name, row.name)
}

function databaseName(name: string, parts: string[], suffixes: string[]): string | null {
  const stem = parts.join('_')
  for (const suffix of suffixes) {
    if (name === stem + suffix || name === `fk_${stem}${suffix}`) return null
  }
  return name || null
}

export function unique(table: Table, row: Row, columns = names(row.columns)) {
  const name = databaseName(row.name, [table.name, ...columns], ['_unique', '_key'])
  const data: Constraint['data'] = {type: 'unique', columns, databaseName: name}
  if (row.nullsNotDistinct === true) data.nullsNotDistinct = true
  return constraint(table, row, data, name)
}

function indexParts(row: Row) {
  if (!Array.isArray(row.columns)) throw new TypeError(`Missing columns for index ${row.name}`)
  return row.columns.map((part: unknown) => {
    if (!isObject(part) || typeof part.value !== 'string') throw new TypeError(`Invalid index column in ${row.name}`)
    return {value: part.value, expression: part.isExpression === true, order: part.asc === false ? 'desc' : 'asc'}
  })
}

export function index(dialect: Dialect, table: Table, row: Row) {
  const parts = indexParts(row)
  const columns = parts.map(part => part.value)
  const expressions = parts.filter(part => part.expression).map(part => part.value)
  const descending = parts.some(part => part.order === 'desc')
  const isUnique = row.isUnique === true
  const predicate = optionalString(row.where)

  // MySQL and SQLite also write unique constraints as plain unique indexes.
  if (dialect !== 'postgresql' && isUnique && predicate === null && !descending && !expressions.length) {
    return unique(table, row, columns)
  }

  const data: Constraint['data'] = {type: isUnique ? 'unique' : 'index', columns, databaseName: row.name}
  if (isUnique) data.index = true
  if (descending) data.orders = parts.map(part => part.order)
  if (expressions.length) data.expressions = expressions
  if (predicate !== null) data.where = unqualified(dialect, table.name, predicate)
  const method = optionalString(row.method ?? row.using)
  if (method !== null && method !== 'btree') data.method = method
  return constraint(table, row, data, row.name, row.name)
}

export function foreignKey(dialect: Dialect, tables: ReadonlyMap<string, Table>, table: Table, row: Row) {
  if (typeof row.tableTo !== 'string') throw new TypeError(`Missing target table for ${row.name}`)
  const schema = namespace(dialect, row.schemaTo)
  const target = tables.get(namedId('table', schema, row.tableTo))?.id ?? null
  const columns = names(row.columns)
  const references = names(row.columnsTo)
  const name = databaseName(row.name, [table.name, ...columns, row.tableTo, ...references], ['_fk', '_fkey'])
  const data: Constraint['data'] = {type: 'foreign-key', columns, target, references, databaseName: name}
  if (typeof row.onDelete === 'string') data.onDelete = row.onDelete.toLowerCase()
  if (typeof row.onUpdate === 'string') data.onUpdate = row.onUpdate.toLowerCase()
  return constraint(table, row, data, name, `${JSON.stringify(columns)}/${target ?? label(schema, row.tableTo)}`)
}
