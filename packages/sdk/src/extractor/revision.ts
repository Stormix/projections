// The examined revision's own files: listed as the runner listed them, as Git lists a checkout, as a copy holds them, or
// from a commit's tree in Git objects; and each read, never through a symlink, only within the declared scope and only
// when it is one of those files, as every SDK reads one.
import {execFileSync} from 'node:child_process'
import {lstatSync, readFileSync, readdirSync} from 'node:fs'
import {isAbsolute, join} from 'node:path'
import type {ExtractorRequest} from '@githubnext/projections-schemas'
import {MAX_GIT_LISTING_BYTES} from './constants.ts'
import {say} from './messages.ts'
import {GIT_OBJECTS, GitObjects} from './objects.ts'
import {beneath, inDeclaredScope, readBeneath, repositoryPath} from './paths.ts'
import {withinDeclared} from './scope-glob.ts'

type Repository = ExtractorRequest['repository']

/** Files and symlinks under `directory`, `/`-separated and relative to it, without following symlinked directories. */
function walk(directory: string, prefix = ''): string[] {
  return readdirSync(directory, {withFileTypes: true}).flatMap(entry => {
    const name = `${prefix}${entry.name}`
    if (entry.isDirectory()) return walk(join(directory, entry.name), `${name}/`)
    else if (entry.isFile() || entry.isSymbolicLink()) return [name]
    else return []
  })
}

