// Paths in the examined revision: repository-relative paths that never leave the repository, and files read without
// following a symlink, as the Rust SDK's `paths`, the Python SDK's `_paths` and the Go SDK's do.
import {closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, type Stats} from 'node:fs'
import {join} from 'node:path'
import {O_NOFOLLOW_ANY, READ_CHUNK_BYTES} from './constants.ts'

/** Whether `character` separates a path's segments: `\` only on Windows; elsewhere it is a character of a file's name. */
const separates = (character: string) => character === '/' || (process.platform === 'win32' && character === '\\')

/** `path`'s segments, split as `separates` splits them, without empty ones. */
const segments = (path: string) => path.split(process.platform === 'win32' ? /[\\/]/u : '/').filter(Boolean)

/** Whether `path` holds a NUL or starts at a root, or on Windows holds a `:` anywhere: a drive, or an alternate stream. */
const leavesAtOnce = (path: string) =>
  path.includes('\0') || (path !== '' && separates(path.charAt(0))) || (process.platform === 'win32' && path.includes(':'))

/**
 * `relative`, a path in the project `project` (repository-relative, `""` for the repository's root), as a
 * repository-relative `/`-separated path, joined lexically: `.` and empty segments drop, and each `..` climbs one
 * directory, out of the project if it must, but never out of the repository.
 */
export function repositoryPath(project: string, relative: string): string {
  const outside = () => new RangeError(`Path must stay within the repository: ${relative}`)
  if (leavesAtOnce(project) || leavesAtOnce(relative)) throw outside()
  const parts: string[] = []
  for (const part of [...segments(project), ...segments(relative)]) {
    if (part === '.') continue
    if (part === '..') {
      if (!parts.length) throw outside()
      parts.pop()
    } else parts.push(part)
  }
  return parts.join('/')
}

/**
 * Each declared scope's entries, normalized once per scope, by the scope itself: a request's scope is read for every
 * file it reads, and a request with another scope is another key.
 */
const scopeIndexes = new WeakMap<readonly string[], ReadonlySet<string>>()

/** `scope`'s entries, repository-relative, normalized. */
function scopeIndex(scope: readonly string[]): ReadonlySet<string> {
  const known = scopeIndexes.get(scope)
  if (known) return known
  const entries = new Set<string>()
  for (const entry of scope) {
    try {
      entries.add(repositoryPath('', entry))
    } catch {
      // An entry outside the repository holds nothing.
    }
  }
  scopeIndexes.set(scope, entries)
  return entries
}

/** Whether `normalized`, or a directory holding it, is one of `scope`'s entries (each repository-relative). */
export function inDeclaredScope(scope: readonly string[], normalized: string): boolean {
  const entries = scopeIndex(scope)
  const parts = normalized.split('/')
  return parts.some((_, index) => entries.has(parts.slice(0, index + 1).join('/')))
}

/**
 * Checks that `normalized` (repository-relative) names a file under `root` reached through directories alone: every
 * parent is a directory, none is a symlink, and the path itself exists and isn't one. `given` is the path as the
 * extractor gave it, which its errors name.
 */
export function beneath(root: string, normalized: string, given: string): void {
  if (!normalized) throw new Error(`Cannot access extractor input ${given}`)
  const parts = normalized.split('/')
  let cursor = root
  for (const [index, part] of parts.entries()) {
    cursor = join(cursor, part)
    let stat
    try {
      stat = lstatSync(cursor)
    } catch (error) {
      throw new Error(`Cannot access extractor input ${given}`, {cause: error})
    }
    if (stat.isSymbolicLink()) throw new Error(`Extractor input may not traverse symlinks: ${given}`)
    if (index + 1 < parts.length && !stat.isDirectory()) throw new Error(`Extractor input parent must be a directory: ${given}`)
  }
}

/** Whether `error` is the operating system refusing a link it was told not to follow. */
const refusedLink = (error: unknown) => error instanceof Error && 'code' in error && error.code === 'ELOOP'

/**
 * Opens `parts` below the directory `root` (already resolved) on Linux, as `openat` would: each folder relative to the
 * descriptor of the one before it, through `/proc/self/fd`, which names the folder opened rather than a path that could
 * change, and none of them, nor the file, through a link (`O_NOFOLLOW`). It fails closed where `/proc` can't be read.
 */
