import assert from 'node:assert/strict'
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test, type TestContext} from 'node:test'
import type {BuiltExtraction} from '@githubnext/projections-sdk/extractor'
import {fixtureRequest, isolated} from '@githubnext/projections-sdk/extractor/testing'
import {extract} from '../src/index.ts'
import {isObject} from '../src/json.ts'
import {fixtures, revision} from './fixtures.ts'

async function project(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'drizzle-history-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  return root
}

function run(root: string) {
  return isolated(() => extract(fixtureRequest(root)))
}

const id = (n: number | string) => (typeof n === 'string' ? n : `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`)
const create = (name: string) => ({op: 'create', row: {entityType: 'tables', schema: 'public', name, isRlsEnabled: false}})

async function migration(root: string, n: number, name: string, parents: (number | string)[], deltas: unknown[]) {
  const folder = join(root, 'drizzle', `2026121700000${n}_${name}`)
  await mkdir(folder, {recursive: true})
  const body = n === 1 ? {type: 'base', ddl: [create('books').row]} : {type: 'diff', deltas}
  const snapshot = {...body, dialect: 'postgres', version: '10', id: id(n), prevIds: parents.map(id), footprints: []}
  await writeFile(join(folder, 'migration.sql'), '')
  await writeFile(join(folder, 'snapshot.json'), JSON.stringify(snapshot))
}

test('open tips are named, then a completed merge includes both branches and its own change', async t => {
  const root = await project(t)
  await migration(root, 1, 'base', [0], [])
  await migration(root, 2, 'left', [1], [create('likes')])
  await migration(root, 3, 'right', [1], [create('groups')])
  await assert.rejects(run(root), /unmerged.*left.*right.*drizzle-schema/u)
  await migration(root, 4, 'merge', [3, 2], [create('members')])
  const result = await run(root)
  assert.deepEqual(
    result.entities.map(item => item.label),
    ['books', 'groups', 'likes', 'members'],
  )
})

test('a column edited between table renames links to the edit', async t => {
  const root = await project(t)
  await migration(root, 1, 'base', [0], [])
  const column = {
    entityType: 'columns',
    schema: 'public',
    table: 'books',
    name: 'title',
    type: 'text',
    typeSchema: null,
    notNull: false,
    dimensions: 0,
    default: null,
    generated: null,
    identity: null,
  }
  await migration(root, 2, 'column', [1], [{op: 'create', row: column}])
  await migration(root, 3, 'rename', [2], [{op: 'rename', key: 'tables\0["public","books"]', set: {name: 'titles'}}])
  await migration(root, 4, 'edit', [3], [{op: 'alter', key: 'columns\0["public","titles","title"]', set: {notNull: true}}])
  await migration(root, 5, 'rename_again', [4], [{op: 'rename', key: 'tables\0["public","titles"]', set: {name: 'volumes'}}])

  const title = (await run(root)).entities.find(item => item.kind === 'column')
  assert.equal(title?.data?.table, 'table:public/volumes')
  assert.equal(title.data.nullable, false)
  assert.match(title.evidence?.[0]?.source ?? '', /_edit\/snapshot\.json$/u)
})

test('a schema rename and table move preserve the last edit of each column and index', async t => {
  const root = await revision(t, 'postgresql', '1.0', 1)
  const original = (await run(root)).entities
  const table = original.find(item => item.id === 'table:lending/loans')
  assert.ok(table)
  const source = table.evidence?.[0]?.source
  assert.ok(source)
  const base: unknown = JSON.parse(await readFile(join(root, source), 'utf8'))
  assert.ok(isObject(base) && typeof base.id === 'string')

  await migration(root, 2, 'rename', [base.id], [{op: 'rename', key: 'schemas\0["lending"]', set: {name: 'catalog'}}])
  const renamed = (await run(root)).entities.find(item => item.id === 'table:catalog/loans')
  assert.deepEqual(renamed?.evidence, table.evidence)

  await migration(root, 3, 'move', [2], [{op: 'rename', key: 'tables\0["catalog","loans"]', set: {schema: 'public', name: 'loans_log'}}])
  await migration(root, 4, 'unrelated', [3], [create('publishers')])
  const {entities} = await run(root)
  const moved = entities.find(item => item.id === 'table:public/loans_log')
  assert.ok(moved)
  assert.match(moved.evidence?.[0]?.source ?? '', /_move\/snapshot\.json$/u)
  function memberSource(items: BuiltExtraction['entities'], tableId: string, label: string) {
    const member = items.find(item => item.label === label && item.data?.table === tableId)
    const evidence = member?.evidence?.[0]
    assert.ok(evidence?.location)
    return evidence
  }
  for (const label of ['book_id', 'loans_book_member_idx']) {
    assert.deepEqual(memberSource(entities, moved.id, label), memberSource(original, table.id, label))
  }
})

