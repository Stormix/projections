// Every document the CLI prints with --json, or writes with --output, matches its published schema
// (packages/schemas/schemas/cli/*, and the saved-document and bookmarks schemas). A change to a document's shape fails
// here until its TypeBox source (packages/schemas/src/typebox/cli.ts) changes with it.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {cp, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import test, {after} from 'node:test'
import {fileURLToPath} from 'node:url'
import Ajv2020 from 'ajv/dist/2020.js'
import {executionEnvironment, pullRequestTools, runBounded} from './process.mjs'
import {commit, fixture} from './repository.mjs'

const executable = fileURLToPath(new URL(`../dist/projections${process.platform === 'win32' ? '.exe' : ''}`, import.meta.url))
const schemas = fileURLToPath(new URL('../../schemas/schemas/', import.meta.url))
const priorityOrder = fileURLToPath(new URL('../../../examples/comparators/priority-order/', import.meta.url))
const host = 'https://schemas.projections.githubnext.com/'

const ajv = new Ajv2020({allErrors: true, strictTuples: false})
for (const file of await readdir(schemas, {recursive: true})) {
  if (file.endsWith('v0.json')) ajv.addSchema(JSON.parse(await readFile(path.join(schemas, file), 'utf8')))
}
const cliSchemas = (await readdir(path.join(schemas, 'cli'))).map(name => `cli/${name}`)
/** The schemas a document was checked against, so the last test can tell which went untested. */
const checked = new Set()

/** Asserts that `text`, what the CLI printed, is one JSON document `name`'s schema accepts; returns the document. */
function conforms(name, text) {
  const document = JSON.parse(text)
  const validate = ajv.getSchema(`${host}${name}/v0.json`)
  assert.ok(validate, `no schema ${name}`)
  const errors = validate(document)
    ? []
    : validate.errors.map(error => `${error.instancePath || '/'} ${error.message} ${JSON.stringify(error.params)}`)
  assert.deepEqual(errors, [], `${name}: the CLI's output doesn't match packages/schemas/schemas/${name}/v0.json`)
  checked.add(name)
  return document
}

// The CLI's own cache, as the environment has no HOME; a build without the Inspector's browser assets runs the viewer
// with PROJECTIONS_INSPECTOR_ASSETS instead.
const cache = await mkdtemp(path.join(tmpdir(), 'projections-json-cache-'))
after(() => rm(cache, {recursive: true, force: true}))
const environment = () => ({
  ...executionEnvironment(process.env, ['PROJECTIONS_INSPECTOR_ASSETS']),
  PROJECTIONS_CACHE_DIR: cache,
})

/** Runs the CLI; resolves its stdout whether it succeeds or fails, and whether it failed. */
async function run(cwd, args, env = environment()) {
  try {
    const {stdout} = await runBounded(executable, args, {label: 'Projections CLI', cwd, env, timeoutMs: 120_000})
    return {stdout, failed: false}
  } catch (error) {
    if (!error.output) throw error
    return {stdout: error.output.stdout, stderr: error.output.stderr, failed: true}
  }
}
const ok = async (cwd, args, env) => {
  const result = await run(cwd, args, env)
  assert.equal(result.failed, false, `projections ${args.join(' ')} failed: ${result.stderr}`)
  return result.stdout
}

const workflow = `name: CI
on: push
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - run: echo test
`
const environmentFile = {
  format: 'projections.environment',
  version: 0,
  prepare: [
    {id: 'noop', run: ['node', '-e', ''], key: ['services.json']},
    {id: 'later', run: ['node', '-e', ''], key: ['services.json']},
  ],
}

/** The polyglot example, with a workflow, an environment, a built-in projection, bookmarks and two more commits. */
async function repository() {
  const {root, before} = await fixture()
  await mkdir(path.join(root, '.github', 'workflows'), {recursive: true})
  await writeFile(path.join(root, '.github', 'workflows', 'ci.yml'), workflow)
  await writeFile(path.join(root, '.github', 'projections', 'environment.json'), JSON.stringify(environmentFile))
  await ok(root, ['init', 'files', '--extractor', 'repository-map', '--no-skill'])
  await writeFile(
    path.join(root, '.projections-bookmarks.json'),
    JSON.stringify({
      format: 'projections.bookmarks',
      version: 0,
      bookmarks: [{id: 'working', title: 'Working', projectionId: 'files', before: 'HEAD'}],
    }),
  )
  const middle = commit(root)
  await writeFile(path.join(root, 'new.txt'), 'changed')
  const head = commit(root)
  return {root, before, middle, head}
}

