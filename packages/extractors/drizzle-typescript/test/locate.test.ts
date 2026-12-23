import assert from 'node:assert/strict'
import {mkdir, mkdtemp, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {test, type TestContext} from 'node:test'
import {extraction, Request} from '@githubnext/projections-sdk/extractor'
import {fixtureRequest, isolated} from '@githubnext/projections-sdk/extractor/testing'
import {locate, safePath} from '../src/locate.ts'

async function project(t: TestContext, files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), 'drizzle-locate-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  for (const [file, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, file)), {recursive: true})
    await writeFile(join(root, file), text)
  }
  return root
}

test('out selects a folder, config paths are relative to the config, and neither executes code', async t => {
  const config = 'apps/api/drizzle.config.mts'
  const root = await project(t, {
    [config]: `throw Error("do not import")
      function write(out: string) {}
      // out: 'old'
      export default defineConfig({url: "out: 'wrong'", "out": /* relative */ '../db'})`,
    'apps/db/meta/_journal.json': '{}',
    'apps/db/meta/0001_snapshot.json': '{}',
    'worker/drizzle.config.json': '{"out": "./drizzle/"}',
    'worker/drizzle/init/snapshot.json': '{}',
    'worker/drizzle/init/migration.sql': '',
  })
  const find = (options: Parameters<typeof locate>[1]) => isolated(() => locate(fixtureRequest(root), options))
  await assert.rejects(find({}), /several folders .*apps\/db, worker\/drizzle/u)
  assert.deepEqual(await find({config}), {
    out: 'apps/db',
    journal: 'apps/db/meta/_journal.json',
    snapshots: ['apps/db/meta/0001_snapshot.json'],
  })
  const worker = {out: 'worker/drizzle', snapshots: ['worker/drizzle/init/snapshot.json']}
  assert.deepEqual(await find({config, out: './worker/drizzle/'}), worker)
  assert.deepEqual(await find({config: 'worker/drizzle.config.json'}), worker)
})

test('only a journal or a snapshot next to migration.sql establishes presence', async t => {
  const root = await project(t, {
    'drizzle.config.ts': 'export default {}',
    'tests/snapshot.json': '{}',
    'node_modules/example/meta/_journal.json': '{}',
    'drizzle/custom/migration.sql': '',
    'drizzle/partial/snapshot.json': '{}',
  })
  for (const options of [{}, {out: 'drizzle'}, {config: 'drizzle.config.ts'}, {config: 'missing.js'}]) {
    const result = await isolated(() => locate(fixtureRequest(root), options))
    assert.deepEqual(result, {missingInputs: [options.config === 'missing.js' ? options.config : 'drizzle']})
  }
  const bare = await project(t, {'tests/snapshot.json': '{}'})
  assert.deepEqual(await locate(fixtureRequest(bare), {}), {missingInputs: ['**/meta/_journal.json', '**/snapshot.json']})
})

test('a computed out warns about the fallback without running the config', async t => {
  const config = 'drizzle.config.ts'
  const root = await project(t, {[config]: 'throw Error("do not import"); export default {out: process.env.OUT}'})
  const messages: string[] = []
  t.mock.method(process.stderr, 'write', (message: string) => messages.push(message))
  const result = await isolated(() => locate(fixtureRequest(root), {config}))
  assert.deepEqual(result, {missingInputs: ['drizzle']})
  assert.match(messages.join(''), /drizzle.config.ts.*inputs\.out/u)
})

test('a discovered migration folder needs no fallback for a computed out', async t => {
  const journal = 'db/migrations/meta/_journal.json'
  const root = await project(t, {
    'drizzle.config.ts': 'export default {out: process.env.OUT}',
    [journal]: '{}',
  })
  const messages: string[] = []
  t.mock.method(process.stderr, 'write', (message: string) => messages.push(message))
  const result = await isolated(() => locate(fixtureRequest(root), {}))
  assert.deepEqual(result, {out: 'db/migrations', journal, snapshots: []})
  assert.deepEqual(messages, [])
})

test('RC snapshots win over a stale journal and stay in migration order', async t => {
  const root = await project(t, {
    'meta/_journal.json': '{}',
    'meta/migration.sql': '',
    'meta/snapshot.json': '{}',
    '2026_b/snapshot.json': '{}',
    '2026_b/migration.sql': '',
    '2026_a/snapshot.json': '{}',
    '2026_a/migration.sql': '',
  })
  const messages: string[] = []
  t.mock.method(process.stderr, 'write', (message: string) => messages.push(message))
  await isolated(async () => {
    assert.deepEqual(await locate(fixtureRequest(root), {}), {out: '.', snapshots: ['2026_a/snapshot.json', '2026_b/snapshot.json']})
    assert.equal(extraction().presence, 'present')
  })
  assert.match(messages.join(''), /ignoring the 0\.x meta\/_journal\.json/u)
})

test('paths stay inside the project, including config outputs and directory links', async t => {
  const root = await project(t, {'app/drizzle.config.ts': "export default {out: '../../outside'}"})
  for (const path of ['../other', '..\\other', 'C:/other', '/other']) {
    await assert.rejects(safePath(root, path), /outside the project/u)
  }
  await assert.rejects(locate(fixtureRequest(root), {}), /outside the project/u)
  const outside = await project(t, {'schema.ts': ''})
  await symlink(outside, join(root, 'linked'), 'junction')
  await assert.rejects(safePath(root, 'linked/schema.ts'), /outside the project/u)
  await assert.rejects(safePath(root, 'linked/not-yet-created'), /outside the project/u)
})

test('a scope excluding an explicit input is a definition error', async t => {
  const root = await project(t, {'drizzle.config.ts': '{}', 'drizzle/meta/_journal.json': '{}'})
  const fixture = fixtureRequest(root).toJSON()
  const scoped = new Request({...fixture, repository: {...fixture.repository, scope: ['other'], declaredScope: ['other']}})
  await assert.rejects(locate(scoped, {out: 'drizzle'}), /scope/u)
  await assert.rejects(locate(scoped, {config: 'drizzle.config.ts'}), /scope/u)
  const config = 'other/drizzle.config.ts'
  assert.deepEqual(await isolated(() => locate(scoped, {config})), {missingInputs: [config]})
})
