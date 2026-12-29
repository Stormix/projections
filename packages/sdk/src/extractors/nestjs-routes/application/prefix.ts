// A global prefix: what a `setGlobalPrefix` call sets, and the routes its options leave out.
import type {Call} from '../scan.ts'
import {asStr, type Expr, property, written} from '../syntax.ts'
import {memberName} from './versioning.ts'
import {withoutSuffixes} from '../text.ts'

/** A global prefix: the prefix, the routes it leaves out and the exclusions that couldn't be read, as written. */
export interface GlobalPrefix {
  readonly prefix: string
  readonly exclude: readonly Exclusion[]
  readonly unread: readonly string[]
}

/** A route the global prefix leaves out: its path, and its request method unless it is every method. */
export interface Exclusion {
  readonly path: string
  readonly method: string | undefined
}

/** The global prefix a `setGlobalPrefix` call sets, or why it can't be read. */
export function globalPrefix(call: Call): {readonly read: GlobalPrefix} | {readonly unread: string} {
  const prefix = call.arguments[0]
  if (prefix?.kind !== 'str') return {unread: 'the global prefix is computed'}
  const [exclude, unread] = exclusions(call)
  return {read: {prefix: prefix.value, exclude, unread}}
}

/**
 * The routes a `setGlobalPrefix` call's options leave out, whatever its prefix (which `inputs.globalPrefix` may supply),
 * and those that can't be read, as written.
 */
export function exclusions(call: Call): [Exclusion[], string[]] {
  const exclude: Exclusion[] = []
  const unread: string[] = []
  const options = call.arguments[1]
  if (options === undefined) return [exclude, unread]
  const listed = property(options, 'exclude')
  if ('unknown' in listed) unread.push(listed.unknown)
  else if (listed.found?.kind === 'array') {
    for (const item of listed.found.items) {
      const read = exclusion(item)
      if (read) exclude.push(read)
      else unread.push(written(item))
    }
  } else if (listed.found !== undefined) unread.push(written(listed.found))
  return [exclude, unread]
}

/** An `exclude` entry: a path, or `{path, method: RequestMethod.X}`. */
function exclusion(item: Expr): Exclusion | undefined {
  if (item.kind === 'str') return {path: item.value, method: undefined}
  const path = property(item, 'path')
  const found = 'found' in path ? asStr(path.found) : undefined
  if (found === undefined) return undefined
  const requestMethod = property(item, 'method')
  if ('unknown' in requestMethod) return undefined
  const value = requestMethod.found
  if (value === undefined) return {path: found, method: undefined}
  else if (value.kind === 'other' && memberName(value.text) === 'ALL') return {path: found, method: undefined}
  else if (value.kind === 'other' && value.text.includes('RequestMethod.')) return {path: found, method: memberName(value.text)}
  else return undefined
}

/**
 * Whether `path` (a route's path without its global prefix and version) matches an exclusion's, as path-to-regexp
 * matches it: `:name` matches one segment, and a last `*`, `*name` or `(.*)` everything after.
 */
export function excluded(exclude: readonly Exclusion[], path: string, requestMethod: string): boolean {
  return exclude.some(each => (each.method === undefined || each.method === requestMethod) && matches(each.path, path))
}

const segments = (path: string) => path.split('/').filter(Boolean)

function matches(pattern: string, path: string): boolean {
  const patterns = segments(pattern)
  const parts = segments(path)
  for (const [index, segment] of patterns.entries()) {
    const rest = index + 1 === patterns.length
    if (rest && (segment.startsWith('*') || segment.endsWith('(.*)'))) {
      const literal = segment.startsWith('*') ? '' : withoutSuffixes(segment, '(.*)')
      return parts.length >= index && (!literal || parts[index]?.startsWith(literal) === true)
    }
    const part = parts[index]
    if (part === undefined) return false
    if (!segment.startsWith(':') && segment !== part) return false
  }
  return patterns.length === parts.length
}
