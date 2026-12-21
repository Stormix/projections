import {basename, dirname} from 'node:path'
import {reconstruct} from 'drizzle-kit/api-postgres'
import type {Row} from './model.ts'
import {fullRows, origins} from './origins.ts'
import {ddlRow, dialectOf, readJson, type Database, type Source} from './source.ts'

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

export async function readFolders(root: string, sources: string[]): Promise<Database> {
  const history: Source[] = []
  const tips = new Map<string, Source>()
  const seen = new Set<string>()
  let dialect
  for (const path of sources) {
    const source = await readJson(root, path)
    const current = dialectOf(source, '1.0')
    if (dialect && dialect !== current) throw new Error(`${path} uses a different drizzle-kit dialect`)
    dialect = current
    if (current !== 'postgresql' && ('type' in source.json || 'deltas' in source.json || !Array.isArray(source.json.ddl))) {
      throw new TypeError(`Expected a full ${current} snapshot in ${path}`)
    }
    const {id, prevIds} = source.json
    if (typeof id !== 'string' || !id || id === zero || seen.has(id)) throw new Error(`Invalid or duplicate snapshot ID in ${path}`)
    if (!Array.isArray(prevIds) || !prevIds.every(parent => typeof parent === 'string')) throw new TypeError(`Invalid prevIds in ${path}`)
    for (const parent of prevIds) {
      if (parent === zero && prevIds.length === 1) continue
      if (!seen.has(parent)) throw new Error(`${path} follows ${parent}, which is missing or out of order`)
      tips.delete(parent)
    }
    seen.add(id)
    tips.set(id, source)
    history.push(source)
  }
  const tip = tips.values().next().value
  if (!tip || !dialect) throw new Error('No migration snapshots found')
  if (tips.size > 1) {
    const names = [...tips.values()].map(folder).join(', ')
    const hint = dialect === 'postgresql' ? ' The Rust drizzle-schema extractor also checks open branches for conflicts.' : ''
    throw new Error(`Multiple unmerged migrations (${names}). Merge them with drizzle-kit generate.${hint}`)
  }
  const rows = dialect === 'postgresql' ? await postgres(history, tip) : fullRows(tip)
  return {dialect, rows, latest: folder(tip), sources}
}
