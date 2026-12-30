// Swift's diagnostics as problems, for the `swift` gate and `swift test`: the compiler's, a Swift Testing issue's and a
// crash's, so a failed run says where, not only how its output ended.
import {readdirSync} from 'node:fs'
import {join} from 'node:path'
import {msbuildProblem} from './msbuild-problems.ts'
import type {Problem} from './problems.ts'

/** Directories a package's sources are never in: SwiftPM's build output and state. */
const unsearched = new Set(['.build', '.swiftpm'])

/**
 * The file in the package at `directory` (under `root`) whose path ends with `name`, absolute, as Swift Testing (a
 * file's name) and a fatal error (`Module/File.swift`) name it; `name` itself when none or more than one does.
 */
function located(name: string, root: string, directory: string): string {
  const found = filesUnder(join(root, directory)).filter(path => path === name || path.endsWith(`/${name}`))
  return found.length === 1 && found[0] !== undefined ? `${root}/${directory}/${found[0]}`.replaceAll('\\', '/') : name
}

/** The files under `base`, `/`-separated and relative to it, SwiftPM's output aside; none when it can't be read. */
function filesUnder(base: string): string[] {
  try {
    return readdirSync(base, {recursive: true, encoding: 'utf8'})
      .map(path => path.replaceAll('\\', '/'))
      .filter(path => !path.split('/').some(part => unsearched.has(part)))
  } catch {
    return []
  }
}

/**
 * A Swift diagnostic: the compiler's (`/repo/x/A.swift:12:5: error: message`), an issue Swift Testing recorded
 * (`✘ Test name() recorded an issue at ATests.swift:12:5: Expectation failed: …`), or a fatal error that stopped the
 * process (`Module/A.swift:12: Fatal error: message`). The last two name a file by its name or module, so it is found
 * in the package at `directory`.
 */
export function swiftProblem(line: string, root: string, directory: string): Problem | undefined {
  const compiled = /^(\S.*?\.swift):(\d+):\d+: error: (.+)$/u.exec(line)
  if (compiled?.[1] !== undefined && compiled[3] !== undefined) {
    return {file: compiled[1], line: Number(compiled[2]), message: `error: ${compiled[3]}`}
  }
  const issue = /^✘ Test (.+?) recorded an issue at (\S+?\.swift):(\d+):\d+: (.+)$/u.exec(line)
  if (issue?.[2] !== undefined && issue[4] !== undefined) {
    return {file: located(issue[2], root, directory), line: Number(issue[3]), message: `${issue[1]}: ${issue[4]}`}
  }
  const fatal = /^(\S+?\.swift):(\d+): Fatal error: (.*)$/u.exec(line)
  if (fatal?.[1] !== undefined && fatal[3] !== undefined) {
    return {file: located(fatal[1], root, directory), line: Number(fatal[2]), message: `Fatal error: ${fatal[3]}`}
  }
  return undefined
}

/**
 * A crash Swift's backtracer reported: its reason (`*** Program crashed: Bad pointer dereference at 0x0 ***`), named
 * against the package at `directory`, and each frame in the package's own sources
 * (`3 0x00007f… Tests.listsFiles() + 64 in ProjectionsExtractorTests at /repo/x/Tests/A.swift:12:5`), so a crash in a
 * parallel test run says where even when it leaves no issue behind.
 */
export function crashProblem(line: string, root: string, directory: string): Problem | undefined {
  const crashed = /^\*\*\* (Program crashed: .+?) \*\*\*$/u.exec(line.trim())
  if (crashed?.[1] !== undefined) {
    return {file: `${root}/${directory}`.replaceAll('\\', '/'), line: undefined, message: crashed[1]}
  }
  const frame = /^\d+(?: \[[^\]]+\])* +0x[0-9a-f]+ (.+?) in \S+ at (.+?\.swift):(\d+)(?::\d+)?$/u.exec(line.trim())
  const path = frame?.[2]?.replaceAll('\\', '/')
  if (frame?.[1] !== undefined && path?.includes(`/${directory}/`)) {
    return {file: path, line: Number(frame[3]), message: `crashed in ${frame[1]}`}
  }
  return undefined
}

/** A line MSBuild ({@link msbuildProblem}) or Swift ({@link swiftProblem}, {@link crashProblem}) wrote that names a problem and where. */
export function toolchainProblem(line: string, root: string, directory: string): Problem | undefined {
  return msbuildProblem(line) ?? swiftProblem(line, root, directory) ?? crashProblem(line, root, directory)
}
