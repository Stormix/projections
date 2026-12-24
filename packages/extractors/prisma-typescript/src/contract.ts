// The part of Prisma 8's `contract.json` this library reads: its SQL storage plane, typed. Readers are open-world, as
// the contract's own rules ask: unknown fields and entity kinds are kept in the parsed value and ignored here.
// The format: https://github.com/prisma/orm/blob/main/docs/architecture%20docs/subsystems/1.%20Data%20Contract.md
import {NEWEST_FORMAT_VERSION} from './constants.ts'

/** A JSON value as the contract holds it. */
export type ContractJson = null | boolean | number | string | ContractJson[] | {[key: string]: ContractJson}

/** A column's default as the database applies it. */
export type ColumnDefault =
  | {readonly kind: 'literal'; readonly value: ContractJson}
  | {readonly kind: 'function'; readonly expression: string}

/** Where an entity of the storage plane is: its namespace, kind and name. */
export interface EntityRef {
  readonly namespaceId: string
  readonly entityKind?: string
  readonly entityName: string
}

/** A table's column: its codec and database type, nullability, default and the value set its values come from. */
export interface Column {
  readonly codecId: string
  /** The database type of the column, or of each element of a list column, prefixed by its target (`pg/varchar`). */
  readonly dataType?: string
  /** Present for a list column (a PostgreSQL array): whether its elements may be null. */
  readonly many?: {readonly elementNullable?: boolean}
  readonly nullable: boolean
  readonly typeParams?: Readonly<Record<string, ContractJson>>
  readonly default?: ColumnDefault
  /** The value set (enum) a column's values come from. */
  readonly valueSet?: EntityRef
}

/** A primary key or unique constraint: its ordered columns and, when it has one, its database name. */
export interface Key {
  readonly columns: readonly string[]
  readonly name?: string
}

/**
 * An index column with an order: its name and a sort direction, a nulls placement or both (`sort(placedAt, Desc,
 * nulls: Last)`). Prisma writes a column without either as its name alone.
 */
export interface OrderedIndexColumn {
  readonly name: string
  readonly direction?: 'asc' | 'desc'
  readonly nulls?: 'first' | 'last'
}

/** A column of an index: its name, or its name with an order. */
export type IndexColumn = string | OrderedIndexColumn

/**
 * An index: its columns, or for an expression index the SQL it indexes instead, its name, whether it is unique, and
 * its kind when not the target's default.
 */
export interface Index {
  readonly columns?: readonly IndexColumn[]
  /** The SQL an expression index indexes (`lower(handle)`), in place of columns. */
  readonly expression?: string
  /** A partial index's predicate, the SQL after `WHERE` (`deleted_at IS NULL`). */
  readonly where?: string
  /** Options of its index type (`{fillfactor: "70"}`, pgvector's `{m: 16}`). */
  readonly options?: Readonly<Record<string, ContractJson>>
  readonly name?: string
  /** The name the schema gave an index Prisma names itself, hashing its content onto the end (`users_email_idx`). */
  readonly prefix?: string
  readonly unique?: boolean
  /** An index kind other than the target's default, such as `fullText`. */
  readonly type?: string
}

/** One end of a foreign key: a table, by namespace and name, and its ordered columns. */
export interface ForeignKeyEnd {
  readonly namespaceId: string
  readonly tableName: string
  readonly columns: readonly string[]
}

/** A foreign key: its columns, the columns they reference, its name and its referential actions (absent is `noAction`). */
export interface ForeignKey {
  readonly source: ForeignKeyEnd
  readonly target: ForeignKeyEnd
  readonly name?: string
  readonly onDelete?: string
  readonly onUpdate?: string
}

/** A table of the storage plane: its columns, primary key, unique constraints, indexes and foreign keys. */
export interface Table {
  readonly columns: Readonly<Record<string, Column>>
  readonly primaryKey?: Key
  readonly uniques?: readonly Key[]
  readonly indexes?: readonly Index[]
  readonly foreignKeys?: readonly ForeignKey[]
}

/** An enum's values, as the database stores them. */
export interface ValueSet {
  readonly values: readonly ContractJson[]
}

/** A database enum type (PostgreSQL's `CREATE TYPE … AS ENUM`). */
export interface NativeEnum {
  readonly typeName: string
  readonly members: readonly string[]
}

