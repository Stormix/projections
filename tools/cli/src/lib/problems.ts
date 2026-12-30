// Turning tool output into `{file, line, message}` problems: TypeScript, ESLint, oxfmt, rustc/clippy, rustfmt, cargo
// test, node:test, dotnet test, the repository's check scripts, and a generic `path:line` fallback.
import {dotnetTestFailure} from './dotnet-test-problems.ts'
import {nodeTestFailure} from './node-test-problems.ts'
import {posix} from './repo.ts'
import {panicMessageReach, problemMessageLength, rustcLocationReach, tailLines, tailLineWidth} from '../constants.ts'
import {arrayOf, isNumber, isString, optional, parseJson, shape} from './guards.ts'
import {toolchainProblem} from './swift-problems.ts'

/** An ESLint stylish error line, `  12:5  error  message  rule`: the message ends where the last run of 2+ spaces starts. */
function stylishError(line: string): {line: number; message: string; rule: string} | undefined {
  const row = /^\s+(\d+):\d+\s+error\s(.*)$/u.exec(line)
  if (!row) return undefined
  const rest = (row[2] ?? '').trimStart()
  const rule = /\s{2,}([\w@/-]+)$/u.exec(rest)
  if (!rule || rule.index === 0) return undefined
  return {line: Number(row[1]), message: rest.slice(0, rule.index), rule: rule[1] ?? ''}
}

export interface Problem {
  file: string | undefined
  line: number | undefined
  message: string
}

