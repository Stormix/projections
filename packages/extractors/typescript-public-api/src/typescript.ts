// typescript-public-api as the Node helper runs it: the default composition of its public library, as an extension
// composes it.
import {
  defaults,
  extract,
  ExtractorFailure,
  type Extraction,
  type ExtractorContext,
  type Warned,
} from '@githubnext/projections-sdk/extractors/typescript-public-api'

/** Collect static TypeScript semantics without importing or executing repository code. */
export async function collectTypeScript(context: ExtractorContext): Promise<Warned<Extraction>> {
  try {
    return await extract(context, defaults)
  } catch (error) {
    // The compiler can exhaust the stack during module resolution, before we can walk the exports.
    if (!(error instanceof RangeError && error.message === 'Maximum call stack size exceeded')) throw error
    const summary = 'TypeScript public API analysis exceeded the Node.js call stack limit.'
    throw new ExtractorFailure(summary, undefined, `${summary} Try shortening deep import or re-export chains.`, {cause: error})
  }
}
