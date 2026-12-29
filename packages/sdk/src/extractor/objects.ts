// The examined revision read from Git's object store, with nothing on disk (`repository.mode` `git-objects`): its tree
// listed with `git ls-tree` and its blobs read, on demand, with one `git cat-file --batch`, as the Rust SDK reads them
// (packages/extractors/sdk/src/source.rs) and the Python and Go SDKs do. A read is synchronous, as every read of the
// request is: a worker thread keeps the one `git cat-file --batch` running, and each read waits for its answer.
import {execFileSync} from 'node:child_process'
import {DEVICE_STEM, FIRST_PRINTABLE, MAX_GIT_LISTING_BYTES, MIN_OBJECT_ID_DIGITS, TREE_FIELDS} from './constants.ts'
import {Batch, git} from './objects-reader.ts'

/** The `repository.mode` in which the runner gives the revision as Git objects, with nothing on disk. */
export const GIT_OBJECTS = 'git-objects'

/** A symbolic link's mode in a Git tree: listed, as Git lists it, but never read. */
const SYMLINK = '120000'
/** The tree entries that are files: regular files, executables and symbolic links. A submodule's gitlink isn't one. */
const FILE_MODES = new Set(['100644', '100755', SYMLINK])
/** The characters Windows doesn't allow in a file's name. */
const WINDOWS_FORBIDDEN = new Set(['<', '>', ':', '"', '|', '?', '*', '\\'])
/** The device names Windows reserves, whatever their extension. */
const WINDOWS_RESERVED = new Set(['CON', 'PRN', 'AUX', 'NUL'])
/** The device names Windows reserves with a port's number after them. */
const WINDOWS_NUMBERED = new Set(['COM', 'LPT'])
/** The numbers a reserved port's name ends with. */
const WINDOWS_PORTS = new Set(['1', '2', '3', '4', '5', '6', '7', '8', '9', '\u00B9', '\u00B2', '\u00B3'])

/**
 * Whether Windows can't create the file `name`: a character it doesn't allow, a trailing dot or space, or a reserved
 * device name in one of its segments. The runner skips such paths there, and so does reading a Git tree.
 */
export function windowsCantName(name: string): boolean {
  return name.split('/').some(segment => {
    for (const character of segment) {
      if (WINDOWS_FORBIDDEN.has(character) || (character.codePointAt(0) ?? 0) < FIRST_PRINTABLE) return true
    }
    if (segment.endsWith('.') || segment.endsWith(' ')) return true
    const [first = ''] = segment.split('.')
    const stem = first.trimEnd().toUpperCase()
    const numbered = WINDOWS_NUMBERED.has(stem.slice(0, DEVICE_STEM)) && WINDOWS_PORTS.has(stem.slice(DEVICE_STEM))
    return WINDOWS_RESERVED.has(stem) || numbered
  })
}

/** Stops each reader a discarded tree's reads started, as the request that read them is let go. */
const readers = new FinalizationRegistry<Batch>(batch => {
  batch.close()
})

/** A tree entry that is a file: its mode and blob. */
interface Entry {
  mode: string
  blob: string
}

/**
 * A commit's tree in the Git directory `directory`: each file's mode and blob, listed when opened, and blobs read on
 * demand by one `git cat-file --batch`, one read at a time.
 */
export class GitObjects {
  readonly directory: string
  readonly tree: string
  readonly #entries: Map<string, Entry>
  #batch: Batch | undefined

  constructor(directory: unknown, tree: unknown) {
    if (typeof tree !== 'string' || tree.length < MIN_OBJECT_ID_DIGITS || !/^[0-9a-f]+$/iu.test(tree)) {
      throw new TypeError('repository.git.tree must be a Git object ID')
    }
    if (typeof directory !== 'string' || !directory) throw new TypeError('A git-objects request names no repository.git.directory')
    this.directory = directory
    this.tree = tree
    this.#entries = this.#listed()
  }

  /** Each file of the tree, by its repository-relative path. */
  #listed(): Map<string, Entry> {
    const {argv, env} = git(this.directory, ['ls-tree', '-r', '-z', '--full-tree', this.tree])
    let listing: Buffer
    try {
      listing = execFileSync('git', argv, {env, maxBuffer: MAX_GIT_LISTING_BYTES, stdio: ['ignore', 'pipe', 'pipe']})
    } catch (error) {
      const failed = typeof error === 'object' && error !== null ? error : {}
      const status = 'status' in failed ? failed.status : undefined
      if (typeof status === 'number') {
        // What Git wrote is the run's log, never the failure the extractor reports.
        if ('stderr' in failed && failed.stderr instanceof Uint8Array) process.stderr.write(failed.stderr)
        throw new Error(`git exited with exit code ${status}`, {cause: error})
      }
      throw new Error('Could not start git, which reading the revision needs', {cause: error})
    }
    let text: string
    try {
      text = new TextDecoder('utf-8', {fatal: true}).decode(listing)
    } catch {
      throw new Error('Git tree paths are not UTF-8')
    }
    const entries = new Map<string, Entry>()
    for (const line of text.split('\0')) {
      if (!line) continue
      const tab = line.indexOf('\t')
      const parts = line.slice(0, Math.max(tab, 0)).split(/\s+/u)
      if (tab < 0 || parts.length !== TREE_FIELDS) throw new Error('Invalid Git tree entry')
      const [mode = '', kind = '', blob = ''] = parts
      const name = line.slice(tab + 1)
      if (kind !== 'blob' || !FILE_MODES.has(mode) || (process.platform === 'win32' && windowsCantName(name))) continue
      entries.set(name, {mode, blob})
    }
    return entries
  }

  /** The tree's files, repository-relative, in byte order. */
  files(): string[] {
    return [...this.#entries.keys()].toSorted((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
  }

  /** Whether `relative` (repository-relative) is a symbolic link in the tree. */
  isLink(relative: string): boolean {
    return this.#entries.get(relative)?.mode === SYMLINK
  }

  /** The bytes of the regular file `relative` (repository-relative), at most `limit`; a symbolic link is refused. */
  read(relative: string, limit: number): Uint8Array {
    const entry = this.#entries.get(relative)
    if (!entry) throw new Error(`Cannot open extractor input ${relative}`)
    if (entry.mode === SYMLINK) throw new Error(`Not a regular file: ${relative}`)
    try {
      if (!this.#batch) {
        this.#batch = new Batch(this.directory, this.tree)
        readers.register(this, this.#batch, this)
      }
      return this.#batch.read(entry.blob, limit)
    } catch (error) {
      throw new Error(`Cannot read extractor input ${relative}: ${error instanceof Error ? error.message : String(error)}`, {cause: error})
    }
  }

  /** Stops the reader reads started, if any; a later read starts another. */
  close(): void {
    if (!this.#batch) return
    readers.unregister(this)
    this.#batch.close()
    this.#batch = undefined
  }
}
