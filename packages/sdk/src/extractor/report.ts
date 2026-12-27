// What an extractor reports besides its extraction (docs/contracts/extractors.md#failures-and-warnings): `warn()`
// reports something about the examined revision without failing, written beside the extraction as one of its
// `warnings`; `fail()` ends the extractor with why it failed, as a failure report on stdout, so the runner names that
// rather than guessing from stderr. The Python module, Rust SDK and Go SDK report the same shapes.
import {LONE_SURROGATE, MAX_WARNINGS} from './constants.ts'
import {shown} from './log.ts'
import {PROTOCOL_VERSION} from './constants/contract.generated.ts'
import {failureSummary} from './failure.ts'
import {shared} from './shared.ts'
import {overBound, publish} from './publish.ts'
import {writeAll} from './stdout.ts'
import {described, isObject, quoted, say} from './messages.ts'

export {MAX_WARNINGS} from './constants.ts'
export {failureSummary, setSummaries} from './failure.ts'
export type {Summaries} from './failure.ts'

/**
 * A message about the examined revision, located where the extractor knows where: the file (relative to the project,
 * `/`-separated), the line and column (from 1) in it, and the tool's code for it (`TS2353`, `CS0246`).
 */
export interface Diagnostic {
  readonly message: string
  readonly path?: string | undefined
  readonly line?: number | undefined
  readonly column?: number | undefined
  readonly code?: string | undefined
}

const reported: Diagnostic[] = []

/** A diagnostic's optional text field, `name`, checked. */
function optionalText(label: string, name: string, field: unknown): string | undefined {
  if (field === undefined) return undefined
  if (typeof field !== 'string') throw new TypeError(say('diagnosticFieldNotString', {label, field: name, value: quoted(field)}))
  return field
}

/** A diagnostic's optional position field, `name` (a line or column, from 1), checked. */
function optionalPosition(label: string, name: string, field: unknown): number | undefined {
  if (field === undefined) return undefined
  if (typeof field !== 'number' || !Number.isInteger(field) || field < 1) {
    throw new TypeError(say('diagnosticFieldNotPositive', {label, field: name, value: quoted(field)}))
  }
  return field
}

/** `given` checked and without its unset fields: a message (a string is one), and a location and code if it has them. */
function diagnostic(given: Diagnostic | string, label: string): Diagnostic {
  const value: unknown = typeof given === 'string' ? {message: given} : given
  if (!isObject(value)) throw new TypeError(say('diagnosticNotObject', {label, kind: described(value)}))
  const {message} = value
  if (typeof message !== 'string' || !message.trim()) {
    throw new TypeError(say('diagnosticNeedsMessage', {label, message: quoted(message ?? null)}))
  }
  const path = optionalText(label, 'path', value.path)
  const line = optionalPosition(label, 'line', value.line)
  const column = optionalPosition(label, 'column', value.column)
  const code = optionalText(label, 'code', value.code)
  return {
    message,
    ...(path === undefined ? {} : {path}),
    ...(line === undefined ? {} : {line}),
    ...(column === undefined ? {} : {column}),
    ...(code === undefined ? {} : {code}),
  }
}

/** `src/app.ts:924 TS2353: Object literal …`: its location, its code and its message, as much of them as it has. */
export function diagnosticText({message, path, line, column, code}: Diagnostic): string {
  const location =
    path === undefined ? undefined : [path, line, line === undefined ? undefined : column].filter(part => part !== undefined).join(':')
  if (location !== undefined && code !== undefined) return `${location} ${code}: ${message}`
  if (location !== undefined) return `${location}: ${message}`
  if (code !== undefined) return `${code}: ${message}`
  return message
}

/**
 * Reports `warning` about the examined revision without failing: `result()` writes it beside the extraction, among
 * its `warnings`, which the runner records with the saved extraction's limitations; it is also written to stderr. A
 * string is a message without a location. At most {@link MAX_WARNINGS} are kept.
 */
export function warn(warning: Diagnostic | string): void {
  const checked = diagnostic(warning, 'A warning')
  process.stderr.write(`warning: ${diagnosticText(checked)}\n`)
  if (reported.length < MAX_WARNINGS) reported.push(checked)
}

/** The warnings reported so far, for `result()`. */
export const warnings = (): readonly Diagnostic[] => reported

/** Whether the run is exiting: an error now is an exit listener's, which mustn't keep the process alive. */
let exiting = false

/**
 * Ends the extractor because it failed for `summary`, the first error it found being `first` (a string is one without
 * a location): writes the failure report to stdout, with the warnings reported so far, and the failure to stderr, and
 * exits with status 1. The runner then names that error as the reason, rather than a line of stderr.
 */
