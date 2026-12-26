// Runs one end-to-end case through the `projections` CLI, as a user runs it: each repository copied to a scratch
// directory and committed, a definition beside its files, `projections show` offline with no extraction cache, and for a
// comparison case `projections compare` of the two extractions. ../extractor-cases.mjs judges what it gives.
import {spawn, spawnSync} from 'node:child_process'
import {cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs'
import {devNull, homedir, tmpdir} from 'node:os'
import {join, relative} from 'node:path'
import {inside} from './case.mjs'
import {failureOf, portable, warningsOf} from './outcome.mjs'

/** The directory of an extractor's cases, in its tests/ directory. */
const CASES_DIRECTORY = 'cases'

/** The projection ID of the definition a case's repository gets. */
export const PROJECTION = 'extractor-case'

/** The longest one CLI run of a case may take, in milliseconds: a toolchain building its helper with a cold cache. */
const RUN_TIMEOUT_MS = 600_000

/** The most a CLI run may print, in bytes: a large extraction's JSON. */
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024

/** The commit every case repository is: one author, one time, no signing or hooks, so its ID is the same everywhere. */
const COMMIT_ENVIRONMENT = {
  GIT_AUTHOR_NAME: 'Projections',
  GIT_AUTHOR_EMAIL: 'cases@projections.invalid',
  GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
  GIT_COMMITTER_NAME: 'Projections',
  GIT_COMMITTER_EMAIL: 'cases@projections.invalid',
  GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
  GIT_CONFIG_GLOBAL: devNull,
  GIT_CONFIG_NOSYSTEM: '1',
}

/** Runs git in `cwd`, throwing with what it said when it fails. */
function git(cwd, args) {
  const ran = spawnSync('git', ['-c', 'init.defaultBranch=main', '-c', 'core.autocrlf=false', ...args], {
    cwd,
    env: {...process.env, ...COMMIT_ENVIRONMENT},
    encoding: 'utf8',
  })
  if (ran.error) throw ran.error
  if (ran.status !== 0) throw new Error(`git ${args.join(' ')} failed in ${cwd}: ${ran.stderr.trim()}`)
}

/** The variables a GitHub Actions job's CLI reads to link its run's log, which say it runs in CI. */
const RUN_LOG_VARIABLES = new Set(['GITHUB_ACTIONS', 'GITHUB_SERVER_URL', 'GITHUB_REPOSITORY', 'GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT'])

/**
 * The CLI's environment: this process's, in CI as the CLI tells it everywhere (`CI=true`, and no GitHub Actions run to
 * link), so a failure says the same words on a laptop and in a CI job, writing no log file to point to.
 */
export function cliEnvironment(environment = process.env) {
  const kept = Object.fromEntries(Object.entries(environment).filter(([name]) => !RUN_LOG_VARIABLES.has(name)))
  return {...kept, CI: 'true'}
}

/** Runs the CLI with `args` in `cwd`: its exit status and what it printed. */
function cli(program, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, {cwd, env: cliEnvironment(), stdio: ['ignore', 'pipe', 'pipe'], timeout: RUN_TIMEOUT_MS})
    const stdout = []
    const stderr = []
    let size = 0
    child.stdout.on('data', chunk => {
      size += chunk.length
      if (size > MAX_OUTPUT_BYTES) child.kill()
      else stdout.push(chunk)
    })
    child.stderr.on('data', chunk => stderr.push(chunk))
    child.on('error', reject)
    child.on('close', (status, signal) =>
      resolve({status, signal, stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8')}),
    )
  })
}

/** The JSON document a CLI run printed, or an error saying what it printed instead. */
function documentOf(ran, command) {
  try {
    return JSON.parse(ran.stdout)
  } catch {
    const ended = ran.signal ? `was stopped by ${ran.signal}` : `exited with ${ran.status}`
    throw new Error(`projections ${command} ${ended} without a JSON document:\n${ran.stdout}${ran.stderr}`.trimEnd())
  }
}

/**
 * Copies what `testCase` reads into `scratch`, keeping where it is below the extractor's tests/ directory, so a
 * fixture's relative paths (a go.mod replacing a module with a shared stub) resolve as they do in the checkout: the
 * extractor's tests/ directory without its cases, then the case and the repositories it names.
 */
