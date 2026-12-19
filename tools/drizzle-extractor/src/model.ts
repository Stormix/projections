import type {Data} from '@githubnext/projections-sdk/extractor'
import {constraint, foreignKey, index, unique} from './constraints.ts'
import {column, label, namedId, names, namespace} from './fields.ts'
import {unqualified} from './sql.ts'

export {emitEntities, emitRelationships} from './emit.ts'

export type Dialect = 'postgresql' | 'mysql' | 'sqlite'
export interface Origin {
  path: string
  line?: number
}
export type Row = Record<string, unknown> & {entityType: string; name: string; at: Origin}

export interface Item {
  id: string
  label: string
  at: Origin
  data: Data
}

export interface Column extends Item {
  name: string
  enumId: string | null
  data: Data & {type: string; nullable: boolean; primaryKey: boolean}
}

export interface Constraint extends Item {
  data: Data & {
    type: 'primary-key' | 'unique' | 'foreign-key' | 'check' | 'index'
    columns: string[]
    target?: string | null
    references?: string[]
  }
}

export interface Table extends Item {
  name: string
  columns: Column[]
  constraints: Constraint[]
}

export interface Model {
  dialect: Dialect
  tables: Table[]
  enums: Item[]
  views: Item[]
}

export function model(dialect: Dialect, rows: Row[]): Model {
  const tables = new Map<string, Table>()
  const enums: Item[] = []
  const views: Item[] = []
  const members = new Map<string, Row[]>()
  for (const row of rows) {
    const schema = namespace(dialect, row.schema)
    if (typeof row.table === 'string') {
      const id = namedId('table', schema, row.table)
      const group = members.get(id) ?? []
      group.push(row)
      members.set(id, group)
      continue
    }
    const data: Data = schema === null ? {} : {namespace: schema}
    const item = {label: label(schema, row.name), at: row.at, data}
    if (row.entityType === 'tables') {
      const id = namedId('table', schema, row.name)
      if (row.isRlsEnabled === true) data.rowLevelSecurity = true
      tables.set(id, {...item, id, name: row.name, columns: [], constraints: []})
    } else if (row.entityType === 'enums') {
      data.values = names(row.values)
      enums.push({...item, id: namedId('enum', schema, row.name)})
    } else if (row.entityType === 'views' && row.isExisting !== true) {
      data.materialized = row.materialized === true
      data.definition = typeof row.definition === 'string' ? row.definition : null
      views.push({...item, id: namedId('view', schema, row.name)})
    }
  }
  for (const table of tables.values()) {
    const group = members.get(table.id) ?? []
    const key = group.find(row => row.entityType === 'pks')
    const primary = key ? names(key.columns) : []
    if (key) table.constraints.push(constraint(table, key, {type: 'primary-key', columns: primary}))
    // When both describe the same key, prefer the declared constraint over its backing index.
    const keys = new Map<string, Constraint>()
    for (const row of group) {
      switch (row.entityType) {
        case 'columns':
          table.columns.push(column(table, row, primary.includes(row.name)))
          break
        case 'uniques':
        case 'indexes': {
          const declared = row.entityType === 'uniques'
          const item = declared ? unique(table, row, names(row.columns)) : index(dialect, table, row)
          if (declared || !keys.has(item.id)) keys.set(item.id, item)
          break
        }
        case 'checks': {
          if (typeof row.value !== 'string') throw new TypeError(`Missing expression for check ${row.name}`)
          const expression = unqualified(dialect, table.name, row.value)
          table.constraints.push(constraint(table, row, {type: 'check', columns: [], expression}, row.name, row.name))
          break
        }
        case 'fks':
          table.constraints.push(foreignKey(dialect, tables, table, row))
          break
      }
    }
    table.constraints.push(...keys.values())
  }
  return {dialect, tables: [...tables.values()], enums, views}
}
