// `result()` publishes an extractor's extraction (to the request's result file, else stdout), and `extraction()` builds it: the protocol's fields filled in,
// entities and relationships given as lists or keyed by ID, sorted in the Engine's order and checked for basic shape.
import type {Entity, Extraction, Json, Relationship} from '@githubnext/projections-schemas'
import {DEFAULT_SCHEMA, PROTOCOL_VERSION} from './constants/contract.generated.ts'
import {article, described, isObject, quoted, say} from './messages.ts'
import {withSubject} from './subject.ts'
import {extractionWritten, publishExtraction, stdoutTaken, warnings, wroteExtraction} from './report.ts'
import {written} from './exact-numbers.ts'

export {DEFAULT_SCHEMA, PROTOCOL_VERSION} from './constants/contract.generated.ts'

/** Items of one kind: a list (any iterable) with IDs, or a map or object of them keyed by ID. */
export type Items<Item extends {readonly id: string}> =
  | Iterable<Item>
  | ReadonlyMap<string, Omit<Item, 'id'> & {readonly id?: string}>
  | Readonly<Record<string, Omit<Item, 'id'> & {readonly id?: string}>>

/** An item's `data` or an extraction's `metadata` as an extractor holds it: a `bigint` may stand anywhere a number does. */
export type NativeData = Readonly<Record<string, Json | bigint | readonly unknown[] | Readonly<Record<string, unknown>>>>

/**
 * An extraction as `extraction()` builds it: an `Extraction` whose items' `data` and whose `metadata` may still hold a
 * `bigint`, which `result()` writes as a number or an exact number. Only what `result()` returns is an `Extraction`.
 */
export type BuiltExtraction = Omit<Extraction, 'entities' | 'relationships' | 'metadata'> & {
  readonly entities: (Omit<Entity, 'data'> & {readonly data?: NativeData | undefined})[]
  readonly relationships: (Omit<Relationship, 'data'> & {readonly data?: NativeData | undefined})[]
  readonly metadata?: NativeData | undefined
}

/** What an extraction holds, for `extraction()` and `result()`. */
export interface ExtractionFields extends Partial<
  Omit<Extraction, 'protocolVersion' | 'schema' | 'entities' | 'relationships' | 'metadata'>
> {
  /** The protocol's version, as `extraction()` fills it in, so an extraction it built can be written as it is. */
  readonly protocolVersion?: Extraction['protocolVersion'] | undefined
  /** The domain schema (default `graph/v0`). */
  readonly schema?: Extraction['schema'] | undefined
  /** Data about the extraction as a whole, which may hold a `bigint` anywhere a number is (see `result()`). */
  readonly metadata?: NativeData | undefined
  /** The entities, whose `data` may hold a `bigint` anywhere a number is (see `result()`). */
  readonly entities?:
    | Items<
        Omit<Entity, 'data'> & {
          readonly data?: NativeData | undefined
        }
      >
    | undefined
  /** The relationships, whose `data` may hold a `bigint` anywhere a number is (see `result()`). */
  readonly relationships?:
    | Items<
        Omit<Relationship, 'data'> & {
          readonly data?: NativeData | undefined
        }
      >
    | undefined
}

const optionalFields = new Set(['metadata', 'missingInputs', 'presence', 'presentation', 'vocabularies', 'volatile'])
const requiredFields = {entities: ['kind', 'label'], relationships: ['kind', 'from', 'to']} as const
const singular = {entities: 'entity', relationships: 'relationship'} as const

function listed(items: unknown, field: 'entities' | 'relationships'): Record<string, unknown>[] {
  const keyed = (key: string, item: unknown) => {
    if (!isObject(item)) throw new TypeError(say('itemNotObject', {field, key: quoted(key), kind: described(item)}))
    if (item.id !== undefined && item.id !== key) {
      throw new RangeError(say('itemKeyMismatch', {field, key: quoted(key), id: quoted(item.id)}))
    }
    const {id: _id, ...fields} = item
    return {id: key, ...fields}
  }
  let list: Record<string, unknown>[]
  if (items instanceof Map) list = [...items].map(([key, item]) => keyed(key as string, item))
  else if (typeof items === 'string' || typeof items !== 'object' || items === null) {
    throw new TypeError(say('itemsNotCollection', {field, kind: described(items)}))
  } else if (Symbol.iterator in items) {
    list = [...(items as Iterable<unknown>)].map((item, index) => {
      if (!isObject(item)) throw new TypeError(say('itemNotObject', {field, key: index, kind: described(item)}))
      if (!('id' in item)) throw new RangeError(say('itemNoId', {field, index}))
      return {...item}
    })
  } else list = Object.entries(items).map(([key, item]) => keyed(key, item))
  for (const item of list) {
    if (typeof item.id !== 'string' || !item.id) {
      throw new RangeError(say('itemIdNotString', {item: article(singular[field]).replace(/^a/u, 'A'), id: quoted(item.id)}))
    }
    for (const name of requiredFields[field]) {
      if (typeof item[name] !== 'string') {
        throw new RangeError(say('itemNeedsField', {item: singular[field], id: quoted(item.id), field: name}))
      }
    }
  }
  // The Engine's order: UTF-16 code units, JavaScript's own string order.
  const id = (item: Record<string, unknown>) => item.id as string
  return list.toSorted((left, right) => byCodeUnits(id(left), id(right)))
}

/** Orders two strings by their UTF-16 code units: below, above or equal. */
function byCodeUnits(left: string, right: string): number {
  if (left < right) return -1
  return left > right ? 1 : 0
}

