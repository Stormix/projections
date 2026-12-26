// The extractor process: what runs @githubnext/projections-prisma, or a team's extractor built on it, under Projections' custom
// extractor protocol. `@githubnext/projections-sdk/extractor`, which reads the request and writes the result, is the
// module the runner preloads into an extractor it runs with `node`.
import {fail, readRequest, result, type Pipeline} from '@githubnext/projections-sdk/extractor'
import type {Analysis} from './items.ts'
import {defaults, extract} from './pipeline.ts'
import {contractRequest, type Options} from './read.ts'

/**
 * Run a build as an extractor process: read the request on stdin, read (or, with `inputs.emit`, emit) the revision's
 * contract, and write the extraction to stdout. A failure exits nonzero, its first line on stdout's failure report and
 * all of it on stderr. `compose` gets the definition's options and returns the stages; by default, the package's.
 */
export async function run(compose: (options: Options) => Pipeline<Analysis> = defaults): Promise<void> {
  try {
    // The CLIs released before protocolVersion was a field result() takes reject it, so it's left to result().
    const {protocolVersion: _version, ...fields} = await extract(contractRequest(readRequest()), compose)
    result(fields)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const [summary = message] = message.split('\n', 1)
    if (summary !== message) process.stderr.write(`${message}\n`)
    fail(summary)
  }
}
