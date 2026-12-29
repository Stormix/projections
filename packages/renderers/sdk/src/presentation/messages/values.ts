// What a message function reads of its operand and options: plain values, out of a message's resolved values.

/** A value as it was given, out of a message's resolved value (`{$count :integer}`) when it is one. */
export function plainOf(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value
  const plain: unknown = value.valueOf()
  return plain
}

/** A value's text, when it is text, a number or a boolean; empty for anything else. */
export function textOf(value: unknown): string {
  if (typeof value === 'string') return value
  else if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') return String(value)
  else return ''
}

/** A value's number, from a number, a numeric string or a message's resolved number; undefined for anything else. */
export function numberOf(value: unknown): number | undefined {
  const plain = plainOf(value)
  if (typeof plain === 'number' || typeof plain === 'bigint') return Number(plain)
  else if (typeof plain === 'string' && plain.trim() !== '' && Number.isFinite(Number(plain))) return Number(plain)
  else return undefined
}
