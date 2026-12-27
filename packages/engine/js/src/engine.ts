// The engine API over a transport: each operation is one request, and comparisons run the default comparator.
import type {
  AttributionSide,
  ComparisonAttribution,
  DefaultComparatorOptions,
  CanonicalExtraction,
  Comparison,
  ComparisonReview,
  DefinitionPairing,
  DigestedExtraction,
  EngineRequest,
  EngineResponse,
  Extraction,
  Json,
  PairingSide,
  PresenceChange,
  PresenceSide,
  ProjectionEngine,
  Revision,
  Variation,
} from '@githubnext/projections-schemas'
import {decodeComparatorOutput} from './decoding.js'
import {encodeComparatorInput} from './encoding.js'
import {EngineError, EngineTransportError, type DefaultComparator} from './transport.js'

// What each operation returns. The Rust engine validates what it returns; these check that a result is the operation's
// kind, by the fields that tell the kinds apart, so a mismatched transport or engine fails here rather than downstream.
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const has = (value: Record<string, unknown>, key: string, type: 'string' | 'number' | 'boolean' | 'object') => typeof value[key] === type
const isArrayAt = (value: Record<string, unknown>, key: string) => Array.isArray(value[key])
/** Every result is JSON: the transport parsed it from JSON. */
const isJson = (value: unknown): value is Json => value === null || ['string', 'number', 'boolean', 'object'].includes(typeof value)
const isExtraction = (value: unknown): value is Extraction =>
  isObject(value) && has(value, 'schema', 'string') && isArrayAt(value, 'entities') && isArrayAt(value, 'relationships')
const isCanonical = (value: unknown): value is CanonicalExtraction =>
  isObject(value) && has(value, 'canonical', 'string') && has(value, 'digest', 'string')
const isDigested = (value: unknown): value is DigestedExtraction =>
  isObject(value) && has(value, 'digest', 'string') && isExtraction(value.extraction)
const isComparison = (value: unknown): value is Comparison => isObject(value) && isArrayAt(value, 'changes') && isArrayAt(value, 'steps')
const isVariation = (value: unknown): value is Variation =>
  isObject(value) && has(value, 'equal', 'boolean') && isArrayAt(value, 'within') && isArrayAt(value, 'beyond')
const isReview = (value: unknown): value is ComparisonReview =>
  isObject(value) && (value.status === 'changed' || value.status === 'unchanged') && has(value, 'reviewable', 'number')
const isPresenceChange = (value: unknown): value is PresenceChange =>
  isObject(value) && has(value, 'before', 'string') && has(value, 'change', 'string') && has(value, 'inferred', 'boolean')
const isAttribution = (value: unknown): value is ComparisonAttribution =>
  isObject(value) && has(value, 'status', 'string') && isArrayAt(value, 'differences')
const isRevision = (value: unknown): value is Revision =>
  isObject(value) &&
  has(value, 'kind', 'string') &&
  has(value, 'ref', 'string') &&
  has(value, 'commit', 'string') &&
  has(value, 'dirty', 'boolean')
/** One of the four pairings; a definition mismatch lists what differs. */
const isPairing = (value: unknown): value is DefinitionPairing => {
  if (!isObject(value)) return false
  if (value.pairing === 'definition') return Array.isArray(value.differing) && value.differing.every(item => typeof item === 'string')
  return value.pairing === 'same' || value.pairing === 'projection' || value.pairing === 'components'
}

/** Only what pairing reads, so a pair of large extractions isn't sent to the engine whole; a missing field stays missing. */
function pairingSide(document: PairingSide): unknown {
  const side = document as Partial<PairingSide> | undefined
  const present = (value: Record<string, unknown>) => Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined))
  return {
    projection: present({id: side?.projection?.id}),
    provenance: present({definition: side?.provenance?.definition, definitionDigest: side?.provenance?.definitionDigest}),
  }
}

/** Only what attribution reads: each side's extractor and configuration record; a missing field stays missing. */
function attributionSide(document: AttributionSide): unknown {
  const provenance = (document as Partial<AttributionSide> | undefined)?.provenance
  const side = {extractor: provenance?.extractor, configuration: provenance?.configuration}
  return {provenance: Object.fromEntries(Object.entries(side).filter(([, field]) => field !== undefined))}
}

