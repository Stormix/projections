// `dotnet test` failures on Microsoft.Testing.Platform: `failed Namespace.Class.Test (12ms)`, the assembly it ran
// from, the message, then its stack, whose first frame with a source line is where it failed (problems.ts reads the rest
// of a run's output).
import {dotnetTestBlockReach, dotnetTestMessageLines} from '../constants.ts'

/** A failed test: where it failed when its stack says, and its name and message. */
export interface DotnetTestFailure {
  file: string | undefined
  line: number | undefined
  message: string
}

/** The failure a `dotnet test` report starts at `lines[index]`, if one does, its file as `normalize` gives it. */
export function dotnetTestFailure(
  lines: readonly string[],
  index: number,
  normalize: (path: string) => string,
): DotnetTestFailure | undefined {
  const name = /^failed (.+) \((?:\d+(?:ms|[hms]) ?)+\)$/u.exec(lines[index] ?? '')?.[1]
  if (name === undefined) return undefined
  const block = lines.slice(index + 1, index + dotnetTestBlockReach)
  const end = block.findIndex(next => !next.startsWith(' '))
  const body = end >= 0 ? block.slice(0, end) : block
  const frames = body.filter(next => /^\s+at /u.test(next))
  const message = body
    .filter(next => !/^\s+at /u.test(next) && !/^ {2}from /u.test(next) && next.trim() !== 'Stack Trace:')
    .slice(0, dotnetTestMessageLines)
    .map(next => next.trim())
    .join(' ')
  const [, path, line] = frames.map(next => / in (.+?):(?:line )?(\d+)$/u.exec(next)).find(Boolean) ?? []
  if (path === undefined) return {file: undefined, line: undefined, message: `${name}: ${message || 'failed'}`}
  return {file: normalize(path), line: Number(line), message: `${name}: ${message || 'failed'}`}
}
