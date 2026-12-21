import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {join} from 'node:path'
import {test} from 'node:test'
import {fixtureRequest} from '@githubnext/projections-sdk/extractor/testing'
import {fixtures} from './fixtures.ts'

function run(entry: 'run' | 'run-schema', root: string, inputs: Record<string, string>, trusted = false) {
  const script = createRequire(import.meta.url).resolve(`@githubnext/projections-drizzle/${entry}`)
  return spawnSync(process.execPath, [script], {
    input: JSON.stringify(fixtureRequest(root, {inputs, trusted}).toJSON()),
    encoding: 'utf8',
  })
}

test('the installed snapshot command reads the library without loading a schema module', () => {
  const root = join(fixtures, 'library/postgresql/1.0')
  const result = run('run', root, {out: 'drizzle'})
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /"schema":"database\/v0"/u)
  assert.match(result.stdout, /"id":"table:lending\/loans"/u)
})

test('the installed schema command runs the compiled worker and keeps import errors out of shared summaries', async t => {
  const root = await mkdtemp(join(import.meta.dirname, '../.library-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const inputs = {schema: 'schema.ts'}
  const file = join(root, inputs.schema)
  await writeFile(file, "import {pgTable, integer} from 'drizzle-orm/pg-core'\nexport const books = pgTable('books', {id: integer()})")
  const result = run('run-schema', root, inputs, true)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /"id":"table:public\/books"/u)

  await writeFile(file, 'throw new Error("private module detail")')
  const failure = run('run-schema', root, inputs, true)
  assert.equal(failure.status, 1)
  assert.match(failure.stderr, /private module detail/u)
  assert.match(failure.stdout, /"failure"/u)
  assert.doesNotMatch(failure.stdout, /private module detail/u)
})
