// `@githubnext/projections-sdk/extractors/nestjs-di`: the nestjs-di built-in's public library (its analysis, stages and
// default composition, ./nestjs-di/library.ts), and `run`, which runs a composition as a custom extractor. Node only.
// The library loads the examined application with the project's own `typescript` and `@nestjs/core`, from its
// checkout, as the built-in does.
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
} from './nestjs-di/library.ts'
// By its public name, kept external: an extension's own `warn()` then records into the same module, the one the runner
// preloads for an extractor it runs with `node`, or else the installed SDK's.
import {readRequest, result, type Json} from '@githubnext/projections-sdk/extractor'
import {reportFailure} from './failure.ts'

export * from './nestjs-di/library.ts'

/** The files the definition's inputs declare: the bootstrap file, the root module's file and the tsconfig. */
function declared(entry: Json | undefined, module: Json | undefined, tsconfig: Json | undefined): string[] {
  const moduleFile = typeof module === 'string' && module.includes('#') ? module.slice(0, module.lastIndexOf('#')) : module
  return [entry, moduleFile, tsconfig].filter((value): value is string => typeof value === 'string')
}

/**
 * End the process once what it wrote reaches stdout: the application's code may have left timers or sockets open, and
 * the extraction is complete once it is written, as the built-in's helper ends.
 */
async function exitWritten(): Promise<never> {
  await new Promise<void>(resolve => {
    process.stdout.write('', () => resolve())
  })
  process.exit(0)
}

/**
 * Run a composition of nestjs-di's stages as a custom extractor: read the request on stdin, extract, and write the
 * extraction to stdout, or the failure report. `compose` gets the definition's options and returns the stages; by
 * default, the built-in's. Like the built-in, it needs a trusted run, and a declared bootstrap file, root module or
 * tsconfig absent from the revision returns an empty extraction with absent presence, without loading the application.
 * The process exits once the extraction or the failure report is written; use `extract` to run a composition in a
 * process that goes on.
 */
export async function run(compose: (options: Options) => Pipeline<Analysis> = defaults): Promise<never> {
  try {
    const request = readRequest()
    const {snapshot, entry, module, tsconfig} = request.inputs
    if (snapshot !== undefined) {
      throw new Error('inputs.snapshot is read by the nestjs-di built-in alone: a composition reads the container the application composes')
    }
    // Every declared file is checked, so `missingInputs` lists each one the revision lacks.
    const missing = declared(entry, module, tsconfig).filter(file => !request.subjectExists(file))
    if (missing.length) {
      result({schema: SCHEMA, vocabularies: [VOCABULARY], presence: 'absent'})
      return await exitWritten()
    }
    const {project: _project, ...repository} = request.repository
    const context: ExtractorContext = {
      extractor: 'nestjs-di',
      input: {...request.toJSON(), repository: {...repository, root: request.root}},
      files: request.files(),
      toolchain: {checkout: realpathSync(request.checkout ?? request.root)},
    }
    const {protocolVersion: _version, ...fields} = await extract(context, compose)
    result({...fields, vocabularies: [VOCABULARY], presence: 'present'})
    return await exitWritten()
  } catch (error) {
    // Every failure reaches the runner as a failure report, as the built-in's do: its summary, and all of it on stderr.
    return await reportFailure(failureOf(error))
  }
}