function openByDescriptors(root: string, parts: readonly string[]): number {
  const directory = constants.O_RDONLY | constants.O_DIRECTORY
  let folder = openSync(root, directory)
  try {
    for (const part of parts.slice(0, -1)) {
      let next: number
      try {
        next = openSync(`/proc/self/fd/${folder}/${part}`, directory | constants.O_NOFOLLOW)
      } catch (error) {
        // A folder that is a link now (the path was checked through directories alone) may be refused as no folder.
        if (error instanceof Error && 'code' in error && error.code === 'ENOTDIR') {
          throw Object.assign(new Error(`${part} is a link, not a folder`, {cause: error}), {code: 'ELOOP'})
        }
        throw error
      }
      closeSync(folder)
      folder = next
    }
    return openSync(`/proc/self/fd/${folder}/${parts.at(-1) ?? ''}`, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
  } finally {
    closeSync(folder)
  }
}

/**
 * Opens the file `parts` below `root` (already resolved) without following a link at any component, even one swapped in
 * after the path was checked: on macOS the kernel refuses one at any component (`O_NOFOLLOW_ANY`), and on Linux and
 * other systems each folder is opened relative to the last ({@link openByDescriptors}). Node can't open a file relative
 * to its folder on Windows, so there the path is checked again after the read ({@link recheckedOnWindows}): a link or
 * junction in the revision is refused, but one another process swaps in and out again while the file is opened isn't
 * caught. A definition that declares `extractor.linkFree` for Windows is read from the runner's copy instead, where no
 * link can be. Windows has no non-blocking open, nor FIFOs to swap in.
 */
function openWithoutLinks(root: string, parts: readonly string[]): number {
  if (process.platform === 'win32') return openSync(join(root, ...parts), constants.O_RDONLY)
  else if (process.platform === 'darwin') {
    // It covers the file itself too: macOS refuses it with O_NOFOLLOW.
    return openSync(join(root, ...parts), constants.O_RDONLY | constants.O_NONBLOCK | O_NOFOLLOW_ANY)
  } else return openByDescriptors(root, parts)
}

/**
 * On Windows, checks the path again once the file is read: every component still a directory and no link, and the path
 * still the file read. It narrows the time a junction swapped in could go unseen ({@link openWithoutLinks}); it can't
 * close it.
 */
function recheckedOnWindows(root: string, normalized: string, given: string, path: string, opened: Stats): void {
  if (process.platform !== 'win32') return
  beneath(root, normalized, given)
  const named = lstatSync(path)
  if (named.ino !== opened.ino || named.dev !== opened.dev) throw new Error(`Extractor input may not traverse symlinks: ${given}`)
}

/**
 * The bytes of the regular file `normalized` (repository-relative) under `root`, at most `limit`. The path is checked
 * through directories alone, then opened without following a link below the root, even one swapped in after the check
 * ({@link openWithoutLinks}), and must still name the very file opened. A FIFO swapped in for the file is
 * never waited on.
 */
export function readBeneath(root: string, normalized: string, given: string, limit: number): Uint8Array {
  beneath(root, normalized, given)
  // The root is opened as given, its own links followed when each read is made, and nothing below it is.
  const real = realpathSync(root)
  const parts = normalized.split('/')
  const path = join(real, ...parts)
  let descriptor: number
  try {
    descriptor = openWithoutLinks(real, parts)
  } catch (error) {
    if (refusedLink(error)) throw new Error(`Extractor input may not traverse symlinks: ${given}`, {cause: error})
    throw new Error(`Cannot open ${path}: ${error instanceof Error ? error.message : String(error)}`, {cause: error})
  }
  try {
    const opened = fstatSync(descriptor)
    if (!opened.isFile()) throw new Error(`Not a regular file: ${path}`)
    const named = lstatSync(path)
    if (named.ino !== opened.ino || named.dev !== opened.dev) throw new Error(`Extractor input may not traverse symlinks: ${given}`)
    if (opened.size > limit) throw new Error(`${path} exceeds ${limit} bytes`)
    // Read to the end, a byte past the bound at most: the file may grow while it is read.
    const bound = limit + 1
    const chunks: Buffer[] = []
    let length = 0
    while (length < bound) {
      const chunk = Buffer.alloc(Math.min(bound - length, Math.max(opened.size + 1 - length, READ_CHUNK_BYTES)))
      const read = readSync(descriptor, chunk, 0, chunk.length, null)
      if (read === 0) break
      chunks.push(chunk.subarray(0, read))
      length += read
    }
    if (length > limit) throw new Error(`${path} exceeded ${limit} bytes while reading`)
    recheckedOnWindows(root, normalized, given, path, opened)
    return Buffer.concat(chunks, length)
  } finally {
    closeSync(descriptor)
  }
}
