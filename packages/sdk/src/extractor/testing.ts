// Test helpers for extractors: a request for a fixture directory (`fixtureRequest`), a run with its own record of the
// subject (`isolated`), golden files (`matchGolden`), and the conformance check for a pipeline composed on top of a
// built-in's (`compose`). Node, test time.
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {dirname, resolve} from 'node:path'
import {ExactNumberSchema, ExtractionSchema, JsonValue, SafeNumber} from '@githubnext/projections-schemas/typebox'
import type {Definition, Entity, Extraction, ExtractorRequest, Relationship} from '@githubnext/projections-schemas'
import {Value} from 'typebox/value'
import {MAX_EXTRACTION_DEPTH} from './constants.ts'
import {checkedJson} from './json.ts'
import {say} from './messages.ts'
import {Request} from './request.ts'
import {sortedItems, type BuiltExtraction} from './result.ts'
import {written} from './exact-numbers.ts'
import {withFreshSubject} from './subject.ts'

/** The environment variable that makes {@link matchGolden} write golden files rather than compare with them. */
export const UPDATE_GOLDEN = 'PROJECTIONS_UPDATE_GOLDEN'

/** What a fixture's request says besides where the fixture is. */
export interface FixtureOptions {
  /** The definition's `inputs`. */
  readonly inputs?: Definition['inputs']
  /** Whether the run is trusted (`--trust`); `false` unless given. */
  readonly trusted?: boolean
  /** The projection's ID; `fixture` unless given. */
  readonly id?: string
}

/**
 * A request for the revision in `root`, a fixture directory: what the runner would send an extractor for a copy of
 * that revision, its files those under `root` (walked, so a fixture needs no Git repository). Pass it to the function
 * your extractor's process runs, instead of reading stdin.
 */
export function fixtureRequest(root: string, options: FixtureOptions = {}): Request {
  const id = options.id ?? 'fixture'
  const absolute = resolve(root)
  const value = {
    protocolVersion: 0,
    projection: {id, definition: {id, extractor: {command: ['node']}, renderer: 'graph', inputs: options.inputs ?? {}}},
    repository: {root: absolute, checkout: absolute, mode: 'materialized'},
    capabilities: {trusted: options.trusted ?? false, network: false},
  }
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- A request built by hand may leave out fields a fixture has no use for (its revision); the accessors answer for them.
  return new Request(value as unknown as ExtractorRequest)
}

/**
 * Runs `extract` with its own record of which anchors of the subject (`request.subjectExists()`,
 * `request.subjectMatches()`) it found, as a fresh extractor process has: without it, a second extraction in one test
 * process would count the first one's.
 */
export function isolated<T>(extract: () => T): T {
  return withFreshSubject(extract)
}

/**
 * Checks `value` against the golden file `file` (JSON, two-space indented, ending in a newline), and throws, naming
 * the file, when they differ or the file is missing. With `PROJECTIONS_UPDATE_GOLDEN=1` in the environment, it writes
 * the file instead: review each difference before committing it.
 */
export function matchGolden(file: string, value: unknown): void {
  const text = `${JSON.stringify(value, null, 2)}\n`
  if (process.env[UPDATE_GOLDEN] === '1') {
    mkdirSync(dirname(file), {recursive: true})
    writeFileSync(file, text)
    return
  }
  let golden: string
  try {
    golden = readFileSync(file, 'utf8')
  } catch {
    throw new Error(`No golden file ${file}: run with ${UPDATE_GOLDEN}=1 to write it, then review it`)
  }
  if (golden !== text) {
    throw new Error(`${file} differs from the value: if the change is intended, run with ${UPDATE_GOLDEN}=1 and review the difference`)
  }
}

/** What a conformance run returns for the extension's own assertions. */
export interface Composition {
  readonly builtIn: Extraction
  readonly extraction: Extraction
  readonly added: readonly string[]
}

/**
 * Fresh built-in and extended runs to compare for conformance, each an extraction as `extraction()` builds it, which
 * `compose()` writes as `result()` would before comparing.
 */
