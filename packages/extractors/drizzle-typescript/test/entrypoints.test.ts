import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {join} from 'node:path'
import {test} from 'node:test'
import {pathToFileURL} from 'node:url'
import {fixtureRequest, type FixtureOptions} from '@githubnext/projections-sdk/extractor/testing'
import {isObject} from '../src/json.ts'
import {fixtures, revision} from './fixtures.ts'

function run(entry: 'run' | 'run-schema', root: string, options: FixtureOptions = {}, flags: string[] = []) {
  const script = createRequire(import.meta.url).resolve(`@githubnext/projections-drizzle/${entry}`)
  return spawnSync(process.execPath, [...flags, script], {
    input: JSON.stringify(fixtureRequest(root, options).toJSON()),
    encoding: 'utf8',
  })
}

function expectTable(result: ReturnType<typeof run>, id: string) {
  assert.equal(result.status, 0, result.stderr)
  const document: unknown = JSON.parse(result.stdout)
  assert.ok(isObject(document))
  assert.equal(document.schema, 'database/v0')
  assert.ok(Array.isArray(document.entities))
  assert.ok(
    document.entities.some((item: unknown) => isObject(item) && item.id === id),
    id,
  )
}

function expectFailure(result: ReturnType<typeof run>, fix: RegExp, privateDetail?: RegExp) {
  assert.equal(result.status, 1, result.stderr)
  const report: unknown = JSON.parse(result.stdout)
  assert.ok(isObject(report) && isObject(report.failure))
  assert.deepEqual(Object.keys(report.failure), ['summary'])
  assert.ok(typeof report.failure.summary === 'string')
  assert.match(report.failure.summary, fix)
  if (privateDetail) {
    assert.match(result.stderr, privateDetail)
    assert.doesNotMatch(result.stdout, privateDetail)
  }
}

test('the installed snapshot command reads the library without loading a schema module', () => {
  const root = join(fixtures, 'library/postgresql/1.0')
  expectTable(run('run', root, {inputs: {out: 'drizzle'}}), 'table:lending/loans')
})

test('the SDK names a failing custom stage without sharing its exception', () => {
  const script = `
    import {defaults, DRIZZLE, main} from '@githubnext/projections-drizzle'
    await main(() => defaults().before(DRIZZLE.ENTITIES, {
      name: 'library/check',
      run() { throw new Error('private stage detail') }
    }))
  `
  const request = fixtureRequest(join(fixtures, 'library/postgresql/1.0'))
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
    cwd: join(import.meta.dirname, '..'),
    input: JSON.stringify(request.toJSON()),
    encoding: 'utf8',
  })
  expectFailure(result, /library\/check/u, /private stage detail/u)
})

test('the compiled worker inherits the project loader and keeps import errors out of shared summaries', async t => {
  const root = await mkdtemp(join(import.meta.dirname, '../.library-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const inputs = {schema: 'schema.ts'}
  const file = join(root, inputs.schema)
  const loader = join(root, 'loader.mjs')
  await writeFile(
    loader,
    `
    import {registerHooks} from 'node:module'
    registerHooks({
      resolve(name, context, next) {
        return next(name === '#columns' ? 'drizzle-orm/pg-core' : name, context)
      }
    })
  `,
  )
  await writeFile(file, "import {pgTable, integer} from '#columns'\nexport const books = pgTable('books', {id: integer()})")
  const options = {inputs, trusted: true}
  expectTable(run('run-schema', root, options, ['--import', pathToFileURL(loader).href]), 'table:public/books')

  await writeFile(file, 'throw new Error("private module detail")')
  expectFailure(run('run-schema', root, options), /inputs\.schema.*import/iu, /private module detail/u)
})

test('a duplicate index points to schema validation and keeps the index name in the log', async t => {
  const root = await mkdtemp(join(import.meta.dirname, '../.library-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  await writeFile(
    join(root, 'schema.ts'),
    `
    import {pgTable, integer, index} from 'drizzle-orm/pg-core'
    export const books = pgTable('books', {id: integer()}, t => [index('private_idx').on(t.id)])
    export const authors = pgTable('authors', {id: integer()}, t => [index('private_idx').on(t.id)])
  `,
  )
  const result = run('run-schema', root, {trusted: true, inputs: {schema: 'schema.ts'}})
  expectFailure(result, /check.*schema.*Drizzle Kit/iu, /private_idx/u)
})

test('an untrusted schema command explains how to grant trust', () => {
  expectFailure(run('run-schema', join(fixtures, 'schemas'), {inputs: {schema: 'pg-1.ts'}}), /--trust/u)
})

test('each command names its accepted inputs without echoing an unknown option', () => {
  const options = {inputs: {privateOption: 'value'}}
  expectFailure(run('run', fixtures, options), /inputs\.out.*inputs\.config/u, /privateOption/u)
  expectFailure(run('run-schema', fixtures, options), /inputs\.schema/u, /privateOption/u)
})

test('multiple migration folders need a selection and their names stay in the log', () => {
  expectFailure(run('run', join(fixtures, 'library')), /inputs\.out.*inputs\.config/u, /postgresql\/0\.x\/drizzle/u)
})

test('a missing snapshot and an unsupported version need different fixes', async t => {
  const root = await revision(t, 'postgresql', '0.x', 1)
  const path = join(root, 'drizzle/meta/0000_snapshot.json')
  await rm(path)
  expectFailure(run('run', root), /restore/iu, /0000_snapshot\.json/u)
  await writeFile(path, JSON.stringify({dialect: 'postgresql', version: 'private-version'}))
  expectFailure(run('run', root), /version/iu, /private-version/u)
})

test('malformed migration JSON identifies the file only in the log', async t => {
  const root = await revision(t, 'postgresql', '0.x', 1)
  await writeFile(join(root, 'drizzle/meta/0000_snapshot.json'), '{')
  expectFailure(run('run', root), /valid JSON/u, /0000_snapshot\.json/u)
})

test('a malformed check constraint reports a snapshot error without sharing its name', async t => {
  const root = await revision(t, 'sqlite', '0.x', 1)
  const books = {name: 'books', columns: {}, checkConstraints: {broken: {name: 'private_check'}}}
  const snapshot = {dialect: 'sqlite', version: '6', tables: {books}}
  await writeFile(join(root, 'drizzle/meta/0000_snapshot.json'), JSON.stringify(snapshot))
  expectFailure(run('run', root), /restore.*snapshot/iu, /private_check/u)
})

test('unmerged branches and missing parents have distinct messages without migration names', async t => {
  const root = await revision(t, 'sqlite', '1.0', 1)
  const branch = join(root, 'drizzle/private-branch')
  const snapshot = {dialect: 'sqlite', version: '7', id: 'other', prevIds: ['00000000-0000-0000-0000-000000000000'], ddl: []}
  await mkdir(branch)
  await writeFile(join(branch, 'migration.sql'), '')
  await writeFile(join(branch, 'snapshot.json'), JSON.stringify(snapshot))
  expectFailure(run('run', root), /merge migration/iu, /private-branch/u)
  await writeFile(join(branch, 'snapshot.json'), JSON.stringify({...snapshot, prevIds: ['private-parent']}))
  expectFailure(run('run', root), /parent migration/iu, /private-parent/u)
})
