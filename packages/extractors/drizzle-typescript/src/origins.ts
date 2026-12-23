import {isStringArray, requireObject, type Fields} from './json.ts'
import type {Origin, Row} from './model.ts'
import {ddlRow, fullRows, type Source} from './source.ts'

type Locations = Map<string, Row>

function keyOf(row: Row) {
  // PostgreSQL indexes move with their table, but their names are unique within the schema.
  const parts = typeof row.schema === 'string' ? [row.schema] : []
  if (typeof row.table === 'string' && row.entityType !== 'indexes') parts.push(row.table)
  return `${row.entityType}\0${JSON.stringify([...parts, row.name])}`
}

function deltaKey(key: string, path: string) {
  const [kind, tuple] = key.split('\0')
  if (!kind || !tuple) throw new TypeError(`Invalid delta key in ${path}`)
  const parts: unknown = JSON.parse(tuple)
  if (!isStringArray(parts) || !parts.length) throw new TypeError(`Invalid delta key in ${path}`)
  return `${kind}\0${JSON.stringify(parts)}`
}

function moveMembers(locations: Locations, before: Row, after: Row) {
  const renamingSchema = before.entityType === 'schemas'
  if (!renamingSchema && before.entityType !== 'tables') return
  const oldSchema = renamingSchema ? before.name : before.schema

  for (const [key, row] of locations) {
    if (row.schema !== oldSchema) continue
    if (!renamingSchema && row.table !== before.name) continue
    const moved = renamingSchema ? {...row, schema: after.name} : {...row, schema: after.schema, table: after.name}
    locations.delete(key)
    locations.set(keyOf(moved), moved)
  }
}

function record(locations: Locations, {entityType, schema, table, name, at}: Row) {
  const row = {entityType, schema, table, name, at}
  locations.set(keyOf(row), row)
}

function recordEdit(locations: Locations, key: string, changes: Fields, at: Origin) {
  const before = locations.get(key)
  if (!before) return
  const after: Row = {...before, at}
  if (typeof changes.name === 'string') after.name = changes.name
  if (typeof changes.schema === 'string') after.schema = changes.schema
  if (typeof changes.table === 'string') after.table = changes.table
  if (keyOf(after) !== key) {
    locations.delete(key)
    moveMembers(locations, before, after)
  }
  record(locations, after)
}

function recordChanges(locations: Locations, {json, path, at}: Source) {
  if (!Array.isArray(json.deltas)) throw new TypeError(`${path} must have a deltas array`)
  for (const [i, value] of json.deltas.entries()) {
    const delta = requireObject(value, path)
    if (delta.op === 'create') {
      record(locations, ddlRow(delta.row, at('deltas', i, 'row', 'name')))
    } else if (delta.op === 'drop' && typeof delta.key === 'string') {
      locations.delete(deltaKey(delta.key, path))
    } else if ((delta.op === 'alter' || delta.op === 'rename') && typeof delta.key === 'string') {
      recordEdit(locations, deltaKey(delta.key, path), requireObject(delta.set, path), at('deltas', i, 'key'))
    } else {
      throw new Error(`Invalid delta ${i} in ${path}`)
    }
  }
}

export function origins(history: Source[]) {
  const locations: Locations = new Map()
  for (const source of history) {
    if (source.json.type === 'base') {
      for (const row of fullRows(source)) record(locations, row)
    } else {
      recordChanges(locations, source)
    }
  }
  return (row: Row) => locations.get(keyOf(row))?.at
}
