// Reading the extractions contract's reserved forms: exact numbers, and a real object escaped because it looks like one.
import type {ExactNumber} from '@githubnext/projections-schemas'

/** The names the extractions contract reserves in free-form data ("Reserved forms"). */
const reservedNames = ['exactNumber'] as const
/**
 * An exact number's canonical text, as the extraction schema's `$defs/exactNumber` holds it: an integer's digits, or a
 * double in exponent form as ECMAScript's `toExponential()` writes it (`1e+308`, `9.223372036854776e+18`).
 */
const numberText = /^-?(?:0|[1-9]\d*)$|^-?[1-9](?:\.\d*[1-9])?e[+-](?:0|[1-9]\d*)$/u
/** Whether a key escapes a reserved name: one or more `~` before it. */
const escapedKey = (key: string) =>
  reservedNames.some(name => key.length > name.length && key.endsWith(name) && /^~+$/u.test(key.slice(0, -name.length)))

/** An object's one key and its value, when it has exactly one. */
function onlyEntry(value: unknown): [string, unknown] | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const entries: [string, unknown][] = Object.entries(value)
  if (entries.length !== 1) return undefined
  return entries[0]
}

/**
 * Whether a value is an exact number, `{"exactNumber": "9223372036854775807"}`: a number past ±(2^53 − 1), or an
 * integer-valued double of that magnitude, written exactly (see "Exact numbers" in the extractions contract). An escaped
 * object (`{"~exactNumber": …}`) is a real object, never one.
 */
export function isExactNumber(value: unknown): value is ExactNumber {
  const [key, text] = onlyEntry(value) ?? []
  return key === 'exactNumber' && typeof text === 'string' && numberText.test(text)
}

/**
 * A number's exact text: an exact number's (`9223372036854775807`, `1e+308`), or a JSON number as JavaScript writes it.
 * Undefined for anything else, a numeric string included.
 */
export function valueText(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  else if (isExactNumber(value)) return value.exactNumber
  else return undefined
}

/**
 * A number as JavaScript holds it, for sorting and scales: a finite JSON number as it is, and an exact number rounded to
 * the nearest double, which may tie two that differ (`9223372036854775807` and `9223372036854775806`), so never for
 * showing or comparing. Undefined for anything else, and for an exact number past the largest double.
 */
export function numberValue(value: unknown): number | undefined {
  const number = isExactNumber(value) ? Number(value.exactNumber) : value
  return typeof number === 'number' && Number.isFinite(number) ? number : undefined
}

/**
 * A value as its document wrote it, when it is a real object escaped because it looks like a reserved form: a one-key
 * object whose key is a reserved name after one or more `~` loses one (`{"~exactNumber": "12"}` reads
 * `{"exactNumber": "12"}`), as the extractions contract's "Reserved forms" says. Anything else as it is. Only the value
 * itself: a renderer that walks into lists and objects unescapes each one it reads.
 */
export function unescapeReserved(value: unknown): unknown {
  const [key, item] = onlyEntry(value) ?? []
  if (key === undefined || !escapedKey(key)) return value
  else return {[key.slice(1)]: item}
}
