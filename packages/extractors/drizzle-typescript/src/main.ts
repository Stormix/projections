import {inspect} from 'node:util'
import {fail, readRequest, result, type Extraction, type Request} from '@githubnext/projections-sdk/extractor'
import {OptionsError} from '@githubnext/projections-sdk/extractor/options'
import {DrizzleError} from './failure.ts'

export async function runExtractor(extract: (request: Request) => Promise<Extraction>, invalidOptions: string): Promise<void> {
  const request = readRequest()
  try {
    result(await extract(request))
  } catch (error) {
    if (!(error instanceof DrizzleError || error instanceof OptionsError)) throw error
    // fail() exits immediately, so finish writing the log first.
    const detail = inspect(error, {customInspect: false, depth: null, maxArrayLength: null, maxStringLength: null})
    await new Promise<void>((resolve, reject) => {
      process.stderr.write(`${detail}\n`, writeError => {
        if (writeError) reject(writeError)
        else resolve()
      })
    })
    fail(error instanceof DrizzleError ? error.summary : invalidOptions)
  }
}
