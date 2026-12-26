// What the helper reports besides an extraction, in the extractor protocol's shapes
// (docs/contracts/extractors.md#failures-and-warnings): every failure, as a failure report on stdout, and
// warnings beside the extraction. The helper is bundled with nothing beside it, so it writes them itself, as the SDKs'
// `fail` and `warn` do; the Rust extractor that runs it passes both on.
import {MAX_FAILURE_SUMMARY_CHARS} from './constants.ts'

function failureSummary(message: string): string {
  const [line = ''] = message.split(/[\r\n\u2028\u2029]/u, 1)
  const text = line.trim() || 'The TypeScript helper failed without a message'
  const characters = Array.from(text)
  return characters.length > MAX_FAILURE_SUMMARY_CHARS ? `${characters.slice(0, MAX_FAILURE_SUMMARY_CHARS).join('')}\u2026` : text
}

/** A message about the examined revision, located where the helper knows where (relative to the project). */
export interface Diagnostic {
  readonly message: string
  readonly path?: string
  readonly line?: number
  readonly column?: number
  readonly code?: string
}

/**
 * A failure the helper understood: a summary and the first error it found, with the full explanation (every error and
 * what to do about them) as its message, which goes to stderr.
 */
export class ExtractorError extends Error {
  readonly summary: string
  readonly first: Diagnostic | undefined
  constructor(summary: string, first: Diagnostic | undefined, explanation: string, options?: ErrorOptions) {
    const bounded = failureSummary(summary)
    super(bounded === summary || summary === explanation ? explanation : `${summary}\n${explanation}`, options)
    this.name = 'ExtractorError'
    this.summary = bounded
    this.first = first
  }

  /** The failure report the helper writes to stdout before it exits. */
  report(): string {
    return JSON.stringify({protocolVersion: 0, failure: {summary: this.summary, ...(this.first ? {first: this.first} : {})}})
  }
}

/**
 * What the helper reports for `error`, whatever threw it: a failure it understood as it is, and any other (an entry
 * point it can't map to source, a configuration it can't read) summarized by its message's bounded first line.
 * Wrapping errors retain the cause's summary and diagnostic, adding their messages to the full explanation on stderr,
 * not the report's one-line summary.
 */
export function failureOf(error: unknown): ExtractorError {
  if (error instanceof ExtractorError) return error
  const contexts: string[] = []
  const seen = new Set<unknown>()
  let cause = error
  while (cause instanceof Error && !(cause instanceof ExtractorError) && cause.cause !== undefined && !seen.has(cause.cause)) {
    seen.add(cause)
    contexts.push(cause.message)
    cause = cause.cause
  }
  const explanation = cause instanceof Error ? cause.message : String(cause)
  const failure = cause instanceof ExtractorError ? cause : new ExtractorError(explanation, undefined, explanation, {cause})
  if (!contexts.length) return failure
  return new ExtractorError(failure.summary, failure.first, [...contexts, failure.message].join('\n'), {
    cause: error,
  })
}

/** An extraction with the warnings reported beside it, which the runner takes off before it reads the extraction. */
export type Warned<T> = T & {readonly warnings?: readonly Diagnostic[]}
