import {readFile, realpath} from 'node:fs/promises'
import {isAbsolute, join, posix, relative, sep} from 'node:path'
import {type Request, warn} from '@githubnext/projections-sdk/extractor'
import {DrizzleError} from './failure.ts'
import type {Options} from './options.ts'

const journal = 'meta/_journal.json'
const configName = /^drizzle\.config\.(?:[mc]?[jt]s|json)$/u

interface Folder {
  out: string
  journal?: string
  snapshots: string[]
}

export function inputExists(request: Request, path: string, kind: 'config file' | 'migrations folder' | 'schema module'): boolean {
  try {
    return request.subjectExists(path)
  } catch (cause) {
    if (!(cause instanceof RangeError)) throw cause
    throw new DrizzleError(`Include the Drizzle ${kind} in execution.scope.`, cause.message, {cause})
  }
}

export async function safePath(root: string, path: string, base = '.'): Promise<string> {
  const outside = () => new DrizzleError('Use a relative path inside the project with forward slashes.', `${path} is outside the project`)
  if (posix.isAbsolute(path) || path.includes('\\') || path.includes(':')) throw outside()
  const name = posix.join(base, path).replace(/\/$/u, '')
  if (name === '..' || name.startsWith('../')) throw outside()

  // An absent input can still be below a symlink to another checkout.
  let current = name
  while (current !== '.') {
    try {
      const target = await realpath(join(root, current))
      const local = relative(await realpath(root), target)
      if (isAbsolute(local) || local === '..' || local.startsWith(`..${sep}`)) throw outside()
      break
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
      current = posix.dirname(current)
    }
  }
  return name
}

function configuredOut(source: string, config: string): string {
  const tokens =
    source
      .match(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|\x60(?:\\.|[^\x60\\])*\x60|[\w$]+|\S/gu)
      ?.filter(token => !token.startsWith('//') && !token.startsWith('/*')) ?? []
  let dynamic = false
  for (const [index, key] of tokens.entries()) {
    if (!['out', '"out"', "'out'"].includes(key) || tokens[index + 1] !== ':') continue
    dynamic = true
    const valueIndex = index + 2
    const literal = tokens[valueIndex]
    const next = tokens[valueIndex + 1]
    if (!literal || !/^['"\x60]/u.test(literal)) continue
    if (literal.startsWith('`') && literal.includes('${')) continue
    if (!next || next === ',' || next === '}') return literal.slice(1, -1)
  }
  if (dynamic) warn({path: config, message: 'Cannot read a dynamic out. Using ./drizzle. Set inputs.out to choose a different folder.'})
  return 'drizzle'
}

function migrationRoot(file: string, files: Set<string>): string | undefined {
  if (file === journal || file.endsWith(`/${journal}`)) return posix.dirname(posix.dirname(file))
  if (!file.endsWith('/snapshot.json')) return undefined
  const folder = posix.dirname(file)
  if (posix.basename(folder) !== 'meta' && files.has(`${folder}/migration.sql`)) return posix.dirname(folder)
  return undefined
}

async function configuredFolders(request: Request, files: Set<string>, options: Options) {
  const {root} = request
  if (options.out !== undefined) return new Set([await safePath(root, options.out)])

  const configs = options.config === undefined ? [...files].filter(file => configName.test(posix.basename(file))) : [options.config]
  const folders = new Set<string>()
  for (const path of configs) {
    const config = await safePath(root, path)
    if (!files.has(config)) {
      inputExists(request, config, 'config file')
      return {missingInputs: [config]}
    }
    const source = await readFile(join(root, config), 'utf8')
    folders.add(await safePath(root, configuredOut(source, config), posix.dirname(config)))
  }
  return folders
}

function findFolder(files: Set<string>, selection?: Set<string>): Folder | undefined {
  const folders = new Map<string, Folder>()
  for (const file of files) {
    const out = migrationRoot(file, files)
    if (out === undefined || (selection && !selection.has(out))) continue
    const folder: Folder = folders.get(out) ?? {out, snapshots: []}
    if (file.endsWith('/snapshot.json')) folder.snapshots.push(file)
    else folder.journal = file
    folders.set(out, folder)
  }
  if (folders.size > 1) {
    const choices = [...folders.keys()].toSorted().join(', ')
    throw new DrizzleError(
      'Drizzle found several migration folders. Choose one with inputs.out or inputs.config.',
      `Drizzle migrations are in several folders (${choices}). Choose one with inputs.out or inputs.config`,
    )
  }
  return folders.values().next().value
}

function missingFolders(request: Request, candidates: Set<string>) {
  if (!candidates.size) return {missingInputs: [`**/${journal}`, '**/snapshot.json']}

  // A scope can list individual migrations without including the whole directory.
  const scope = request.repository.declaredScope ?? request.repository.scope
  for (const out of candidates) {
    const prefix = `${posix.join(request.project, out)}/`
    if (scope && !scope.some(entry => entry.startsWith(prefix))) inputExists(request, out, 'migrations folder')
  }
  return {missingInputs: [...candidates].toSorted()}
}

export async function locate(request: Request, options: Options): Promise<Folder | {missingInputs: string[]}> {
  const files = new Set(request.files().filter(path => !path.split('/').includes('node_modules')))
  const explicit = options.out !== undefined || options.config !== undefined
  let folder = explicit ? undefined : findFolder(files)
  if (!folder) {
    const candidates = await configuredFolders(request, files, options)
    if ('missingInputs' in candidates) return candidates
    if (explicit) folder = findFolder(files, candidates)
    if (!folder) return missingFolders(request, candidates)
  }

  const {out, snapshots} = folder
  const first = snapshots[0]
  if (first) {
    if (folder.journal) warn(`Using drizzle-kit 1.0 migration folders in ${out} and ignoring the 0.x ${journal}`)
    request.subjectExists(first)
    return {out, snapshots}
  }
  if (!folder.journal) throw new Error(`No migration snapshots in ${out}`)
  request.subjectExists(folder.journal)
  const meta = posix.dirname(folder.journal)
  const legacy = [...files].filter(file => posix.dirname(file) === meta && file.endsWith('_snapshot.json'))
  return {out, journal: folder.journal, snapshots: legacy}
}
