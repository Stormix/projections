import path from 'node:path'
import {lstat, readdir, readFile, realpath} from 'node:fs/promises'
import {containedIn, containedPath, type ExtractorContext} from '../shared.js'
import {withoutBom} from '../json/parse.js'
import {absent, code, slash} from './model.js'
import {MAX_INPUT_FILE_BYTES} from '../constants.js'

/**
 * The texts the compiler reads, loaded on demand from the examined revision.
 * The compiler asks for files and directories synchronously; what it asked for
 * and was not loaded yet is collected in `requested` and `requestedDirectories`
 * and loaded by `loadRequested` before the next resolution pass.
 */
export class SourceFiles {
  readonly texts = new Map<string, string>()
  readonly missing = new Set<string>()
  readonly requested = new Set<string>()
  readonly requestedDirectories = new Set<string>()
  readonly directoryCache = new Map<string, string[]>()
  // Paths reached through an in-repository symlink (a workspace package under
  // `node_modules`), to their real file. The compiler reads both, but its
  // `realpath` maps an alias to the real file, so each file is one source; aliases
  // are never program roots, tsconfig matches or packages.
  readonly aliases = new Map<string, string>()
  /** Directories that are themselves links (a workspace package under `node_modules`), to their real directory. */
  readonly linkedDirectories = new Map<string, string>()
  // Types of installed dependencies come from the checkout. A materialized
  // revision has no ignored `node_modules`, so a path under one that the revision
  // lacks is read, read-only, from the same place in the repository checkout,
  // following links only within the checkout. So is one under an entry the runner
  // lent the revision from the checkout (`lentEntry`). A link into a workspace package
  // (whose real path is outside every `node_modules`) maps back to that package in
  // the examined revision, so its source is the revision's, never the checkout's.
  private readonly checkout: string
  private readonly fromCheckout = new Map<string, boolean>()
  private readonly lent = new Map<string, boolean>()
  private listed: Set<string> | undefined

  private readonly context: ExtractorContext
  readonly root: string

  constructor(context: ExtractorContext, root: string) {
    this.context = context
    this.root = root
    this.checkout = context.toolchain.checkout
  }

  private async installedInCheckout(relative: string): Promise<boolean> {
    const segments = relative.split('/')
    const index = segments.indexOf('node_modules')
    if (index < 0 || this.checkout === this.root) return false
    const prefix = segments.slice(0, index + 1).join('/')
    // A workspace keeps ignored packages from earlier installs; only those the
    // revision itself lists are its own, the rest come from the checkout.
    if (this.context.input.repository.mode === 'workspace') {
      if (!this.listedModules().has(prefix)) return true
    } else if (await this.missingInRevision(prefix)) return true
    return this.lentEntry(segments, index)
  }

  private async missingInRevision(prefix: string): Promise<boolean> {
    const known = this.fromCheckout.get(prefix)
    if (known !== undefined) return known
    let missing = false
    try {
      await containedPath(this.context, prefix)
    } catch (error) {
      if (!absent(error)) throw error
      missing = true
    }
    this.fromCheckout.set(prefix, missing)
    return missing
  }

  /**
   * Whether the `node_modules` entry on the way to `segments` (`name` or `@scope/name` under the `node_modules` at
   * `index`) was lent to the revision from the checkout: the runner gives a copy the checkout's installed packages as
   * links in a `node_modules` of its own, each entry a link to the checkout's at the same path. Such an entry is read
   * as the checkout's, exactly as a revision without that `node_modules` reads it. Only a link that resolves to the
   * same real path as the checkout's own entry there counts, so reading through it reaches nothing the checkout's
   * entry doesn't; any other link that leaves the revision is still refused.
   */
  private async lentEntry(segments: string[], index: number): Promise<boolean> {
    const modules = segments.slice(0, index + 1)
    const [name, scoped] = segments.slice(index + 1)
    if (name === undefined) return false
    const candidates = [[...modules, name].join('/')]
    if (name.startsWith('@') && scoped !== undefined) candidates.push([...modules, name, scoped].join('/'))
    for (const entry of candidates) {
      let link: boolean
      try {
        link = (await lstat(path.join(this.root, entry))).isSymbolicLink()
      } catch (error) {
        if (!absent(error)) throw error
        return false
      }
      if (link) return this.resolvesToCheckout(entry)
    }
    return false
  }

