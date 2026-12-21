import {extname, join} from 'node:path'
import {Worker} from 'node:worker_threads'
import {extraction, readRequest, result, warn, type Extraction, type Pipeline, type Request} from '@githubnext/projections-sdk/extractor'
import {parseOptions} from '@githubnext/projections-sdk/extractor/options'
import {Type, type Static} from 'typebox'
import {safePath} from './locate.ts'
import {model, type Model, type Row} from './model.ts'
import {build, defaults, SCHEMA} from './pipeline.ts'
import {ddlRow} from './source.ts'

export {build, defaults, DRIZZLE, entitiesStage, relationshipsStage, SCHEMA, type DrizzleStage} from './pipeline.ts'
export type {Model, Table, Column, Constraint} from './model.ts'

/** The module must export its PostgreSQL tables by name. */
export const SCHEMA_OPTIONS = Type.Object({schema: Type.String({minLength: 1})}, {additionalProperties: false})

/** Project-relative path to the schema entry module. */
export type SchemaOptions = Static<typeof SCHEMA_OPTIONS>

/** Select stages for an imported PostgreSQL schema. */
export type SchemaCompose = (options: SchemaOptions) => Pipeline<Model>

// A fresh module graph for each revision also keeps schema logs and Drizzle's process.exit out of the protocol.
async function load(root: string, path: string): Promise<Row[]> {
  const entry = new URL(`./schema-worker${extname(import.meta.filename)}`, import.meta.url)
  const worker = new Worker(entry, {workerData: join(root, path), stdout: true, execArgv: []})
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

/** Import a trusted revision's schema, or return undefined if that revision predates the module. */
export async function readSchema(request: Request, options: SchemaOptions) {
  if (!request.trusted) throw new Error('Loading a Drizzle schema module requires --trust')
  const path = await safePath(request.root, options.schema)
  if (!request.subjectExists(path)) return undefined
  const rows = await load(request.root, path)
  return {analysis: model('postgresql', rows), path}
}

/** Project the exported schema even when no migration has been generated. */
export async function extractSchema(request: Request, compose: SchemaCompose = defaults): Promise<Extraction> {
  const options = parseOptions(SCHEMA_OPTIONS, request.inputs)
  const pipeline = compose(options)
  const schema = await readSchema(request, options)
  if (!schema) return extraction({schema: SCHEMA})
  return build(schema.analysis, pipeline, {
    format: 'PostgreSQL schema module',
    sources: [schema.path],
    limitations: ['Source links point to the schema module. Drizzle does not report declaration lines.'],
  })
}

/** Run the module reader over the SDK's stdin and stdout protocol. */
export async function mainSchema(compose: SchemaCompose = defaults): Promise<void> {
  result(await extractSchema(readRequest(), compose))
}
