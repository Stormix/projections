import {join} from 'node:path'
import {Worker} from 'node:worker_threads'
import {warn} from '@githubnext/projections-sdk/extractor'
import type {Row} from './model.ts'
import {ddlRow} from './source.ts'

// A fresh module graph for each revision also keeps schema logs and Drizzle's process.exit out of the protocol.
export async function readSchema(root: string, path: string): Promise<Row[]> {
  const worker = new Worker(new URL('./schema-worker.ts', import.meta.url), {workerData: join(root, path), stdout: true})
  worker.stdout.pipe(process.stderr, {end: false})
  try {
    const ddl = await new Promise<unknown[]>((resolve, reject) => {
      worker.once('message', resolve)
      worker.once('error', reject)
      worker.once('exit', code => reject(new Error(`Drizzle exited with status ${code} before returning a schema`)))
    })
    const rows = ddl.map(row => ddlRow(row, {path}))
    if (!rows.some(row => ['tables', 'views', 'enums'].includes(row.entityType))) {
      warn({path, message: 'No PostgreSQL tables, views or enums found. Check that the module exports them by name.'})
    }
    return rows
  } catch (cause) {
    throw new Error(`Cannot load PostgreSQL schema from ${path}`, {cause})
  } finally {
    await worker.terminate()
  }
}
