// The extractor request: `readRequest()` reads it from stdin and checks it is one this module speaks, and `request` is
// the request read the first time it is used, with accessors for what extractors usually read. The Python module
// (packages/cli/python/projections) does the same, with the same messages; the conformance fixtures in
// packages/schemas/fixtures/sdk/protocol.json hold both to it.
import {execFileSync} from 'node:child_process'
import {lstatSync, readFileSync, readdirSync} from 'node:fs'
import {join, sep} from 'node:path'
import {isatty} from 'node:tty'
import type {Definition, ExtractorRequest} from '@githubnext/projections-schemas'
import {quoted, say} from './messages.ts'
import {publishTo} from './publish.ts'
import {reportFailures} from './report.ts'
import {PROTOCOL_VERSION} from './result.ts'
import {anchorName, byBytes, globExpression, recordAnchor, requireInScope} from './subject.ts'
import {type TokenEstimate, estimateTokens} from './tokens.ts'
import {grantedVariables, maxToolOutput, toolEnvironment} from './tool-environment.ts'
import {type ToolOptions, type ToolOutput, runTool} from './tool-runner.ts'

/** The project's directory under `directory`, as Python's `os.path.join` makes it, so both helpers agree. */
function within(directory: string, project: string): string {
  if (!project) return directory
  const separated = directory.endsWith('/') || (sep === '\\' && directory.endsWith('\\'))
  return `${directory}${separated ? '' : sep}${project.split('/').join(sep)}`
}

/** Files and symlinks under `directory`, `/`-separated and relative to it, without following symlinked directories. */
function walk(directory: string, prefix = ''): string[] {
  return readdirSync(directory, {withFileTypes: true}).flatMap(entry => {
    const name = `${prefix}${entry.name}`
    if (entry.isDirectory()) return walk(join(directory, entry.name), `${name}/`)
    return entry.isFile() || entry.isSymbolicLink() ? [name] : []
  })
}