test('explore, sweep and adopt print their documents', async () => {
  const {root} = await repository()
  const explored = conforms('cli/explore', await ok(root, ['explore', '--list', '--json']))
  assert.ok(explored.candidates.length > 0)
  const swept = conforms('cli/sweep', (await run(root, ['explore', '--sweep', '--json', '--last', '2', '--trust'])).stdout)
  assert.ok(swept.cells.length > 0)
  const lines = (await run(root, ['explore', '--sweep', '--json-lines', '--last', '2', '--trust'])).stdout.split('\n')
  assert.equal(lines.pop(), '', 'the last line ends in a newline')
  const streamed = lines.map(line => conforms('cli/sweep-line', line))
  assert.deepEqual([streamed[0].type, streamed.at(-1).type], ['start', 'summary'])
  assert.ok(['cell', 'projection'].every(type => streamed.some(line => line.type === type)))
  const candidate = explored.candidates.find(item => item.adopted === null && !item.requiresTrust)
  assert.ok(candidate, 'a candidate to adopt')
  conforms('cli/adopt', await ok(root, ['adopt', candidate.id, '--dry-run', '--json', '--bookmarks', '1', '--last', '2']))
  conforms('cli/adopt', await ok(root, ['adopt', candidate.id, '--json', '--bookmarks', '0']))
  // A requested ID that names no projection fails the sweep before it starts, with the error document.
  const unknown = await run(root, ['explore', '--sweep', '-p', 'bad/id', '--json', '--last', '2'])
  assert.equal(unknown.failed, true)
  assert.match(conforms('cli/error', unknown.stdout).error.message, /^bad\/id is neither a projection/u)
})

test('check, doctor, prepare, the workspaces and the caches print their documents', async () => {
  const {root, middle} = await repository()
  const report = conforms('cli/check', (await run(root, ['check', '--json', '--no-render', '--trust'])).stdout)
  assert.ok(report.projections.length > 0)
  // Doctor exits nonzero when something is missing, such as a browser.
  conforms('cli/doctor', (await run(root, ['doctor', '--json'])).stdout)
  conforms('cli/prepare', await ok(root, ['prepare', '--json', '--trust']))
  conforms('cli/prepare', await ok(root, ['prepare', '--json', '--trust', '--revision', middle, '--workspace', 'worktree']))
  conforms('cli/workspaces', await ok(root, ['workspace', 'list', '--json']))
  conforms('cli/doctor', (await run(root, ['doctor', '--json'])).stdout)
  // A preparation that runs only the first step leaves the one after it due, saying why.
  conforms('cli/prepare', await ok(root, ['prepare', '--json', '--trust', '--force', '--step', 'noop']))
  const due = conforms('cli/doctor', (await run(root, ['doctor', '--json'])).stdout)
  const later = due.environment.prepare.find(step => step.id === 'later')
  assert.deepEqual([later.state, later.after, later.last.after], ['stale', 'noop', 'noop'])
  conforms('cli/workspace-clean', await ok(root, ['workspace', 'clean', '--json']))
  conforms('cli/cache-prune', await ok(root, ['cache', 'prune', '--json']))
  // A custom comparator's tests: their cases, coverage and the snapshot --update writes, and a comparator without tests.
  const projections = path.join(root, '.github', 'projections')
  const ordered = path.join(projections, 'ordered')
  await cp(priorityOrder, ordered, {recursive: true, filter: source => !source.endsWith('README.md')})
  await rm(path.join(ordered, 'snapshots'), {recursive: true})
  await rename(path.join(ordered, 'priority-order.comparator.yaml'), path.join(ordered, 'comparator.yaml'))
  await rename(path.join(ordered, 'priority-order.comparator.test.yaml'), path.join(ordered, 'comparator.test.yaml'))
  await mkdir(path.join(projections, 'untested'))
  await cp(path.join(ordered, 'comparator.yaml'), path.join(projections, 'untested', 'comparator.yaml'))
  const comparator = id => ({file: `.github/projections/${id}/comparator.yaml`, options: {priority: ['package:@acme/core']}})
  for (const id of ['ordered', 'untested']) {
    await writeFile(
      path.join(projections, id, 'projection.json'),
      JSON.stringify({id, extractor: 'repository-map', renderer: 'graph', comparator: comparator(id)}),
    )
  }
  const tested = conforms(
    'cli/check',
    (await run(root, ['check', '--json', '--no-render', '--update', '--coverage', '-p', 'ordered', '-p', 'untested'])).stdout,
  )
  const steps = tested.projections.flatMap(projection => projection.steps).filter(step => step.file)
  assert.ok(steps.some(step => step.cases?.length && step.coverage && step.written))
  assert.ok(steps.some(step => step.status === 'warn'))
  // An invalid definition file is its own entry.
  await mkdir(path.join(root, '.github', 'projections', 'broken'))
  await writeFile(path.join(root, '.github', 'projections', 'broken', 'projection.json'), '{"id": "broken"}')
  const broken = conforms('cli/check', (await run(root, ['check', '--json', '--no-render', '-p', 'broken'])).stdout)
  assert.equal(broken.ok, false)
})

