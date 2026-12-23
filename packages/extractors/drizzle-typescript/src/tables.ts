import {check, foreignKey, index, primaryKey, unique} from './constraints.ts'
import {itemId} from './ids.ts'
import {isObject, optionalString} from './json.ts'
import type {Column, Constraint, Dialect, Row, Table} from './model.ts'
import {columnType} from './sql.ts'

function column(table: Table, row: Row, isPrimary: boolean): Column {
  if (typeof row.type !== 'string') throw new TypeError(`Missing type for ${table.label}.${row.name}`)
  const {type, dimensions} = columnType(row.type, typeof row.dimensions === 'number' ? row.dimensions : 0)
  const value = row.default ?? null
  const data: Column['data'] = {
    table: table.id,
    type,
    nullable: row.notNull !== true && !isPrimary,
    primaryKey: isPrimary,
    list: dimensions > 0,
    hasDefault: value !== null,
    default: value === null || typeof value === 'string' ? value : JSON.stringify(value),
  }

  if (dimensions > 1) data.dimensions = dimensions
  if (row.autoIncrement === true || row.autoincrement === true) data.autoIncrement = true
  if (isObject(row.identity) && typeof row.identity.type === 'string') data.identity = row.identity.type
  if (isObject(row.generated) && typeof row.generated.as === 'string') {
    data.generated = row.generated.as
    data.generatedType = optionalString(row.generated.type)
  }

  const enumId = typeof row.typeSchema === 'string' ? itemId('enum', row.typeSchema, type) : null
  return {id: itemId('column', table.id, row.name), name: row.name, label: row.name, at: row.at, data, enumId}
}

export function populateTable(dialect: Dialect, tables: ReadonlyMap<string, Table>, table: Table, members: Row[]) {
  const key = members.find(row => row.entityType === 'pks')
  const primary = key && primaryKey(table, key)
  if (primary) table.constraints.push(primary)

  // A declared unique constraint takes precedence over its backing index in either order.
  const keys = new Map<string, Constraint>()
  for (const row of members) {
    switch (row.entityType) {
      case 'columns':
        table.columns.push(column(table, row, primary?.data.columns.includes(row.name) ?? false))
        break
      case 'uniques': {
        const declared = unique(table, row)
        keys.set(declared.id, declared)
        break
      }
      case 'indexes': {
        const item = index(dialect, table, row)
        if (!keys.has(item.id)) keys.set(item.id, item)
        break
      }
      case 'checks':
        table.constraints.push(check(dialect, table, row))
        break
      case 'fks':
        table.constraints.push(foreignKey(dialect, tables, table, row))
        break
    }
  }
  table.constraints.push(...keys.values())
}
