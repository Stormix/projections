import type {Graph} from '@githubnext/projections-sdk/extractor'
import {itemId} from './ids.ts'
import type {Constraint, Item, Model, Origin} from './model.ts'

function evidence({path, line}: Origin) {
  const source = {kind: 'drizzle-schema', source: path}
  return [line === undefined ? source : {...source, location: {line}}]
}

/** Each entity links to its last migration edit, or to the entry module for a schema import. */
export function emitEntities(graph: Graph, model: Model): void {
  function add(kind: string, {id, label, data, at}: Item) {
    graph.entity({kind, id, label, data, confidence: 'authoritative', evidence: evidence(at)})
  }
  for (const item of model.enums) add('enum', item)
  for (const table of model.tables) {
    add('table', table)
    for (const column of table.columns) add('column', column)
    for (const key of table.constraints) add('constraint', key)
  }
  for (const view of model.views) add('view', view)
}

/** Keep constraints on missing targets, but omit links to tables and columns outside the model. */
export function emitRelationships(graph: Graph, model: Model): void {
  const enums = new Set(model.enums.map(item => item.id))
  const columns = new Set(model.tables.flatMap(table => table.columns.map(column => column.id)))

  function connect(kind: string, from: string, to: string, at: Origin, key = '') {
    graph.connect({kind, id: itemId(kind, from, to, key), from, to, confidence: 'authoritative', evidence: evidence(at)})
  }

  function connectConstraint(table: string, {id, data, at}: Constraint) {
    connect('contains', table, id, at)
    if (data.target) connect('references', id, data.target, at)

    for (const [i, name] of data.columns.entries()) {
      const from = itemId('column', table, name)
      if (!columns.has(from)) continue
      connect('constrains', id, from, at)

      const reference = data.references?.[i]
      if (!data.target || reference === undefined) continue
      const to = itemId('column', data.target, reference)
      if (columns.has(to)) connect('foreign-key', from, to, at, id)
    }
  }

  for (const table of model.tables) {
    for (const column of table.columns) {
      connect('contains', table.id, column.id, column.at)
      if (column.enumId && enums.has(column.enumId)) connect('enum-type', column.id, column.enumId, column.at)
    }
    for (const key of table.constraints) connectConstraint(table.id, key)
  }
}