test('list, batches, bookmarks, saved documents, validate, extractors and errors print their documents', async () => {
  const {root, before, middle, head} = await repository()
  conforms('cli/list', await ok(root, ['list', '--json']))
  conforms('cli/batch', await ok(root, ['show', '--all', '--json', '--trust']))
  conforms('cli/batch', (await run(root, ['show', '--all', '--json'])).stdout)
  conforms('cli/batch', await ok(root, ['compare', `${before}..${head}`, '--all', '--json', '--trust']))
  conforms('bookmarks', await ok(root, ['bookmark', 'list', '--json']))
  conforms('cli/batch', await ok(root, ['bookmark', 'run', '--json', '--trust']))
  // A requested bookmark that doesn't exist is an error result that keeps its name.
  const missing = conforms('cli/batch', (await run(root, ['bookmark', 'run', 'bad/id', '--json'])).stdout)
  assert.equal(missing.results[0].status, 'error')
  conforms('extraction-document', await ok(root, ['show', head, '-p', 'files', '--json']))
  const comparison = conforms('comparison-document', await ok(root, ['compare', `${middle}..${head}`, '-p', 'files', '--json']))
  const saved = path.join(root, 'saved.json')
  await writeFile(saved, JSON.stringify(comparison))
  conforms('cli/validation', await ok(root, ['validate', saved, '--json']))
  const extractors = conforms('cli/extractors', await ok(root, ['extractor', 'list', '--json']))
  for (const {id} of extractors.extractors) conforms('cli/extractor', await ok(root, ['extractor', 'view', id, '--json']))
  const failure = await run(root, ['show', '-p', 'nope', '--json'])
  assert.equal(failure.failed, true)
  conforms('cli/error', failure.stdout)
  // Structural rules: enforce, the verification show --all carries, and check's rule steps.
  const rules = `format: projections.rules
version: 0
rules:
  - id: no-containment-cycles
    description: Directories contain files without cycles.
    enforcement: required
    no-cycles: {select: {via: {kind: contains}}}
  - id: every-file-is-small
    description: A deliberately failing rule.
    enforcement: advisory
    must: {select: {kind: file}, expression: 'false', message: "'too big'"}
`
  await writeFile(path.join(root, '.github', 'projections', 'files', 'rules.yaml'), rules)
  const enforced = conforms('cli/enforce', await ok(root, ['enforce', '--json']))
  assert.equal(enforced.projections[0].enforcement, 'warn')
  const shown = conforms('cli/batch', await ok(root, ['show', '--all', '--json', '--trust']))
  assert.equal(shown.results.find(result => result.id === 'files').verification.enforcement, 'warn')
  conforms('cli/check', (await run(root, ['check', '--json', '--no-render', '-p', 'files'])).stdout)
  await writeFile(path.join(root, '.github', 'projections', 'files', 'rules.yaml'), 'format: projections.rules\n')
  conforms('cli/enforce', (await run(root, ['enforce', '--json'])).stdout)
  conforms('cli/batch', await ok(root, ['show', '--all', '--json', '--trust']))
  await rm(path.join(root, '.github', 'projections', 'files', 'rules.yaml'))
  // A projection whose definition file is invalid.
  await mkdir(path.join(root, '.github', 'projections', 'broken'))
  await writeFile(path.join(root, '.github', 'projections', 'broken', 'projection.json'), '{"id": "broken"}')
  const listed = conforms('cli/list', (await run(root, ['list', '--json'])).stdout)
  assert.equal(listed.invalid.length, 1)
})

