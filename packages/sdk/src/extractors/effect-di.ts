// `@githubnext/projections-sdk/extractors/effect-di`: the effect-di built-in's public library (its analysis, stages and
// default composition, ./effect-di/library.ts), and `run`, which runs a composition as a custom extractor. Node only.
// The library uses the examined project's own `typescript`, loaded from its checkout, as the built-in does; installing
// `typescript` adds its types.
import {realpathSync} from 'node:fs'
import {
  defaults,
  extract,
  failureOf,
  SCHEMA,
  VOCABULARY,
  type Analysis,
  type ExtractorContext,
  type Options,
  type Pipeline,
} from './effect-di/library.ts'
// By its public name, kept external: an extension's own `warn()` then records into the same module, the one the runner
// preloads for an extractor it runs with `node`, or else the installed SDK's.
import {readRequest, result, warn} from '@githubnext/projections-sdk/extractor'
import {reportFailure} from './failure.ts'

export * from './effect-di/library.ts'

/**
 * Run a composition of effect-di's stages as a custom extractor: read the request on stdin, extract, and write the
 * extraction (with its warnings) to stdout, or the failure report. `compose` gets the definition's options and returns
 * the stages; by default, the built-in's. A declared tsconfig absent from the revision returns an empty extraction
 * with absent presence, without loading the project's compiler.
 */
export async function run(compose: (options: Options) => Pipeline<Analysis> = defaults): Promise<void> {
  try {
    const request = readRequest()
    const {tsconfig} = request.inputs
    if (typeof tsconfig === 'string' && !request.subjectExists(tsconfig)) {
      result({schema: SCHEMA, vocabularies: [VOCABULARY]})
      return
    }
    const {project: _project, ...repository} = request.repository
    const context: ExtractorContext = {
      extractor: 'effect-di',
      input: {...request.toJSON(), repository: {...repository, root: request.root}},
      files: request.files(),
      toolchain: {checkout: realpathSync(request.checkout ?? request.root)},
    }
    const {warnings = [], ...extraction} = await extract(context, compose)
    for (const warning of warnings) warn(warning)
    const {protocolVersion: _version, ...fields} = extraction
    result(fields)
  } catch (error) {
    // Every failure reaches the runner as a failure report, as the built-in's do: its summary, and all of it on stderr.
    await reportFailure(failureOf(error))
  }
}
