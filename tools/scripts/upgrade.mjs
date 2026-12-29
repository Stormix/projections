// The upgrade test: a pull request's base is often extracted by an older release than its head, and one CLI compares
// both. For each built-in extractor with fixtures (upgrade/cases.yaml), it extracts the fixture with the released CLI
// that upgrade/release.json pins and with this checkout's, then compares them with this checkout's:
//
//   identity  the same files, released → new: no change and nothing `unknown`
//   pair      a before and after with real changes: released before → new after gives the same verdicts as new → new
//
// Failures on main are listed in upgrade/known.json, each with a reason; the list only shrinks. Both CLIs extract the
// same checked-out fixtures, so no commit but this one is checked out (decision 0003). `tools test upgrade` runs it.
//
//   node tools/scripts/upgrade.mjs [--from <projections>] [--to <projections>] [--extractor <id>]… [--strict] [--json]
//   node tools/scripts/upgrade.mjs --record          rewrite known.json from this run (reasons kept, new ones empty)
//   node tools/scripts/upgrade.mjs --pin-latest      pin the latest release in release.json
//   node tools/scripts/upgrade.mjs --check-latest    fail when release.json pins an older release than the latest
import {spawn, spawnSync} from 'node:child_process'
import {cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {availableParallelism} from 'node:os'
import {dirname, join, resolve as absolute, sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {parse} from 'yaml'
import {applicableKnown, coverage, missingSources, unknownSelectors} from './upgrade/suite.mjs'
import {hostTarget, latestTag, pinOf, readPin, releasedExecutable, scratch, writePin} from './upgrade/release.mjs'
import {
  beforeIds,
  describe,
  disagreements,
  errored,
  identityDetails,
  pairPaths,
  ratchet,
  recordedKnown,
  verdicts,
} from './upgrade/verdicts.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
const here = join(root, 'tools/scripts/upgrade')
const files = {cases: join(here, 'cases.yaml'), known: join(here, 'known.json'), release: join(here, 'release.json')}

/** The longest an extraction or comparison may take: the slowest built-ins compile a project first. */
const COMMAND_TIMEOUT_MS = 300_000

/** How long a timed-out CLI has to cancel its extractors after SIGTERM before its process group is killed. */
const KILL_GRACE_MS = 10_000

/** The cases run at once, at most: each runs its CLIs one after another. */
const MAX_CONCURRENCY = 4

/** The projection ID every case's repository defines. */
const PROJECTION = 'subject'

/** The checks a case can have. */
const IDENTITY = 'identity'
const PAIR = 'pair'

const {values: options} = parseArgs({
  options: {
    from: {type: 'string'},
    to: {type: 'string'},
    extractor: {type: 'string', multiple: true},
    strict: {type: 'boolean', default: false},
    json: {type: 'boolean', default: false},
    record: {type: 'boolean', default: false},
    'pin-latest': {type: 'boolean', default: false},
    'check-latest': {type: 'boolean', default: false},
    keep: {type: 'boolean', default: false},
  },
})

const readJson = path => JSON.parse(readFileSync(path, 'utf8'))

/** This checkout's built CLI, which `tools build packages/cli` writes. */
const defaultTo = () => join(root, 'packages/cli/dist', process.platform === 'win32' ? 'projections.exe' : 'projections')

/** An executable option as the cases' commands run it, from their own directories: a path made absolute, a bare name as is. */
const commandPath = given => (given.includes('/') || given.includes(sep) ? absolute(given) : given)

/** The oldest Java the Java built-ins' programs run on: the Java SDK's floor. */
const JAVA_FLOOR = 17

/** The feature release of the `java` on PATH (`17` for `17.0.2`, `8` for `1.8.0`), or 0 when it doesn't run. */
function javaFeature() {
  const result = spawnSync('java', ['-version'], {encoding: 'utf8'})
  const version = result.status === 0 ? /version "([^"]+)"/u.exec(`${result.stderr}${result.stdout}`)?.[1] : undefined
  if (!version) return 0
  const [first, second] = version.split(/[._+-]/u).map(Number)
  // Before Java 9, the feature release came second: 1.8.0.
  if (first === 1) return second
  else return first
}

/** Whether each toolchain a case may need runs here; `dotnet-programs`: the new CLI holds the .NET built-ins' programs. */
function toolchains(to) {
  const runs = argv => spawnSync(argv[0], argv.slice(1), {stdio: 'ignore'}).status === 0
  // A source build embeds them only when a .NET 10 SDK published them first (packages/cli/scripts/build.mjs).
  const programs = to !== defaultTo() || existsSync(join(root, 'packages/extractors/sdk-dotnet/cmd/publish'))
  return {
    node: true,
    sh: process.platform !== 'win32',
    python: runs(['python3', '-c', 'import sys; sys.exit(sys.version_info < (3, 9))']),
    go: runs(['go', 'version']),
    java: javaFeature() >= JAVA_FLOOR,
    dotnet: runs(['dotnet', '--version']),
    'dotnet-programs': programs,
  }
}

