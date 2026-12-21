import assert from 'node:assert/strict'
import {copyFile, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {test, type TestContext} from 'node:test'
import type {Extraction} from '@githubnext/projections-sdk/extractor'
import {compose, fixtureRequest, isolated} from '@githubnext/projections-sdk/extractor/testing'
import {extract} from '../src/index.ts'
import {defaults, DRIZZLE, extractSchema, type SchemaCompose} from '../src/schema.ts'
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

function items({entities, relationships}: Extraction) {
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
  const enriched = await schema(root, () =>
    defaults().before(DRIZZLE.ENTITIES, {
      name: 'library/soft-delete',
      run({analysis}) {
        for (const table of analysis.tables) {
          if (table.columns.some(column => column.name === 'deleted_at')) table.data.softDelete = true
        }
      },
    }),
  )
  assert.equal(enriched.entities.find(item => item.kind === 'table')?.data?.softDelete, true)
})