test('conflicting tips cannot silently overwrite one another', async t => {
  const root = await project(t)
  await migration(root, 1, 'base', [0], [])
  const rename = (name: string) => ({op: 'rename', key: 'tables\0["public","books"]', set: {name}})
  await migration(root, 2, 'a', [1], [rename('volumes')])
  await migration(root, 3, 'b', [1], [rename('titles')])
  await assert.rejects(run(root), /unmerged.*_a.*_b/u)
})

test('a missing parent reports the affected revision', async t => {
  const root = await project(t)
  await migration(root, 1, 'base', [0], [])
  await migration(root, 3, 'orphan', [2], [])
  await assert.rejects(run(root), /orphan.*000002.*missing/u)
})

test('an absent subject and a present empty journal are different', async t => {
  const root = await project(t)
  await writeFile(join(root, 'drizzle.config.ts'), 'export default {}')
  const absent: unknown = JSON.parse(await readFile(join(fixtures, 'expected/no-migrations.json'), 'utf8'))
  assert.deepEqual(await run(root), absent)
  const meta = join(root, 'drizzle/meta')
  await mkdir(meta, {recursive: true})
  await writeFile(join(meta, '_journal.json'), '{"entries":[]}')
  const present = await run(root)
  assert.equal(present.presence, 'present')
  assert.deepEqual(present.entities, [])
  assert.ok(present.metadata)
  assert.equal(present.metadata.migrations, 'drizzle')
  assert.equal(present.metadata.format, 'drizzle-kit 0.x journal')
  assert.deepEqual(present.metadata.sources, ['drizzle/meta/_journal.json'])
  assert.equal(present.metadata.latest, undefined)
  await writeFile(join(meta, '_journal.json'), '{"entries":[{"tag":"0001_lost"}]}')
  await assert.rejects(run(root), /0001_lost.*0001_snapshot.json.*missing/u)
})

test('snapshot numbers outside the safe range fail while quoted defaults stay exact', async t => {
  const root = await revision(t, 'sqlite', '0.x', 1)
  const file = join(root, 'drizzle/meta/0000_snapshot.json')
  const text = await readFile(file, 'utf8')
  const setDefault = (literal: string) => writeFile(file, text.replace('"default": 1', `"default": ${literal}`))

  for (const literal of ['9007199254740993', '-9007199254740993', '1e400']) {
    await setDefault(literal)
    await assert.rejects(run(root), /Unsafe JSON number.*0000_snapshot\.json.*default/u)
  }
  for (const literal of ['"9007199254740993"', '9007199254740991', '1.5']) {
    await setDefault(literal)
    const column = (await run(root)).entities.find(item => item.label === 'position')
    assert.equal(column?.data?.default, literal.replaceAll('"', ''))
  }
})

test('reject unsupported snapshot versions and ambiguous full snapshots', async t => {
  const root = await revision(t, 'postgresql', '0.x', 1)
  await writeFile(join(root, 'drizzle/meta/0000_snapshot.json'), '{"dialect":"postgresql","version":"6"}')
  await assert.rejects(run(root), /version 6, expected 7/u)
  for (const [dialect, version] of [
    ['sqlite', '7'],
    ['mysql', '6'],
  ]) {
    const other = await project(t)
    for (const name of ['left', 'right']) {
      const folder = join(other, name)
      await mkdir(folder)
      await writeFile(join(folder, 'migration.sql'), '')
      await writeFile(join(folder, 'snapshot.json'), JSON.stringify({dialect, version, id: name, prevIds: [id(0)], ddl: []}))
    }
    await assert.rejects(run(other), /unmerged.*left.*right/u)
  }
})

test('a malformed constraint map must not look like dropped foreign keys', async t => {
  const root = await revision(t, 'postgresql', '0.x', 1)
  const tables = {'public.books': {name: 'books', columns: {}, foreignKeys: []}}
  await writeFile(join(root, 'drizzle/meta/0000_snapshot.json'), JSON.stringify({dialect: 'postgresql', version: '7', tables}))
  await assert.rejects(
    run(root),
    (error: unknown) => error instanceof Error && error.cause instanceof TypeError && error.cause.message.includes('foreignKeys'),
  )
})
