// The extraction's writer for numbers past JavaScript's safe-integer range and the objects that look like the form it
// writes them in ("Exact numbers" and "Reserved forms" in the extractions contract).
import type {ExactNumber, Extraction} from '@githubnext/projections-schemas'
import type {BuiltExtraction} from './result.ts'

/** The reserved name of an exact number. */
export const exactNumber = 'exactNumber'

export type Fields = Record<string, unknown>

export const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The tags of a boxed number, string or boolean, which `JSON.stringify` writes as its primitive. */
const boxed = new Set(['[object Number]', '[object String]', '[object Boolean]'])

/** A boxed primitive's value, as `JSON.stringify` writes it; any other value as it is. */
function unboxed(value: unknown): unknown {
  if (typeof value === 'object' && value !== null && boxed.has(Object.prototype.toString.call(value))) return value.valueOf()
  else return value
}

/**
 * What `JSON.stringify` writes for `value` at `key`, as it reads it once: what its `toJSON(key)` returns (a `Date`'s or
 * a `URL`'s string), unboxed, or the value itself unboxed. A held number is itself, which the writer writes.
 */
function serialized(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null || value instanceof HeldNumber) return value
  const toJSON: unknown = Reflect.get(value, 'toJSON')
  if (typeof toJSON === 'function') return unboxed(Reflect.apply(toJSON, value, [key]))
  else return unboxed(value)
}

/** Whether `JSON.stringify` leaves an object's field out: an undefined, a function or a symbol. */
const omitted = (value: unknown) => value === undefined || typeof value === 'function' || typeof value === 'symbol'

/**
 * A double's text an exact number held that no `number` holds (`1e+400`, or more digits than a double has), as a
 * reader gives it: it reads as the nearest `number`, and the writer writes its text back unchanged.
 */
export class HeldNumber {
  readonly text: string
  constructor(text: string) {
    this.text = text
  }
  valueOf(): number {
    return Number(this.text)
  }
  toString(): string {
    return this.text
  }
  toJSON(): number {
    return Number(this.text)
  }
}

/** An exact number of `text`. */
const exact = (text: string): ExactNumber => ({[exactNumber]: text})

/**
 * The canonical text of a number the Engine can't hold, undefined for one it can: a `bigint` outside ±(2^53 − 1) as
 * its digits, and an integer-valued `number` of that magnitude, a double, in exponent form as `toExponential()` writes
 * it (`1e+308`, `9.223372036854776e+18`), so it never shares a text with an integer.
 */
function exactText(value: number | bigint): string | undefined {
  const safe = BigInt(Number.MAX_SAFE_INTEGER)
  if (typeof value === 'bigint') {
    if (value > safe || value < -safe) return String(value)
    return undefined
  } else if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
    return value.toExponential()
  } else {
    return undefined
  }
}

/** A one-key object's key and value, when its key is `exactNumber` after zero or more `~`. */
function colliding(value: Fields): [string, unknown] | undefined {
  const entries = Object.entries(value)
  const [entry] = entries
  if (entries.length === 1 && entry?.[0].replace(/^~*/u, '') === exactNumber) return entry
  else return undefined
}

/** An object's fields as `JSON.stringify` reads them: each serialized once (`serialized`), and those it leaves out gone. */
function kept(value: object): Fields {
  return Object.fromEntries(
    Object.entries(value)
      .map(([key, item]) => [key, serialized(item, key)] as const)
      .filter(([, item]) => !omitted(item)),
  )
}

/**
 * Each value of the `data` or `metadata` at `key`, serialized as `JSON.stringify` reads it, never the object itself:
 * an item's `data` and the `metadata` aren't forms.
 */
function writtenFields(fields: object, key: string): unknown {
  const effective = serialized(fields, key)
  if (!isFields(effective)) return effective
  const path = new Set<object>([effective])
  return Object.fromEntries(Object.entries(kept(effective)).map(([name, item]) => [name, writtenValue(item, path)]))
}

/**
 * A value `JSON.stringify` has already read (`serialized`) as the writer writes it: its numbers written, and among each
 * object's fields, read the same way before an escape is decided, its reserved forms escaped. `path` holds the objects
 * and arrays the walk is in: one that holds itself is left as it is, for `JSON.stringify` to reject as it did before.
 */
function writtenValue(value: unknown, path: ReadonlySet<object>): unknown {
  if (value instanceof HeldNumber) return exact(value.text)
  if (typeof value === 'number' || typeof value === 'bigint') {
    const text = exactText(value)
    if (text === undefined) return typeof value === 'bigint' ? Number(value) : value
    else return exact(text)
  }
  if (typeof value !== 'object' || value === null || path.has(value)) return value
  const within = new Set([...path, value])
  if (Array.isArray(value)) return value.map((item: unknown, index) => writtenValue(serialized(item, String(index)), within))
  const fields = kept(value)
  const escaped = colliding(fields)
  if (escaped === undefined) return Object.fromEntries(Object.entries(fields).map(([key, item]) => [key, writtenValue(item, within)]))
  else return {[`~${escaped[0]}`]: writtenValue(escaped[1], within)}
}

/**
 * `document` as the Engine holds it: in its items' `data` and its `metadata`, each one-key object whose key is
 * `exactNumber` after any `~` escaped with one more `~`, whatever its value, then each number past JavaScript's
 * safe-integer range (an integer-valued `number`, or a `bigint`) as an exact number, `{"exactNumber": "<text>"}`, and
 * each `bigint` within it as a `number`. A new document: `document` is unchanged.
 */
export function written(document: BuiltExtraction): Extraction {
  const item = (given: BuiltExtraction['entities'][number] | BuiltExtraction['relationships'][number]) =>
    isFields(given.data) ? {...given, data: writtenFields(given.data, 'data')} : given
  const output: Fields = {...document, entities: document.entities.map(item), relationships: document.relationships.map(item)}
  if (isFields(document.metadata)) output.metadata = writtenFields(document.metadata, 'metadata')
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- The same extraction with its numbers written; result() then rejects any value JSON can't hold.
  return output as unknown as Extraction
}
