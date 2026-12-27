import {isExactNumber, unescapeReserved} from '@githubnext/projections-renderer-sdk/presentation'

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * The fields a change walks into: an object's own, or an escaped object's as its document wrote it. An exact number is
 * a leaf, a number, so it has none (`limits.max`, never `limits.max.exactNumber`); nor does anything but an object.
 */
export function nestedFields(value: unknown): Record<string, unknown> | undefined {
  const fields = isExactNumber(value) ? undefined : unescapeReserved(value)
  if (isRecord(fields)) return fields
  return undefined
}
