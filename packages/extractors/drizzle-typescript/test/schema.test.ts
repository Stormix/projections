import assert from 'node:assert/strict'
import {copyFile, mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {test, type TestContext} from 'node:test'
import {extract} from '@githubnext/projections-drizzle'
import {defaults, DRIZZLE, extractSchema, type SchemaCompose} from '@githubnext/projections-drizzle/schema'
import type {BuiltExtraction} from '@githubnext/projections-sdk/extractor'
import {compose, fixtureRequest, isolated} from '@githubnext/projections-sdk/extractor/testing'
import {fixtures, revision} from './fixtures.ts'

const inputs = {schema: 'schema.ts'}

async function project(t: TestContext) {
  // Put the examined module under this workspace so its own imports resolve to the pinned ORM.
  const root = await mkdtemp(join(import.meta.dirname, '../.library-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  return root
}

function schema(root: string, extend?: SchemaCompose) {
  return isolated(() => extractSchema(fixtureRequest(root, {trusted: true, inputs}), extend))
}

function items({entities, relationships}: BuiltExtraction) {
  return [...entities, ...relationships].map(({evidence: _source, ...item}) => item)
}

test('schema edits appear before generation and match all three generated PostgreSQL revisions', async t => {
  const root = await project(t)
  for (const step of [1, 2, 3]) {
    await copyFile(join(fixtures, 'schemas', `pg-${step}.ts`), join(root, inputs.schema))
    const directory = await revision(t, 'postgresql', '1.0', step)
    const snapshot = await isolated(() => extract(fixtureRequest(directory)))
    const actual = await schema(root)
    assert.deepEqual(items(actual), items(snapshot))
    assert.deepEqual(actual.metadata?.sources, [inputs.schema])
    const evidence = actual.entities[0]?.evidence?.[0]
    assert.equal(evidence?.source, inputs.schema)
    assert.equal(evidence.location, undefined)
    const unmigrated = await isolated(() => extract(fixtureRequest(root)))
    assert.equal(unmigrated.presence, 'absent')
  }
})

test('imported custom columns use the database type and omit application-only defaults', async t => {
  const root = await project(t)
  await writeFile(
    join(root, 'columns.ts'),
    `
    import {customType} from 'drizzle-orm/pg-core'
    const vector = customType({
      dataType: () => 'vector(1536)',
      toDriver: () => { throw new Error('unexpected write') },
      fromDriver: () => { throw new Error('unexpected read') },
    })
    export const embedding = () => vector().notNull().$defaultFn(() => [])
  `,
  )
  await writeFile(
    join(root, inputs.schema),
    `
    import {pgTable} from 'drizzle-orm/pg-core'
    import {embedding} from './columns.ts'
    export const books = pgTable('books', {embedding: embedding()})
  `,
  )
  const result = await schema(root)
  const column = result.entities.find(item => item.kind === 'column' && item.label === 'embedding')
  assert.equal(column?.data?.type, 'vector(1536)')
  assert.equal(column.data.nullable, false)
  assert.equal(column.data.hasDefault, false)
})

test('the 0.x reader passes casing to the project’s own generator', async t => {
  const root = await project(t)
  const orm = join(root, 'node_modules/drizzle-orm')
  const kit = join(root, 'node_modules/drizzle-kit')
  await mkdir(orm, {recursive: true})
  await mkdir(kit, {recursive: true})
  await writeFile(join(orm, 'version.js'), "exports.npmVersion = '0.45.4'")
  await writeFile(join(root, inputs.schema), 'export const books = {}')
  await copyFile(join(fixtures, 'library/postgresql/0.x/drizzle/meta/0000_snapshot.json'), join(kit, 'snapshot.json'))
  await writeFile(
    join(kit, 'api.js'),
    `
    exports.generateDrizzleJson = (schema, prevId, filters, casing) => {
      require('node:assert/strict').equal(casing, 'snake_case')
      return require('./snapshot.json')
    }
  `,
  )
  const request = fixtureRequest(root, {trusted: true, inputs: {...inputs, casing: 'snake_case'}})
  const result = await isolated(() => extractSchema(request))
  assert.ok(result.entities.some(item => item.id === 'table:public/books'))
})

test('the RC reader rejects a casing override instead of silently ignoring it', async t => {
  const root = await project(t)
  await writeFile(join(root, inputs.schema), 'export default {}')
  const request = fixtureRequest(root, {trusted: true, inputs: {...inputs, casing: 'snake_case'}})
  await assert.rejects(
    isolated(() => extractSchema(request)),
    /Cannot set casing/u,
  )
})

test('only an explicitly selected, trusted module in the revision can be imported', async t => {
  const root = await project(t)
  const missing = await schema(root)
  assert.equal(missing.presence, 'absent')
  assert.deepEqual(missing.missingInputs, ['schema.ts'])
  await writeFile(join(root, inputs.schema), 'throw new Error("broken module")')
  await assert.rejects(extractSchema(fixtureRequest(root, {inputs})), /--trust/u)
  await assert.rejects(extract(fixtureRequest(root, {trusted: true, inputs})), /inputs.schema/u)
  await assert.rejects(extractSchema(fixtureRequest(root, {trusted: true, inputs: {schema: '../schema.ts'}})), /outside/u)
  await assert.rejects(extractSchema(fixtureRequest(root, {trusted: true, inputs: {out: 'drizzle'}})), /inputs.out/u)
  await assert.rejects(extract(fixtureRequest(root, {inputs: {out: 2}})), /inputs.out/u)
  await assert.rejects(schema(root), /Cannot load PostgreSQL schema from schema.ts/u)
  assert.equal((await isolated(() => extract(fixtureRequest(root)))).presence, 'absent')
})

test('an unrecognized module reports how to export its tables', async t => {
  const root = await project(t)
  await writeFile(join(root, inputs.schema), 'export default {}')
  const messages: string[] = []
  t.mock.method(process.stderr, 'write', (message: string) => messages.push(message))
  assert.deepEqual((await schema(root)).entities, [])
  assert.match(messages.join(''), /exports them by name/u)
})

test('snapshot extensions get their own inputs alongside validated migration options', async () => {
  const root = join(fixtures, 'library/postgresql/1.0')
  const request = fixtureRequest(root, {inputs: {out: 'drizzle', owner: 'Library'}})
  const result = await isolated(() =>
    extract(request, (options, settings) => {
      assert.deepEqual(options, {out: 'drizzle'})
      assert.deepEqual(settings, {out: 'drizzle', owner: 'Library'})
      return defaults().before(DRIZZLE.ENTITIES, {
        name: 'library/owners',
        run({analysis}) {
          for (const table of analysis.tables) table.data.owner = settings.owner
        },
      })
    }),
  )
  assert.equal(result.entities.find(item => item.kind === 'table')?.data?.owner, 'Library')
  const invalid = fixtureRequest(root, {inputs: {out: 2, owner: 'Library'}})
  await assert.rejects(
    extract(invalid, () => defaults()),
    /inputs.out/u,
  )
})

test('extensions can add an item, or enrich the model before emitting a table', async t => {
  const root = await project(t)
  await writeFile(
    join(root, inputs.schema),
    `
    import {pgTable, timestamp} from 'drizzle-orm/pg-core'
    export const books = pgTable('books', {deleted: timestamp('deleted_at')})
  `,
  )
  const result = await compose({
    builtIn: () => schema(root),
    extend: () =>
      schema(root, () =>
        defaults().after(DRIZZLE.ENTITIES, {
          name: 'library/owners',
          run({graph}) {
            graph.draw({id: 'owner:library', kind: 'owner', label: 'Library'})
            graph.connect({kind: 'owns', from: 'owner:library', to: 'table:public/books'})
          },
        }),
      ),
  })
  assert.deepEqual(result.added, ['owner:library', 'owns:owner:library->table:public/books'])
  const request = fixtureRequest(root, {trusted: true, inputs: {...inputs, softDeleteColumn: 'deleted_at'}})
  const enriched = await isolated(() =>
    extractSchema(request, (options, settings) => {
      assert.deepEqual(options, inputs)
      return defaults().before(DRIZZLE.ENTITIES, {
        name: 'library/soft-delete',
        run({analysis}) {
          for (const table of analysis.tables) {
            if (table.columns.some(column => column.name === settings.softDeleteColumn)) table.data.softDelete = true
          }
        },
      })
    }),
  )
  assert.equal(enriched.entities.find(item => item.kind === 'table')?.data?.softDelete, true)
})