/** What Git lists in the checkout directory `directory`, relative to it: tracked files and untracked ones it doesn't ignore. */
function listed(directory: string): string[] {
  const output = execFileSync('git', ['-c', 'core.fsmonitor=false', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: directory,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024 * 1024,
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

/**
 * The extractor request: the protocol's JSON object, with accessors. `request.repository.root` and the rest of the
 * protocol still work; `JSON.stringify(request)` writes the request as it came.
 */
export class Request {
  readonly #read: () => ExtractorRequest
  #value: ExtractorRequest | undefined
  #files: string[] | undefined

  /** The request `value`; without one, the request on stdin, read the first time it is used. */
  constructor(value?: ExtractorRequest) {
    this.#value = value
    this.#read = () => readRequest().toJSON()
  }

  /** The request's JSON object. */
  toJSON(): ExtractorRequest {
    return (this.#value ??= this.#read())
  }

  /** The request as it may come: one built by hand can leave out any field, which the accessors answer for. */
  #given(): Partial<ExtractorRequest> {
    return this.toJSON()
  }

  /** `protocolVersion`: the extractor protocol's version. */
  get protocolVersion(): ExtractorRequest['protocolVersion'] {
    return this.toJSON().protocolVersion
  }

  /** `projection`: the projection's `id` and `definition`. */
  get projection(): ExtractorRequest['projection'] {
    return this.toJSON().projection
  }

  /** `repository`: where the examined revision is and what it is. */
  get repository(): ExtractorRequest['repository'] {
    return this.#given().repository ?? ({} as ExtractorRequest['repository'])
  }

  /** `capabilities`: whether the run is trusted and may use the network. */
  get capabilities(): ExtractorRequest['capabilities'] {
    return this.toJSON().capabilities
  }

  /** `generations`: the generation store's snapshot, when it holds values to reuse. */
  get generations(): ExtractorRequest['generations'] {
    return this.toJSON().generations
  }

  /** The definition's project, relative to the repository's root and `/`-separated; `""` for the root. */
  get project(): string {
    return this.repository.project ?? ''
  }

  /** The examined revision's root directory (`repository.root`). */
  get repositoryRoot(): string {
    const root = this.repository.root
    if (typeof root !== 'string' || !root) {
      throw new Error(say('noRoot'))
    }
    return root
  }

  /** The project's directory in the examined revision: read its files here, and give evidence relative to it. */
  get root(): string {
    return within(this.repositoryRoot, this.project)
  }

  /**
   * The project's files in the examined revision: project-relative, `/`-separated and in byte order, only those in
   * `repository.scope` when it declares one. They are the revision's own files, what Git lists for it (a commit's
   * tree; in the working tree, tracked files and untracked ones it doesn't ignore), and the build output the
   * definition declares (`repository.buildOutputs`), even where Git ignores it. The runner lists them before any
   * prepare step runs (`repository.files`), so they are the same in every workspace mode, and installed dependencies
   * and generated files are never among them, though they stay on disk to read by path. List the revision's files
   * with this rather than walking `root` or running `git ls-files` yourself, which fails in a copy.
   */
  files(): string[] {
    // Listed from the repository's root, so a revision from before a nested project existed has no files in it.
    const root = this.repositoryRoot
    const listing = this.repository.files?.file
    const own = listing ? listedBefore(listing) : unlistedFiles(this.repository.mode, root)
    const names = [...own, ...(this.repository.buildOutputs ?? [])]
    const scope = this.repository.scope
    const prefix = this.project ? `${this.project}/` : ''
    const inScope = (path: string): boolean => !scope || scope.some(entry => path === entry || path.startsWith(`${entry}/`))
    const files = names.filter(path => path.startsWith(prefix) && inScope(path)).map(path => path.slice(prefix.length))
    return [...new Set(files)].toSorted(byBytes)
  }

  /** `files()`, listed once for the subject checks. */
  #listing(): string[] {
    this.#files ??= this.files()
    return this.#files
  }

  /**
   * Whether `path`, an anchor of what the projection describes (its subject: a workflow, a manifest, a schema file),
   * is one of the project's `files()` or a folder holding some. `result()` reports the subject's `presence`: `absent`
   * when no anchor checked exists (the extraction must then have no items, and names those anchors in
   * `missingInputs`), else `present`, when anchors checked beside one that exists, such as a fallback location, aren't
   * missing. Don't check inputs whose absence leaves the subject in place this way.
   */
  subjectExists(path: string): boolean {
    const name = anchorName(path)
    requireInScope(name, this.project, this.repository)
    const files = this.#listing()
    const exists = !name || files.some(file => file === name || file.startsWith(`${name}/`))
    recordAnchor(name, exists)
    return exists
  }

  /**
   * `subjectExists()` for a glob anchor: whether `pattern` (`*` within a folder, `**` across folders, `?` one
   * character) matches one of the project's `files()`. One that matches none is a missing input when no anchor exists.
   * Like a path anchor, a pattern without a wildcard outside a declared scope is an error; one with a wildcard is
   * matched within the scope.
   */
  subjectMatches(pattern: string): boolean {
    const name = anchorName(pattern, {glob: true})
    requireInScope(name, this.project, this.repository, {glob: true})
    const files = this.#listing()
    const expression = globExpression(name)
    const matches = files.some(file => expression.test(file))
    recordAnchor(name, matches)
    return matches
  }

  /** The project's directory where its dependencies (`node_modules`, a virtualenv) are installed, if anywhere. */
  get checkout(): string | undefined {
    const checkout = this.repository.checkout
    return typeof checkout === 'string' && checkout ? within(checkout, this.project) : undefined
  }

  /**
   * The custom extractor's own cache directory for its projection (`cache.directory`, also `PROJECTIONS_EXTRACTOR_CACHE`):
   * kept across runs and revisions for what it builds and downloads, never its extractions. Absent for a built-in and
   * under container isolation.
   */
  get cacheDirectory(): string | undefined {
    const directory = this.toJSON().cache?.directory
    return typeof directory === 'string' && directory ? directory : undefined
  }

  /** The projection's ID. */
  get id(): string {
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- undefined without a projection, as Python's None
    return this.projection?.id
  }

  /** The projection's definition. */
  get definition(): Definition {
    return this.#given().projection?.definition ?? ({} as Definition)
  }

  /** The definition's `inputs`, or `{}`. */
  get inputs(): NonNullable<Definition['inputs']> {
    return this.definition.inputs ?? {}
  }

  /** Whether the run is trusted (`--trust`). */
  get trusted(): boolean {
    // The request isn't validated: without capabilities, or with anything but `true`, the run isn't trusted.
    const capabilities: unknown = this.toJSON().capabilities
    return typeof capabilities === 'object' && capabilities !== null && 'trusted' in capabilities && capabilities.trusted === true
  }

  /** Fails unless the run is trusted (`--trust`): call it immediately before running ecosystem tools or repository code. */
  requireTrust(): void {
    if (!this.trusted) {
      throw new Error(`${this.definition.id || 'Extractor'} executes ecosystem tools or repository code; review it and pass --trust.`)
    }
  }

  /**
   * The most a tool may write to stdout: what the extractor itself may write, the definition's `execution.maxOutputBytes`
   * (`DEFAULT_STDOUT` unless it says otherwise, never more than `MAX_STDOUT`).
   */
  get maxToolOutput(): number {
    return maxToolOutput(this.definition)
  }

  /** The names of the environment variables the definition grants its tools (`execution.environment`). */
  get grantedVariables(): string[] {
    return grantedVariables(this.definition)
  }

  /**
   * The environment a tool runs with: the base one (a UTF-8 locale, UTC, and `PATH`, `SystemRoot`, the temporary
   * directory and toolchain caches the runner gives the extractor, and on Windows its machine locations and user folder
   * stand-ins) plus each of `names` (by default the definition's grants) this process has, all with this process's values.
   */
  toolEnvironment(names: readonly string[] = this.grantedVariables): Record<string, string> {
    return toolEnvironment(names)
  }

  /**
   * Runs `tool` (a path, or a name found on `PATH`) with `args`, each passed as it is, never through a shell, and waits
   * for it: after checking trust (unless `requireTrust` is `false`), in the project's directory unless `cwd` names
   * another, with {@link Request.toolEnvironment} of the definition's grants and `environment` over them, and stdout
   * bounded by {@link Request.maxToolOutput}. When it fails it throws a `ToolError` (`ToolNotStartedError`,
   * `ToolFailedError`, `ToolOutputTooLargeError`), which a failure's summary says only in the SDK's words, led by your
   * `purpose`: `request.run('npm', ['ls', '--json'], {purpose: 'Reading the packages'})`.
   */
  run(tool: string, args: readonly string[] = [], options: ToolOptions = {}): ToolOutput {
    if (options.requireTrust ?? true) this.requireTrust()
    const extraction = this.maxToolOutput
    // The run's own cap, when it is lower than the extraction's and so the limit the tool is held to.
    const capped = options.maxStdout !== undefined && options.maxStdout < extraction
    const limit = capped ? options.maxStdout : extraction
    const extractionLimit = capped ? extraction : undefined
    const environment = {...this.toolEnvironment(), ...options.environment}
    const cwd = options.cwd ?? this.root
    return runTool(tool, args, {cwd, stdin: options.stdin, environment, limit, extractionLimit, purpose: options.purpose})
  }

  /**
   * Estimates how many tokens a language model counts in `text`, with the estimator version and family the
   * definition's `tokens` names (`family` overrides its family). A definition without `tokens` is an error: the version
   * is never implicit, so an extraction's estimates are the same in every release.
   */
  estimateTokens(text: string, {family}: {family?: string} = {}): TokenEstimate {
    const settings = this.definition.tokens
    if (!settings) {
      throw new Error(say('tokensNeedEstimator', {function: 'estimateTokens'}))
    }
    return estimateTokens(text, {estimator: settings.estimator, family: family ?? settings.family})
  }
}

/**
 * Reads the extractor request from the file descriptor `fd` (default: stdin) and returns it as a `Request`, failing
 * with a clear message when there is none, it isn't JSON or it speaks another protocol version.
 */
export function readRequest(fd = 0): Request {
  // An extractor reads its request from stdin; from there on, an error it doesn't catch is its failure report.
  if (fd === 0) reportFailures()
  if (isatty(fd)) {
    throw new Error(say('noRequest'))
  }
  let value: unknown
  try {
    value = JSON.parse(readFileSync(fd, 'utf8'))
  } catch (error) {
    throw new SyntaxError(say('requestNotJson', {error: (error as Error).message}), {cause: error})
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(say('requestNotObject'))
  }
  const version = (value as {protocolVersion?: unknown}).protocolVersion
  if (version !== PROTOCOL_VERSION) {
    throw new RangeError(
      version === undefined
        ? say('requestNoProtocolVersion', {protocolVersion: PROTOCOL_VERSION})
        : say('requestProtocolVersion', {version: quoted(version), protocolVersion: PROTOCOL_VERSION}),
    )
  }
  publishTo((value as {result?: unknown}).result)
  return new Request(value as ExtractorRequest)
}

/** The extractor request on stdin, read the first time it is used: `request.root`, `request.inputs`, … */
export const request: Request = new Request()