export function fail(summary: string, first?: Diagnostic | string): never {
  if (typeof summary !== 'string' || !summary.trim()) {
    throw new TypeError(say('failNeedsSummary', {function: 'fail()', summary: quoted(summary)}))
  }
  const located = first === undefined ? undefined : diagnostic(first, 'The first error')
  const report = {
    protocolVersion: PROTOCOL_VERSION,
    failure: {summary, ...(located ? {first: located} : {})},
    ...(reported.length ? {warnings: reported} : {}),
  }
  // Written at once, unless stdout already holds its one document: the process exits next.
  if (shared.stdout === undefined) {
    publishReport(reportJson(report))
    shared.stdout = 'failure'
  }
  const stop = /[.!?:]$/u.test(summary) ? '' : '.'
  writeAll(2, `error: ${located ? `${summary}${stop} First: ${diagnosticText(located)}` : summary}\n`)
  exiting = true
  process.exit(1)
}

/**
 * `report` as JSON with every string in it well-formed, a lone surrogate (`'\ud800'`) U+FFFD: JSON writes one as an
 * escape the runner can't read, so the report would be lost.
 */
function reportJson(report: object): string {
  return JSON.stringify(report, (_key: string, value: unknown) =>
    typeof value === 'string' ? value.replace(LONE_SURROGATE, '\uFFFD') : value,
  )
}

/**
 * Publishes `text`, the extraction: one larger than the runner reads ends the extractor instead, with the failure
 * saying so in the shared words.
 */
export function publishExtraction(text: string): void {
  const over = overBound(text)
  if (over) fail(say('resultTooLarge', over))
  publish(text)
}

/**
 * Publishes `report`, a failure report, as far as it can: one that can't be published (its file unwritable, say) is
 * said on stderr, and the failure still ends the extractor with status 1 and its own error on stderr.
 */
function publishReport(report: string): void {
  try {
    publish(report)
  } catch (unpublished) {
    writeAll(2, `error: the failure report could not be published: ${shown(unpublished)}\n`)
  }
}

/** Whether stdout holds its one document: the extraction, or a failure report. */
export const stdoutTaken = (): boolean => shared.stdout !== undefined

/** Whether stdout holds the extraction, which any copy of the SDK wrote. */
export const extractionWritten = (): boolean => shared.stdout === 'extraction'

/** Records that `result()` wrote the extraction. */
export function wroteExtraction(): void {
  shared.stdout = 'extraction'
}

let reporting = false

/** Whether an uncaught error is ending the run: the first one's report stands. */
let ending = false

/** Exits with status 1 at once, without the exit listeners: one of them threw, or the exit they belong to has. */
function exitNow(): never {
  process.removeAllListeners('exit')
  process.exit(1)
}

/** Reports an uncaught error: a failure report on stdout, unless it holds its one document, and the whole error on stderr. */
function reportUncaught(error: unknown): void {
  const summary = failureSummary(error)
  if (shared.stdout === undefined) {
    const written = {protocolVersion: PROTOCOL_VERSION, failure: {summary}, ...(reported.length ? {warnings: reported} : {})}
    publishReport(reportJson(written))
    shared.stdout = 'failure'
  }
  // The whole thrown value, an error's causes included, for the log: the summary keeps only so much of it.
  writeAll(2, `error: ${summary}\n${shown(error)}\n`)
}

/**
 * Makes every error the extractor doesn't catch a failure report, as `fail()` writes one: its summary is only the SDK's
 * words (`failureSummary`: never a message, so report a reason you want shared with `fail()`), with the warnings reported
 * so far, on stdout, and the error, its stack and causes on stderr, the run's log, where the runner's summary points; then the extractor exits with status 1. Reading the request from stdin calls it, so the runner never has
 * to pick a line of stderr.
 */
export function reportFailures(): void {
  if (reporting) return
  reporting = true
  const end = (error: unknown): void => {
    // Another error while the first is reported: the first one's report stands, and its exit still runs.
    if (ending && !exiting) return
    // Failed, whatever happens while it reports.
    process.exitCode = 1
    const first = !ending
    ending = true
    if (first) reportUncaught(error)
    else writeAll(2, `${shown(error)}\n`)
    // A listener that throws while the process exits mustn't keep it alive, and no callback may run any more: the
    // report is out, so it exits now, without the listeners still to come.
    if (exiting) exitNow()
    // Once an exit is underway, however a listener earlier than the SDK's took it there, Node runs no next-tick
    // callback, a stream's included, though it still runs immediates: one that finds its tick never ran exits at once.
    let ticked = false
    process.nextTick(() => {
      ticked = true
    })
    setImmediate(() => {
      if (!ticked) exitNow()
    })
    // An extraction `result()` wrote may still be on its way through a pipe: exit once stdout has written it.
    process.stdout.write('', () => {
      exiting = true
      process.exit(1)
    })
  }
  // However the process exits, an error from then on is an exit listener's.
  process.prependListener('exit', () => {
    exiting = true
  })
  process.on('uncaughtException', end)
  process.on('unhandledRejection', end)
}
