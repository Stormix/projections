import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {inspect} from 'node:util'
import {parentPort, workerData} from 'node:worker_threads'
import {parseOptions} from '@githubnext/projections-sdk/extractor/options'
import {generateDrizzleJson, up} from 'drizzle-kit/api-postgres'
import {requireObject, type Fields} from './json.ts'
import {SCHEMA_OPTIONS, type SchemaOptions} from './schema.ts'

export type SchemaResult = {ddl: unknown[]; version: string} | {failure: 'casing'} | {failure: 'invalid'; detail: string}

type LegacyGenerator = (schema: Fields, prevId?: string, schemaFilters?: string[], casing?: SchemaOptions['casing']) => unknown

function isGenerator(value: unknown): value is LegacyGenerator {
  return typeof value === 'function'
}

// RC.6 calls methods that 0.x foreign keys lack. Use the project's matching kit for those exports.
function legacyDdl(fromSchema: NodeJS.Require, schema: Fields, casing: SchemaOptions['casing']) {
  const kit = requireObject(fromSchema('drizzle-kit/api'), 'drizzle-kit/api')
  if (!isGenerator(kit.generateDrizzleJson)) throw new TypeError('Expected drizzle-kit 0.x beside the schema')
  const snapshot = kit.generateDrizzleJson(schema, undefined, undefined, casing)
  return up(requireObject(snapshot, 'drizzle-kit 0.x snapshot')).snapshot.ddl
}

async function generate({schema: file, casing}: SchemaOptions): Promise<SchemaResult> {
  const schema = requireObject(await import(pathToFileURL(file).href), file)
  const fromSchema = createRequire(file)
  const {npmVersion: version} = requireObject(fromSchema('drizzle-orm/version'), 'drizzle-orm/version')
  if (typeof version !== 'string') throw new TypeError('Missing drizzle-orm version beside the schema')
  const legacy = version.startsWith('0.')
  if (casing && !legacy) return {failure: 'casing'}

  try {
    const ddl = legacy ? legacyDdl(fromSchema, schema, casing) : (await generateDrizzleJson(schema)).ddl
    return {ddl, version}
  } catch (cause) {
    return {failure: 'invalid', detail: inspect(cause, {customInspect: false})}
  }
}

if (!parentPort) throw new Error('Expected a schema worker')
parentPort.postMessage(await generate(parseOptions(SCHEMA_OPTIONS, workerData)))
