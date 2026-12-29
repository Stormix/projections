import {realpath, stat} from 'node:fs/promises'
import path from 'node:path'
import {parseJson} from './json/parse.js'
import {validateDefinition} from './json/definition.js'
import type {ExtractorRequest} from './types.js'
import {collectBuiltin} from './catalog.js'
import {DECIMAL, HELPER_CHECKOUT_ARGUMENT, MAX_REQUEST_BYTES, MINIMUM_NODE} from './constants.js'
import {onlyOption} from './options.js'
import {fileReaders, workerIds} from './ids.js'
import {record, strings} from './shared.js'
import {failureOf} from './report.js'
import {revisionFiles} from './listing.js'

/** What the helper fails with for a request it can't read. */
const INVALID_REQUEST = 'Invalid extractor worker request'

async function main(): Promise<void> {
  const major = Number.parseInt(process.versions.node, DECIMAL)
  if (!(major >= MINIMUM_NODE)) {
    throw new Error(
      `The Projections TypeScript helper requires Node.js ${MINIMUM_NODE} or newer; \`node\` on PATH is ${process.version}. Use the Node.js version the project's own build uses.`,
    )
  }
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of process.stdin) {
    const bytes = Buffer.from(chunk as Uint8Array)
    length += bytes.length
    if (length > MAX_REQUEST_BYTES) throw new Error('Extractor request exceeds 2 MiB')
    chunks.push(bytes)
  }
  const input = record(parseJson(Buffer.concat(chunks).toString('utf8')), 'Extractor request')
  if (input.protocolVersion !== 0) throw new Error('Unsupported extractor request protocol')
  const projection = record(input.projection, 'projection')
  const definition = validateDefinition(projection.definition)
  // The extractor comes from the invocation, as for every extractor process: a
  // definition may name it as a built-in or run it through a command.
  const extractor = workerIds.find(id => id === process.argv[2])
  if (extractor === undefined) throw new Error(`The Node extractor helper does not implement ${String(process.argv[2])}`)
  const repository = record(input.repository, 'repository')
  const revision = record(repository.revision, 'repository.revision')
  const capabilities = record(input.capabilities, 'capabilities')
  if (
    projection.id !== definition.id ||
    (repository.mode !== undefined &&
      repository.mode !== 'materialized' &&
      repository.mode !== 'in-place' &&
      repository.mode !== 'workspace' &&
      repository.mode !== 'git-objects') ||
    typeof revision.commit !== 'string' ||
    (revision.kind !== 'commit' && revision.kind !== 'working-tree') ||
    typeof revision.ref !== 'string' ||
    typeof revision.dirty !== 'boolean' ||
    typeof capabilities.trusted !== 'boolean' ||
    typeof capabilities.network !== 'boolean' ||
    (repository.project !== undefined &&
      (typeof repository.project !== 'string' || path.isAbsolute(repository.project) || repository.project.split(/[\\/]/u).includes('..')))
  ) {
    throw new Error(INVALID_REQUEST)
  }
  if (repository.scope !== undefined && !strings(repository.scope)) {
    throw new Error(INVALID_REQUEST)
  }
  const examined: ExtractorRequest['repository']['revision'] = {
    commit: revision.commit,
    kind: revision.kind,
    ref: revision.ref,
    dirty: revision.dirty,
  }
  let given: ExtractorRequest['repository']
  let files: string[]
  if (repository.mode === 'git-objects') {
    // A commit the runner gives as Git objects has no directory on disk: a built-in that reads it lists its tree and
    // reads its files through the request, as the SDK's request does, in the project and within the scope.
    const git = record(repository.git, 'repository.git')
    if (repository.root !== undefined || typeof git.directory !== 'string' || typeof git.tree !== 'string') {
      throw new Error(INVALID_REQUEST)
    }
    given = {
      mode: 'git-objects',
      git: {directory: git.directory, tree: git.tree},
      ...(repository.project ? {project: repository.project} : {}),
      ...(repository.scope ? {scope: repository.scope} : {}),
      revision: examined,
    }
    files = []
  } else if (typeof repository.root === 'string' && path.isAbsolute(repository.root)) {
    // The definition's project is the root the helper sees: its paths and inputs are relative to it.
    const root = repository.project ? path.join(repository.root, repository.project) : repository.root
    const mode = repository.mode ?? 'materialized'
    given = {mode, root, revision: examined}
    files = fileReaders.includes(extractor) ? [] : await revisionFiles(repository.root, root, mode)
  } else {
    throw new Error(INVALID_REQUEST)
  }
  const request: ExtractorRequest = {
    protocolVersion: 0,
    projection: {id: definition.id, definition},
    repository: given,
    capabilities: {trusted: capabilities.trusted, network: capabilities.network},
  }
  // The checkout whose installed packages a built-in that resolves them reads: none for a commit read from Git objects,
  // or under container isolation.
  const [checkout, ...after] = process.argv.slice(HELPER_CHECKOUT_ARGUMENT)
  const checkedOut = checkout !== undefined && !checkout.startsWith('--')
  const options = checkedOut ? after : process.argv.slice(HELPER_CHECKOUT_ARGUMENT)
  if (checkedOut && (!path.isAbsolute(checkout) || !(await stat(checkout)).isDirectory())) {
    throw new Error('Usage: extractor.mjs <extractor> [<absolute repository checkout>]')
  }
  const extraction = await collectBuiltin({
    extractor,
    input: request,
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- its envelope is checked above; the rest of it is the SDK's request's to check, as it reads it
    request: input as unknown as ExtractorRequest,
    files,
    ...(checkedOut ? {toolchain: {checkout: await realpath(checkout)}} : {}),
    only: onlyOption(options),
  })
  // Decoding, normalization and hashing belong solely to the native CLI's Engine.
  // Application code an extractor loads may leave timers or sockets open; the
  // extraction is complete once it is written.
  process.stdout.write(JSON.stringify(extraction), () => process.exit(0))
}

main().catch((error: unknown) => {
  // Loaded application code may hold the process open; the failure is final once reported.
  const failure = failureOf(error)
  // Its failure report goes on stdout, where the extractor reads it (an SDK's `fail`), whole before the process exits;
  // the full explanation goes to stderr.
  process.stdout.write(failure.report(), () => {
    process.stderr.write(`${failure.message}\n`, () => process.exit(1))
  })
})
