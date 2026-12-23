export type Fields = Record<string, unknown>

export function isObject(value: unknown): value is Fields {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function requireObject(value: unknown, where: string): Fields {
  if (!isObject(value)) throw new TypeError(`Expected an object at ${where}`)
  return value
}

export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(part => typeof part === 'string')
}

export function names(value: unknown): string[] {
  if (!isStringArray(value)) throw new TypeError('Expected an array of names')
  return value
}

export function optionalString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}
