import type {DigestedExtraction, ProjectionEngine} from '@githubnext/projections-schemas'
import {EngineError, EngineTransportError} from '../transport.js'

/**
 * The engine failures after which `normalize` and `canonicalize` may still succeed: an engine from before `digest`
 * (`unsupported-operation`), and a response over a byte limit (the engine's or the transport's), since `digest`'s
 * response is a few bytes longer than `normalize`'s.
 */
const fallbackCodes = new Set(['unsupported-operation', 'response-size-limit'])

/** Whether `normalize` and `canonicalize` may succeed where `digest` failed with `error`. */
function fallsBack(error: unknown): boolean {
  if (error instanceof EngineError) return fallbackCodes.has(error.diagnostics[0]?.code ?? '')
  return error instanceof EngineTransportError && error.code === 'response-size'
}

/**
 * An extraction normalized, with its digest: one `engine.digest` request, or `normalize` and then `canonicalize` with
 * an engine from before it (one without the method, or whose executable doesn't know the operation) or when the
 * combined response is over a byte limit.
 */
export async function digested(engine: ProjectionEngine, value: unknown): Promise<DigestedExtraction> {
  if (engine.digest) {
    try {
      return await engine.digest(value)
    } catch (error) {
      if (!fallsBack(error)) throw error
    }
  }
  const extraction = await engine.normalize(value)
  return {extraction, digest: (await engine.canonicalize(extraction)).digest}
}
