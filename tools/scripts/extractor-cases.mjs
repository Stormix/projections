// The built-in extractors' end-to-end cases (packages/extractors/README.md#end-to-end-cases): every
// `packages/extractors/<id>/tests/cases/<case>/` run through the `projections` CLI, as a user runs it, offline, and
// its outcome compared byte for byte with the files the case expects. A case whose toolchain isn't installed is
// skipped, with the reason, unless PROJECTIONS_REQUIRE_TOOLCHAINS names it. `tools test extractor-cases` runs it, and
// `tools test packages/extractors/<id>` runs that extractor's.
//
//   node tools/scripts/extractor-cases.mjs [--extractor <id>]… [--filter <text>] [--allow-none] [--bless] [--cli <path>] [--jobs <n>] [--keep] [--json]
//
// A --filter that selects no case fails, unless --allow-none says another runner's tests may be what it names.
// --bless (or PROJECTIONS_UPDATE_GOLDEN=1, as the Rust goldens take it) writes each case's outcome as what it expects.
// The CLI is packages/cli/dist/projections, which `npm run tools -- build packages/cli` builds, unless --cli or
// PROJECTIONS_CLI names another.
import {spawnSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {availableParallelism} from 'node:os'
import {dirname, join, relative, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {discover, readCase, select} from './extractor-cases/case.mjs'
import {judge} from './extractor-cases/outcome.mjs'
import {runCase} from './extractor-cases/run.mjs'
import {probe, REQUIRE_VARIABLE, required, unmet} from './extractor-cases/toolchains.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')

/** At most how many cases run at once by default: each runs a toolchain, which may use every core itself. */
const MAX_DEFAULT_JOBS = 4

/** The CLI the cases run by default: the one the build writes. */
const BUILT_CLI = join(root, 'packages/cli/dist', `projections${process.platform === 'win32' ? '.exe' : ''}`)

/** The most an extractor's description may print, in bytes. */
const MAX_VIEW_BYTES = 16 * 1024 * 1024

/** The definition template the CLI gives `extractor` (`projections extractor view --json`), or why it can't. */
function templateOf(program, extractor) {
  const ran = spawnSync(program, ['extractor', 'view', extractor, '--json'], {encoding: 'utf8', maxBuffer: MAX_VIEW_BYTES})
  if (ran.error) return {problem: `the CLI didn't start: ${ran.error.message}`}
  if (ran.status !== 0) return {problem: `the CLI has no built-in extractor ${extractor}: ${ran.stderr.trim()}`}
  return {template: JSON.parse(ran.stdout).template}
}

/** Runs `items` with `work`, at most `jobs` at once, in order of their results. */
async function pool(items, jobs, work) {
  const results = Array.from({length: items.length})
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await work(items[index])
    }
  }
  await Promise.all(Array.from({length: Math.min(jobs, items.length)}, worker))
  return results
}

/** One case's result: `pass`, `fail` with its problems, `skip` with why, or `bless` with what it wrote. */
async function verdict(testCase, {program, templates, toolchains, requiredToolchains, bless, keep}) {
  if (testCase.problems.length) return {id: testCase.id, status: 'fail', problems: testCase.problems.map(message => ({message}))}
  const template = templates.get(testCase.extractor)
  if (template.problem) return {id: testCase.id, status: 'fail', problems: [{message: template.problem}]}
  const missing = unmet(testCase.requires, toolchains)
  const fatal = missing.filter(({name}) => requiredToolchains.has(name))
  if (fatal.length) {
    return {
      id: testCase.id,
      status: 'fail',
      problems: fatal.map(({reason}) => ({message: `${reason}, and ${REQUIRE_VARIABLE} requires it`})),
    }
  } else if (missing.length) {
    return {id: testCase.id, status: 'skip', reasons: missing.map(({reason}) => reason)}
  }
  let outcome
  try {
    outcome = await runCase(testCase, {program, template: template.template, keep})
  } catch (error) {
    return {id: testCase.id, status: 'fail', problems: [{message: error.message}]}
  }
  const {problems, written} = judge(root, testCase, outcome, {bless})
  if (problems.length) return {id: testCase.id, status: 'fail', problems}
  else if (written.length) return {id: testCase.id, status: 'bless', written}
  else return {id: testCase.id, status: 'pass'}
}

