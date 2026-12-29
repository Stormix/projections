// nestjs-routes as the Node helper runs it: the default composition of its public library, as an extension composes it,
// over the revision the runner gives, read through the SDK's request (from a directory, or from Git objects).
import {extraction, Request, type Diagnostic, type ExtractorRequest} from '@githubnext/projections-sdk/extractor'
import {defaults, extract} from '@githubnext/projections-sdk/extractors/nestjs-routes'

/** Read the routes the revision's controllers declare, as the built-in does, passing each warning to `warn`. */
export async function collectRoutes(request: ExtractorRequest, warn: (warning: Diagnostic) => void): Promise<Record<string, unknown>> {
  return extraction(await extract(new Request(request), defaults, {warn}))
}