/** What Git lists in the checkout directory `directory`, relative to it: tracked files and untracked ones it doesn't ignore. */
function listed(directory: string): string[] {
  const output = execFileSync('git', ['-c', 'core.fsmonitor=false', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: directory,
    encoding: 'utf8',
    maxBuffer: MAX_GIT_LISTING_BYTES,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  // A tracked file deleted from the working tree is listed too, and a nested repository as `name/`.
  return output.split('\0').filter(name => {
    if (!name || name.endsWith('/')) return false
    try {
      const stat = lstatSync(join(directory, name))
      return stat.isFile() || stat.isSymbolicLink()
    } catch {
      return false
    }
  })
}

/** A revision's files when the runner gave no listing: a copy's walked, or Git's list of a checkout's. */
function unlistedFiles(mode: string | undefined, root: string): string[] {
  return mode === 'materialized' ? walk(root) : listed(root)
}

/** The revision's own files the runner listed in `file` (`repository.files.file`): a JSON array of paths. */
function listedBefore(file: string): string[] {
  const names: unknown = JSON.parse(readFileSync(file, 'utf8'))
  if (!Array.isArray(names) || !names.every(name => typeof name === 'string')) {
    throw new TypeError(say('fileListNotPaths', {file}))
  }
  return names
}

/** The paths among `names` that stay within the repository, normalized as reads name them. */
function normalized(names: readonly string[]): Set<string> {
  return new Set(
    names.flatMap(name => {
      try {
        return [repositoryPath('', name)]
      } catch {
        return []
      }
    }),
  )
}

/** The files of the revision a request examines, and their reads. */
export class Revision {
  readonly #repository: () => Repository
  readonly #root: () => string
  #objects: GitObjects | undefined
  #names: Set<string> | undefined
  #directories: Set<string> | undefined

  /** The revision `repository` gives, whose directory on disk `root` returns (or fails, without one). */
  constructor(repository: () => Repository, root: () => string) {
    this.#repository = repository
    this.#root = root
  }

  /** Whether the revision is a commit given as Git objects, with nothing on disk. */
  get objects(): boolean {
    return this.#repository().mode === GIT_OBJECTS
  }

  /**
   * The revision's own files, repository-relative, with the build outputs the definition declares: what `files()`
   * lists, before it narrows them to the project and the scope.
   */
  names(): string[] {
    const repository = this.#repository()
    const listing = repository.files?.file
    let own: string[]
    if (listing) own = listedBefore(listing)
    else if (this.objects) own = this.#gitObjects().files()
    else own = unlistedFiles(repository.mode, this.#root())
    return [...own, ...(repository.buildOutputs ?? [])]
  }

  /** The examined commit's Git objects, in `git-objects` mode (`repository.git`), opened once. */
  #gitObjects(): GitObjects {
    const git = this.#repository().git
    if (!git) throw new TypeError('A git-objects request names no repository.git')
    return (this.#objects ??= new GitObjects(git.directory, git.tree))
  }

  /** Whether `path` (repository-relative) is within the scope this revision's request holds, when it holds one. */
  #withinScope(path: string): boolean {
    const scope = this.#repository().scope
    return !scope || inDeclaredScope(scope, path)
  }

  /** `relative`, a path in the project `project`, as a repository-relative path within the declared scope. */
  #inScope(project: string, relative: string): string {
    const path = repositoryPath(project, relative)
    const scope = this.#repository().scope
    if (scope && !inDeclaredScope(scope, path)) {
      throw new RangeError(
        `The extractor read ${path}, outside its declared scope (${scope.join(', ')}); declare it in the definition's scope`,
      )
    }
    return path
  }

  /** The revision's own files, repository-relative and normalized, read once. */
  #listedNames(): Set<string> {
    return (this.#names ??= normalized(this.names()))
  }

  /** The folders holding the revision's own files within the declared scope, repository-relative, read once. */
  #listedDirectories(): Set<string> {
    if (!this.#directories) {
      this.#directories = new Set()
      const scope = this.#repository().scope
      for (const name of this.#listedNames()) {
        if (scope && !inDeclaredScope(scope, name)) continue
        for (let slash = name.indexOf('/'); slash >= 0; slash = name.indexOf('/', slash + 1)) this.#directories.add(name.slice(0, slash))
      }
    }
    return this.#directories
  }

  /** Whether `prefix` (repository-relative) is a link in the revision, never followed: in its tree, or on disk. */
  #isLink(prefix: string): boolean {
    if (this.objects) return this.#gitObjects().isLink(prefix)
    try {
      return lstatSync(join(this.#root(), ...prefix.split('/'))).isSymbolicLink()
    } catch {
      // Nothing there: no link on the way.
      return false
    }
  }

  /**
   * Refuses `path` (repository-relative) when a folder on its way is a symbolic link or junction, as the Rust SDK
   * refuses one: a link is never followed. A link at `path` itself is one of the revision's files, and isn't followed.
   */
  #noLinkOnTheWay(path: string, relative: string): void {
    for (let slash = path.indexOf('/'); slash >= 0; slash = path.indexOf('/', slash + 1)) {
      if (this.#isLink(path.slice(0, slash))) throw new Error(`Extractor input may not traverse symlinks: ${relative}`)
    }
  }

  /** Whether `relative`, a path in the project `project`, is a file or folder of the revision: see `Request.exists`. */
  exists(project: string, relative: string): boolean {
    const path = repositoryPath(project, relative)
    if (!path || path === project) return true
    // A path the declared scope's globs cover, which this revision's scope doesn't hold, is a file it doesn't have:
    // absent, as an anchor there is. Outside both, it is an error.
    const declared = this.#repository().declaredScope
    if (declared && !this.#withinScope(path) && withinDeclared(declared, path)) return false
    this.#inScope(project, relative)
    this.#noLinkOnTheWay(path, relative)
    return this.#listedNames().has(path) || this.#listedDirectories().has(path)
  }

  /** Whether `relative`, a path in the project `project`, is a folder of the revision: see `Request.isDir`. */
  isDir(project: string, relative: string): boolean {
    const path = repositoryPath(project, relative)
    if (!path) return true
    this.#noLinkOnTheWay(path, relative)
    // A link there is one of the revision's files, never followed: no folder, whatever the listing held below it.
    return !this.#isLink(path) && this.#listedDirectories().has(path)
  }

  /**
   * The runner's copy of the revision's files with no links in it (`repository.linkFree.root`), for a definition that
   * declares `extractor.linkFree` for this operating system: read there by path, which no link can redirect.
   */
  #linkFree(): string | undefined {
    const root = this.#repository().linkFree?.root
    if (root === undefined) return undefined
    if (!isAbsolute(root)) throw new TypeError(`The extractor request's repository.linkFree.root must be absolute, not ${root}`)
    return root
  }

  /** The bytes of `relative`, a file of the revision in the project `project`, at most `limit`: see `Request.readBytes`. */
  read(project: string, relative: string, limit: number): Uint8Array {
    const path = this.#inScope(project, relative)
    const copy = this.objects ? undefined : this.#linkFree()
    // A symlink is refused before the listing is read, so the refusal says why; Git objects refuse one when read, and
    // the runner's copy leaves every one out.
    if (!this.objects && !copy) beneath(this.#root(), path, relative)
    if (!this.#listedNames().has(path)) {
      throw new Error(`${path} is not a file of the examined revision (it doesn't exist, or Git ignores it)`)
    }
    if (this.objects) return this.#gitObjects().read(path, limit)
    return readBeneath(copy ?? this.#root(), path, relative, limit)
  }
}
