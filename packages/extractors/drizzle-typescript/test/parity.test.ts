import assert from 'node:assert/strict'
import {readdir, readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {test} from 'node:test'
import type {BuiltExtraction} from '@githubnext/projections-sdk/extractor'
import {fixtureRequest, isolated} from '@githubnext/projections-sdk/extractor/testing'
import {extract} from '../src/index.ts'
import {isObject} from '../src/json.ts'
import {fixtures, revision} from './fixtures.ts'

function run(root: string) {
  return isolated(() => extract(fixtureRequest(root, {trusted: true})))
}

function compareItems(actual: BuiltExtraction['entities'] | BuiltExtraction['relationships'], expected: unknown) {
  assert.ok(Array.isArray(expected))
  const items: unknown[] = expected
  const byId = new Map(actual.map(item => [item.id, item] as const))
  assert.equal(byId.size, items.length)
  for (const item of items) {
    assert.ok(isObject(item) && typeof item.id === 'string')
    assert.deepEqual(byId.get(item.id), item, item.id)
  }
}

for (const [dialect, steps] of Object.entries({postgresql: 3, mysql: 2, sqlite: 2})) {
  for (const format of ['0.x', '1.0']) {
    for (let step = 1; step <= steps; step++) {
      const name = `${dialect}-${format}-step-${step}`
      test(`${name} matches the Rust graph, source locations and metadata`, async t => {
        const actual = await run(await revision(t, dialect, format, step))
        const expected: unknown = JSON.parse(await readFile(join(fixtures, 'expected', `${name}.json`), 'utf8'))
        assert.ok(isObject(expected))
        assert.equal(actual.presence, 'present')
        assert.equal(actual.schema, 'database/v0')
        assert.deepEqual(actual.metadata, expected.metadata)
        compareItems(actual.entities, expected.entities)
        compareItems(actual.relationships, expected.relationships)
      })
    }
  }
}

test('PostgreSQL 0.x keeps source lines when a table key omits the public schema', async t => {
  const root = await revision(t, 'postgresql', '0.x', 1)
  const file = join(root, 'drizzle/meta/0000_snapshot.json')
  const text = await readFile(file, 'utf8')
  assert.match(text, /"public\.books":/u)
  await writeFile(file, text.replace('"public.books":', '"books":'))

  const expected: unknown = JSON.parse(await readFile(join(fixtures, 'expected/postgresql-0.x-step-1.json'), 'utf8'))
  assert.ok(isObject(expected))
  const actual = await run(root)
  compareItems(actual.entities, expected.entities)
  compareItems(actual.relationships, expected.relationships)
})

test('the loan column and its foreign key point to the altered keys even when lines shift', async t => {
  const root = await revision(t, 'postgresql', '1.0', 2)
  const before = await run(await revision(t, 'postgresql', '1.0', 1))
  const folder = (await readdir(join(root, 'drizzle'))).find(name => name.endsWith('_step_2'))
  assert.ok(folder)
  const path = `drizzle/${folder}/snapshot.json`
  const source = `\n\n${await readFile(join(root, path), 'utf8')}`
  await writeFile(join(root, path), source)
  const after = await run(root)
  const member = (doc: BuiltExtraction) => doc.entities.find(item => item.id === 'column:table%3Alending%2Floans/member_id')
  const key = (doc: BuiltExtraction) => doc.entities.find(item => item.label === 'loans_member_fk')
  assert.equal(member(before)?.data?.nullable, true)
  assert.equal(member(after)?.data?.nullable, false)
  assert.equal(key(before)?.data?.onDelete, 'set null')
  assert.equal(key(after)?.data?.onDelete, 'cascade')

  for (const [entity, pattern] of [
    [member(after), /"key": "columns.*member_id/u],
    [key(after), /"key": "fks.*loans_member_fk/u],
  ] as const) {
    const evidence = entity?.evidence?.[0]
    assert.ok(evidence?.location)
    assert.equal(evidence.source, path)
    assert.match(source.split('\n')[evidence.location.line - 1] ?? '', pattern)
  }
})

test('PostgreSQL renames carry the primary key, index and foreign key to titles.title_id', async () => {
  const {entities} = await run(join(fixtures, 'rename'))
  const data = (label: string) => entities.find(item => item.label === label)?.data
  assert.equal(data('title_id')?.table, 'table:public/titles')
  assert.equal(data('title_id')?.primaryKey, true)
  assert.deepEqual(data('books_id_idx')?.columns, ['title_id'])
  assert.equal(data('loans_book_fk')?.target, 'table:public/titles')
  assert.deepEqual(data('loans_book_fk')?.references, ['title_id'])
  const primary = entities.find(item => item.data?.table === 'table:public/titles' && item.data.type === 'primary-key')
  assert.match(primary?.evidence?.[0]?.source ?? '', /_before\/snapshot\.json$/u)
  assert.equal(primary?.evidence?.[0]?.location?.line, 170)
  assert.ok(!entities.some(item => item.id === 'table:public/books'))
})
