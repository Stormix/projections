// `@githubnext/projections-sdk/extractors/nestjs-routes`: the nestjs-routes built-in's public library (its tokenizer and
// scanner, stages and default composition, ./nestjs-routes/library.ts), and `run`, which runs a composition as a custom
// extractor. Node only. The library reads the project's TypeScript as files, without its compiler or `node_modules`, as
// the built-in does.
import {readRequest, result} from '@githubnext/projections-sdk/extractor'
import {reportFailure} from './failure.ts'
import {defaults, extract, routesFailure, type Options, type Pipeline, type Routing} from './nestjs-routes/library.ts'

export * from './nestjs-routes/library.ts'

/**
 * Run a composition of nestjs-routes' stages as a custom extractor: read the request on stdin, extract, and write the
 * extraction to stdout, or the failure report. `compose` gets the definition's options and returns the stages; by
 * default, the built-in's. Like the built-in, it reads files alone and reports the subject's presence: a revision
 * without the files it names, or without a controller it discovers, is absent. As every custom command, it runs with
 * `--trust`; only the registered built-in doesn't need it.
 */
export async function run(compose: (options: Options) => Pipeline<Routing> = defaults): Promise<void> {
  try {
    const request = readRequest()
    result(await extract(request, compose))
  } catch (error) {
    // A failure the built-in understands reaches the runner in its words, as the built-in's do; any other is the SDK's.
    const failure = routesFailure(error)
    if (!failure) throw error
    await reportFailure({message: failure.message, summary: failure.summary, ...(failure.first ? {first: failure.first} : {})})
  }
}
