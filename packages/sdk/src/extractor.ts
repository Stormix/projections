// Helpers for extractors, so an extractor handles none of the protocol's JSON: `request` is the request on stdin
// (`readRequest()` reads it), with accessors such as `request.root` and `request.inputs`, and `result()` publishes the
// extraction to the file the request names, else stdout (`extraction()` builds it), with the protocol's fields filled
// in and its items sorted; `log()` writes diagnostics to stderr, the run's log. For
// extractors that write generated values (see docs/design/generated-values.md), `basis()` records what a value was
// generated from, `basisDigest()` names it, and `generations()` reuses a value the runner's generation store already
// holds for the same declared path and basis, so equal inputs give byte-identical text. An extractor library is a
// pipeline of named stages sharing a context (`Pipeline`, `Stage`, `Context`), which a team composes with stages of
// its own; `/extractor/testing` checks such a composition. An api/v0 extractor writes a declaration's `signature` and
// `written` form together with `Written`. Node only.
//
// The runner gives a custom extractor run with `node` this module under `@githubnext/projections-sdk/extractor`, so it
// needs nothing installed (packages/cli/node); installing the package adds its types.
import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import type {Presentation as PresentationDeclaration} from '@githubnext/projections-schemas'
import {MAX_BASIS_PART_BYTES, MAX_BASIS_PARTS} from './extractor/constants/contract.generated.ts'
import {say} from './extractor/messages.ts'
import {decoded} from './extractor/exact-numbers-read.ts'

export {DEFAULT_SCHEMA, PROTOCOL_VERSION, extraction, result} from './extractor/result.ts'
export type {BuiltExtraction, ExtractionFields, Items, NativeData} from './extractor/result.ts'
export {Request, readRequest, request} from './extractor/request.ts'
export {ToolError, ToolFailedError, ToolNotStartedError, ToolOutputTooLargeError} from './extractor/tool-error.ts'
export type {ToolEnding} from './extractor/tool-error.ts'
export type {ToolOptions, ToolOutput} from './extractor/tool-runner.ts'
export {log} from './extractor/log.ts'
export {MAX_WARNINGS, fail, setSummaries, warn} from './extractor/report.ts'
export type {Diagnostic, Summaries} from './extractor/report.ts'
export {TOKEN_ESTIMATORS, estimateTokens} from './extractor/tokens.ts'
export type {TokenEstimate, TokenSettings} from './extractor/tokens.ts'
export type {Extraction, ExtractorRequest} from '@githubnext/projections-schemas'
export type {Data} from './extractor/json.ts'
export {Context, Graph, Namespace, Pipeline, relationshipId, stageNames} from './extractor/pipeline.ts'
export type {Edge, Entry, Node, Relationship, Stage, StageName, StageNames} from './extractor/pipeline.ts'
export {Written, writtenText} from './extractor/written.ts'
export type {WrittenFragment, WrittenKind} from './extractor/written.ts'

/**
 * A presentation declaration, one of an extraction's `presentation`: a top-level `data` field the extractor supplies in
 * its ecosystem's own idiom for presentation, beside the structured fields a comparison judges, so a difference in it
 * on a matched item is never a change when it is presentation for both versions.
 */
export type Presentation = PresentationDeclaration

/** A generated value's basis: named parts, each a nonempty string of at most 256 UTF-8 bytes. */
export type Basis = Readonly<Record<string, string>>

/** JSON values, as an extraction holds them. */
export type Json = null | boolean | number | string | readonly Json[] | {readonly [key: string]: Json}

export {MAX_BASIS_PART_BYTES, MAX_BASIS_PARTS} from './extractor/constants/contract.generated.ts'

const partName = /^[A-Za-z][\w-]{0,63}$/u

/**
 * RFC 8785 canonical JSON: object keys in UTF-16 code-unit order (JavaScript's default string order), numbers and
 * strings as `JSON.stringify` writes them, no whitespace. The bytes the Engine hashes.
 */
