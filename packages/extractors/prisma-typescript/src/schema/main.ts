// The Prisma 5–7 reader as an extractor process: what runs it, or a team's extractor built on it, under Projections'
// custom extractor protocol.
import {fail, readRequest, result, type Pipeline} from '@githubnext/projections-sdk/extractor'
import {extractSchema, schemaDefaults} from './pipeline.ts'
import {schemaRequest, type SchemaAnalysis, type SchemaOptions} from './read.ts'

/**
 * Run a build of the Prisma 5–7 reader as an extractor process: read the request on stdin, read the revision's schema
 * with the project's own Prisma, and write the extraction to stdout. A failure exits nonzero, its first line on
 * stdout's failure report and all of it on stderr. `compose` gets the definition's options and returns the pipeline;
 * by default, the reader's.
 */
export async function runSchema(compose: (options: SchemaOptions) => Pipeline<SchemaAnalysis> = schemaDefaults): Promise<void> {
  try {
    // The CLIs released before protocolVersion was a field result() takes reject it, so it's left to result().
    const {protocolVersion: _version, ...fields} = await extractSchema(schemaRequest(readRequest()), compose)
    result(fields)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const [summary = message] = message.split('\n', 1)
    if (summary !== message) process.stderr.write(`${message}\n`)
    fail(summary)
  }
}
