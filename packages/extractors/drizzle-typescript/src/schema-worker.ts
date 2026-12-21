import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {parentPort, workerData} from 'node:worker_threads'
import {generateDrizzleJson, up} from 'drizzle-kit/api-postgres'
import {object, type Fields} from './source.ts'

function isGenerator(value: unknown): value is (exports: Fields) => Fields {
  return typeof value === 'function'
}

const file: unknown = workerData
if (typeof file !== 'string' || !parentPort) throw new Error('Expected the schema module path from the extractor')
const schema = object(await import(pathToFileURL(file).href), file)
const fromSchema = createRequire(file)
const {npmVersion} = object(fromSchema('drizzle-orm/version'), 'drizzle-orm/version')

// RC.6 calls methods that 0.x foreign keys lack. Use the project's matching kit for those exports.
if (typeof npmVersion === 'string' && npmVersion.startsWith('0.')) {
  const kit = object(fromSchema('drizzle-kit/api'), 'drizzle-kit/api')
  if (!isGenerator(kit.generateDrizzleJson)) throw new TypeError('Expected drizzle-kit 0.x beside the schema')
  parentPort.postMessage(up(kit.generateDrizzleJson(schema)).snapshot.ddl)
} else {
  parentPort.postMessage((await generateDrizzleJson(schema)).ddl)
}
