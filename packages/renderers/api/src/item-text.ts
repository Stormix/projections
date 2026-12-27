// A contract list's items as code writes them, so a list that gained or lost items shows them rather than JSON.

import {isExactNumber, unescapeReserved} from '@githubnext/projections-renderer-sdk/presentation'
import {isRecord, isStrings} from './contract-shapes.js'

/** A scalar as code writes it: a string quoted, an exact number as its number (`9223372036854775807`), anything else as itself. */
function scalarText(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value)
  if (isExactNumber(value)) return value.exactNumber
  return String(value)
}

/** Whether a value is written on its own: not an object, or an exact number. */
const isScalar = (value: unknown) => value === null || typeof value !== 'object' || isExactNumber(value)

/**
 * A list item as code writes it, when it reads as one line: a string quoted (so `"1"` never reads as `1`), another
 * scalar as code, and an object
 * of scalars (or lists of strings) as an object literal (`{ kind: "namespace", source: "server.ts" }`). Nothing for an
 * item nested deeper, which is only named.
 */
export function itemText(value: unknown): string | undefined {
  if (isScalar(value)) return scalarText(value)
  // A real object escaped because it looks like a reserved form, as its document wrote it.
  const plain = unescapeReserved(value)
  if (!isRecord(plain)) return undefined
  const fields = Object.entries(plain)
    // By key, so two items that differ only in key order read the same, as `sameValue` compares them.
    .toSorted(([a], [b]) => (a < b ? -1 : Number(a > b)))
    .map(([key, field]) => {
      if (isStrings(field)) return `${key}: [${field.map(scalarText).join(', ')}]`
      return isScalar(field) ? `${key}: ${scalarText(field)}` : undefined
    })
  return fields.every(field => field !== undefined) ? `{ ${fields.join(', ')} }` : undefined
}

/** A list's items as code writes them (`itemText`), none when it is absent, or nothing when one doesn't read as a line. */
export function itemTexts(value: unknown): string[] | undefined {
  if (value === undefined) return []
  if (!Array.isArray(value)) return undefined
  const texts = value.map(itemText)
  return texts.every(text => text !== undefined) ? texts : undefined
}
