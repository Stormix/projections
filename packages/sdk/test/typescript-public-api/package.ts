// A synthetic package written to a temporary directory and extracted as the built-in extracts it, for the tests.
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import type {TestContext} from 'node:test'
import {fileURLToPath} from 'node:url'
import {
  analyze,
  type ApiStage,
  build,
  defaults,
  type Extraction,
  type ExtractorContext,
  printed,
  TYPESCRIPT_PUBLIC_API,
} from '@githubnext/projections-sdk/extractors/typescript-public-api'

// The repository's root, where the workspace installs `typescript`, as a project's checkout would.
const checkout = realpathSync(fileURLToPath(new URL('../../../../', import.meta.url)))
export const PACKAGE = '@fixture/widgets'
const configuration = {
  compilerOptions: {strict: true, module: 'nodenext', moduleResolution: 'nodenext', target: 'es2022', noEmit: true, skipLibCheck: true},
  include: ['src'],
}

/** A package's files by their path from its root, beside the manifest and tsconfig `write` adds. */
export type Files = Record<string, string>

/** A temporary directory, removed after the test. */
export function scratch(t: TestContext, prefix: string): string {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  return root
}

/** Write `files` under `root`, creating their directories. */
export function writeFiles(root: string, files: Files): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), {recursive: true})
    writeFileSync(path.join(root, file), text)
  }
}

/** Write the package of `files` under `root`, with its manifest and tsconfig; every file's path from `root`. */
export function writePackage(root: string, files: Files): string[] {
  const all = {'package.json': JSON.stringify({name: PACKAGE, type: 'module'}), 'tsconfig.json': JSON.stringify(configuration), ...files}
  writeFiles(root, all)
  return Object.keys(all)
}

export interface Extract {
  /** The entry points, by subpath; `.` is `src/index.ts` by default. */
  readonly entrypoints?: Record<string, string>
  /** Whether the `printed` stage runs after the built-in's stages; it does by default. */
  readonly printed?: boolean
  /** A stage run after the built-in's `members`. */
  readonly stage?: ApiStage
}

/** The package written at `root` (by `writePackage`), extracted by the built-in's stages. */
export async function extractAt(root: string, files: readonly string[], options: Extract = {}): Promise<Extraction> {
  const entrypoints = options.entrypoints ?? {'.': 'src/index.ts'}
  const definition = {id: 'api', extractor: 'typescript-public-api', renderer: 'api', inputs: {entrypoints}}
  const context: ExtractorContext = {
    extractor: 'typescript-public-api',
    files: [...files],
    toolchain: {checkout},
    input: {
      protocolVersion: 0,
      projection: {id: 'api', definition},
      repository: {root, mode: 'materialized', revision: {kind: 'commit', commit: 'fixture', ref: 'HEAD', dirty: false}},
      capabilities: {trusted: false, network: false},
    },
  }
  const stage = options.stage
  const base = stage ? defaults().after(TYPESCRIPT_PUBLIC_API.MEMBERS, stage) : defaults()
  const pipeline = options.printed === false ? base : base.after(TYPESCRIPT_PUBLIC_API.STRIP_INTERNAL, printed())
  return build(await analyze(context), pipeline)
}

/** A package of `files`, written to a temporary directory and extracted. */
export async function extract(t: TestContext, files: Files, options: Extract = {}): Promise<Extraction> {
  const root = scratch(t, 'widgets-')
  return extractAt(root, writePackage(root, files), options)
}