/** Sort and check IDs without applying process-wide subject state. @internal */
export function sortedItems(
  entities: NonNullable<ExtractionFields['entities']>,
  relationships: NonNullable<ExtractionFields['relationships']>,
): Pick<Extraction, 'entities' | 'relationships'> {
  const sorted = {
    entities: listed(entities, 'entities') as unknown as Entity[],
    relationships: listed(relationships, 'relationships') as unknown as Relationship[],
  }
  const seen = new Map<string, Entity | Relationship>()
  for (const item of [...sorted.entities, ...sorted.relationships]) {
    const first = seen.get(item.id)
    if (first !== undefined) {
      throw new RangeError(say('duplicateId', {id: quoted(item.id), first: itemNamed(first), second: itemNamed(item)}))
    }
    seen.set(item.id, item)
  }
  return sorted
}

/**
 * An item as a duplicate ID's message names it, as the Engine does: its label (a relationship without one, its
 * endpoints), and where its first evidence is.
 */
function itemNamed(item: Entity | Relationship): string {
  const name = item.label === undefined && 'from' in item ? `${quoted(item.from)} \u2192 ${quoted(item.to)}` : quoted(item.label)
  // Evidence is the runner's to check: a malformed one names nothing, rather than failing here.
  const evidence: unknown = Array.isArray(item.evidence) ? item.evidence[0] : undefined
  if (!isObject(evidence) || typeof evidence.source !== 'string') return name
  const line = isObject(evidence.location) ? evidence.location.line : undefined
  return `${name} (${evidence.source}${typeof line === 'number' ? `:${line}` : ''})`
}

/**
 * The extraction `result()` writes, without writing it: `protocolVersion` and `schema` (default `graph/v0`) filled
 * in, and entities and relationships, given as lists or keyed by ID, in order of ID. Checks each item's basic shape
 * (an ID, unique across both; an entity's `kind` and `label`; a relationship's `kind`, `from` and `to`); the runner
 * checks the rest. When the extractor checked its subject (`request.subjectExists()`, `request.subjectMatches()`),
 * `presence` is filled in unless given: `absent` when none of the anchors exists, which fails if there are items, else
 * `present`. The anchors it lacks are added to `missingInputs` when none exists, or when `presence` is given as
 * `absent`: once one exists, those checked beside it aren't missing.
 */
export function extraction(fields: ExtractionFields = {}): BuiltExtraction {
  const {protocolVersion = PROTOCOL_VERSION, schema = DEFAULT_SCHEMA, entities = [], relationships = [], ...optional} = fields
  // JavaScript callers can pass another version, which the type rules out.
  const version: unknown = protocolVersion
  if (version !== PROTOCOL_VERSION) {
    throw new TypeError(say('extractionUnknownField', {field: quoted('protocolVersion'), fields: [...optionalFields].join(', ')}))
  }
  if (typeof schema !== 'string' || !schema.includes('/')) {
    throw new RangeError(say('schemaNotDomain', {defaultSchema: quoted(DEFAULT_SCHEMA), schema: quoted(schema)}))
  }
  const document: Record<string, unknown> = {
    protocolVersion: PROTOCOL_VERSION,
    schema,
    ...sortedItems(entities, relationships),
  }
  // JavaScript callers can pass anything; an undefined or null field is left out.
  for (const [name, value] of Object.entries(optional as Record<string, unknown>)) {
    if (!optionalFields.has(name)) {
      throw new TypeError(say('extractionUnknownField', {field: quoted(name), fields: [...optionalFields].join(', ')}))
    }
    if (value !== undefined && value !== null) document[name] = value
  }
  return withSubject(document) as unknown as BuiltExtraction
}

let resultWritten = false

/**
 * Publishes the extraction, to the file the request names in `result` or else to stdout, and returns it as written:
 * `extraction(fields)`, as JSON (so an extraction `extraction()` built is written as it is), with the warnings `warn()`
 * reported beside it. Call it once, with everything. It is the extraction's writer: in its items' `data` and its
 * `metadata`, a number past JavaScript's safe-integer range (an integer-valued `number` or a `bigint`) is an exact
 * number, `{"exactNumber": "<text>"}`, a `bigint` within it a number, and a real object that looks like an exact number
 * is escaped with `~` ("Exact numbers" in the extractions contract). A value JSON can't hold (a non-finite number, a
 * bigint anywhere else) is an error naming its item, rather than a silent `null`.
 */
export function result(fields: ExtractionFields = {}): Extraction {
  // Once by any copy of the SDK: stdout takes one document.
  if (resultWritten || extractionWritten()) throw new Error(say('resultWrittenTwice', {function: 'result()'}))
  const document = written(extraction(fields))
  const lists = new Set<unknown>([document.entities, document.relationships])
  // The warnings `warn()` reported travel beside the extraction; the runner takes them off before reading it.
  const warned = warnings()
  const output = warned.length ? {...document, warnings: warned} : document
  let item: unknown
  const text = JSON.stringify(output, function (this: unknown, _key: string, value: unknown) {
    if (this === output) item = undefined
    else if (lists.has(this)) item = (value as {id: unknown}).id
    if ((typeof value === 'number' && !Number.isFinite(value)) || typeof value === 'bigint' || typeof value === 'function') {
      throw new TypeError(
        `${item === undefined ? 'The extraction' : `The item ${quoted(item)}`} holds a value JSON can't represent (${String(value)}); use objects, arrays, strings, finite numbers, booleans and null`,
      )
    }
    return value
  })
  // A failure report is the one document when an error ended the extractor first.
  if (stdoutTaken()) return document
  // Whole, before it returns: fail() or an uncaught error may end the process next.
  publishExtraction(text)
  resultWritten = true
  wroteExtraction()
  return document
}
