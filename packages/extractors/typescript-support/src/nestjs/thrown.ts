// Where in the repository an error the application threw was thrown, read from its stack, so a failure can say where
// without quoting what the error said.
import {existsSync, realpathSync} from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import type {Diagnostic} from '../report.ts'
import {slash, sourceFile, within} from './model.ts'

/** Where a frame starts: `at `, and `async ` for an awaited call. */
const FRAME_START = /^\s*at (?:async )?/u
/** A frame's place: its file, line and column. */
const PLACE = /^(.+):(\d+):(\d+)$/u
/** What separates a frame's function from its place, `name (place)`; a path can hold it too. */
const NAMED = ' ('
/** The helper's own directory: its frames are Projections', never the repository's. */
const HELPER = path.dirname(fileURLToPath(import.meta.url))

export type Place = Pick<Diagnostic, 'path' | 'line' | 'column'>

/**
 * The frames of `error`'s stack: what follows its message, which can hold text shaped like a frame. When the stack
 * doesn't end its message where the frames start (a library changed the message after the stack was made), none.
 */
function framesOf(error: Error): string[] {
  const stack = error.stack
  if (typeof stack !== 'string') return []
  if (!error.message) return stack.split('\n').slice(1)
  const start = stack.lastIndexOf(error.message)
  const frames = start === -1 ? undefined : stack.slice(start + error.message.length)
  if (frames === undefined || (frames !== '' && !frames.startsWith('\n'))) return []
  return frames.split('\n')
}

/**
 * Where a frame may say it is: `at place` and `at name (place)`, `async` or not. A path can hold ` (` too, so each
 * reading is a candidate: the whole frame first, then what follows each ` (`.
 */
function readings(frame: string): string[] {
  const start = FRAME_START.exec(frame)
  if (!start) return []
  const rest = frame.slice(start[0].length).trimEnd()
  const found = [rest]
  if (!rest.endsWith(')')) return found
  for (let index = rest.indexOf(NAMED); index !== -1; index = rest.indexOf(NAMED, index + 1)) {
    found.push(rest.slice(index + NAMED.length, -')'.length))
  }
  return found
}

/** The file a frame names, when it names one by an absolute path or a `file:` URL of this machine (not `node:`). */
function frameFile(location: string): string | undefined {
  if (!location.startsWith('file:')) {
    return path.isAbsolute(location) ? location : undefined
  }
  if (!URL.canParse(location)) return undefined
  const url = new URL(location)
  // A URL that names another host's file names none here.
  if (url.protocol === 'file:' && !url.host) return fileURLToPath(url)
  return undefined
}

/** Where `reading` places a frame in a file under one of `directories`, relative to it, if it does. */
function placed(reading: string, directories: readonly string[]): Place | undefined {
  const [, location = '', line, column] = PLACE.exec(reading) ?? []
  const file = frameFile(location)
  if (!file || within(HELPER, file) || !existsSync(file)) return undefined
  const directory = directories.find(candidate => within(candidate, file))
  if (directory === undefined) return undefined
  const relative = slash(path.relative(directory, file))
  // Node ran a TypeScript source compiled, without a source map, so the stack's line is the compiled code's.
  if (sourceFile.test(file)) return {path: relative}
  return {path: relative, line: Number(line), column: Number(column)}
}

/**
 * Where in the repository `error` was thrown: the first frame of its stack in a file under one of `directories` (the
 * revision and the checkout its packages are installed in), relative to it, skipping Node's own frames and the helper's.
 * A TypeScript source is named without a line. Nothing when the stack names no such file.
 */
export function thrownAt(error: unknown, directories: readonly string[]): Place {
  if (!(error instanceof Error)) return {}
  for (const frame of framesOf(error)) {
    for (const reading of readings(frame)) {
      const place = placed(reading, directories)
      if (place) return place
    }
  }
  return {}
}

/** `directories` as given and as their real paths, which Node names the files it loads by. */
export function withRealPaths(directories: readonly string[]): string[] {
  const real = (directory: string): string => {
    try {
      return realpathSync(directory)
    } catch {
      return directory
    }
  }
  return [...new Set(directories.flatMap(directory => [directory, real(directory)]))]
}
