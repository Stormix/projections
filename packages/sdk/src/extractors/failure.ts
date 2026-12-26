// How a built-in extractor library's `run` ends on a failure, as the built-in does.
import {fail} from '@githubnext/projections-sdk/extractor'

/** A failure as the TypeScript helper reports it: a bounded summary, its located first error and the full explanation. */
export interface Failure {
  readonly message: string
  readonly summary: string
  readonly first?: Parameters<typeof fail>[1]
}

/** Report `failure` to the runner: its summary in the failure report, and all of it on stderr. */
export async function reportFailure(failure: Failure): Promise<never> {
  if (failure.message !== failure.summary) {
    await new Promise<void>((resolve, reject) => {
      process.stderr.write(`${failure.message}\n`, writeError => {
        if (writeError) reject(writeError)
        else resolve()
      })
    })
  }
  return fail(failure.summary, failure.first)
}