export function canonicalJson(value: Json): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new TypeError(say('numberNotFinite', {value: String(value)}))
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item as Json)).join(',')}]`
  const object = value as Readonly<Record<string, Json>>
  return `{${Object.keys(object)
    .toSorted()
    .filter(key => object[key] !== undefined)
    .map(key => `${JSON.stringify(key)}:${canonicalJson(object[key]!)}`)
    .join(',')}}`
}

/** `sha256:` and the lowercase hex SHA-256 of `text`'s UTF-8 bytes. */
export function sha256(text: string): string {
  return `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`
}

/**
 * A basis from what a value was generated from: each part hashed (a string as its UTF-8 bytes, anything else as its
 * canonical JSON), except the parts named in `verbatim` (default `model`), kept as written so a change can say which
 * model replaced which. Put in the source the model read, the prompt (with its examples and parameters) and, when a
 * model change should count, the pinned model ID; never seeds, timestamps or credentials.
 */
export function basis(parts: Readonly<Record<string, Json>>, {verbatim = ['model']}: {verbatim?: readonly string[]} = {}): Basis {
  const names = Object.keys(parts)
  if (names.length === 0 || names.length > MAX_BASIS_PARTS) {
    throw new RangeError(say('basisPartCount', {maxBasisParts: MAX_BASIS_PARTS, count: names.length}))
  }
  const result: Record<string, string> = {}
  for (const name of names) {
    if (!partName.test(name)) throw new RangeError(say('basisPartName', {name: JSON.stringify(name)}))
    const value = parts[name]!
    if (verbatim.includes(name)) {
      if (typeof value !== 'string' || !value || Buffer.byteLength(value) > MAX_BASIS_PART_BYTES) {
        throw new RangeError(say('basisVerbatimPart', {name, maxBasisPartBytes: MAX_BASIS_PART_BYTES}))
      }
      result[name] = value
    } else {
      result[name] = sha256(typeof value === 'string' ? value : canonicalJson(value))
    }
  }
  return result
}

/** A basis's digest: `sha256:` over its canonical JSON. With a declared path, the generation store's key. */
export function basisDigest(of: Basis): string {
  return sha256(canonicalJson(of))
}

/**
 * A JSON value as an extractor holds one: a number past JavaScript's safe-integer range that a writer wrote as an exact
 * number is a `bigint` when it is an integer (a double is a `number`), at any depth. `result()` writes it back as it was.
 */
export type NativeJson = null | boolean | number | bigint | string | readonly NativeJson[] | {readonly [key: string]: NativeJson}

/** Earlier generated values, by declared path and basis, each as the extractor held it (`NativeJson`). */
export interface Generations {
  /** How many values the snapshot holds. */
  readonly size: number
  /** The stored value for a declaration's `path` (its pattern, `*` segments and all) and a basis, if any. */
  get: (path: string, basis: Basis) => NativeJson | undefined
  /** The stored value when there is one; otherwise `produce()`'s, generated now. */
  generate: <Value extends NativeJson>(path: string, basis: Basis, produce: () => Value | Promise<Value>) => Promise<Value>
}

const key = (path: string, digest: string) => `${path}\u0000${digest}`

/**
 * The generation store's snapshot the request names (`request.generations.file`, JSON Lines of `{path, basis,
 * value}`), or an empty one: the first run, `--regenerate`, or a runner that keeps no store. Never fails a run over
 * the store: an unreadable snapshot is empty.
 */
export async function generations(request: {readonly generations?: {readonly file: string} | undefined}): Promise<Generations> {
  const values = new Map<string, NativeJson>()
  const file = request.generations?.file
  if (file) {
    const text = await readFile(file, 'utf8').catch(() => '')
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        const entry = JSON.parse(line) as {path?: unknown; basis?: unknown; value?: Json}
        if (typeof entry.path === 'string' && typeof entry.basis === 'string' && entry.value !== undefined) {
          // As the extractor wrote it: the store holds what result() wrote ("Reserved forms").
          values.set(key(entry.path, entry.basis), decoded(entry.value))
        }
      } catch {
        // A damaged line is skipped: the value is generated again.
      }
    }
  }
  return {
    size: values.size,
    get: (path, from) => values.get(key(path, basisDigest(from))),
    async generate(path, from, produce) {
      const stored = values.get(key(path, basisDigest(from)))
      return stored !== undefined ? (stored as never) : await produce()
    },
  }
}
