// The run's log: what an extractor writes there with `log()`, and an uncaught error as it shows it, all of it, its
// causes included, which a failure's summary points to.
import {format, inspect} from 'node:util'
import {MAX_FAILURE_CAUSES} from './constants.ts'
import {writeAll} from './stdout.ts'

/**
 * Writes `args` to stderr, the run's log, formatted as `console.log` formats them, on a line of their own. The way to
 * write diagnostics: stdout isn't the extraction's any more, but stderr is always the log. A warning that should be
 * shown with the projection is `warn()`'s, which reports it in the extraction.
 */
export function log(...args: unknown[]): void {
  writeAll(2, `${format(...args)}\n`)
}

/**
 * A thrown value as the log shows it, or nothing when showing it throws: whole, every cause however deep and every
 * string however long, so a URL isn't cut before the `@host` the runner's redaction needs to find its password.
 */
export function shown(thrown: unknown): string {
  try {
    // An error's own inspector could hide, or throw away, what it says.
    const text = inspect(thrown, {customInspect: false, depth: Infinity, maxArrayLength: Infinity, maxStringLength: Infinity})
    // Inspection can render a placeholder rather than throw: what it left out follows it.
    if (text) return messages(thrown).every(message => text.includes(message)) ? text : `${text}\n${said(thrown)}`
  } catch {
    // What can still be read follows.
  }
  return said(thrown)
}

/** What `thrown` and its causes say, each read guarded: its stack, else its message, else its text. */
function said(thrown: unknown): string {
  return chain(thrown).map(textOf).filter(Boolean).join('\n[cause] ')
}

/** The readable messages of `thrown` and its causes, each read guarded. */
function messages(thrown: unknown): string[] {
  return chain(thrown)
    .map(value => property(value, 'message'))
    .filter((message): message is string => typeof message === 'string' && message !== '')
}

/** `thrown` and its causes, as deep as the log follows them, each once. */
function chain(thrown: unknown): unknown[] {
  const values: unknown[] = []
  let at = thrown
  while (at !== undefined && at !== null && values.length < MAX_FAILURE_CAUSES && !values.includes(at)) {
    values.push(at)
    at = property(at, 'cause')
  }
  return values
}

/** `value`'s property `key`, or nothing when reading it throws. */
function property(value: unknown, key: string): unknown {
  try {
    return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined
  } catch {
    return undefined
  }
}

/** What one thrown value says for the log: its stack, else its message, else its text. */
function textOf(value: unknown): string {
  const stack = property(value, 'stack')
  const message = property(value, 'message')
  const read = typeof message === 'string' ? message : ''
  // A stack is written once: a message set since is not in it.
  if (typeof stack === 'string' && stack) return stack.includes(read) ? stack : `${read}\n${stack}`
  if (read) return read
  try {
    return String(value)
  } catch {
    return ''
  }
}
