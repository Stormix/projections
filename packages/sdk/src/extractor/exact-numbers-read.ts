// The reader for what the exact-number writer (exact-numbers.ts) wrote: a generated value the generation store replays
// ("Exact numbers" and "Reserved forms" in the extractions contract).
import {exactNumber, HeldNumber, isFields, type Fields} from './exact-numbers.ts'

/** An integer's text as an exact number writes it. */
const integerText = /^-?(?:0|[1-9]\d*)$/u

/** A double's text as an exact number writes it. */
const exponentText = /^-?[1-9](?:\.\d*[1-9])?e[+-](?:0|[1-9]\d*)$/u

/**
 * The number an exact number holds, as an exact reader gives one: an integer's digits as a `bigint`, a double a
 * `number`, or a `HeldNumber` when no `number` writes its text. Undefined for any other object, one whose text isn't
 * canonical (`"n/a"`, `"007"`, `"1E+20"`) included: that is an ordinary object.
 */
function exactValue(value: Fields): bigint | number | HeldNumber | undefined {
  const entries = Object.entries(value)
  const [entry] = entries
  if (entries.length !== 1 || entry?.[0] !== exactNumber || typeof entry[1] !== 'string') return undefined
  else if (integerText.test(entry[1])) return BigInt(entry[1])
  else if (!exponentText.test(entry[1])) return undefined
  else if (Number.isFinite(Number(entry[1])) && Number(entry[1]).toExponential() === entry[1]) return Number(entry[1])
  else return new HeldNumber(entry[1])
}

function decodedValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decodedValue)
  if (!isFields(value)) return value
  const number = exactValue(value)
  if (number !== undefined) return number
  const entries = Object.entries(value)
  const only = entries.length === 1
  return Object.fromEntries(
    entries.map(([key, item]) => [
      only && key.startsWith('~') && key.replace(/^~*/u, '') === exactNumber ? key.slice(1) : key,
      decodedValue(item),
    ]),
  )
}

/**
 * `value` as an extractor holds it, read back from what a writer wrote (a generated value the generation store
 * replays): each exact number as the number it is, an integer as a `bigint` and a double as a `number`, and each
 * escaped key with one `~` less. `result()` writes it back as it was.
 */
export function decoded<Value>(value: Value): Value {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- The same value as an extractor holds it: an exact number is a bigint, which JSON's types leave out.
  return decodedValue(value) as Value
}
