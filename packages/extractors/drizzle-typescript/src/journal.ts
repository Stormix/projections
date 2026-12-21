import {basename} from 'node:path'
import {up} from 'drizzle-kit/api-postgres'
import type {Folder} from './locate.ts'
import type {Row} from './model.ts'
import {ddlRow, dialectOf, object, readJson, type Database, type Fields, type Source} from './source.ts'

const groups = {
  columns: 'columns',
  compositePrimaryKeys: 'pks',
  foreignKeys: 'fks',
  uniqueConstraints: 'uniques',
  indexes: 'indexes',
  checkConstraints: 'checks',
  checkConstraint: 'checks',
}

function entries(value: unknown, where: string): (readonly [string, Fields & {name: string}])[] {
  return Object.entries(object(value, where)).map(([key, item]) => {
    const fields = object(item, `${where}.${key}`)
    if (typeof fields.name !== 'string') throw new TypeError(`Missing name at ${where}.${key}`)
    return [key, {...fields, name: fields.name}] as const
  })
}

function postgres(source: Source): Row[] {
  // up() accepts arrays in place of maps and would report every missing key as a deletion.
  for (const [key, table] of entries(source.json.tables, source.path)) {
    const where = `${source.path}.tables.${key}`
    for (const field of Object.keys(groups)) {
      if (field in table || field === 'columns') object(table[field], `${where}.${field}`)
    }
    for (const [column, item] of entries(table.columns, where)) {
      if (typeof item.type !== 'string') throw new TypeError(`Missing type at ${where}.columns.${column}`)
    }
  }
  const {snapshot} = up(source.json)
  return snapshot.ddl.map(value => {
    const row = ddlRow(value, {path: source.path})
    const schema = typeof row.schema === 'string' && row.schema ? row.schema : 'public'
    const name = `${schema}.${typeof row.table === 'string' ? row.table : row.name}`
    const group = Object.entries(groups).find(([, kind]) => kind === row.entityType)?.[0]
    if (!group) return {...row, at: source.at(row.entityType, name)}
    const at = source.at('tables', name, group, row.name)
    // An inline primary key has no object of its own in a 0.x snapshot.
    return {...row, at: at.line === undefined ? source.at('tables', name) : at}
  })
}

function indexColumns(values: unknown, columns: Set<string>) {
  if (!Array.isArray(values)) throw new TypeError('An index must list its columns')
  return values.map((value: unknown) => {
    if (typeof value === 'string') return {value, isExpression: !columns.has(value)}
    const expression = object(value, 'index column')
    return {...expression, value: expression.expression}
  })
}

function journalRows(source: Source): Row[] {
  const rows: Row[] = []
  const {json, path, at} = source
  for (const [key, fields] of entries(json.tables, path)) {
    const table = fields.name
    const origin = at('tables', key)
    rows.push({entityType: 'tables', name: table, at: origin})
    const columns = new Set<string>()
    const primary: string[] = []
    for (const [field, entityType] of Object.entries(groups)) {
      if (fields[field] === undefined && field !== 'columns') continue
      for (const [member, item] of entries(fields[field], `${path}.tables.${key}.${field}`)) {
        const row: Row = {...item, table, entityType, at: at('tables', key, field, member)}
        if (entityType === 'columns') {
          columns.add(row.name)
          if (row.primaryKey === true) primary.push(row.name)
        }
        if (entityType === 'fks') row.columns = item.columnsFrom
        if (entityType === 'indexes') row.columns = indexColumns(item.columns, columns)
        rows.push(row)
      }
    }
    if (primary.length && !Object.keys(object(fields.compositePrimaryKeys ?? {}, path)).length) {
      rows.push({entityType: 'pks', name: '', table, columns: primary, at: origin})
    }
  }
  for (const entityType of ['views', 'enums']) {
    for (const [key, item] of entries(json[entityType] ?? {}, path)) {
      rows.push({...item, entityType, at: at(entityType, key)})
    }
  }
  return rows
}

export async function readJournal(root: string, folder: Folder, journal: string): Promise<Database | undefined> {
  const {json} = await readJson(root, journal)
  if (!Array.isArray(json.entries)) throw new TypeError(`Missing entries in ${journal}`)
  if (!json.entries.length) return undefined
  const tag = object(json.entries.at(-1), journal).tag
  if (typeof tag !== 'string' || !tag || tag.startsWith('_') || /[/\\]/u.test(tag)) {
    throw new Error(`Invalid last migration tag in ${journal}`)
  }
  const name = `${tag.split('_')[0]}_snapshot.json`
  const path = folder.snapshots.find(file => basename(file) === name)
  if (!path) throw new Error(`${journal} lists ${tag}, but its snapshot ${name} is missing`)
  const source = await readJson(root, path)
  const dialect = dialectOf(source, '0.x')
  for (const field of ['enums', 'views']) {
    if (field in source.json) object(source.json[field], `${path}.${field}`)
  }
  try {
    const rows = dialect === 'postgresql' ? postgres(source) : journalRows(source)
    return {dialect, rows, latest: tag, sources: [journal, path]}
  } catch (cause) {
    throw new Error(`Cannot read snapshot ${path}`, {cause})
  }
}