function copyFixtures(testCase, scratch) {
  const cases = join(testCase.tests, CASES_DIRECTORY)
  const wanted = [testCase.directory, ...testCase.sides.map(side => side.repository)]
  cpSync(testCase.tests, scratch, {
    recursive: true,
    // A link shared fixtures hold stays as it is written, never rewritten to point back into the checkout.
    verbatimSymlinks: true,
    // Outside cases/, everything; inside it, the case's own files, the repositories it names and the directories above them.
    filter: source => !inside(cases, source) || wanted.some(path => inside(path, source) || inside(source, path)),
  })
  return path => join(scratch, relative(testCase.tests, path))
}

/** The definition a case's repository gets: the extractor's template, with the case's inputs and execution over its own. */
export function definitionOf(testCase, template) {
  const {title: _title, ...base} = template ?? {extractor: testCase.extractor}
  return {
    ...base,
    id: PROJECTION,
    inputs: {...base.inputs, ...testCase.inputs},
    ...(testCase.execution === undefined ? {} : {execution: {...base.execution, ...testCase.execution}}),
  }
}

/** Extracts one repository: `{extraction, warnings}`, or `{failure}` with the CLI's error report. */
async function extract(program, repository, definition, trust) {
  const directory = join(repository, '.github/projections', PROJECTION)
  mkdirSync(directory, {recursive: true})
  writeFileSync(join(directory, 'projection.json'), `${JSON.stringify(definition, null, 2)}\n`)
  git(repository, ['init', '--quiet'])
  git(repository, ['add', '--all'])
  git(repository, ['-c', 'commit.gpgsign=false', '-c', `core.hooksPath=${devNull}`, 'commit', '--quiet', '--message', 'case'])
  const args = ['show', '--projection', PROJECTION, '--json', '--offline', '--no-cache', ...(trust ? ['--trust'] : [])]
  const ran = await cli(program, args, repository)
  const document = documentOf(ran, 'show')
  if (ran.status === 0 && document.format === 'projections.extraction') {
    return {document, extraction: document.extraction, warnings: warningsOf(document)}
  } else if (ran.status !== 0 && document.format === 'projections.error') {
    return {failure: failureOf(document)}
  }
  throw new Error(`projections show exited with ${ran.status} and printed a ${document.format} document:\n${ran.stderr}`.trimEnd())
}

/** Compares two extraction documents as `projections compare` does: its comparison. */
async function compare(program, scratch, before, after) {
  const files = ['before', 'after'].map(side => join(scratch, `${side}.extraction.json`))
  writeFileSync(files[0], JSON.stringify(before))
  writeFileSync(files[1], JSON.stringify(after))
  const ran = await cli(program, ['compare', '--before-extraction', files[0], '--after-extraction', files[1], '--json'], scratch)
  const document = documentOf(ran, 'compare')
  if (ran.status !== 0 || document.format !== 'projections.comparison') {
    throw new Error(`projections compare failed: ${document.error?.message ?? ran.stderr}`)
  }
  return document.comparison
}

/**
 * Runs `testCase` with the CLI at `program`, its definition from the extractor's `template`: per side its extraction and
 * warnings or its failure, and for two extractions their comparison, every path to the scratch copy or the home
 * directory written as a placeholder. Throws when the CLI doesn't answer as it does for every extraction.
 */
export async function runCase(testCase, {program, template, keep = false}) {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'projections-case-')))
  try {
    const located = copyFixtures(testCase, join(scratch, 'tests'))
    const definition = definitionOf(testCase, template)
    const sides = []
    // A repository both sides name is extracted once: it is one commit.
    const extracted = new Map()
    for (const side of testCase.sides) {
      const repository = located(side.repository)
      if (!extracted.has(repository)) extracted.set(repository, await extract(program, repository, definition, testCase.trust))
      sides.push(extracted.get(repository))
    }
    const comparison =
      testCase.comparison !== undefined && sides.every(side => side.failure === undefined)
        ? await compare(program, scratch, sides[0].document, sides[1].document)
        : undefined
    const places = [
      ...testCase.sides.map(side => [located(side.repository), '<repository>']),
      [scratch, '<scratch>'],
      [homedir(), '~'],
    ].toSorted(([a], [b]) => b.length - a.length)
    return portable({sides: sides.map(({extraction, warnings, failure}) => ({extraction, warnings, failure})), comparison}, places)
  } finally {
    if (keep) console.error(`kept ${testCase.id}'s scratch copy: ${scratch}`)
    else rmSync(scratch, {recursive: true, force: true})
  }
}