/** A database schema of the storage plane, and its entries by entity kind (`table`, `valueSet`, `native_enum`, …). */
export interface StorageNamespace {
  readonly id?: string
  readonly kind?: string
  readonly entries: {
    readonly table?: Readonly<Record<string, Table>>
    readonly valueSet?: Readonly<Record<string, ValueSet>>
    readonly native_enum?: Readonly<Record<string, NativeEnum>>
    readonly [entityKind: string]: unknown
  }
}

/** A relation of a domain model; one through a join table is a many-to-many relation. */
export interface DomainRelation {
  readonly cardinality?: string
  readonly to?: {readonly namespace: string; readonly model: string}
  readonly through?: {readonly namespaceId: string; readonly table: string}
}

/** A model of the contract's domain plane: its relations, and the table it is stored in. */
export interface DomainModel {
  readonly storage?: {readonly namespaceId?: string; readonly table?: string}
  readonly relations?: Readonly<Record<string, DomainRelation>>
}

/** A generator the client runs, by its ID (`uuidv4`, `cuid2`, `nanoid`), with its parameters when it takes any. */
export interface Generator {
  readonly id?: string
  readonly params?: Readonly<Record<string, ContractJson>>
}

/** A value the client generates for a column, when it creates (`uuid()`) or updates (`@updatedAt`) a row. */
export interface ExecutionDefault {
  readonly ref: {readonly namespace: string; readonly entry: string; readonly field: string}
  readonly onCreate?: Generator
  readonly onUpdate?: Generator
}

/** A Prisma 8 contract: the SQL family's storage plane, which this library reads, and its identity. */
export interface Contract {
  readonly formatVersion: number
  readonly targetFamily: string
  readonly target: string
  readonly storage: {
    readonly storageHash?: string
    readonly namespaces: Readonly<Record<string, StorageNamespace>>
  }
  readonly profileHash?: string
  readonly domain?: {readonly namespaces?: Readonly<Record<string, {readonly models?: Readonly<Record<string, DomainModel>>}>>}
  readonly execution?: {readonly mutations?: {readonly defaults?: readonly ExecutionDefault[]}}
  readonly [field: string]: unknown
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether `value` has the contract's shape this library reads: a target and each storage namespace's entries. */
function isContract(value: Record<string, unknown>): value is Record<string, unknown> & Contract {
  return (
    typeof value.formatVersion === 'number' &&
    typeof value.targetFamily === 'string' &&
    typeof value.target === 'string' &&
    object(value.storage) &&
    object(value.storage.namespaces) &&
    Object.values(value.storage.namespaces).every(namespace => object(namespace) && object(namespace.entries))
  )
}

/**
 * The contract in `text`, read from `source` (a path, for messages). It refuses a format version newer than
 * {@link NEWEST_FORMAT_VERSION} before it reads anything else, as Prisma's own readers do, and a family other than SQL.
 */
export function parseContract(text: string, source: string): Contract {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    throw new Error(`${source} is not JSON: ${error instanceof Error ? error.message : String(error)}`, {cause: error})
  }
  if (!object(value)) throw new Error(`${source} is not a Prisma contract: it holds no JSON object`)
  const version = value.formatVersion
  if (version === undefined) {
    throw new Error(
      `${source} has no formatVersion: a Prisma 8 pre-release wrote it. Emit it again with \`prisma contract emit\` from Prisma 8.0.0-rc.1 or newer.`,
    )
  }
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    throw new Error(`${source} has an invalid formatVersion ${JSON.stringify(version)}`)
  }
  if (version > NEWEST_FORMAT_VERSION) {
    throw new Error(
      `${source} has contract formatVersion ${version}, newer than the ${NEWEST_FORMAT_VERSION} this version of Projections reads. Update Projections to read it.`,
    )
  }
  if (value.targetFamily !== 'sql') {
    throw new Error(
      `${source} describes a ${JSON.stringify(value.targetFamily)} contract; @githubnext/projections-prisma reads SQL contracts (PostgreSQL, MySQL, MariaDB and SQLite) for now.`,
    )
  }
  if (typeof value.target !== 'string' || !value.target) throw new Error(`${source} names no target database`)
  if (!object(value.storage) || !object(value.storage.namespaces)) throw new Error(`${source} has no storage namespaces`)
  if (!isContract(value)) throw new Error(`${source}: a storage namespace has no entries`)
  return value
}
