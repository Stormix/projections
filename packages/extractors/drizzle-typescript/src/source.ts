import {readFile, stat} from 'node:fs/promises'
import {join} from 'node:path'
import {visit} from 'jsonc-parser'
import {MEMBER_DEPTH} from './constants.ts'
import {DrizzleError} from './failure.ts'
import {optionalString, requireObject, type Fields} from './json.ts'
import {safePath} from './locate.ts'
import type {Dialect, Origin, Row} from './model.ts'

export interface Source {
  path: string
  json: Fields
  at: (...keys: (string | number)[]) => Origin
}

function declarationLines(text: string) {
  const lines = new Map<string, number>()
  visit(text, {
    onObjectProperty(name, _offset, _length, line, _column, parent) {
      const keys = parent()
      const group = keys[0]
      const declaration = keys.length === 1 && (group === 'tables' || group === 'enums' || group === 'views')
      const member = group === 'tables' && keys.length === MEMBER_DEPTH
      const edit = (group === 'ddl' || group === 'deltas') && (name === 'key' || name === 'name')
      if (declaration || member || edit) lines.set(JSON.stringify([...keys, name]), line + 1)
    },
  })
  return lines
}

export async function readJson(root: string, path: string): Promise<Source> {
  const file = join(root, await safePath(root, path))
  let text: string
  let json: Fields
  try {
    if (!(await stat(file)).isFile()) throw new Error(`Expected a regular file at ${path}`)
    text = (await readFile(file, 'utf8')).replace(/^\uFEFF/u, '')
    const parsed: unknown = JSON.parse(text, (key, value: unknown) => {
      if (typeof value === 'number' && Math.abs(value) > Number.MAX_SAFE_INTEGER) {
        throw new DrizzleError(
          'A Drizzle migration contains a number outside the safe integer range. Quote large integer defaults as strings.',
          `Unsafe JSON number at ${path} (key ${key})`,
        )
      }
      return value
    })
    json = requireObject(parsed, path)
  } catch (cause) {
    if (cause instanceof DrizzleError) throw cause
    throw new DrizzleError(
      'Could not read Drizzle migration metadata. Check that the file is readable and contains valid JSON.',
      `Cannot read ${path}`,
      {cause},
    )
  }

  let lines: Map<string, number> | undefined
  return {
    path,
    json,
    at(...keys) {
      lines ??= declarationLines(text)
      const line = lines.get(JSON.stringify(keys))
      return line === undefined ? {path} : {path, line}
    },
  }
}

const versions = {
  '0.x': {postgresql: '7', mysql: '5', sqlite: '6'},
  '1.0': {postgresql: '10', mysql: '6', sqlite: '7'},
}

export function dialectOf({path, json}: Source, format: keyof typeof versions): Dialect {
  let dialect = json.dialect
  if (dialect === 'postgres') dialect = 'postgresql'
  if (dialect === 'turso') dialect = 'sqlite'
  if (dialect !== 'postgresql' && dialect !== 'mysql' && dialect !== 'sqlite') {
    throw new DrizzleError(
      'Unsupported Drizzle dialect. Choose a PostgreSQL, MySQL or SQLite migration folder.',
      `${path} has an unsupported dialect "${String(dialect)}"`,
    )
  }
  const version = versions[format][dialect]
  if (json.version !== version) {
    throw new DrizzleError(
      `Unsupported ${dialect} snapshot version. Use version ${version} for drizzle-kit ${format}.`,
      `${path} has ${dialect} snapshot version ${String(json.version)}, expected ${version} for drizzle-kit ${format}`,
    )
  }
  return dialect
}

export interface Database {
  dialect: Dialect
  rows: Row[]
  sources: string[]
  latest: string
}

export function ddlRow(value: unknown, at: Origin): Row {
  const row = requireObject(value, at.path)
  const {entityType} = row
  const invalidColumn = entityType === 'columns' && (typeof row.table !== 'string' || typeof row.type !== 'string')
  if (typeof entityType !== 'string' || !entityType || invalidColumn) {
    const location = at.line === undefined ? at.path : `${at.path} at line ${at.line}`
    throw new Error(`Invalid DDL row in ${location}`)
  }
  const name = optionalString(row.name)
  if (name === null && ['tables', 'columns', 'views', 'enums'].includes(entityType)) {
    throw new Error(`Missing ${entityType} name in ${at.path}`)
  }
  return {...row, entityType, name: name ?? '', at}
}

export function fullRows({json, path, at}: Source): Row[] {
  if (!Array.isArray(json.ddl)) throw new TypeError(`${path} must have a ddl array`)
  return json.ddl.map((row: unknown, i) => ddlRow(row, at('ddl', i, 'name')))
}
