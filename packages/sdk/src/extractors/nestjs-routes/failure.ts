// nestjs-routes' failures, as it reports them: a summary in its own words of what went wrong and what to do, and the
// error itself as the first error's message, which stays in the run's log (.decisions/0034-failure-summaries-are-the-sdks-words.md).
import type {Diagnostic} from '@githubnext/projections-sdk/extractor'

/** A failure nestjs-routes understood: its summary, and the first error, located where it is known. */
export class RoutesFailure extends Error {
  /** What went wrong and what to do, in the built-in's own words. */
  readonly summary: string
  /** The first error, located where it is known. */
  readonly first: Diagnostic | undefined

  constructor(summary: string, first?: Diagnostic, options?: ErrorOptions) {
    const stop = /[.!?:]$/u.test(summary) ? '' : '.'
    const located = first?.path === undefined ? first?.message : `${first.path}: ${first.message}`
    super(located === undefined ? summary : `${summary}${stop} First: ${located}`, options)
    this.name = 'RoutesFailure'
    this.summary = summary
    this.first = first
  }
}

/** The failure `error` is, or one of its causes is, when nestjs-routes reported one. */
export function routesFailure(error: unknown): RoutesFailure | undefined {
  const seen = new Set<unknown>()
  for (let cause = error; cause instanceof Error && !seen.has(cause); cause = cause.cause) {
    if (cause instanceof RoutesFailure) return cause
    seen.add(cause)
  }
  return undefined
}

/** What `error` and its causes say, joined as the Rust built-in wrote its chain. */
export function chain(error: unknown): string {
  const messages: string[] = []
  const seen = new Set<unknown>()
  let cause = error
  for (; cause instanceof Error && !seen.has(cause); cause = cause.cause) {
    seen.add(cause)
    messages.push(cause.message)
  }
  // eslint-disable-next-line @typescript-eslint/no-base-to-string -- a thrown value that isn't an Error is said as JavaScript says it, as the Rust built-in's chain did
  if (cause !== undefined && !(cause instanceof Error)) messages.push(String(cause))
  return messages.join(': ')
}

/**
 * `error` reported as failing for `summary`, its own text the first error's message, at `path` when it names one. An
 * error that already reports a failure is kept, so the more precise summary wins.
 */
export function failing(summary: string, path: string | undefined, error: unknown): RoutesFailure {
  const reported = routesFailure(error)
  if (reported) return reported
  const first: Diagnostic = path === undefined ? {message: chain(error)} : {message: chain(error), path}
  return new RoutesFailure(summary, first, {cause: error})
}
