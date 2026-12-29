// Where a module specifier leads: a relative path, or one the nearest `tsconfig.json`'s `compilerOptions.paths` or
// `baseUrl` maps, to a TypeScript file of the revision. A package's specifier leads nowhere: its files aren't read.
import {INDEX_FILE, MODULE_FILE, SCRIPT_EXTENSIONS, UNREAD_MODULE_FILES} from '../constants.ts'
import {sourceFile} from '../sources.ts'
import {join, parent} from './paths.ts'
import {mappingOf, type Resolver} from './tsconfig.ts'
import {replaceFirstStar} from '../text.ts'

export {join, parent} from './paths.ts'
export type {Mapping, Resolver} from './tsconfig.ts'

/** What a module specifier's path names: a TypeScript source file, a module that isn't read here, or nothing. */
type Named = {readonly source: string} | 'unread' | 'missing'
/** The TypeScript source file `named` is, if it is one. */
const read = (named: Named) => (typeof named === 'object' ? named.source : undefined)

/**
 * The file the module specifier `specifier` in `file` names: a relative one, else one its tsconfig's
 * `compilerOptions.paths` (the pattern TypeScript picks: the one equal to it, else the longest prefix's) or `baseUrl`
 * maps. A package's isn't read.
 */
export function resolve(resolver: Resolver, file: string, specifier: string): string | undefined {
  const directory = parent(file)
  if (specifier === '.' || specifier === '..' || specifier.startsWith('./') || specifier.startsWith('../')) {
    const joined = join(directory, specifier)
    return joined === undefined ? undefined : read(source(resolver, joined))
  }
  const mapping = mappingOf(resolver, directory)
  if (!mapping) return undefined
  const candidates: string[] = []
  if (mapping.paths) {
    // Targets are relative to `baseUrl`, else to the tsconfig that sets them.
    const base = mapping.baseUrl === undefined ? mapping.paths.directory : mapping.baseUrl
    const best = bestPattern(mapping.paths.patterns, specifier)
    if (base !== null && best) {
      for (const target of best[1]) {
        const joined = join(base, replaceFirstStar(target, best[0]))
        if (joined !== undefined) candidates.push(joined)
      }
    }
  }
  if (typeof mapping.baseUrl === 'string') {
    const joined = join(mapping.baseUrl, specifier)
    if (joined !== undefined) candidates.push(joined)
  }
  // TypeScript stops at the first candidate that names a module, whether or not it's read here.
  for (const candidate of candidates) {
    const named = source(resolver, candidate)
    if (named !== 'missing') return read(named)
  }
  return undefined
}

/**
 * What `base` names, as a module specifier's path: itself, its `.ts` for a `.js` path, with `MODULE_FILE` added, or a
 * folder's `INDEX_FILE`; a module that isn't read when it's another file, or one of `UNREAD_MODULE_FILES` comes before
 * the index.
 */
function source(resolver: Resolver, base: string): Named {
  const listed = (path: string) => resolver.listed.has(path) && sourceFile(path)
  if (listed(base)) return {source: base}
  const scripts = SCRIPT_EXTENSIONS.filter(([script]) => base.endsWith(script)).map(
    ([script, typescript]) => `${base.slice(0, -script.length)}${typescript}`,
  )
  const found = [...scripts, `${base}${MODULE_FILE}`].find(listed)
  if (found !== undefined) return {source: found}
  if (resolver.listed.has(base) || UNREAD_MODULE_FILES.some(suffix => resolver.listed.has(`${base}${suffix}`))) return 'unread'
  const index = `${base}${INDEX_FILE}`
  if (listed(index)) return {source: index}
  else return 'missing'
}

/**
 * The `paths` pattern TypeScript maps `specifier` by, and what its `*` stands for: the pattern equal to it, else the
 * first of those that match it with the longest prefix before their `*`. TypeScript tries only that pattern's targets.
 */
function bestPattern(
  patterns: readonly (readonly [string, readonly string[]])[],
  specifier: string,
): readonly [string, readonly string[]] | undefined {
  const equal = patterns.find(([pattern]) => pattern === specifier)
  if (equal) return ['', equal[1]]
  let best: [number, string, readonly string[]] | undefined
  const bytes = (text: string) => Buffer.byteLength(text)
  for (const [pattern, targets] of patterns) {
    const star = pattern.indexOf('*')
    if (star < 0) continue
    const [before, after] = [pattern.slice(0, star), pattern.slice(star + 1)]
    if (bytes(specifier) < bytes(before) + bytes(after)) continue
    if (!specifier.startsWith(before) || !specifier.slice(before.length).endsWith(after)) continue
    const matched = specifier.slice(before.length, specifier.length - after.length)
    if (best === undefined || bytes(before) > best[0]) best = [bytes(before), matched, targets]
  }
  return best && [best[1], best[2]]
}
