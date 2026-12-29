// The TypeScript files an extraction reads: those `inputs.sources` selects (files, folders or globs), or every TypeScript
// file outside tests, dependencies and build output.
import {MPEG_TS_PACKET_BYTES, MPEG_TS_PACKETS_CHECKED, MPEG_TS_SYNC_BYTE} from './constants.ts'
import {failing, RoutesFailure} from './failure.ts'
import {checkSources} from './options.ts'
import {trimEnd, withoutPrefixes} from './text.ts'

/** The files read without `inputs.sources`, as globs, outside `IGNORED` folders and test files. */
export const DISCOVERED: readonly string[] = ['**/*.ts', '**/*.mts', '**/*.cts']

/** Folders whose controllers describe no application of the repository's: dependencies, build output, tests, fixtures and examples. */
export const IGNORED: readonly string[] = [
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  'test',
  'tests',
  '__tests__',
  '__mocks__',
  'e2e',
  'fixtures',
  'examples',
  'vendor',
  'tmp',
]

/**
 * The extensions of controllers the scanner doesn't read: JSX, and JavaScript, which is often build output. A file named
 * as a controller with one of them is reported rather than skipped silently.
 */
export const UNSUPPORTED: readonly string[] = ['.tsx', '.jsx', '.js', '.mjs', '.cjs']

/** A path's file name. */
const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1)

/** Whether `path` is named as a controller (`orders.controller.tsx`) with an extension the scanner doesn't read. */
export function unsupported(path: string): boolean {
  const name = fileName(path)
  return UNSUPPORTED.some(extension => name.endsWith(extension) && name.slice(0, -extension.length).endsWith('.controller'))
}

/** Whether `path` is TypeScript source: `.ts`, `.mts` or `.cts`, not a declaration file. */
export function sourceFile(path: string): boolean {
  const name = fileName(path)
  return (
    ['.ts', '.mts', '.cts'].some(extension => name.endsWith(extension)) &&
    !['.d.ts', '.d.mts', '.d.cts'].some(extension => name.endsWith(extension))
  )
}

/** Why a `.ts` file that is a video segment isn't read, as `metadata.skipped` lists it. */
export const VIDEO_SEGMENT = 'an MPEG transport stream (video), not TypeScript'

/** Why another file named as TypeScript that isn't UTF-8 isn't read, as `metadata.skipped` lists it. */
export const NOT_UTF8 = 'not UTF-8 text, so not TypeScript source'

/** Why a file named as TypeScript whose `bytes` aren't UTF-8 isn't TypeScript source: `VIDEO_SEGMENT` or `NOT_UTF8`. */
export function notTypescript(bytes: Uint8Array): string {
  return videoSegment(bytes) ? VIDEO_SEGMENT : NOT_UTF8
}

/**
 * Whether `bytes` are an MPEG transport stream, which shares TypeScript's `.ts` extension: it holds at least one whole
 * packet, and each of its first `MPEG_TS_PACKETS_CHECKED` whole packets (or all of them, when there are fewer) starts with
 * the sync byte. A shorter file starting with `G` (`0x47`) is text, not a video.
 */
function videoSegment(bytes: Uint8Array): boolean {
  const packets = Math.min(Math.floor(bytes.length / MPEG_TS_PACKET_BYTES), MPEG_TS_PACKETS_CHECKED)
  if (!packets) return false
  return Array.from({length: packets}, (_, index) => bytes[index * MPEG_TS_PACKET_BYTES]).every(byte => byte === MPEG_TS_SYNC_BYTE)
}

/** Whether `path` is a test file: `*.spec.ts`, `*.test.ts`, `*.e2e-spec.ts`. */
export function testFile(path: string): boolean {
  const name = fileName(path)
  return ['.spec.', '.test.', '.e2e-spec.'].some(kind => name.includes(kind))
}

/** Whether `path` is under a folder `IGNORED` names. */
export function ignored(path: string): boolean {
  return path
    .split('/')
    .slice(0, -1)
    .some(folder => IGNORED.includes(folder))
}

/** Whether discovery reads `path`: TypeScript source outside tests and ignored folders. */
export function discovered(path: string): boolean {
  return sourceFile(path) && !testFile(path) && !ignored(path)
}

/** What the files stage reads the revision through: its files, and the anchors of the subject it checks. */
export interface Listed {
  /** The project's files. */
  files: () => string[]
  /** The project, relative to the repository's root. */
  readonly project: string
  subjectExists: (path: string) => boolean
  subjectMatches: (pattern: string, files?: readonly string[]) => boolean
  missingInput: (input: string) => void
  /** Whether `relative` is a file or folder of the revision, read lexically: it may leave the project, not the repository. */
  exists: (relative: string) => boolean
  /** Whether `relative`, read lexically, is a folder of the revision. */
  isDir: (relative: string) => boolean
  subjectFound: (anchor: string, exists: boolean) => void
}

/** Whether `selection` has a `.` or `..` segment, which only a lexical read resolves. */
const lexical = (selection: string) => selection.split('/').some(segment => segment === '.' || segment === '..')

