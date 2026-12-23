import {inspect} from 'node:util'
import {fail, log, readRequest, result, type BuiltExtraction, type Request} from '@githubnext/projections-sdk/extractor'
import {OptionsError} from '@githubnext/projections-sdk/extractor/options'
import {DrizzleError} from './failure.ts'

export async function runExtractor(extract: (request: Request) => Promise<BuiltExtraction>, invalidOptions: string): Promise<void> {
  const request = readRequest()
  try {
    result(await extract(request))
  } catch (error) {
    if (!(error instanceof DrizzleError || error instanceof OptionsError)) throw error
    log(inspect(error, {customInspect: false, depth: null, maxArrayLength: null, maxStringLength: null}))
    fail(error instanceof DrizzleError ? error.summary : invalidOptions)
  }
}
