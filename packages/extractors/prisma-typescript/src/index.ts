// @githubnext/projections-prisma: a Projections extractor for Prisma. It reads the data contract a Prisma 8 project commits
// (contract.json) and builds a `database/v0` extraction of its tables, columns, keys, indexes, foreign keys and enums.
// Its building blocks are public, so a team's own extractor imports them and adds its conventions:
// - the reader, `read()`, and the typed contract it returns (`Contract`, `parseContract()`);
// - the default build, `defaults()`: named stages (`PRISMA.TABLES` and the rest), each made by its factory
//   (`tablesStage()` and the rest) from an `add*()` function, run by `build()`, with the IDs `tableId()`, `columnId()`
//   and `enumId()` give;
// - the default entry point, `extract()`, which reads and builds an extraction, and `main()`, which runs it as an
//   extractor process (the request on stdin, the extraction on stdout).
export {Context, Graph, Pipeline} from '@githubnext/projections-sdk/extractor'
export type {Edge, Node, Stage} from '@githubnext/projections-sdk/extractor'
export {EMIT_TIMEOUT_MS, MAX_CONTRACT_BYTES, NEWEST_FORMAT_VERSION} from './constants.ts'
export {parseContract} from './contract.ts'
export type {
  Column,
  ColumnDefault,
  Contract,
  ContractJson,
  DomainModel,
  DomainRelation,
  EntityRef,
  ExecutionDefault,
  Generator,
  ForeignKey,
  ForeignKeyEnd,
  Index,
  IndexColumn,
  Key,
  NativeEnum,
  OrderedIndexColumn,
  StorageNamespace,
  Table,
  ValueSet,
} from './contract.ts'
export {columnId, columnsKey, enumId, itemId, nameEveryNamespace, namespaceOf, percent, relationshipId, tableId} from './ids.ts'
export {add, connect, evidence, RESERVED, tables} from './items.ts'
export type {Analysis, ContractContext} from './items.ts'
export {addEnums, addTables, columnEnum, databaseType, storageType} from './tables.ts'
export {addKeys, isDefaultName} from './keys.ts'
export type {KeyKind} from './keys.ts'
export {addForeignKeys, addManyToMany} from './relations.ts'
export {committed, CONTRACT_OPTIONS, contractOptions, contractRequest, emitted, read} from './read.ts'
export type {ContractRequest, Options} from './read.ts'
export {
  absent,
  build,
  defaults,
  enumsStage,
  extract,
  foreignKeysStage,
  keysStage,
  LIMITATIONS,
  manyToManyStage,
  PRISMA,
  SCHEMA,
  tablesStage,
} from './pipeline.ts'
export type {ContractStage, Extraction} from './pipeline.ts'
export {main} from './main.ts'
