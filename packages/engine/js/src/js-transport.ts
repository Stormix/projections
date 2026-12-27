// The engine and the default comparator as JavaScript: their WebAssembly modules compiled by binaryen's wasm2js
// (`artifacts/engine.factory.js`, `artifacts/default-comparator.factory.js`), for a page whose policy admits no
// WebAssembly and no Workers, such as a pull request artifact's preview on GitHub. Same ABI, same answers, slower, and
// on the calling thread.
import type {ProjectionEngine} from '@githubnext/projections-schemas'
import {decodeResponse} from './decoding.js'
import {encode} from './encoding.js'
import {engine} from './engine.js'
import {EngineTransportError, limits, mib, type DefaultComparator} from './transport.js'

/**
 * A module wasm2js compiled, as its factory: called with its imports, it returns a fresh instance's exports. wasm2js
 * returns an exported `i64` as its low half and passes the high half to the `setTempRet0` import.
 */
export type JsModuleFactory = (env: {setTempRet0: (high: number) => void}) => Record<string, unknown>

/**
 * The JavaScript engine's module and, to compare, the default comparator's module with the digest of its WebAssembly
 * bytes, which names it. A page that presents comparisons as saved (`loadArtifact`'s `comparisons: 'saved'`) and
 * computes none leaves both out, so it names no comparator but the one each comparison records: comparing then fails.
 */
export type JsEngineOptions = {engine: JsModuleFactory} & (
  | {
      comparator: JsModuleFactory
      /** `sha256:` digest of the comparator's WebAssembly bytes, as `createWasmEngine` computes it. */
      comparatorDigest: string
    }
  | {comparator?: undefined; comparatorDigest?: undefined}
)

interface Memory {
  buffer: ArrayBuffer
}
type Call = (...args: number[]) => number
interface EngineExports {
  memory: Memory
  engine_alloc: Call
  engine_free: Call
  engine_call: Call
}
interface ComparatorExports {
  memory: Memory
  projections_alloc: Call
  projections_compare: Call
}

const isMemory = (value: unknown): value is Memory =>
  typeof value === 'object' && value !== null && (value as {buffer?: unknown}).buffer instanceof ArrayBuffer

/** Whether an instance's exports are the ABI's: its memory and every function `names` lists. */
function implementsAbi<Exports>(
  exports: Record<string, unknown>,
  names: readonly (keyof Exports & string)[],
): exports is Record<string, unknown> & Exports {
  return isMemory(exports.memory) && names.every(name => typeof exports[name] === 'function')
}

/** A fresh instance with the ABI's `names`, and the high half of its last `i64` result. */
function instantiate<Exports>(factory: JsModuleFactory, names: readonly (keyof Exports & string)[]) {
  const state = {high: 0}
  const exports = factory({setTempRet0: high => void (state.high = high)})
  if (!implementsAbi<Exports>(exports, names)) throw new EngineTransportError('JavaScript module does not implement its ABI')
  return {exports, state}
}

function jsTransport(factory: JsModuleFactory): (input: Uint8Array) => Uint8Array {
  const {exports, state} = instantiate<EngineExports>(factory, ['engine_alloc', 'engine_free', 'engine_call'])
  return input => {
    if (input.length > limits.requestBytes) throw new EngineTransportError(`Engine request exceeds ${mib(limits.requestBytes)}`)
    let inputPointer = 0
    let outputPointer = 0
    let outputLength = 0
    try {
      inputPointer = exports.engine_alloc(input.length) >>> 0
      if (!inputPointer) throw new EngineTransportError('Engine request allocation failed')
      new Uint8Array(exports.memory.buffer, inputPointer, input.length).set(input)
      // The engine ABI packs pointer | length << 32: wasm2js returns the low half and passes the high one to `setTempRet0`.
      outputPointer = exports.engine_call(inputPointer, input.length) >>> 0
      outputLength = state.high >>> 0
      if (!outputPointer) throw new EngineTransportError('Engine response violated its byte limit')
      if (outputLength > limits.responseBytes) {
        throw new EngineTransportError('Engine response violated its byte limit', {code: 'response-size'})
      }
      return new Uint8Array(exports.memory.buffer, outputPointer, outputLength).slice()
    } catch (cause) {
      if (cause instanceof EngineTransportError) throw cause
      throw new EngineTransportError('JavaScript engine execution failed', {cause})
    } finally {
      if (outputPointer) exports.engine_free(outputPointer, outputLength)
      if (inputPointer) exports.engine_free(inputPointer, input.length)
    }
  }
}

/** The comparator module ABI, as `createComparatorTransport` runs it: a fresh instance per call. */
function jsComparator(factory: JsModuleFactory, digest: string): DefaultComparator {
  return {
    digest,
    call(input) {
      if (input.length > limits.comparatorInputBytes) {
        return Promise.reject(new EngineTransportError(`Comparator input exceeds ${mib(limits.comparatorInputBytes)}`))
      }
      try {
        const {exports, state} = instantiate<ComparatorExports>(factory, ['projections_alloc', 'projections_compare'])
        const pointer = exports.projections_alloc(input.length) >>> 0
        if (!pointer) throw new EngineTransportError('Comparator input allocation failed')
        new Uint8Array(exports.memory.buffer, pointer, input.length).set(input)
        const length = exports.projections_compare(pointer, input.length) >>> 0
        // A comparator module packs pointer << 32 | length.
        const outputPointer = state.high >>> 0
        if (!outputPointer || length > limits.responseBytes || outputPointer + length > exports.memory.buffer.byteLength) {
          throw new EngineTransportError('Comparator output violated its byte limit')
        }
        return Promise.resolve(new Uint8Array(exports.memory.buffer, outputPointer, length).slice())
      } catch (cause) {
        return Promise.reject(
          cause instanceof EngineTransportError ? cause : new EngineTransportError('Comparator execution failed', {cause}),
        )
      }
    },
  }
}

/**
 * Creates the engine in this thread from its JavaScript build. Semantic work runs synchronously on the calling thread,
 * slower than the WebAssembly engine, so prefer `createWorkerEngine` wherever a page may start Workers and compile
 * WebAssembly.
 */
export function createJsEngine(options: JsEngineOptions): ProjectionEngine {
  const invoke = jsTransport(options.engine)
  const comparator = options.comparator ? Promise.resolve(jsComparator(options.comparator, options.comparatorDigest)) : undefined
  return engine(
    request => Promise.resolve(decodeResponse(invoke(encode(request)))),
    () => comparator ?? Promise.reject(new EngineTransportError('This page holds no comparator: it presents comparisons as saved')),
  )
}
