import {basename} from 'node:path'
import {up} from 'drizzle-kit/api-postgres'
import {DrizzleError, invalidSnapshot} from './failure.ts'
import {namedId, namespace} from './ids.ts'
import {isObject, optionalString, requireObject, type Fields} from './json.ts'
import type {Row} from './model.ts'
import {ddlRow, dialectOf, readJson, type Database, type Source} from './source.ts'

const constraints = new Map([
  ['pks', 'compositePrimaryKeys'],
  ['fks', 'foreignKeys'],
  ['uniques', 'uniqueConstraints'],
  ['indexes', 'indexes'],
  ['checks', 'checkConstraints'],
])

// MySQL 0.x spells the last field in the singular.
const legacyConstraints = [...constraints, ['checks', 'checkConstraint'] as const]

type Named = Fields & {name: string}

function entries(value: unknown, where: string): [string, Named][] {
  return Object.entries(requireObject(value, where)).map(([key, item]) => {
    const fields = requireObject(item, `${where}.${key}`)
    if (typeof fields.name !== 'string') throw new TypeError(`Missing name at ${where}.${key}`)
    return [key, {...fields, name: fields.name}]
  })
}

// up() accepts arrays in place of maps and would report every missing key as a deletion.
function postgresTableKeys({json, path}: Source) {
  const keys = new Map<string, string>()
  for (const [key, table] of entries(json.tables, `${path}.tables`)) {
    keys.set(namedId('table', namespace('postgresql', table.schema), table.name), key)
    const where = `${path}.tables.${key}`
    for (const [, field] of legacyConstraints) {
      if (field in table) requireObject(table[field], `${where}.${field}`)
    }
    for (const [column, item] of entries(table.columns, `${where}.columns`)) {
      if (typeof item.type !== 'string') throw new TypeError(`Missing type at ${where}.columns.${column}`)
    }
  }
  return keys
}

function postgresOrigin(source: Source, row: Row, tableKeys: ReadonlyMap<string, string>) {
  const schema = namespace('postgresql', row.schema)
  const field = row.entityType === 'columns' ? 'columns' : constraints.get(row.entityType)
  if (!field && row.entityType !== 'tables') return source.at(row.entityType, `${schema}.${row.name}`)

  const id = namedId('table', schema, optionalString(row.table) ?? row.name)
  const key = tableKeys.get(id)
  if (key === undefined) return {path: source.path}
  if (!field) return source.at('tables', key)

  // An inline primary key has no object of its own in a 0.x snapshot.
  const at = source.at('tables', key, field, row.name)
  if (at.line === undefined) return source.at('tables', key)
  return at
}

function postgres(source: Source): Row[] {
  const tableKeys = postgresTableKeys(source)
  const {snapshot} = up(source.json)
  return snapshot.ddl.map(value => {
    const row = ddlRow(value, {path: source.path})
    return {...row, at: postgresOrigin(source, row, tableKeys)}
  })
}

function indexColumns(values: unknown, columns: Set<string>) {
  if (!Array.isArray(values)) throw new TypeError('An index must list its columns')
  return values.map((value: unknown) => {
    if (typeof value === 'string') return {value, isExpression: !columns.has(value)}
    const expression = requireObject(value, 'index column')
    return {...expression, value: expression.expression}
  })
}

function tableRows({path, at}: Source, key: string, fields: Named): Row[] {
  const table = fields.name
  const origin = at('tables', key)
  const where = `${path}.tables.${key}`
  const rows: Row[] = [{entityType: 'tables', name: table, at: origin}]
  const columns = new Set<string>()
  const primary: string[] = []

  for (const [name, column] of entries(fields.columns, `${where}.columns`)) {
    columns.add(column.name)
    if (column.primaryKey === true) primary.push(column.name)
    rows.push({...column, table, entityType: 'columns', at: at('tables', key, 'columns', name)})
  }

  for (const [entityType, field] of legacyConstraints) {
    if (fields[field] === undefined) continue
    for (const [name, item] of entries(fields[field], `${where}.${field}`)) {
      const row: Row = {...item, table, entityType, at: at('tables', key, field, name)}
      if (entityType === 'fks') row.columns = item.columnsFrom
      if (entityType === 'indexes') row.columns = indexColumns(item.columns, columns)
      rows.push(row)
    }
  }

  if (primary.length && !rows.some(row => row.entityType === 'pks')) {
    rows.push({entityType: 'pks', name: '', table, columns: primary, at: origin})
  }
  return rows
}

function journalRows(source: Source): Row[] {
  const {json, path, at} = source
  const rows = entries(json.tables, `${path}.tables`).flatMap(([key, table]) => tableRows(source, key, table))
  for (const entityType of ['views', 'enums']) {
    for (const [key, item] of entries(json[entityType] ?? {}, path)) {
      rows.push({...item, entityType, at: at(entityType, key)})
    }
  }
  return rows
}

function latestSnapshot({json, path: journal}: Source, snapshots: string[]) {
  const invalidJournal = 'Invalid Drizzle journal. Restore meta/_journal.json from the same revision as the migrations.'
  if (!Array.isArray(json.entries)) throw new DrizzleError(invalidJournal, `Missing entries in ${journal}`)
  if (!json.entries.length) return undefined

  const last: unknown = json.entries.at(-1)
  const tag = isObject(last) ? last.tag : undefined
  if (typeof tag !== 'string' || !tag || tag.startsWith('_') || /[/\\]/u.test(tag)) {
    throw new DrizzleError(invalidJournal, `Invalid last migration tag in ${journal}`)
  }

  const name = `${tag.split('_')[0]}_snapshot.json`
  const path = snapshots.find(file => basename(file) === name)
  if (!path) {
    throw new DrizzleError(
      'The latest migration in the Drizzle journal has no snapshot. Restore its snapshot in the meta folder.',
      `${journal} lists ${tag}, but its snapshot ${name} is missing`,
    )
  }
  return {tag, path}
}

export async function readJournal(root: string, journal: string, snapshots: string[]): Promise<Database | undefined> {
  const history = await readJson(root, journal)
  const latest = latestSnapshot(history, snapshots)
  if (!latest) return undefined

  const {tag, path} = latest
  const source = await readJson(root, path)
  const dialect = dialectOf(source, '0.x')
  try {
    for (const field of ['enums', 'views']) {
      if (field in source.json) requireObject(source.json[field], `${path}.${field}`)
    }
    const rows = dialect === 'postgresql' ? postgres(source) : journalRows(source)
    return {dialect, rows, latest: tag, sources: [journal, path]}
  } catch (cause) {
    throw invalidSnapshot(`Cannot read snapshot ${path}`, {cause})
  }
}
