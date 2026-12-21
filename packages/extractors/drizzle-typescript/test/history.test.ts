import assert from 'node:assert/strict'
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test, type TestContext} from 'node:test'
import {fixtureRequest, isolated, matchGolden} from '@githubnext/projections-sdk/extractor/testing'
import {extract} from '../src/index.ts'
import {revision} from './fixtures.ts'

async function project(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'drizzle-history-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  return root
}

function run(root: string) {
  return isolated(() => extract(fixtureRequest(root)))
}

const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`
const create = (name: string) => ({op: 'create', row: {entityType: 'tables', schema: 'public', name, isRlsEnabled: false}})

async function migration(root: string, n: number, name: string, parents: number[], deltas: unknown[]) {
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
  matchGolden(join(import.meta.dirname, 'fixtures/absent/expected.json'), await run(root))
  const meta = join(root, 'drizzle/meta')
  await mkdir(meta, {recursive: true})
  await writeFile(join(meta, '_journal.json'), '{"entries":[]}')
  const present = await run(root)
  assert.equal(present.presence, 'present')
  assert.deepEqual(present.entities, [])
  await writeFile(join(meta, '_journal.json'), '{"entries":[{"tag":"0001_lost"}]}')
  await assert.rejects(run(root), /0001_lost.*0001_snapshot.json.*missing/u)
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