/** Only what presence reads: an extraction's presence, missing inputs and at most one item of each collection. */
function presenceSide(extraction: PresenceSide): unknown {
  if (typeof extraction !== 'object' || (extraction as unknown) === null) return extraction
  const {presence, missingInputs, entities, relationships} = extraction
  // Presence reads only whether a collection has an item; one that isn't an array goes as it is, for the engine to report.
  const first = (items: unknown) => (Array.isArray(items) ? items.slice(0, 1) : items)
  const side = {presence, missingInputs, entities: first(entities), relationships: first(relationships)}
  return Object.fromEntries(Object.entries(side).filter(([, field]) => field !== undefined))
}

/**
 * Builds the `ProjectionEngine` API over one transport, which every factory (`createNativeEngine`, `createWasmEngine`,
 * `createWorkerEngine`) wraps. Each operation sends one `version: 0` request to `invoke`; a response with `ok: false`
 * rejects with an `EngineError` carrying its diagnostics. `compare` runs the default comparator from `load` on the
 * encoded extractions, then sends its output through `validate-comparison`, so a comparator result is never trusted
 * unchecked. `load` is called at most once, on the first `compare` or `defaultComparator`; a rejected load is cached
 * too.
 *
 * @param invoke - Sends one engine request and resolves to its response; transport failures should reject with
 *   `EngineTransportError`.
 * @param load - Loads the default comparator module that `compare` runs and whose digest `defaultComparator` reports.
 * @returns The engine API; every method returns a promise.
 *
 * @example
 * ```ts
 * const invoke = await createWasmTransport({})
 * const defaultComparator = await createComparatorTransport({})
 * const wasm = engine(
 *   request => Promise.resolve(decodeResponse(invoke(encode(request)))),
 *   () => Promise.resolve(defaultComparator),
 * )
 * const {digest} = await wasm.canonicalize(await wasm.decode(rawExtractionJson))
 * ```
 */
export function engine(
  invoke: (request: EngineRequest) => Promise<EngineResponse>,
  load: () => Promise<DefaultComparator>,
): ProjectionEngine {
  let loading: Promise<DefaultComparator> | undefined
  const comparator = () => (loading ??= load())
  async function result<T>(request: EngineRequest, is: (value: unknown) => value is T): Promise<T> {
    const response = await invoke(request)
    if (!response.ok) throw new EngineError(response.diagnostics)
    if (!is(response.result)) throw new EngineTransportError(`Engine returned a result of another kind for ${request.operation}`)
    return response.result
  }
  const validateComparison = (before: unknown, after: unknown, comparison: unknown) =>
    result({version: 0, operation: 'validate-comparison', before, after, comparison}, isComparison)
  return {
    parseJson: json => result({version: 0, operation: 'parse-json', json}, isJson),
    normalize: extraction => result({version: 0, operation: 'normalize', extraction}, isExtraction),
    decode: json => result({version: 0, operation: 'decode', json}, isExtraction),
    canonicalize: extraction => result({version: 0, operation: 'canonicalize', extraction}, isCanonical),
    digest: extraction => result({version: 0, operation: 'digest', extraction}, isDigested),
    validateComparison,
    vary: (before, after) => result({version: 0, operation: 'vary', before, after}, isVariation),
    review: comparison => {
      // Only the changes, so a large comparison isn't sent whole; missing changes stay missing for the engine to report.
      const changes = (comparison as Partial<Comparison> | undefined)?.changes
      return result({version: 0, operation: 'review', comparison: changes === undefined ? {} : {changes}}, isReview)
    },
    presence: (before, after) =>
      result({version: 0, operation: 'presence', before: presenceSide(before), after: presenceSide(after)}, isPresenceChange),
    attribute: (before, after) =>
      result({version: 0, operation: 'attribute', before: attributionSide(before), after: attributionSide(after)}, isAttribution),
    validateRevision: revision => result({version: 0, operation: 'validate-revision', revision}, isRevision),
    pair: (before, after) => result({version: 0, operation: 'pair', before: pairingSide(before), after: pairingSide(after)}, isPairing),
    async compare(before, after, options: DefaultComparatorOptions = {}) {
      const input = encodeComparatorInput(before, after, options)
      const output = decodeComparatorOutput(await (await comparator()).call(input))
      return validateComparison(before, after, output)
    },
    defaultComparator: async () => ({id: 'default', digest: (await comparator()).digest}),
  }
}