export interface ComposeOptions {
  /** Each callback must perform a fresh analysis and run. */
  readonly builtIn: () => BuiltExtraction | Promise<BuiltExtraction>
  readonly extend: () => BuiltExtraction | Promise<BuiltExtraction>
  /** A documented built-in-specific exception to exact preservation, if any. */
  readonly equivalent?: (before: Entity | Relationship, after: Entity | Relationship) => boolean
}

// The TypeBox source refers to these shared definitions through local JSON Schema references.
const schema = {...ExtractionSchema, $defs: {number: SafeNumber, exactNumber: ExactNumberSchema, json: JsonValue}}

function checkDepth(value: unknown, depth = 0): void {
  if (depth > MAX_EXTRACTION_DEPTH) throw new RangeError(`Extraction JSON nesting exceeds ${MAX_EXTRACTION_DEPTH} levels`)
  if (typeof value !== 'object' || value === null) return
  for (const child of Object.values(value)) checkDepth(child, depth + 1)
}

function checkIdentities(document: Extraction): void {
  const ids = new Set([...document.entities, ...document.relationships].map(item => item.id))
  const claims = new Map<string, 'entities' | 'relationships'>()
  for (const collection of ['entities', 'relationships'] as const) {
    for (const item of document[collection]) {
      for (const previous of item.previousIds ?? []) {
        const claimed = claims.get(previous)
        if (ids.has(previous) || (claimed !== undefined && claimed !== collection)) {
          throw new Error(say('extensionAmbiguousPreviousId', {id: JSON.stringify(previous)}))
        }
        claims.set(previous, collection)
      }
    }
  }
}

function normalize(built: BuiltExtraction): Extraction {
  const document = written(built)
  checkedJson(document)
  checkDepth(document)
  if (!Value.Check(schema, document)) {
    const problem = [...Value.Errors(schema, document)][0]
    throw new Error(`Extraction is not well formed: ${problem?.instancePath ?? ''} ${problem?.message ?? 'invalid document'}`)
  }
  const normalized = structuredClone({...document, ...sortedItems(document.entities, document.relationships)})
  checkIdentities(normalized)
  const ids = new Set(normalized.entities.map(entity => entity.id))
  for (const edge of normalized.relationships) {
    if (!ids.has(edge.from) || !ids.has(edge.to)) throw new Error(`Relationship ${edge.id} has an endpoint not drawn by the extraction`)
  }
  return normalized
}

/** Check additive preservation, determinism and extraction structure; return the extractions for assertions. */
export async function compose(options: ComposeOptions): Promise<Composition> {
  // Checked and copied before the extension runs, which could change what the built-in's run shares with it.
  const builtIn = normalize(await withFreshSubject(options.builtIn))
  const drawnByExtension = await withFreshSubject(options.extend)
  if (builtIn.schema !== drawnByExtension.schema) throw new Error(say('extensionChangedSchema'))
  const extended = normalize(drawnByExtension)
  const repeated = normalize(await withFreshSubject(options.extend))
  if (checkedJson(extended) !== checkedJson(repeated)) throw new Error(say('extensionNotDeterministic'))
  const compare = (before: Entity | Relationship, after: Entity | Relationship) =>
    checkedJson(before) === checkedJson(after) || options.equivalent?.(structuredClone(before), structuredClone(after)) === true
  for (const [before, after] of [
    [builtIn.entities, extended.entities],
    [builtIn.relationships, extended.relationships],
  ] as const) {
    const byId = new Map(after.map(item => [item.id, item]))
    for (const item of before) {
      const found = byId.get(item.id)
      if (!found) throw new Error(say('extensionLostItem', {id: item.id}))
      if (!compare(item, found)) throw new Error(say('extensionChangedItem', {id: item.id}))
    }
  }
  const existing = new Set([...builtIn.entities, ...builtIn.relationships].map(item => item.id))
  const added = [...extended.entities, ...extended.relationships]
    .map(item => item.id)
    .filter(id => !existing.has(id))
    .toSorted()
  return {builtIn, extraction: extended, added}
}
