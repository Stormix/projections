import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {visit} from 'jsonc-parser'
import {object as isObject} from './fields.ts'
import {safePath} from './locate.ts'
import type {Dialect, Origin, Row} from './model.ts'

export type Fields = Record<string, unknown>

export function object(value: unknown, where: string): Fields {
  if (!isObject(value)) throw new TypeError(`Expected an object at ${where}`)
  return value
}

export interface Source {
  path: string
  json: Fields
  at: (...keys: (string | number)[]) => Origin
}

export async function readJson(root: string, path: string): Promise<Source> {
  const text = (await readFile(join(root, await safePath(root, path)), 'utf8')).replace(/^\uFEFF/u, '')
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch (cause) {
    throw new Error(`Cannot read ${path}`, {cause})
  }
  const lines = new Map<string, number>()
  visit(text, {
    onObjectProperty(name, _offset, _length, line, _column, parent) {
      const keys = parent()
      if (
        keys[0] === 'tables' ||
        keys[0] === 'enums' ||
        keys[0] === 'views' ||
        ((keys[0] === 'ddl' || keys[0] === 'deltas') && (name === 'key' || name === 'name'))
      ) {
        lines.set(JSON.stringify([...keys, name]), line + 1)
      }
    },
  })
  return {
    path,
    json: object(json, path),
    at(...keys) {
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
    throw new Error(`${path} has an unsupported dialect "${String(dialect)}"`)
  }
  const version = versions[format][dialect]
  if (json.version !== version) {
    throw new Error(`${path} has ${dialect} snapshot version ${String(json.version)}, expected ${version} for drizzle-kit ${format}`)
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
  const row = object(value, at.path)
  const {entityType, name} = row
  if (
    typeof entityType !== 'string' ||
    !entityType ||
    (entityType === 'columns' && (typeof row.table !== 'string' || typeof row.type !== 'string'))
  ) {
    throw new Error(`Invalid DDL row in ${at.path} at line ${at.line}`)
  }
  if (typeof name !== 'string' && ['tables', 'columns', 'views', 'enums'].includes(entityType)) {
    throw new Error(`Missing ${entityType} name in ${at.path}`)
  }
  return {...row, entityType, name: typeof name === 'string' ? name : '', at}
}
