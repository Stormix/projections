import type {Dialect} from './model.ts'

/** Encode each ID component separately so names containing slashes match the Rust built-in. */
export function itemId(kind: string, ...parts: string[]): string {
  return `${kind}:${parts.map(encodeURIComponent).join('/')}`
}

export function namespace(dialect: Dialect, value: unknown): string | null {
  if (dialect !== 'postgresql') return null
  if (typeof value === 'string' && value) return value
  return 'public'
}

export function namedId(kind: string, schema: string | null, name: string) {
  return schema === null ? itemId(kind, name) : itemId(kind, schema, name)
}

export function label(schema: string | null, name: string) {
  return schema && schema !== 'public' ? `${schema}.${name}` : name
}
