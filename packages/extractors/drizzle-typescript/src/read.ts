import type {Request} from '@githubnext/projections-sdk/extractor'
import {invalidSnapshot} from './failure.ts'
import {readFolders} from './folders.ts'
import {readJournal} from './journal.ts'
import {locate} from './locate.ts'
import {model, type Model} from './model.ts'
import type {Options} from './options.ts'
import type {Database} from './source.ts'

/** A missing history has no sources. An empty journal has a source but no schema yet. */
export type ReadResult =
  | {missingInputs: string[]}
  | {sources: string[]; migrations: string; format: string; analysis?: never}
  | {sources: string[]; analysis: Model; migrations: string; latest: string; format: string}

function snapshot({dialect, rows, sources, latest}: Database, migrations: string, format: string) {
  try {
    return {analysis: model(dialect, rows), sources, migrations, latest, format}
  } catch (cause) {
    if (!(cause instanceof TypeError)) throw cause
    throw invalidSnapshot(`Invalid schema in ${migrations} at migration ${latest}`, {cause})
  }
}

/** Read committed migrations without importing the project's config or schema module. */
export async function read(request: Request, options: Options): Promise<ReadResult> {
  const folder = await locate(request, options)
  if ('missingInputs' in folder) return folder

  const {out, journal, snapshots} = folder
  if (journal) {
    const format = 'drizzle-kit 0.x journal'
    const database = await readJournal(request.root, journal, snapshots)
    if (!database) return {sources: [journal], migrations: out, format}
    return snapshot(database, out, format)
  }
  const database = await readFolders(request.root, snapshots)
  return snapshot(database, out, 'drizzle-kit 1.0 migration folders')
}
