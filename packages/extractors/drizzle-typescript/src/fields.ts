import {itemId} from './emit.ts'
import type {Column, Dialect, Row, Table} from './model.ts'
import {columnType} from './sql.ts'

export function namespace(dialect: Dialect, value: unknown): string | null {
  if (dialect !== 'postgresql') return null
  if (typeof value === 'string' && value) return value
  return 'public'
}

export function namedId(kind: string, schema: string | null, name: string) {
  return schema === null ? itemId(kind, name) : itemId(kind, schema, name)
}

export function label(schema: string | null, name: string) {
  return schema && schema !== 'public' ? `${schema}.${name}` : name
}

export function names(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every(name => typeof name === 'string')) throw new TypeError('Expected an array of names')
  return value
}

export function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function column(table: Table, row: Row, primaryKey: boolean): Column {
  if (typeof row.type !== 'string') throw new TypeError(`Missing type for ${table.label}.${row.name}`)
  const {type, dimensions} = columnType(row.type, typeof row.dimensions === 'number' ? row.dimensions : 0)
  const value = row.default ?? null
  const data: Column['data'] = {
    table: table.id,
    type,
    nullable: row.notNull !== true && !primaryKey,
    primaryKey,
    list: dimensions > 0,
    hasDefault: value !== null,
    default: value === null || typeof value === 'string' ? value : JSON.stringify(value),
  }
  if (dimensions > 1) data.dimensions = dimensions
  if (row.autoIncrement === true || row.autoincrement === true) data.autoIncrement = true
  if (object(row.identity) && typeof row.identity.type === 'string') data.identity = row.identity.type
  if (object(row.generated) && typeof row.generated.as === 'string') {
    data.generated = row.generated.as
    data.generatedType = typeof row.generated.type === 'string' ? row.generated.type : null
  }
  const enumId = typeof row.typeSchema === 'string' ? itemId('enum', row.typeSchema, type) : null
  return {id: itemId('column', table.id, row.name), name: row.name, label: row.name, at: row.at, data, enumId}
}
