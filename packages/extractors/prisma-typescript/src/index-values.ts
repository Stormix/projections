// An index's SQL and option values as Prisma compares them for its identity, and its options as JSON: what an index
// Prisma 8 named itself is identified by, so a spelling Prisma treats as the same keeps the same ID.
import type {ContractJson} from './contract.ts'

/** A JSON value with every object's keys in order, at every depth, as one line: what an index's options are in its ID. */
export function canonicalJson(value: ContractJson): string {
  return JSON.stringify(sortedKeys(value))
}

function sortedKeys(value: ContractJson): ContractJson {
  if (Array.isArray(value)) return value.map(sortedKeys)
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(
    Object.keys(value)
      .toSorted()
      .map(key => [key, sortedKeys(value[key] ?? null)]),
  )
}

/**
 * SQL as Prisma compares it for an index's identity (its `normalizeSqlBody`): each run of whitespace one space, trimmed;
 * when the SQL holds a line comment (`--`), each line so, its blank lines dropped and its lines kept apart, since a line
 * break ends the comment.
 */
export function normalizedSql(sql: string): string {
  if (!sql.includes('--')) return sql.replaceAll(/\s+/gu, ' ').trim()
  return sql
    .split(/\r\n|\r|\n/u)
    .map(line => line.replaceAll(/\s+/gu, ' ').trim())
    .filter(line => line !== '')
    .join('\n')
}

/**
 * An index option's value as Prisma compares it for an index's identity (its `normalizeIndexOptionValue`): `on` or
 * `off` for each spelling of a boolean, an object or list as JSON with its keys in order, anything else as text, so
 * `70` and `"70"` are one value.
 */
export function normalizedOption(value: ContractJson): string {
  if (value === true || value === 'true' || value === 'on') return 'on'
  if (value === false || value === 'false' || value === 'off') return 'off'
  if (typeof value === 'object' && value !== null) return canonicalJson(value)
  return String(value)
}

/** An index's options as its identity has them: each value as Prisma compares it, keys in order, as JSON. */
export function identifiedOptions(options: Readonly<Record<string, ContractJson>>): string {
  return JSON.stringify(
    Object.fromEntries(
      Object.keys(options)
        .toSorted()
        .map(key => [key, normalizedOption(options[key] ?? null)]),
    ),
  )
}
