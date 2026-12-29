// What the nearest `tsconfig.json` maps module specifiers to, inherited through `extends`.
import {MAX_TSCONFIG_EXTENDS, TSCONFIG} from '../constants.ts'
import {plain} from './jsonc.ts'
import {pathOrder} from './keys.ts'
import {join, parent} from './paths.ts'

/** A tsconfig's `compilerOptions.paths`: each pattern (`@app/*`) and its targets as written, and the directory of the tsconfig that sets them. */
interface PathMap {
  readonly patterns: readonly (readonly [string, readonly string[]])[]
  /** The directory of the tsconfig that sets them, which its targets are relative to without a `baseUrl`. */
  readonly directory: string
}

/** What a tsconfig maps module specifiers to. */
export interface Mapping {
  /** The `compilerOptions.paths` a tsconfig in the chain sets; `undefined` when none sets it. */
  readonly paths: PathMap | undefined
  /**
   * The `baseUrl` a tsconfig in the chain sets, project-relative: `null` when it leaves the project, so nothing it maps is
   * read; `undefined` when none sets it.
   */
  readonly baseUrl: string | null | undefined
}

const NO_MAPPING: Mapping = {paths: undefined, baseUrl: undefined}

/** What `earlier` maps, with each option `later` sets in place of its own, as TypeScript inherits them. */
function then(earlier: Mapping, later: Mapping): Mapping {
  return {paths: later.paths ?? earlier.paths, baseUrl: later.baseUrl === undefined ? earlier.baseUrl : later.baseUrl}
}

/** What module resolution reads: the revision's files, and its text. */
export interface Resolver {
  /** The revision's files. */
  readonly listed: ReadonlySet<string>
  /** A UTF-8 file of the revision, or `undefined` when it can't be read. */
  read: (path: string) => string | undefined
  /** The mapping of the tsconfig nearest each directory, once found. */
  readonly mappings: Map<string, Mapping | undefined>
  /** Each tsconfig read, with the `extends` budget it was read with. */
  readonly tsconfigs: Map<string, readonly [number, Mapping | undefined]>
}

/** The mapping of the tsconfig nearest `directory`, in it or a directory above it. */
export function mappingOf(resolver: Resolver, directory: string): Mapping | undefined {
  if (resolver.mappings.has(directory)) return resolver.mappings.get(directory)
  const path = directory ? `${directory}/${TSCONFIG}` : TSCONFIG
  let mapping: Mapping | undefined
  if (resolver.listed.has(path)) mapping = tsconfig(resolver, path, MAX_TSCONFIG_EXTENDS, new Set()) ?? NO_MAPPING
  else if (directory) mapping = mappingOf(resolver, parent(directory))
  resolver.mappings.set(directory, mapping)
  return mapping
}

/**
 * The `paths` and `baseUrl` the tsconfig at `path` sets or inherits through at most `budget` more `extends` within the
 * repository. Each is read once for the largest budget it's needed with, so a base many tsconfigs share is read once,
 * whatever the shape of their `extends`. A base already being read (a cycle) maps nothing.
 */
function tsconfig(resolver: Resolver, path: string, budget: number, reading: Set<string>): Mapping | undefined {
  const cached = resolver.tsconfigs.get(path)
  if (cached && cached[0] >= budget) return cached[1]
  if (reading.has(path)) return undefined
  reading.add(path)
  const mapping = readTsconfig(resolver, path, budget, reading)
  reading.delete(path)
  resolver.tsconfigs.set(path, [budget, mapping])
  return mapping
}

/** Whether `value` is an object, not an array. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** `value` as an object, if it is one. */
function objectOf(value: unknown): Record<string, unknown> | undefined {
  if (isObject(value)) return value
  else return undefined
}

/** UTF-8 byte order, as a JSON object's keys sort when the built-in read them. */
const byBytes = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b))

/** The bases a tsconfig's `extends` names. */
function basesOf(extended: unknown): string[] {
  if (typeof extended === 'string') return [extended]
  else if (Array.isArray(extended)) return extended.filter(base => typeof base === 'string')
  else return []
}

/** The tsconfig at `path`, read: what `tsconfig` returns. */
function readTsconfig(resolver: Resolver, path: string, budget: number, reading: Set<string>): Mapping | undefined {
  const text = resolver.read(path)
  if (text === undefined) return undefined
  const json = plain(text)
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return undefined
  }
  const directory = parent(path)
  let mapping = NO_MAPPING
  const bases = basesOf(objectOf(value)?.extends)
  // A base outside the repository (a package's shared tsconfig) maps nothing of its own.
  for (const base of bases.filter(each => each.startsWith('.') && budget > 0)) {
    const joined = join(directory, base)
    if (joined === undefined) continue
    const inherited = tsconfig(resolver, joined.endsWith('.json') ? joined : `${joined}.json`, budget - 1, reading)
    if (inherited) mapping = then(mapping, inherited)
  }
  const options = objectOf(objectOf(value)?.compilerOptions)
  if (typeof options?.baseUrl === 'string') mapping = {...mapping, baseUrl: join(directory, options.baseUrl) ?? null}
  const paths = objectOf(options?.paths)
  if (paths) {
    const order = pathOrder(json)
    const position = (pattern: string) => {
      const at = order.indexOf(pattern)
      return at < 0 ? -1 : at
    }
    const patterns = Object.keys(paths)
      .toSorted(byBytes)
      .map((pattern): [string, string[]] => {
        const targets = paths[pattern]
        return [pattern, Array.isArray(targets) ? targets.filter(target => typeof target === 'string') : []]
      })
      .toSorted(([a], [b]) => position(a) - position(b))
    mapping = {...mapping, paths: {patterns, directory}}
  }
  return mapping
}
