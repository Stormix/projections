import type {Origin, Row} from './model.ts'
import {ddlRow, object, type Fields, type Source} from './source.ts'

export function fullRows({json, path, at}: Source): Row[] {
  if (!Array.isArray(json.ddl)) throw new TypeError(`${path} must have a ddl array`)
  return json.ddl.map((row: unknown, i) => ddlRow(row, at('ddl', i, 'name')))
}

// Drizzle's delta keys use a schema-wide name for indexes, even when they name a table.
function key(row: Fields): string {
  const parts = [row.schema]
  if (typeof row.table === 'string' && row.entityType !== 'indexes') parts.push(row.table)
  parts.push(row.name)
  return `${String(row.entityType)}\0${JSON.stringify(parts)}`
}

// Drizzle supplies the final rows. Keep only the locations of their declarations and edits here.
export function origins(history: Source[]) {
  const priorNames = new Map<string, string>()
  const locations = new Map<string, Origin>()
  for (const source of history) {
    const {json, path, at} = source
    if (json.type === 'base') {
      for (const row of fullRows(source)) locations.set(key(row), row.at)
      continue
    }
    if (!Array.isArray(json.deltas)) throw new TypeError(`${path} must have a deltas array`)
    for (const [i, value] of json.deltas.entries()) {
      const delta = object(value, path)
      if (delta.op === 'create') {
        locations.set(key(object(delta.row, path)), at('deltas', i, 'row', 'name'))
        continue
      }
      if (delta.op === 'drop') continue
      if (typeof delta.key !== 'string' || (delta.op !== 'alter' && delta.op !== 'rename')) {
        throw new Error(`Invalid delta ${i} in ${path}`)
      }
      const edit = at('deltas', i, 'key')
      const [kind, tuple] = delta.key.split('\0')
      if (!kind || !tuple) throw new TypeError(`Invalid key at delta ${i} in ${path}`)
      const fields: unknown = JSON.parse(tuple)
      if (!Array.isArray(fields) || !fields.every(part => typeof part === 'string')) {
        throw new TypeError(`Invalid key at delta ${i} in ${path}`)
      }
      const changes = object(delta.set, path)
      if (kind === 'tables' && typeof changes.name === 'string') {
        const [schema, old] = fields
        if (!old) throw new TypeError(`Missing table name at delta ${i} in ${path}`)
        const previous = priorNames.get(JSON.stringify([schema, old])) ?? old
        priorNames.set(JSON.stringify([schema, changes.name]), previous)
      }
      if (typeof changes.name === 'string') fields[fields.length - 1] = changes.name
      if (typeof changes.schema === 'string') fields[0] = changes.schema
      locations.set(`${kind}\0${JSON.stringify(fields)}`, edit)
    }
  }
  return (row: Row) => {
    const direct = locations.get(key(row))
    if (direct || typeof row.table !== 'string') return direct
    const table = priorNames.get(JSON.stringify([row.schema, row.table]))
    if (table) return locations.get(key({...row, table}))
    return undefined
  }
}