/** The report's text: each case that didn't simply pass, then the counts, indented as test runners print theirs. */
function report(results, {selected, directory}) {
  const lines = []
  for (const result of results) {
    if (result.status === 'pass') {
      lines.push(`pass ${result.id}`)
    } else if (result.status === 'skip') {
      lines.push(`skip ${result.id}: ${result.reasons.join('; ')}`)
    } else if (result.status === 'bless') {
      lines.push(`bless ${result.id}: wrote ${result.written.join(', ')}`)
    } else {
      lines.push(`FAIL ${result.id} (${relative(root, join(directory(result.id)))})`)
      for (const {file, message, diff} of result.problems) {
        lines.push(`  ${file === undefined ? '' : `${file}: `}${message}`)
        if (diff) lines.push(...diff.split('\n').map(line => `    ${line}`))
      }
    }
  }
  const count = status => results.filter(result => result.status === status).length
  lines.push(`  ${count('pass')} passed`, `  ${count('fail')} failed`, `  ${count('skip')} skipped`)
  if (count('bless')) lines.push(`  ${count('bless')} blessed`)
  if (count('fail')) {
    lines.push(
      `Rerun one with --filter <extractor>/<case>; once its new outcome is right, bless it: --bless, or PROJECTIONS_UPDATE_GOLDEN=1 npm run tools -- test extractor-cases --filter <extractor>/<case>.`,
    )
  }
  if (!selected) lines.push('No case was selected.')
  return lines.join('\n')
}

async function main() {
  const {values: options} = parseArgs({
    options: {
      extractor: {type: 'string', multiple: true},
      filter: {type: 'string'},
      'allow-none': {type: 'boolean', default: false},
      bless: {type: 'boolean', default: process.env.PROJECTIONS_UPDATE_GOLDEN === '1'},
      cli: {type: 'string'},
      jobs: {type: 'string'},
      keep: {type: 'boolean', default: false},
      json: {type: 'boolean', default: false},
    },
  })
  // Absolute, as each case runs it from its scratch repository.
  const program = resolve(options.cli ?? process.env.PROJECTIONS_CLI ?? BUILT_CLI)
  if (!existsSync(program)) {
    console.error(`No CLI at ${program}: build it (npm run tools -- build packages/cli), or name one with --cli or PROJECTIONS_CLI`)
    process.exitCode = 1
    return
  }
  const requiredToolchains = required(process.env[REQUIRE_VARIABLE])
  const all = discover(root).map(found => readCase(root, found))
  const unknown = (options.extractor ?? []).filter(id => !all.some(testCase => testCase.extractor === id))
  if (unknown.length) {
    console.error(`No cases for ${unknown.join(', ')}: an extractor's cases are in packages/extractors/<id>/tests/cases/`)
    process.exitCode = 1
    return
  }
  const cases = select(all, {extractors: options.extractor, filter: options.filter})
  const templates = new Map([...new Set(cases.map(testCase => testCase.extractor))].map(id => [id, templateOf(program, id)]))
  const probed = new Map()
  const toolchains = name => {
    if (!probed.has(name)) probed.set(name, probe(name))
    return probed.get(name)
  }
  const jobs = Number(options.jobs ?? Math.max(1, Math.min(MAX_DEFAULT_JOBS, Math.floor(availableParallelism() / 2))))
  if (!Number.isSafeInteger(jobs) || jobs < 1) {
    console.error(`--jobs is how many cases run at once, a whole number from 1, not ${options.jobs}`)
    process.exitCode = 1
    return
  }
  const results = await pool(cases, jobs, testCase =>
    verdict(testCase, {program, templates, toolchains, requiredToolchains, bless: options.bless, keep: options.keep}),
  )
  const missed = options.filter !== undefined && !cases.length && !options['allow-none']
  const failed = results.some(result => result.status === 'fail') || missed
  if (options.json) {
    process.stdout.write(`${JSON.stringify({status: failed ? 'fail' : 'pass', results}, null, 2)}\n`)
  } else {
    const directory = id => cases.find(testCase => testCase.id === id).directory
    console.log(report(results, {selected: cases.length > 0, directory}))
    if (missed) console.error(`--filter ${options.filter} selected no case`)
  }
  process.exitCode = failed ? 1 : 0
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main()
