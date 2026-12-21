import {readFile, realpath} from 'node:fs/promises'
import {isAbsolute, join, posix, relative, sep} from 'node:path'
import {type Request, warn} from '@githubnext/projections-sdk/extractor'

const journal = 'meta/_journal.json'
const configName = /^drizzle\.config\.(?:[mc]?[jt]s|json)$/u

export interface Folder {
  out: string
  journal?: string
  snapshots: string[]
}

export async function safePath(root: string, path: string, base = '.'): Promise<string> {
  const outside = () => new Error(`${path} is outside the project`)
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

function configuredOut(source: string): string {
  const tokens =
    source
      .match(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|\x60(?:\\.|[^\x60\\])*\x60|[\w$]+|\S/gu)
      ?.filter(token => !token.startsWith('//') && !token.startsWith('/*')) ?? []
  for (const [index, key] of tokens.entries()) {
    if (!['out', '"out"', "'out'"].includes(key) || tokens[index + 1] !== ':') continue
    const [literal, next] = tokens.slice(index + 2)
    if (!literal || !/^['"\x60]/u.test(literal)) continue
    if (literal.startsWith('`') && literal.includes('${')) continue
    if (!next || next === ',' || next === '}') return literal.slice(1, -1)
  }
  return 'drizzle'
}

function migrationRoot(file: string, files: Set<string>): string | undefined {
  if (file === journal || file.endsWith(`/${journal}`)) return posix.dirname(posix.dirname(file))
  if (!file.endsWith('/snapshot.json')) return undefined
  const folder = posix.dirname(file)
  if (posix.basename(folder) !== 'meta' && files.has(`${folder}/migration.sql`)) return posix.dirname(folder)
  return undefined
}

interface Options {
  out?: string
  config?: string
}

export async function locate(request: Request, options: Options): Promise<Folder | {missingInputs: string[]}> {
  const {root} = request
  const files = new Set(request.files().filter(path => !path.split('/').includes('node_modules')))
  const candidates = new Set<string>()
  if (options.out !== undefined) {
    candidates.add(await safePath(root, options.out))
  } else {
    const configs = options.config === undefined ? [...files].filter(file => configName.test(posix.basename(file))) : [options.config]
    for (const path of configs) {
      const config = await safePath(root, path)
      if (!files.has(config)) {
        request.subjectExists(config)
        return {missingInputs: [config]}
      }
      const source = await readFile(join(root, config), 'utf8')
      candidates.add(await safePath(root, configuredOut(source), posix.dirname(config)))
    }
  }

  const folders = new Map<string, Folder>()
  const explicit = options.out !== undefined || options.config !== undefined
  for (const file of files) {
    const out = migrationRoot(file, files)
    if (out === undefined || (explicit && !candidates.has(out))) continue
    const folder: Folder = folders.get(out) ?? {out, snapshots: []}
    if (file.endsWith('/snapshot.json')) folder.snapshots.push(file)
    else folder.journal = file
    folders.set(out, folder)
  }
  if (folders.size > 1) {
    throw new Error(
      `Drizzle migrations are in several folders (${[...folders.keys()].toSorted().join(', ')}). Choose one with inputs.out or inputs.config`,
    )
  }
  const folder = folders.values().next().value
  if (!folder) {
    const scope = request.repository.declaredScope ?? request.repository.scope
    for (const out of candidates) {
      const prefix = `${posix.join(request.project, out)}/`
      if (scope && !scope.some(entry => entry.startsWith(prefix))) request.subjectExists(out)
    }
    return {missingInputs: candidates.size ? [...candidates].toSorted() : [`**/${journal}`, '**/snapshot.json']}
  }
  if (folder.snapshots.length && folder.journal) {
    warn(`Using drizzle-kit 1.0 migration folders in ${folder.out} and ignoring the 0.x ${journal}`)
    delete folder.journal
  }
  const anchor = folder.journal ?? folder.snapshots[0]
  if (!anchor) throw new Error(`No migration snapshots in ${folder.out}`)
  request.subjectExists(anchor)
  if (folder.journal) {
    const meta = posix.dirname(folder.journal)
    folder.snapshots = [...files].filter(file => posix.dirname(file) === meta && file.endsWith('_snapshot.json'))
  }
  return folder
}
