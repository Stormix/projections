import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'

// A module specifier: a file URL, which a Windows path (D:\...) is not.
const sdk = JSON.stringify(new URL('../src/extractor.ts', import.meta.url).href)

/** Runs `script` as an extractor given a request naming a result file of at most `maxBytes`: what it did and published. */
function extract(script: string, maxBytes = 10_000, inspect?: (file: string) => unknown, flags: string[] = []) {
  const directory = fs.mkdtempSync(join(tmpdir(), 'projections-result-'))
  const file = join(directory, 'extraction.json')
  try {
    const request = {protocolVersion: 0, result: {file, maxBytes}}
    const child = spawnSync(
      process.execPath,
      [
        ...flags,
        '--input-type=module',
        '-e',
        `import fs from 'node:fs'\nimport path from 'node:path'\nimport {fail, log, readRequest, result} from ${sdk}\nconst given = readRequest()\n${script}`,
      ],
      {encoding: 'utf8', input: JSON.stringify(request), timeout: 10_000},
    )
    const published: unknown = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined
    const inspected = inspect && fs.existsSync(file) ? inspect(file) : undefined
    return {
      status: child.status,
      stdout: child.stdout,
      stderr: child.stderr,
      published,
      inspected,
      left: fs.existsSync(directory) ? fs.readdirSync(directory).toSorted() : [],
    }
  } finally {
    fs.rmSync(directory, {recursive: true, force: true})
  }
}

const entity = {id: 'a', kind: 'k', label: 'A'}

test('the extraction is published to the result file, and stdout beside it is only log', () => {
  const ran = extract(`console.log('Loading the schema')\nresult({entities: [${JSON.stringify(entity)}]})\nconsole.log('done')`)
  assert.equal(ran.status, 0, ran.stderr)
  assert.deepEqual(ran.published, {protocolVersion: 0, schema: 'graph/v0', entities: [entity], relationships: []})
  assert.equal(ran.stdout, 'Loading the schema\ndone\n')
  assert.deepEqual(ran.left, ['extraction.json'])
})

test('the result file is readable by the runner, whatever the umask', {skip: process.platform === 'win32'}, () => {
  const ran = extract(
    `process.umask(0o077)\nresult({entities: [${JSON.stringify(entity)}]})`,
    10_000,
    file => fs.statSync(file).mode & 0o777,
  )
  assert.equal(ran.status, 0, ran.stderr)
  assert.equal(ran.inspected, 0o644)
})

test('a failure report that cannot be published to its file goes to stdout, and the extractor still fails', () => {
  // Its directory is gone, so its temporary file can't be created.
  const ran = extract(`fs.rmSync(path.dirname(given.toJSON().result.file), {recursive: true})\nfail('The schema has no tables')`)
  assert.equal(ran.status, 1)
  assert.deepEqual(JSON.parse(ran.stdout), {protocolVersion: 0, failure: {summary: 'The schema has no tables'}})
  assert.match(ran.stderr, /error: The schema has no tables/u)
})

test('an extractor that may not write the result file writes its extraction to stdout, as before', () => {
  const ran = extract(`result({entities: [${JSON.stringify(entity)}]})`, 10_000, undefined, ['--permission', '--allow-fs-read=*'])
  assert.equal(ran.status, 0, ran.stderr)
  assert.equal(ran.published, undefined)
  assert.deepEqual(JSON.parse(ran.stdout), {protocolVersion: 0, schema: 'graph/v0', entities: [entity], relationships: []})
  assert.deepEqual(ran.left, [])
})

test('a failure is published to the result file', () => {
  const ran = extract(`console.log('printed first')\nfail('The schema has no tables')`)
  assert.equal(ran.status, 1)
  assert.deepEqual(ran.published, {protocolVersion: 0, failure: {summary: 'The schema has no tables'}})
  assert.equal(ran.stdout, 'printed first\n')
})

test('an extraction over the bound is published as a failure saying so', () => {
  const ran = extract(`result({entities: [${JSON.stringify(entity)}]})`, 20)
  assert.equal(ran.status, 1)
  const published: unknown = ran.published
  const summary = typeof published === 'object' && published !== null && 'failure' in published ? JSON.stringify(published.failure) : ''
  assert.match(summary, /^\{"summary":"The extraction is \d+ bytes, more than the 20 the runner reads; raise execution\.maxOutputBytes/u)
  assert.deepEqual(ran.left, ['extraction.json'])
})

test('log writes to stderr as console.log formats, never to stdout', () => {
  const ran = extract(`log('Read %d files', 3, {from: 'src'})\nresult()`)
  assert.equal(ran.status, 0, ran.stderr)
  assert.equal(ran.stdout, '')
  assert.equal(ran.stderr, "Read 3 files { from: 'src' }\n")
})
