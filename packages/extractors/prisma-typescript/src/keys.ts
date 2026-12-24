// The default build's primary keys, unique constraints and indexes.
import type {ContractJson, Index, IndexColumn, Key} from './contract.ts'
import {columnId, itemId, tableId} from './ids.ts'
import {add, connect, tables, type ContractContext} from './items.ts'
import {
  columnName,
  columnNames,
  isNamedBySchema,
  keyIdentity,
  orderedColumn,
  shownQualifiers,
  sortOrder,
  type KeyKind,
} from './key-identity.ts'

export {isDefaultName} from './key-identity.ts'
export type {KeyKind} from './key-identity.ts'

/** Prisma's spelling of an index's access method, as prisma-schema writes it; the contract writes it in lowercase. */
const ALGORITHMS: Readonly<Record<string, string>> = {
  btree: 'BTree',
  hash: 'Hash',
  gist: 'Gist',
  gin: 'Gin',
  spgist: 'SpGist',
  brin: 'Brin',
}

/** The contract's index type for a full-text index, which isn't an access method. */
const FULL_TEXT = 'fullText'

/** A field of a key's `data.fields`: the column's name, and its `sortOrder` when the index gives one. */
function field(column: IndexColumn): Record<string, ContractJson> {
  const name = columnName(column)
  const order = sortOrder(column)
  if (order === undefined) return {name}
  return {name, sortOrder: order}
}

/**
 * A key's label: the name the schema gave it; for an index Prisma 8 named itself, its kind, its columns with their
 * orders (or its SQL) and its qualifiers (`index (placed_at desc) using btree`); otherwise its kind and column names.
 */
function keyLabel(table: string, key: Key | Index, kind: KeyKind): string {
  if (key.name !== undefined && isNamedBySchema(table, key, kind)) return key.name
  if ('prefix' in key) {
    const shown = key.columns === undefined ? (key.expression ?? key.prefix) : key.columns.map(orderedColumn).join(', ')
    return `${kind} (${shown})${shownQualifiers(key)}`
  }
  return `${kind} (${columnNames(key).join(', ')})`
}

function addKey(context: ContractContext, namespaceId: string, table: string, key: Key | Index, kind: KeyKind): void {
  const {contract} = context.analysis
  const owner = tableId(contract, namespaceId, table)
  const identity = itemId('constraint', owner, kind, keyIdentity(table, key, kind))
  const data: Record<string, ContractJson> = {table: owner, type: kind}
  const method = (key as Index).type
  if (method !== undefined && method !== FULL_TEXT) data.algorithm = ALGORITHMS[method] ?? method
  if (kind === 'index') data.indexType = method === FULL_TEXT ? 'fulltext' : 'normal'
  data.fields = (key.columns ?? []).map(field)
  const {expression, where, options} = key as Index
  if (expression !== undefined) data.expression = expression
  if (where !== undefined) data.where = where
  if (options !== undefined) data.options = options
  data.databaseName = key.name ?? null
  const constraint = add(context, {id: identity, kind: 'constraint', label: keyLabel(table, key, kind), data})
  connect(context, 'contains', owner, constraint)
  for (const column of columnNames(key)) connect(context, 'constrains', constraint, columnId(contract, namespaceId, table, column))
}

/** Adds each table's primary key, unique constraints and indexes; a unique index is a unique constraint. */
export function addKeys(context: ContractContext): void {
  for (const [namespaceId, name, table] of tables(context.analysis.contract)) {
    if (table.primaryKey) addKey(context, namespaceId, name, table.primaryKey, 'primary-key')
    for (const unique of table.uniques ?? []) addKey(context, namespaceId, name, unique, 'unique')
    for (const index of table.indexes ?? []) addKey(context, namespaceId, name, index, index.unique ? 'unique' : 'index')
  }
}
