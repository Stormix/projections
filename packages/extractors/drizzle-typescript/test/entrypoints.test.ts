import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {pathToFileURL} from 'node:url'
import {fixtureRequest, type FixtureOptions} from '@githubnext/projections-sdk/extractor/testing'
import {isObject} from '../src/json.ts'
import {fixtures, revision} from './fixtures.ts'

interface CommandOptions extends FixtureOptions {
  preload?: string
  resultFile?: string
  scope?: string[]
}

function run(entry: 'run' | 'run-schema', root: string, {preload, resultFile, scope, ...options}: CommandOptions = {}) {
  const script = createRequire(import.meta.url).resolve(`@githubnext/projections-drizzle/${entry}`)
  const flags = preload ? ['--import', pathToFileURL(preload).href] : []
  const result = resultFile ? {file: resultFile, maxBytes: 1_000_000} : undefined
  const request = fixtureRequest(root, options).toJSON()
  return spawnSync(process.execPath, [...flags, script], {
    input: JSON.stringify({...request, repository: {...request.repository, scope}, result}),
    encoding: 'utf8',
  })
}

function expectTable(result: ReturnType<typeof run>, id: string, output = result.stdout) {
  assert.equal(result.status, 0, result.stderr)
  const document: unknown = JSON.parse(output)
  assert.ok(isObject(document))
  assert.equal(document.schema, 'database/v0')
  assert.ok(Array.isArray(document.entities))
  assert.ok(
    document.entities.some((item: unknown) => isObject(item) && item.id === id),
    id,
  )
}

function expectFailure(result: ReturnType<typeof run>, fix: RegExp, privateDetail?: RegExp, output = result.stdout) {
  assert.equal(result.status, 1, result.stderr)
  const report: unknown = JSON.parse(output)
  assert.ok(isObject(report) && isObject(report.failure))
  assert.deepEqual(Object.keys(report.failure), ['summary'])
  assert.ok(typeof report.failure.summary === 'string')
  assert.match(report.failure.summary, fix)
  if (privateDetail) {
    assert.match(result.stderr, privateDetail)
    assert.doesNotMatch(output, privateDetail)
  }
}

test('the installed snapshot command reads the library without loading a schema module', () => {
  const root = join(fixtures, 'library/postgresql/1.0')
  expectTable(run('run', root, {inputs: {out: 'drizzle'}}), 'table:lending/loans')
})

test('a module printing to stdout leaves the extraction and the failure report readable', async t => {
  const root = await revision(t, 'postgresql', '1.0', 1)
  const preload = join(root, 'banner.mjs')
  await writeFile(preload, 'console.log("library banner")')

  const resultFile = join(root, 'extraction.json')
  const success = run('run', root, {preload, resultFile})
  assert.equal(success.stdout.trim(), 'library banner')
  expectTable(success, 'table:public/books', await readFile(resultFile, 'utf8'))

  const failureFile = join(root, 'failure.json')
  const failure = run('run-schema', root, {preload, resultFile: failureFile, inputs: {privateOption: 'value'}})
  assert.equal(failure.stdout.trim(), 'library banner')
  expectFailure(failure, /inputs\.schema/u, /privateOption/u, await readFile(failureFile, 'utf8'))
})

test('the SDK names a failing custom stage without sharing its exception', () => {
  const script = `
    import {defaults, DRIZZLE, run} from '@githubnext/projections-drizzle'
    await run(() => defaults().before(DRIZZLE.ENTITIES, {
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
  expectTable(run('run-schema', root, {...options, preload: loader}), 'table:public/books')

  await writeFile(file, 'throw new Error("private module detail")')
  expectFailure(run('run-schema', root, options), /inputs\.schema.*import/iu, /private module detail/u)
})

test('a project using drizzle-orm 0.x needs its own Drizzle Kit', async t => {
  const root = await mkdtemp(join(tmpdir(), 'drizzle-legacy-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const orm = join(root, 'node_modules/drizzle-orm')
  await mkdir(orm, {recursive: true})
  await writeFile(join(orm, 'version.js'), "exports.npmVersion = '0.45.4'")
  await writeFile(join(root, 'private-schema.ts'), 'export const books = {}')
  const options = {trusted: true, inputs: {schema: 'private-schema.ts'}}
  expectFailure(run('run-schema', root, options), /install.*drizzle-kit 0\.x/iu, /private-schema\.ts/u)

  const kit = join(root, 'node_modules/drizzle-kit')
  await mkdir(kit)
  await writeFile(join(kit, 'api.js'), "exports.generateDrizzleJson = () => { throw Error('private column') }")
  expectFailure(run('run-schema', root, options), /check.*schema.*Drizzle Kit/iu, /private column/u)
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
  const inputs = {privateOption: 'value'}
  expectFailure(run('run', fixtures, {inputs}), /inputs\.out.*inputs\.config/u, /privateOption/u)
  expectFailure(run('run-schema', fixtures, {inputs: {...inputs, schema: 'pg-1.ts'}}), /inputs\.schema/u, /privateOption/u)
})

test('out-of-scope inputs identify what to include without sharing the path', () => {
  const scope = ['db']
  const config = run('run', fixtures, {scope, inputs: {config: 'private.config.ts'}})
  expectFailure(config, /config file.*execution\.scope/u, /private\.config/u)
  const folder = run('run', fixtures, {scope, inputs: {out: 'private-migrations'}})
  expectFailure(folder, /migrations folder.*execution\.scope/u, /private-migrations/u)
  const schema = run('run-schema', fixtures, {scope, trusted: true, inputs: {schema: 'private.ts'}})
  expectFailure(schema, /schema module.*execution\.scope/u, /private\.ts/u)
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
