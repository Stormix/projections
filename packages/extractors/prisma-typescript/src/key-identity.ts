// How the default build identifies a key or index: by the name the schema gave it, by its columns as prisma-schema
// identifies one, or, for an index Prisma 8 named itself, by its columns, their orders and its qualifiers.
import type {ContractJson, Index, IndexColumn, Key} from './contract.ts'
import {columnsKey} from './ids.ts'
import {canonicalJson, identifiedOptions, normalizedSql} from './index-values.ts'

/** What a key or index is in the extraction: a primary key, a unique constraint or an index. */
export type KeyKind = 'primary-key' | 'unique' | 'index'

/** The suffix of the name Prisma gives a key that names none: `users_pkey`, `users_email_key`, `users_email_idx`. */
const DEFAULT_SUFFIXES: Readonly<Record<KeyKind, string>> = {'primary-key': 'pkey', unique: 'key', index: 'idx'}

/**
 * Whether `name` is the one Prisma gives a key the schema names none for, so the key is identified by its columns, as
 * prisma-schema identifies an unnamed one: Prisma 7's convention (`<table>_<columns>_<suffix>`), or a name Prisma 8
 * generated (it records the prefix it hashed).
 */
export function isDefaultName(table: string, key: Key | Index, kind: KeyKind): boolean {
  if ('prefix' in key) return true
  const parts = kind === 'primary-key' ? [table] : [table, ...columnNames(key)]
  return key.name === `${parts.join('_')}_${DEFAULT_SUFFIXES[kind]}`
}

/** The names of the columns a key or index is on, in order, whether or not an index column gives an order; none for an expression index. */
export function columnNames(key: Key | Index): string[] {
  return (key.columns ?? []).map(columnName)
}

/**
 * The order an index column gives, as prisma-schema writes a field's `sortOrder` (`asc`, `desc`), followed by Prisma
 * 8's nulls placement when it gives one, as sql-ddl writes it (`desc nulls last`, `nulls first`). `undefined` for a
 * column that gives neither.
 */
export function sortOrder(column: IndexColumn): string | undefined {
  if (typeof column === 'string') return undefined
  const parts: string[] = []
  if (column.direction !== undefined) parts.push(column.direction)
  if (column.nulls !== undefined) parts.push(`nulls ${column.nulls}`)
  if (parts.length === 0) return undefined
  return parts.join(' ')
}

/** A column's name, whether or not it gives an order. */
export function columnName(column: IndexColumn): string {
  return typeof column === 'string' ? column : column.name
}

/** A column with its order after its name (`placed_at desc nulls last`), or its name when it gives none. */
export function orderedColumn(column: IndexColumn): string {
  const order = sortOrder(column)
  if (order === undefined) return columnName(column)
  return `${columnName(column)} ${order}`
}

/**
 * Whether an index has options: empty ones (`{}`) are none, as Prisma's content hash reads them, so they leave no
 * ` with …` in its ID or label.
 */
function hasOptions(options: Index['options']): options is Readonly<Record<string, ContractJson>> {
  return options !== undefined && Object.keys(options).length > 0
}

/**
 * What an index Prisma 8 named itself has besides its columns or SQL, which Prisma keeps apart from another with the
 * same columns, as its identity has them: its access method (` using hash`, an index type's identifier), its options
 * as JSON with their keys in order and each value as Prisma compares it (` with {"fillfactor":"70"}`) and its
 * predicate as Prisma compares it (` where deleted_at IS NULL`, the rest of the identity), in that order, each only
 * when the index has it.
 */
export function qualifiers(index: Index): string {
  let result = ''
  if (index.type !== undefined) result += ` using ${index.type}`
  if (hasOptions(index.options)) result += ` with ${identifiedOptions(index.options)}`
  if (index.where !== undefined) result += ` where ${normalizedSql(index.where)}`
  return result
}

/** The same qualifiers as the contract writes them, for a label: its options' values and predicate unchanged. */
export function shownQualifiers(index: Index): string {
  let result = ''
  if (index.type !== undefined) result += ` using ${index.type}`
  if (hasOptions(index.options)) result += ` with ${canonicalJson(index.options)}`
  if (index.where !== undefined) result += ` where ${index.where}`
  return result
}

/**
 * A column as an index Prisma 8 named itself is identified by it: its name as JSON, then its order outside the quotes
 * when it gives one (`"placed_at" desc nulls last`), so a column named `placed_at desc` (`"placed_at desc"`) stays apart.
 */
function identifiedColumn(column: IndexColumn): string {
  const order = sortOrder(column)
  if (order === undefined) return JSON.stringify(columnName(column))
  return `${JSON.stringify(columnName(column))} ${order}`
}

/**
 * What identifies an index Prisma 8 named itself (one with a `prefix`), always, whatever else the table has: what
 * Prisma identifies it by (its content, not its name, since Prisma refuses two with the same content and allows two
 * with one prefix). That is its columns, each with its order when it gives one (`["placed_at" desc nulls last]`), or an
 * expression index's SQL as Prisma compares it, as JSON (`"lower(handle)"`), then its qualifiers (`["slug"] using hash`,
 * `["email"] where deleted_at IS NULL`). An index with columns and no order or qualifier is identified by its columns
 * alone, `["slug"]`, as prisma-schema identifies one.
 */
export function generatedIdentity(index: Index): string {
  const base =
    index.columns === undefined
      ? JSON.stringify(normalizedSql(index.expression ?? index.name ?? ''))
      : `[${index.columns.map(identifiedColumn).join(',')}]`
  return `${base}${qualifiers(index)}`
}

/**
 * What identifies a key in its ID, after its table and kind. An index Prisma 8 named itself: its `generatedIdentity`.
 * Any other key as prisma-schema identifies it: the name the schema gave it, or its column names when it has Prisma
 * 7's conventional name (`posts_slug_idx`), whatever order, access method or predicate it has, since Prisma 7 refuses
 * two keys with one name. So a contract `prisma7Schema` emits gives prisma-schema's IDs.
 */
export function keyIdentity(table: string, key: Key | Index, kind: KeyKind): string {
  if ('prefix' in key) return generatedIdentity(key)
  if (key.name !== undefined && isNamedBySchema(table, key, kind)) return key.name
  return columnsKey(columnNames(key))
}

/**
 * Whether a key's name is the one the schema gave it (`map:`), not one Prisma generated: Prisma 8's (it records the
 * prefix it hashed) or Prisma 7's conventional one for its columns.
 */
export function isNamedBySchema(table: string, key: Key | Index, kind: KeyKind): boolean {
  if ('prefix' in key || key.name === undefined) return false
  return key.columns === undefined || !isDefaultName(table, key, kind)
}
