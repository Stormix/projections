import {extname, join} from 'node:path'
import {Worker} from 'node:worker_threads'
import {extraction, warn, type BuiltExtraction, type Pipeline, type Request} from '@githubnext/projections-sdk/extractor'
import {npmVersion as bundledVersion} from 'drizzle-orm/version'
import {DrizzleError} from './failure.ts'
import {inputExists, safePath} from './locate.ts'
import {runExtractor} from './main.ts'
import {model, type Model} from './model.ts'
import {drizzleOptions, SCHEMA_OPTIONS, type SchemaOptions} from './options.ts'
import {build, defaults, SCHEMA} from './pipeline.ts'
import type {SchemaResult} from './schema-worker.ts'
import {ddlRow} from './source.ts'

export type {Model, Table, Column, Constraint} from './model.ts'
export {SCHEMA_OPTIONS, type SchemaOptions} from './options.ts'
export {build, defaults, DRIZZLE, entitiesStage, relationshipsStage, SCHEMA, type DrizzleStage} from './pipeline.ts'

/** Build stages from validated schema options and the full inputs before importing the module. */
export type SchemaCompose = (options: SchemaOptions, inputs: Readonly<Record<string, unknown>>) => Pipeline<Model>

function invalidSchema(detail: string, options?: ErrorOptions) {
  return new DrizzleError('Check the PostgreSQL schema with Drizzle Kit. See the run log for details.', detail, options)
}

function waitForSchema(worker: Worker, path: string) {
  return new Promise<SchemaResult>((resolve, reject) => {
    worker.once('message', resolve)
    worker.once('error', cause => {
      reject(
        new DrizzleError(
          'Could not load the PostgreSQL schema. Check inputs.schema and make sure Node can resolve its imports.',
          `Cannot load PostgreSQL schema from ${path}`,
          {cause},
        ),
      )
    })
    worker.once('exit', code => reject(invalidSchema(`Drizzle exited with status ${code} before returning a schema`)))
  })
}

// Each revision needs a fresh module cache. Older runners still read the extraction from stdout.
async function load(root: string, path: string, options: SchemaOptions) {
  const entry = new URL(`./schema-worker${extname(import.meta.filename)}`, import.meta.url)
  const worker = new Worker(entry, {workerData: {...options, schema: join(root, path)}, stdout: true})
  worker.stdout.pipe(process.stderr, {end: false})
  try {
    const result = await waitForSchema(worker, path)
    if (!('failure' in result)) return result
    if (result.failure === 'legacy-kit') {
      throw new DrizzleError('Install a matching version of drizzle-kit 0.x in the project that uses drizzle-orm 0.x.', result.detail)
    }
    if (result.failure === 'invalid') throw invalidSchema(result.detail)
    throw new DrizzleError('Remove inputs.casing. Only Drizzle Kit 0.x accepts a casing option.', `Cannot set casing for ${path}`)
  } finally {
    await worker.terminate()
  }
}

/** Requires `--trust`. A missing module returns undefined. An import failure throws. */
export async function readSchema(request: Request, options: SchemaOptions) {
  if (!request.trusted) {
    throw new DrizzleError(
      'Loading the schema runs project code. Review the module and its imports before running with --trust.',
      'Loading a Drizzle schema module requires --trust',
    )
  }
  const path = await safePath(request.root, options.schema)
  if (!inputExists(request, path, 'schema module')) return undefined
  const {ddl, version} = await load(request.root, path, options)
  if (!version.startsWith('0.') && version !== bundledVersion) {
    warn({path, message: `The project uses drizzle-orm ${version}. This reader uses drizzle-kit ${bundledVersion}.`})
  }
  try {
    const rows = ddl.map(row => ddlRow(row, {path}))
    if (!rows.some(row => ['tables', 'views', 'enums'].includes(row.entityType))) {
      warn({path, message: 'No PostgreSQL tables, views or enums found. Check that the module exports them by name.'})
    }
    return {analysis: model('postgresql', rows), path, version}
  } catch (cause) {
    throw invalidSchema(`Cannot read the PostgreSQL schema from ${path}`, {cause})
  }
}

/** Project the exported schema even when no migration has been generated. */
export async function extractSchema(request: Request, compose: SchemaCompose = defaults): Promise<BuiltExtraction> {
  const options = drizzleOptions(SCHEMA_OPTIONS, request.inputs, compose !== defaults)
  const pipeline = compose(options, request.inputs)
  const schema = await readSchema(request, options)
  if (!schema) return extraction({schema: SCHEMA})
  return build(schema.analysis, pipeline, {
    format: 'PostgreSQL schema module',
    drizzleOrmVersion: schema.version,
    sources: [schema.path],
    limitations: ['Source links point to the schema module. Drizzle does not report declaration lines.'],
  })
}

/**
 * Run the schema command with an optional replacement pipeline. The selected module executes in a worker.
 *
 * @example
 * ```ts
 * import {runSchema} from '@githubnext/projections-drizzle/schema'
 * await runSchema()
 * ```
 */
export async function runSchema(compose: SchemaCompose = defaults): Promise<void> {
  await runExtractor(
    request => extractSchema(request, compose),
    'Set inputs.schema to a project-relative PostgreSQL module. For 0.x, inputs.casing can be snake_case or camelCase.',
  )
}
