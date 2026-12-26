import {basename, dirname} from 'node:path'
import {reconstruct} from 'drizzle-kit/api-postgres'
import {DrizzleError, invalidSnapshot} from './failure.ts'
import {isStringArray} from './json.ts'
import type {Dialect, Row} from './model.ts'
import {origins} from './origins.ts'
import {ddlRow, dialectOf, fullRows, readJson, type Database, type Source} from './source.ts'

const zero = '00000000-0000-0000-0000-000000000000'

function folder({path}: Source): string {
  return basename(dirname(path))
}

async function postgres(history: Source[], tip: Source): Promise<Row[]> {
  const files = Object.fromEntries(history.map(source => [folder(source), source.json]))
  const {ddl} = await reconstruct(files)
  const originOf = origins(history)
  return ddl.map(value => {
    const row = ddlRow(value, {path: tip.path})
    return {...row, at: originOf(row) ?? row.at}
  })
}

function recordMigration(source: Source, seen: Set<string>, tips: Map<string, Source>) {
  const {
    path,
    json: {id, prevIds},
  } = source
  if (typeof id !== 'string' || !id || id === zero || seen.has(id)) throw invalidSnapshot(`Invalid or duplicate snapshot ID in ${path}`)
  if (!isStringArray(prevIds)) throw invalidSnapshot(`Invalid prevIds in ${path}`)

  for (const parent of prevIds) {
    if (parent === zero && prevIds.length === 1) continue
    if (!seen.has(parent)) {
      throw new DrizzleError(
        'A parent migration is missing or out of order. Check the migration folders and their timestamps.',
        `${path} follows ${parent}, which is missing or out of order`,
      )
    }
    tips.delete(parent)
  }
  seen.add(id)
  tips.set(id, source)
}

function singleTip(tips: Map<string, Source>, dialect: Dialect): Source {
  const tip = tips.values().next().value
  if (!tip) throw new Error('No migration snapshots found')
  if (tips.size === 1) return tip

  const names = [...tips.values()].map(folder).join(', ')
  const hint = dialect === 'postgresql' ? ' The Rust drizzle-schema extractor also checks open branches for conflicts.' : ''
  throw new DrizzleError(
    'Drizzle found unmerged migrations. Resolve any conflicts and include a merge migration.',
    `Multiple unmerged migrations (${names}).${hint}`,
  )
}

export async function readFolders(root: string, sources: string[]): Promise<Database> {
  const history: Source[] = []
  const tips = new Map<string, Source>()
  const seen = new Set<string>()
  let dialect: Dialect | undefined

  for (const path of sources) {
    const source = await readJson(root, path)
    const current = dialectOf(source, '1.0')
    if (dialect && dialect !== current) {
      throw new DrizzleError(
        'The migration folder mixes dialects. Set inputs.out to a folder for a single database.',
        `${path} uses a different drizzle-kit dialect`,
      )
    }
    dialect = current

    if (dialect === 'postgresql') {
      history.push(source)
    } else if ('type' in source.json || 'deltas' in source.json || !Array.isArray(source.json.ddl)) {
      throw invalidSnapshot(`Expected a full ${dialect} snapshot in ${path}`)
    }
    recordMigration(source, seen, tips)
  }

  if (!dialect) throw new Error('No migration snapshots found')
  const tip = singleTip(tips, dialect)
  try {
    const rows = dialect === 'postgresql' ? await postgres(history, tip) : fullRows(tip)
    return {dialect, rows, latest: folder(tip), sources}
  } catch (cause) {
    throw new DrizzleError(
      'Could not rebuild the Drizzle schema. Run drizzle-kit check to verify the migration history.',
      `Cannot reconstruct migrations up to ${tip.path}`,
      {cause},
    )
  }
}
