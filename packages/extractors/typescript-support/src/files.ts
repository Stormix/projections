// How the helper runs a built-in that reads files alone through the SDK's request: it collects the built-in's warnings,
// writes a number JSON can't hold exactly as the exact number the Rust side reads back, and reports a failure the
// built-in understood in its words. The helper imports no SDK code, so it knows that failure by its shape.
import {ExtractorError, type Diagnostic, type Warned} from './report.js'
import type {Extraction, ExtractorRequest} from './types.js'
import {exportedExtraction} from './values.js'

/** A built-in's entry that reads files alone: its extraction of `request`, each warning passed to `warn`. */
export type FilesEntry = (request: ExtractorRequest, warn: (warning: Diagnostic) => void) => Promise<Record<string, unknown>>

/** A failure a built-in understood: its summary in its own words, and the first error, located where it is known. */
interface Understood {
  readonly summary: string
  readonly first: Diagnostic | undefined
  readonly message: string
}

function understood(error: Error): error is Error & Understood {
  return 'summary' in error && typeof error.summary === 'string' && 'first' in error
}

/** The failure `error` is, or one of its causes is, that its built-in understood. */
function understoodFailure(error: unknown): (Error & Understood) | undefined {
  const seen = new Set<unknown>()
  for (let cause = error; cause instanceof Error && !seen.has(cause); cause = cause.cause) {
    if (understood(cause)) return cause
    seen.add(cause)
  }
  return undefined
}

/** `value` with each `bigint` in it (a number past JavaScript's safe integers) as the exact number it is. */
function exact(value: unknown): unknown {
  if (typeof value === 'bigint') return {exactNumber: value.toString()}
  else if (Array.isArray(value)) return value.map(exact)
  else if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, exact(item)]))
  } else return value
}

/** Run `entry` over `request`, its warnings beside the extraction. */
export async function collectFiles(entry: FilesEntry, request: ExtractorRequest): Promise<Warned<Extraction>> {
  const warnings: Diagnostic[] = []
  try {
    const built = exportedExtraction(
      exact(
        await entry(request, warning => {
          warnings.push(warning)
        }),
      ),
    )
    return warnings.length ? {...built, warnings} : built
  } catch (error) {
    const failure = understoodFailure(error)
    if (!failure) throw error
    throw new ExtractorError(failure.summary, failure.first, failure.message, {cause: error})
  }
}