// eslint-disable-next-line no-control-regex -- ANSI escape sequences start with ESC.
const ansi = /\x1b\[[0-9;]*[A-Za-z]/gu

/** `output` without ANSI escape sequences, its lines ending in LF: text for line-anchored patterns to read. */
export function plain(output: string): string {
  return output.replaceAll(ansi, '').replaceAll('\r\n', '\n')
}

/** Paths relative to the workspace root: strips the root, `file://` and a workspace directory prefix. */
export function normalizePath(path: string, root: string, cwd = ''): string {
  let normalized = path.replace(/^file:\/\//u, '').trim()
  const rootPrefix = `${posix(root)}/`
  normalized = posix(normalized)
  if (normalized.startsWith(rootPrefix)) return normalized.slice(rootPrefix.length)
  if (normalized.startsWith('/')) return normalized
  return cwd ? `${cwd}/${normalized.replace(/^\.\//u, '')}` : normalized.replace(/^\.\//u, '')
}

/** A `path`, `line` and `message` match's groups, in that order; undefined without a match. */
function fileLineMessage(match: RegExpExecArray | null): {file: string; line: number; message: string} | undefined {
  const [, file, line, message] = match ?? []
  return file === undefined || message === undefined ? undefined : {file, line: Number(line), message}
}

function push(problems: Problem[], seen: Set<string>, problem: Problem) {
  const key = `${problem.file}:${problem.line}:${problem.message}`
  if (seen.has(key)) return
  seen.add(key)
  problems.push({...problem, message: problem.message.trim().slice(0, problemMessageLength)})
}

/** Every problem found in `output`, in order and deduplicated. `cwd` is the directory relative paths start from. */
export function parseProblems(output: string, root: string, cwd = ''): Problem[] {
  const problems: Problem[] = []
  const seen = new Set<string>()
  const lines = output.replaceAll(ansi, '').replaceAll('\r\n', '\n').split('\n')
  // npm prints `> @scope/name@0.0.0 build` and then runs in that workspace; tsc paths are relative to it.
  let directory = cwd
  let eslintFile: string | undefined
  for (const [index, line] of lines.entries()) {
    const workspace = /^npm (?:error|ERR!) path (.+)$/u.exec(line)?.[1]
    if (workspace !== undefined) directory = normalizePath(workspace, root)
    // TypeScript: src/a.ts(12,5): error TS2322: message
    let match = /^(.+?)\((\d+),\d+\): error (TS\d+: .+)$/u.exec(line)
    let located = fileLineMessage(match)
    if (located) {
      push(problems, seen, {file: normalizePath(located.file, root, directory), line: located.line, message: located.message})
      continue
    }
    const built = toolchainProblem(line, root, directory)
    if (built?.file !== undefined) {
      push(problems, seen, {...built, file: normalizePath(built.file, root, directory)})
      continue
    }
    // TypeScript (pretty) and vite/esbuild: src/a.ts:12:5 - error TS2322: message
    match = /^(.+?\.[cm]?[jt]sx?):(\d+):\d+ - error (TS\d+: .+)$/u.exec(line)
    located = fileLineMessage(match)
    if (located) {
      push(problems, seen, {file: normalizePath(located.file, root, directory), line: located.line, message: located.message})
      continue
    }
    // rustc and clippy: error[E0308]: message / warning: message, then `  --> path:line:col`
    match = /^(error|warning)(\[[^\]]+\])?: (.+)$/u.exec(line)
    if (match && !/^(?:error|warning): (?:could not compile|aborting|build failed|\d+ warnings? emitted|unused manifest key)/u.test(line)) {
      const location = lines.slice(index + 1, index + rustcLocationReach).find(next => /^\s+--> /u.test(next))
      const at = location ? /--> (.+?):(\d+):\d+/u.exec(location) : null
      const file = at?.[1]
      if (at && file !== undefined) {
        push(problems, seen, {
          file: normalizePath(file, root),
          line: Number(at[2]),
          message: `${match[1]}${match[2] ?? ''}: ${match[3]}`,
        })
        continue
      }
    }
    // clippy/rustc --message-format short: path:line:col: error: message
    match = /^([\w./-]+\.rs):(\d+):\d+: (error|warning)(?:\[[^\]]+\])?: (.+)$/u.exec(line)
    if (match?.[1] !== undefined) {
      push(problems, seen, {file: normalizePath(match[1], root), line: Number(match[2]), message: `${match[3]}: ${match[4]}`})
      continue
    }
    // rustfmt --check: Diff in /abs/path.rs:12: (or "at line 12:")
    match = /^Diff in (.+?\.rs)(?::(\d+)| at line (\d+)):?$/u.exec(line)
    if (match?.[1] !== undefined) {
      push(problems, seen, {
        file: normalizePath(match[1], root),
        line: Number(match[2] ?? match[3]),
        message: 'not formatted (cargo fmt)',
      })
      continue
    }
    // cargo test: thread 'name' panicked at path.rs:12:5: then the message on the next line(s)
    match = /^thread '(.+?)' panicked at (.+?\.rs):(\d+):\d+:?$/u.exec(line)
    if (match?.[2] !== undefined) {
      const message = lines
        .slice(index + 1, index + panicMessageReach)
        .filter(next => next !== '' && !next.startsWith('note:') && !next.startsWith('stack backtrace'))
        .join(' ')
      push(problems, seen, {file: normalizePath(match[2], root), line: Number(match[3]), message: `${match[1]}: ${message}`})
      continue
    }
    const failure = nodeTestFailure(lines, index)
    if (failure) {
      push(problems, seen, {
        file: normalizePath(failure.path, root, failure.fromDirectory ? directory : ''),
        line: failure.line,
        message: failure.message,
      })
      continue
    }
    const dotnet = dotnetTestFailure(lines, index, path => normalizePath(path, root))
    if (dotnet) {
      push(problems, seen, dotnet)
      continue
    }
    // ESLint stylish: a path line, then `  12:5  error  message  rule`
    if (/^\/.+\.[cm]?[jt]sx?$/u.test(line) || /^[\w@.-]+(?:\/[\w@.-]+)+\.[cm]?[jt]sx?$/u.test(line)) {
      eslintFile = normalizePath(line, root, directory)
      continue
    }
    const stylish = eslintFile === undefined ? undefined : stylishError(line)
    if (eslintFile !== undefined && stylish) {
      push(problems, seen, {file: eslintFile, line: stylish.line, message: `${stylish.message} (${stylish.rule})`})
      continue
    }
    // check-boundaries and similar: path:line: message, or path: message
    located = fileLineMessage(/^([\w@.-]+(?:\/[\w@.-]+)+\.\w+):(\d+): (.+)$/u.exec(line))
    if (located) {
      push(problems, seen, {file: normalizePath(located.file, root, directory), line: located.line, message: located.message})
      continue
    }
    const [, path, text] = /^([\w@.-]+(?:\/[\w@.-]+)+\.\w+): (.+)$/u.exec(line) ?? []
    if (path !== undefined && text !== undefined && !/^https?:/u.test(line)) {
      push(problems, seen, {file: normalizePath(path, root, directory), line: undefined, message: text})
      continue
    }
  }
  return problems
}

/** oxfmt --check lists unformatted files, one per line (with or without a leading marker). */
export function parseFormatCheck(output: string, root: string): Problem[] {
  const problems: Problem[] = []
  for (const raw of output.replaceAll(ansi, '').split('\n')) {
    const line = raw.trim().replace(/^[✗×x!-]\s+/u, '')
    if (/^[\w@.-]+(?:\/[\w@.-]+)*\.\w+(?: \(\d+ms\))?$/u.test(line) && !/^Finished|^Checking/u.test(line)) {
      problems.push({file: normalizePath(line.replace(/ \(\d+ms\)$/u, ''), root), line: undefined, message: 'not formatted (oxfmt)'})
    }
  }
  return problems
}

/** A Considered standard's or variance's bounds. */
const isBounds = shape({max: optional(isNumber), min: optional(isNumber)})
const isConsideredReport = shape({
  violations: optional(arrayOf(shape({subject: isString, metric: isString, actual: isNumber, standard: isBounds}))),
  // Added by tools/scripts/considered.mjs: variances above their file's actual value, or that no longer apply.
  stale: optional(arrayOf(shape({subject: isString, metric: isString, actual: optional(isNumber), approved: isBounds}))),
})

/**
 * Considered's `check --json` report: one problem per violation and per variance above its file's actual value
 * (warnings don't fail).
 */
export function parseConsidered(output: string): Problem[] {
  const start = output.indexOf('{')
  const end = output.lastIndexOf('}')
  if (start < 0 || end < start) return []
  let report
  try {
    report = parseJson(output.slice(start, end + 1), isConsideredReport, "Considered's report")
  } catch {
    return []
  }
  const lower = 'node tools/scripts/considered.mjs lower'
  return [
    ...(report.violations ?? []).map(violation => ({
      file: violation.subject,
      line: undefined,
      message:
        violation.standard.max === undefined
          ? `${violation.metric} is ${violation.actual}, under the minimum of ${violation.standard.min}`
          : `${violation.metric} is ${violation.actual}, over the maximum of ${violation.standard.max}`,
    })),
    ...(report.stale ?? []).map(variance => ({
      file: variance.subject,
      line: undefined,
      message:
        variance.actual === undefined
          ? `its ${variance.metric} variance no longer applies; remove it with ${lower}`
          : `${variance.metric} is ${variance.actual}, but its variance allows ${variance.approved.max ?? variance.approved.min}; step it down with ${lower}`,
    })),
  ]
}

/** The reference docs check lists stale pages indented under a heading. */
export function parseStalePages(output: string): Problem[] {
  const start = output.indexOf('Generated reference pages are stale:')
  if (start < 0) return []
  return output
    .slice(start)
    .split('\n')
    .slice(1)
    .filter(line => /^ {2}\S/u.test(line))
    .map(line => ({
      file: line.trim().replace(/ \(no longer generated\)$/u, ''),
      line: 1,
      message: line.includes('no longer generated') ? 'no longer generated' : 'stale',
    }))
}

/** The last `count` non-empty lines, for failures nothing could be parsed from. */
export function tail(output: string, count = tailLines): string[] {
  return output
    .replaceAll(ansi, '')
    .split('\n')
    .map(line => line.trimEnd())
    .filter(line => line.trim())
    .slice(-count)
    .map(line => (line.length > tailLineWidth ? `${line.slice(0, tailLineWidth - 1)}…` : line))
}