test(
  'pr prints its document',
  // On Windows the CLI runs gh.exe and git.exe, which /bin/sh stand-ins can't replace.
  {skip: process.platform === 'win32' && 'Stands in for gh and git with /bin/sh scripts'},
  async t => {
    const {root, middle: base, head} = await repository()
    const tools = path.join(root, '..', `pr-tools-${path.basename(root)}`)
    await mkdir(tools)
    t.after(() => rm(tools, {recursive: true, force: true}))
    await pullRequestTools(tools, {
      gitPath: await realpath(execFileSync('which', ['git'], {encoding: 'utf8'}).trim()),
      repository: root,
      base,
      head,
      metadata: {
        html_url: 'https://github.com/example/tiny/pull/42',
        base: {sha: base, repo: {id: 1, full_name: 'example/tiny'}},
        head: {sha: head, repo: {id: 2, full_name: 'example/fork'}},
      },
    })
    const env = {...environment(), PATH: `${tools}${path.delimiter}${process.env.PATH}`}
    const pullRequests = path.join(tools, 'cache')
    await mkdir(pullRequests)
    const args = ['pr', '42', '-R', 'example/tiny', '--cache', pullRequests, '--id', 'files', '--id', 'services-node', '--json']
    conforms('cli/pull-request', (await run(root, args, env)).stdout)
  },
)

test('the viewer commands print their documents', async t => {
  const {root} = await repository()
  t.after(() => run(root, ['view', 'stop']))
  conforms('cli/view', await ok(root, ['view', 'show', '-p', 'files', '--json']))
  conforms('cli/view', await ok(root, ['view', 'current', '--json']))
  conforms('cli/view', await ok(root, ['view', 'refresh', '--json']))
  // Both captures must succeed wherever the CLI can run a browser, which its doctor reports with the same discovery
  // (`pass`; `warn` when none is found or Chrome would run as root, since this environment never turns the sandbox
  // off with PROJECTIONS_BROWSER_NO_SANDBOX). Where it can't, they may fail: the renderer's
  // capture then prints the refusal its schema allows, the page's nothing.
  const doctor = JSON.parse((await run(root, ['doctor', '--json'])).stdout)
  const browser = doctor.items.find(item => item.title === 'Browser')?.status === 'pass'
  for (const page of [[], ['--page']]) {
    const image = path.join(root, '..', `screenshot-${path.basename(root)}-${page.length}.png`)
    t.after(() => rm(image, {force: true}))
    const {stdout, failed} = await run(root, ['view', 'screenshot', '--out', image, ...page, '--color-mode', 'dark', '--json'])
    if (!failed) {
      const shot = conforms('cli/screenshot', stdout)
      assert.equal(shot.format, 'projections.screenshot')
      // The color mode drawn, also under its former name until the schema's next major version.
      assert.deepEqual([shot.colorMode, shot.theme], ['dark', 'dark'])
      continue
    }
    assert.equal(browser, false, `view screenshot ${page.join(' ')} failed though the CLI found a browser`)
    if (stdout) conforms('cli/screenshot', stdout)
  }
})

test('every CLI schema was checked against the CLI', {skip: process.platform === 'win32' && 'pr is skipped'}, () => {
  assert.deepEqual(
    cliSchemas.filter(name => !checked.has(name)),
    [],
  )
})
