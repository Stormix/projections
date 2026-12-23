import type {Data} from '@githubnext/projections-sdk/extractor'
import {label, namedId, namespace} from './ids.ts'
import {names, optionalString} from './json.ts'
import {populateTable} from './tables.ts'

/** Dialects with snapshot readers. Turso uses the SQLite format. */
export type Dialect = 'postgresql' | 'mysql' | 'sqlite'

/** A project-relative source path and, when available, a one-based line number. */
export interface Origin {
  path: string
  line?: number
}

/** One Drizzle DDL record with the location of its declaration or latest edit. */
export type Row = Record<string, unknown> & {entityType: string; name: string; at: Origin}

/** Relationships refer to `id`. Source links point to `at`. */
export interface Item {
  id: string
  label: string
  at: Origin
  data: Data
}

/** A column and the ID of its enum type, if it has one. */
export interface Column extends Item {
  name: string
  enumId: string | null
  data: Data & {type: string; nullable: boolean; primaryKey: boolean}
}

/** A key, index or check on a table, including referenced columns in key order. */
export interface Constraint extends Item {
  data: Data & {
    type: 'primary-key' | 'unique' | 'foreign-key' | 'check' | 'index'
    columns: string[]
    target?: string | null
    references?: string[]
  }
}

/** A table with columns in declaration order. */
export interface Table extends Item {
  name: string
  columns: Column[]
  constraints: Constraint[]
}

/** Mutable database schema shared by the extraction stages. */
export interface Model {
  dialect: Dialect
  tables: Table[]
  enums: Item[]
  views: Item[]
}

function entity(kind: string, schema: string | null, row: Row, data: Data): Item {
  if (schema !== null) data.namespace = schema
  return {id: namedId(kind, schema, row.name), label: label(schema, row.name), at: row.at, data}
}

/** Resolve foreign keys after collecting all tables, including those declared after their dependents. */
export function model(dialect: Dialect, rows: Row[]): Model {
  const tables = new Map<string, Table>()
  const enums: Item[] = []
  const views: Item[] = []
  const members = new Map<string, Row[]>()

  for (const row of rows) {
    const schema = namespace(dialect, row.schema)
    if (typeof row.table === 'string') {
      const id = namedId('table', schema, row.table)
      const group = members.get(id)
      if (group) group.push(row)
      else members.set(id, [row])
    } else if (row.entityType === 'tables') {
      const data = row.isRlsEnabled === true ? {rowLevelSecurity: true} : {}
      const table = entity('table', schema, row, data)
      tables.set(table.id, {...table, name: row.name, columns: [], constraints: []})
    } else if (row.entityType === 'enums') {
      enums.push(entity('enum', schema, row, {values: names(row.values)}))
    } else if (row.entityType === 'views' && row.isExisting !== true) {
      const data = {materialized: row.materialized === true, definition: optionalString(row.definition)}
      views.push(entity('view', schema, row, data))
    }
  }

  for (const [id, table] of tables) {
    populateTable(dialect, tables, table, members.get(id) ?? [])
  }
  return {dialect, tables: [...tables.values()], enums, views}
}