/** Runs `argv` in `cwd`, resolving with its exit status and output; never rejects. */
/** The last lines of a failed command's error output. */
const tail = text => text.trim().split('\n').slice(-3).join(' | ')

const windows = process.platform === 'win32'

/**
 * Runs `argv` in `cwd`, resolving with its exit status and output; never rejects. A command that runs out of time gets
 * SIGTERM first, so the CLI cancels the extractors it started (in process groups of their own), then, after
 * KILL_GRACE_MS, SIGKILL for its whole process group.
 */
function run(argv, cwd) {
  return new Promise(resolve => {
    // Its own process group on Unix, so the fallback reaches what it started in that group too.
    const child = spawn(argv[0], argv.slice(1), {cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: !windows})
    const out = []
    const err = []
    const signal = name => {
      try {
        process.kill(windows ? child.pid : -child.pid, name)
      } catch {
        // It already exited.
      }
    }
    let grace
    const timer = setTimeout(() => {
      signal('SIGTERM')
      grace = setTimeout(() => signal('SIGKILL'), KILL_GRACE_MS)
    }, COMMAND_TIMEOUT_MS)
    const settle = result => {
      clearTimeout(timer)
      clearTimeout(grace)
      resolve(result)
    }
    child.stdout.on('data', chunk => out.push(chunk))
    child.stderr.on('data', chunk => err.push(chunk))
    child.on('error', error => settle({status: -1, stdout: '', stderr: String(error)}))
    child.on('close', status => settle({status, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8')}))
  })
}

/** Renames every file below `directory` whose name ends with `suffix` to drop it. */
function strip(directory, suffix) {
  for (const name of readdirSync(directory)) {
    const path = join(directory, name)
    if (statSync(path).isDirectory()) strip(path, suffix)
    else if (name.endsWith(suffix)) renameSync(path, path.slice(0, -suffix.length))
  }
}

/** A committed Git repository at `directory` holding a revision's files and the case's projection definition. */
function repository(directory, testCase, revision, template) {
  for (const [destination, source] of Object.entries(revision)) {
    cpSync(join(root, source), join(directory, destination), {recursive: true})
  }
  if (testCase.strip) strip(directory, testCase.strip)
  for (const name of testCase.packages ?? []) {
    cpSync(join(root, 'node_modules', name), join(directory, 'node_modules', name), {recursive: true})
  }
  const definition = {...template, id: PROJECTION, inputs: testCase.inputs}
  delete definition.title
  mkdirSync(join(directory, '.projections', PROJECTION), {recursive: true})
  writeFileSync(join(directory, '.projections', PROJECTION, 'projection.json'), `${JSON.stringify(definition, null, 2)}\n`)
  writeFileSync(join(directory, '.gitignore'), 'node_modules\n')
  // The fixture commit ignores the user's hooks and signing, which could fail it, and a failure stops the case.
  const identity = [
    '-c',
    'core.hooksPath=/dev/null',
    '-c',
    'commit.gpgsign=false',
    '-c',
    'user.name=Upgrade',
    '-c',
    'user.email=upgrade@example.invalid',
  ]
  const git = args => {
    const result = spawnSync('git', [...identity, ...args], {cwd: directory, encoding: 'utf8'})
    if (result.status !== 0) throw new Error(`git ${args[0]} failed in the case repository: ${tail(result.stderr ?? '')}`)
  }
  git(['init', '-q'])
  git(['add', '--all'])
  git(['commit', '-qm', 'fixture'])
}

/** Extracts the repository at `directory` with `executable` into `output`, or throws with why it couldn't. */
async function extract(executable, directory, output, label, online) {
  const argv = [executable, '-C', directory, ...(online ? [] : ['--offline'])]
  argv.push('show', '-p', PROJECTION, '--trust', '--no-cache', '--output', output)
  const result = await run(argv, directory)
  if (result.status !== 0) throw new Error(`${label} couldn't extract: ${tail(result.stderr)}`)
  return readJson(output)
}

/** Compares two saved extractions with `executable`, the new CLI, in `directory`'s definition. */
async function compare(executable, directory, before, after) {
  const argv = [executable, '-C', directory, '--offline', 'compare', '-p', PROJECTION, '--before-extraction', before]
  argv.push('--after-extraction', after, '--json')
  const result = await run(argv, directory)
  if (result.status !== 0) throw new Error(`the new CLI couldn't compare: ${tail(result.stderr)}`)
  return JSON.parse(result.stdout)
}

/** Runs one case's checks in `directory`, returning a result per check. */
async function runCase(testCase, directory, cli) {
  const results = []
  const after = join(directory, 'after')
  mkdirSync(after)
  repository(after, testCase, testCase.after, cli.templates.get(testCase.extractor))
  const documents = join(directory, 'documents')
  mkdirSync(documents)
  const path = name => join(documents, `${name}.json`)
  const older = (from, name) => extract(cli.from, from, path(name), `the ${cli.tag} CLI`, testCase.online === true)
  const newer = (from, name) => extract(cli.to, from, path(name), 'the new CLI', testCase.online === true)
  try {
    const olderAfter = await older(after, 'old-after')
    const newerAfter = await newer(after, 'new-after')
    const found = verdicts(await compare(cli.to, after, path('old-after'), path('new-after')))
    const failed = Object.keys(found).length > 0
    results.push({check: IDENTITY, failed, details: failed ? identityDetails(found, olderAfter, newerAfter) : []})
  } catch (error) {
    results.push({check: IDENTITY, failed: true, error: error.message})
  }
  if (testCase.before === undefined) return results
  const before = join(directory, 'before')
  mkdirSync(before)
  repository(before, testCase, testCase.before, cli.templates.get(testCase.extractor))
  try {
    const olderBefore = await older(before, 'old-before')
    const newerBefore = await newer(before, 'new-before')
    if (!existsSync(path('new-after'))) await newer(after, 'new-after')
    const reference = await compare(cli.to, after, path('new-before'), path('new-after'))
    const mixed = await compare(cli.to, after, path('old-before'), path('new-after'))
    const expected = verdicts(reference)
    const found = disagreements(expected, verdicts(mixed))
    results.push({
      check: PAIR,
      failed: found.length > 0,
      changes: Object.keys(expected).length,
      details: found.map(({key, expected: wanted, actual: got}) => ({
        item: key,
        verdict: `${describe(got)}, where new → new gives ${describe(wanted)}`,
        paths: pairPaths(key, [beforeIds(mixed), beforeIds(reference)], olderBefore, newerBefore),
      })),
    })
  } catch (error) {
    results.push({check: PAIR, failed: true, error: error.message})
  }
  return results
}

/** Runs `work` over `list`, at most `limit` at a time, keeping the list's order in the results. */
async function pool(list, limit, work) {
  const results = Array.from({length: list.length})
  let next = 0
  const worker = async () => {
    while (next < list.length) {
      const index = next++
      results[index] = await work(list[index], index)
    }
  }
  await Promise.all(Array.from({length: Math.min(limit, list.length)}, worker))
  return results
}

/** The built-in extractors `executable` lists, with each one's definition template. */
function catalog(executable) {
  const listed = spawnSync(executable, ['extractor', 'list', '--json'], {encoding: 'utf8'})
  if (listed.status !== 0) throw new Error(`${executable} extractor list failed: ${tail(listed.stderr ?? '')}`)
  const ids = JSON.parse(listed.stdout).extractors.map(extractor => extractor.id)
  const templates = new Map()
  for (const id of ids) {
    const viewed = spawnSync(executable, ['extractor', 'view', id, '--json'], {encoding: 'utf8'})
    if (viewed.status !== 0) throw new Error(`${executable} extractor view ${id} failed: ${tail(viewed.stderr ?? '')}`)
    templates.set(id, JSON.parse(viewed.stdout).template)
  }
  return {ids, templates}
}

async function pinLatest(pin) {
  const tag = await latestTag(pin.repository)
  if (tag === pin.tag) return console.log(`release.json already pins the latest release, ${tag}.`)
  writePin(files.release, await pinOf(pin.repository, tag))
  console.log(`release.json now pins ${tag} (was ${pin.tag}). Run the test with --record and give new failures a reason.`)
}

async function checkLatest(pin) {
  const tag = await latestTag(pin.repository)
  if (tag === pin.tag) return console.log(`release.json pins the latest release, ${tag}.`)
  console.error(`release.json pins ${pin.tag}, but the latest release is ${tag}: run \`node tools/scripts/upgrade.mjs --pin-latest\`.`)
  process.exitCode = 1
}

/** An outcome's mark in the text report: `ok`, `known` for a listed failure, `FAIL` for any other. */
function mark(outcome) {
  if (!outcome.failed) return 'ok'
  if (outcome.known) return 'known'
  return 'FAIL'
}

function print(report) {
  for (const outcome of report.outcomes) {
    const extra = outcome.check === PAIR && !outcome.failed ? ` (${outcome.changes} changes agree)` : ''
    console.log(`${mark(outcome).padEnd(5)} ${outcome.extractor} ${outcome.check}${extra}`)
    if (!outcome.failed) continue
    if (outcome.error) console.log(`        ${outcome.error}`)
    for (const detail of outcome.details ?? []) {
      console.log(`        ${detail.item}: ${detail.verdict}`)
      for (const line of detail.paths ?? []) console.log(`          ${line}`)
    }
  }
  for (const skipped of report.skipped) console.log(`skip  ${skipped.extractor}: ${skipped.reason}`)
  for (const problem of report.problems) console.error(`error ${problem}`)
  const failed = report.outcomes.filter(outcome => outcome.failed).length
  console.log(
    `\n${report.from} → new: ${report.outcomes.length} checks, ${failed} failing (${report.known} known), ${report.skipped.length} skipped, ${report.problems.length} problems.`,
  )
}

/** The cases to run: those `--extractor` selects that the released CLI has and whose toolchains run here. */
function select(suite, older, available, tag) {
  const skipped = suite.uncovered.map(({extractor, reason}) => ({extractor, reason: `uncovered: ${reason}`}))
  const selected = []
  const problems = []
  for (const testCase of suite.cases) {
    if (options.extractor && !options.extractor.includes(testCase.extractor)) continue
    const missing = (testCase.toolchains ?? []).filter(name => !available[name])
    if (!older.templates.has(testCase.extractor)) {
      skipped.push({extractor: testCase.extractor, reason: `not in the ${tag} CLI`})
    } else if (missing.length > 0) {
      skipped.push({extractor: testCase.extractor, reason: `needs ${missing.join(', ')}`})
      if (options.strict) problems.push(`${testCase.extractor} needs ${missing.join(', ')}, which --strict requires`)
    } else {
      selected.push(testCase)
    }
  }
  return {selected, skipped, problems}
}

const key = ({extractor, check}) => `${extractor} ${check}`

/** Rewrites known.json from this run's failures (recordedKnown). */
function record(failures, known, ran, tag) {
  writeFileSync(files.known, `${JSON.stringify({from: tag, known: recordedKnown(failures, known, ran)}, null, 2)}\n`)
}

/** Refuses option combinations that would mislabel the results. */
function refuseConflicts() {
  // known.json names the pinned release its failures were recorded against; another CLI's would be misattributed.
  if (options.record && options.from !== undefined) {
    throw new Error("--record writes known.json against release.json's pin: run it without --from")
  }
}

async function main() {
  refuseConflicts()
  const pin = readPin(files.release)
  if (options['pin-latest']) return pinLatest(pin)
  if (options['check-latest']) return checkLatest(pin)
  const to = options.to === undefined ? defaultTo() : commandPath(options.to)
  if (to.includes(sep) && !existsSync(to)) throw new Error(`No new CLI at ${to}: build it with \`tools build packages/cli\`, or pass --to`)
  const from = options.from === undefined ? await releasedExecutable(pin, hostTarget()) : commandPath(options.from)
  const tag = options.from ? 'given' : pin.tag
  const suite = parse(readFileSync(files.cases, 'utf8'))
  const unknown = [...unknownSelectors(suite, options.extractor), ...missingSources(suite, root)]
  if (unknown.length > 0) throw new Error(unknown.join('\n'))
  const applicable = applicableKnown(readJson(files.known), pin.tag, {given: options.from !== undefined, record: options.record})
  const known = applicable.known
  const newer = catalog(to)
  const {selected, skipped, problems} = select(suite, catalog(from), toolchains(to), tag)
  problems.push(...coverage(suite, newer.ids), ...applicable.problems)
  const work = scratch()
  const cli = {from, to, tag, templates: newer.templates}
  const limit = Math.max(1, Math.min(MAX_CONCURRENCY, availableParallelism()))
  const results = await pool(selected, limit, async (testCase, index) => {
    const directory = join(work, `${index}-${testCase.extractor}`)
    mkdirSync(directory)
    return (await runCase(testCase, directory, cli)).map(result => ({extractor: testCase.extractor, ...result}))
  })
  if (!options.keep) rmSync(work, {recursive: true, force: true})
  const outcomes = results.flat()
  const failures = outcomes.filter(outcome => outcome.failed)
  const ran = new Set(outcomes.map(key))
  const listed = new Set(known.map(key))
  for (const outcome of outcomes) outcome.known = outcome.error === undefined && listed.has(key(outcome))
  if (options.record) {
    record(failures, known, ran, pin.tag)
    // Only a comparison that completed is recorded: a CLI that couldn't run is a problem still.
    problems.push(...errored(failures))
  } else {
    problems.push(...ratchet(failures, known, ran))
  }
  const report = {from: tag, known: failures.filter(failure => failure.known).length, outcomes, skipped, problems}
  if (options.json) console.log(JSON.stringify(report, null, 2))
  else print(report)
  if (problems.length > 0) process.exitCode = 1
}

await main()