  private async resolvesToCheckout(entry: string): Promise<boolean> {
    const known = this.lent.get(entry)
    if (known !== undefined) return known
    let same = false
    try {
      const revision = await realpath(path.join(this.root, entry))
      same = !this.within(revision) && revision === (await containedIn(this.checkout, entry))
    } catch (error) {
      if (!absent(error)) throw error
    }
    this.lent.set(entry, same)
    return same
  }

  /** The `node_modules` directories holding files the revision lists (committed packages). */
  private listedModules(): Set<string> {
    this.listed ??= new Set(
      this.context.files.flatMap(file => {
        const segments = file.split('/')
        const index = segments.indexOf('node_modules')
        return index < 0 ? [] : [segments.slice(0, index + 1).join('/')]
      }),
    )
    return this.listed
  }

  /** Where a root-relative path is read (`read`), and the path under the root it is known by (`key`). */
  async locate(relative: string): Promise<{key: string; read: string}> {
    if (!(await this.installedInCheckout(relative))) {
      const real = await containedPath(this.context, relative)
      return {key: real, read: real}
    }
    const real = await containedIn(this.checkout, relative)
    const offset = slash(path.relative(this.checkout, real))
    if (offset.split('/').includes('node_modules')) return {key: path.join(this.root, offset), read: real}
    const revision = await containedPath(this.context, offset)
    return {key: revision, read: revision}
  }

  within = (file: string): boolean => {
    const relative = path.relative(this.root, path.resolve(file))
    return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
  }

  private missingInput(file: string, cause?: unknown): Error {
    return new Error(`Missing TypeScript input: ${code(slash(path.relative(this.root, file)))}`, cause === undefined ? undefined : {cause})
  }

  async load(name: string, required = false): Promise<boolean> {
    const file = path.resolve(name)
    if (this.texts.has(file) || this.missing.has(file)) {
      if (required && this.missing.has(file)) throw this.missingInput(file)
      return false
    }
    if (!this.within(file)) {
      if (required) throw new Error(`TypeScript inputs must stay within the repository: ${code(file)}`)
      return false
    }
    try {
      return await this.read(file)
    } catch (error) {
      if (!absent(error)) throw error
      this.missing.add(file)
      if (!required) return false
      throw this.missingInput(file, error)
    }
  }

  private async read(file: string): Promise<boolean> {
    const relative = slash(path.relative(this.root, file))
    const {key, read} = await this.locate(relative)
    const stat = await lstat(read)
    if (!stat.isFile()) {
      this.missing.add(file)
      return false
    }
    if (stat.size > MAX_INPUT_FILE_BYTES) throw new Error(`Input must be a regular file under 32 MiB: ${code(relative)}`)
    // The compiler's own `sys.readFile` drops a byte order mark too, so manifests and sources read as `tsc` reads them.
    const text = this.texts.get(key) ?? withoutBom(await readFile(read, 'utf8'))
    this.texts.set(file, text)
    if (key !== file) {
      this.aliases.set(file, key)
      this.texts.set(key, text)
      await this.linkDirectory(path.dirname(file))
    }
    return true
  }

  /** Records where `directory` really is, when it resolves elsewhere: a linked file alone doesn't link its directory. */
  private async linkDirectory(directory: string): Promise<void> {
    if (this.linkedDirectories.has(directory) || !this.within(directory) || directory === this.root) return
    try {
      const {key} = await this.locate(slash(path.relative(this.root, directory)))
      this.linkedDirectories.set(directory, key)
    } catch (error) {
      if (!absent(error)) throw error
    }
  }

  /** Loads what the compiler asked for since the last call; reports whether anything new appeared. */
  async loadRequested(): Promise<boolean> {
    let changed = false
    for (const file of this.requested) changed = (await this.load(file)) || changed
    for (const directory of this.requestedDirectories) changed = (await this.loadDirectory(directory)) || changed
    this.clearRequests()
    return changed
  }

  private async loadDirectory(directory: string): Promise<boolean> {
    try {
      const guarded = (await this.locate(slash(path.relative(this.root, directory)))).read
      const children = (await readdir(guarded, {withFileTypes: true}))
        .filter(child => child.isDirectory() || child.isSymbolicLink())
        .map(child => child.name)
        .toSorted()
      this.directoryCache.set(directory, children)
      return children.length > 0
    } catch (error) {
      if (!absent(error)) throw error
      this.directoryCache.set(directory, [])
      return false
    }
  }

  clearRequests(): void {
    this.requested.clear()
    this.requestedDirectories.clear()
  }
}