/**
 * Whether the revision has the file or folder `trimmed` names, recorded as an anchor of the subject. One with `.` or
 * `..` segments is read lexically, as the Rust SDK's anchors read one: it may name a shared folder beside a nested
 * project, but never a path out of the repository, which fails as an anchor out of the project does.
 */
function present(revision: Listed, trimmed: string): boolean {
  if (!lexical(trimmed)) return revision.subjectExists(trimmed)
  let exists: boolean
  try {
    exists = revision.exists(trimmed)
  } catch (error) {
    // Out of the repository: the anchor's own refusal says so.
    if (error instanceof RangeError && error.message.startsWith('Path must stay within the repository')) revision.subjectExists(trimmed)
    throw error
  }
  revision.subjectFound(trimmed, exists)
  return exists
}

/** `pattern`, in the SDK's glob grammar: `*` within a segment, `**` across them, `**\/` any folders, `?` one character. */
export function globExpression(pattern: string): RegExp {
  let source = '^'
  for (let index = 0; index < pattern.length; index++) {
    const character = pattern.charAt(index)
    if (character === '*' && pattern[index + 1] === '*' && pattern[index + 2] === '/') {
      index += 2
      source += '(?:.*/)?'
    } else if (character === '*' && pattern[index + 1] === '*') {
      index++
      source += '.*'
    } else if (character === '*') source += '[^/]*'
    else if (character === '?') source += '[^/]'
    else source += character.replace(/[\\^$.*+?()[\]{}|/]/gu, '\\$&')
  }
  return new RegExp(`${source}$`, 'u')
}

/**
 * The files one selection names (a glob's matches, a folder's TypeScript files, or a file), and the controllers among
 * them in a language the scanner doesn't read.
 */
function selected(revision: Listed, files: readonly string[], selection: string): [string[], string[]] {
  const trimmed = trimEnd(withoutPrefixes(selection, './'), '/')
  if (!trimmed && !selection.startsWith('.')) {
    // Slashes alone (`/`) name no folder of the project: there is nothing to read there, though the project is there.
    revision.subjectExists('.')
    return [[], []]
  }
  return selectedPath(revision, files, trimmed || '.')
}

/** {@link selected} for `trimmed`, a selection without a leading `./` or a trailing `/`: `.` for the project itself. */
function selectedPath(revision: Listed, files: readonly string[], trimmed: string): [string[], string[]] {
  if (/[*?]/u.test(trimmed)) {
    if (!revision.subjectMatches(trimmed, files)) {
      // A declared one the revision lacks is a missing input even when another is there.
      revision.missingInput(trimmed)
      return [[], []]
    }
    const pattern = globExpression(trimmed)
    const matched = (keep: (file: string) => boolean) => files.filter(file => keep(file) && pattern.test(file))
    return [matched(sourceFile), matched(unsupported)]
  }
  // A revision without the file or folder (one before it was added) has nothing there.
  if (!present(revision, trimmed)) {
    revision.missingInput(trimmed)
    return [[], []]
  }
  // The project itself is a folder, though it holds no file yet.
  if (trimmed === '.' || revision.isDir(trimmed)) {
    const prefix = trimmed === '.' ? '' : `${trimmed}/`
    const within = files.filter(file => file.startsWith(prefix) && !testFile(file) && !ignored(file.slice(prefix.length)))
    return [within.filter(sourceFile), within.filter(unsupported)]
  }
  if (!sourceFile(trimmed)) {
    throw new RoutesFailure(
      "inputs.sources names a file that isn't TypeScript: name TypeScript files (.ts, .mts or .cts), their folders or globs",
      {message: 'It is not a TypeScript file (.ts, .mts or .cts)', path: trimmed},
    )
  }
  return [[trimmed], []]
}

/** UTF-8 byte order, as the revision's files sort. */
const byBytes = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b))

/** `paths` sorted, each once. */
const sortedOnce = (paths: readonly string[]) => [...new Set(paths)].toSorted(byBytes)

/**
 * The files to read, sorted, and the controllers in a language the scanner doesn't read, to report: those the
 * selections `sources` name (checked as `inputs.sources` is), else those discovery finds.
 */
export function select(revision: Listed, sources: readonly string[] | undefined): [string[], string[]] {
  if (sources) checkSources(sources)
  const files = revision.files()
  if (!sources) {
    const skipped = files.filter(file => !testFile(file) && !ignored(file) && unsupported(file))
    return [sortedOnce(files.filter(discovered)), sortedOnce(skipped)]
  }
  const chosen: string[] = []
  const skipped: string[] = []
  for (const selection of sources) {
    let read: [string[], string[]]
    try {
      read = selected(revision, files, selection)
    } catch (error) {
      throw failing("A source inputs.sources names can't be read: name a file, folder or glob within the project", undefined, error)
    }
    chosen.push(...read[0])
    skipped.push(...read[1])
  }
  return [sortedOnce(chosen), sortedOnce(skipped)]
}
