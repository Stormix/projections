// The extractor SDK conformance suite's runner (docs/contracts/extractors.md#conformance): for every SDK `.sdks/`
// declares, it builds its driver once and runs each case of the families of the tiers it declares (core always),
// minus the gaps `packages/schemas/fixtures/sdk/gaps.json` declares, comparing what the driver answers with what the
// case expects. `tools test sdk-conformance` runs it.
//
//   node tools/scripts/sdk-conformance.mjs [--sdk <language>]… [--family <name>] [--filter <text>] [--base <revision>] [--json]
import {spawnSync} from 'node:child_process'
import {mkdtempSync, readdirSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {isDeepStrictEqual, parseArgs} from 'node:util'
import {parse} from 'yaml'
import {cargoTargetDirectory} from './cargo-target-directory.mjs'
import {prepared} from './sdk-conformance/prepare.mjs'
import {ratchet} from './sdk-conformance/ratchet.mjs'
import {resultVerdict} from './sdk-conformance/result-cases.mjs'
import {failuresVerdict, unrunNote, unrunnable} from './sdk-conformance/tool-cases.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
const readJson = path => JSON.parse(readFileSync(path, 'utf8'))

/** The contract's tiers and families, every SDK's registry entry and the declared gaps. */
export function suite(repository = root) {
  const contract = readJson(join(repository, 'packages/schemas/fixtures/sdk/contract.json'))
  const sdks = readdirSync(join(repository, '.sdks'))
    .filter(name => name.endsWith('.yaml'))
    .toSorted()
    .map(name => parse(readFileSync(join(repository, '.sdks', name), 'utf8')))
  const gaps = readJson(join(repository, 'packages/schemas/fixtures/sdk/gaps.json'))
  return {contract, sdks, gaps}
}

/** A family's cases, each with an `id`: its fixture's, or, for `contract`, one per constant with its value. */
export function casesOf(family, contract, repository = root) {
  if (family.cases) return readJson(join(repository, 'packages/schemas/fixtures', family.cases)).cases
  if (family.name === 'contract') {
    return contract.constants.map(({name, value}) => ({id: name, name, expected: typeof value === 'object' ? value.bytes : value}))
  }
  throw new Error(`The family ${family.name} has no cases`)
}

/** The families an SDK runs: those of core and of every tier it declares. */
export function familiesOf(sdk, contract) {
  const tiers = new Set(['core', ...sdk.tiers])
  return contract.families.filter(family => tiers.has(family.tier))
}

/**
 * What's wrong with the gaps: one naming a case that doesn't exist or that the SDK doesn't run, a tier an SDK declares
 * that the contract doesn't have, and a ceiling other than their count (gaps can only be removed, lowering it).
 */
export function gapProblems({contract, sdks, gaps}, repository = root) {
  const problems = []
  const tiers = new Set(contract.tiers.map(tier => tier.name))
  let count = 0
  for (const sdk of sdks) {
    for (const tier of sdk.tiers) {
      if (!tiers.has(tier)) problems.push(`.sdks/${sdk.language}.yaml declares a tier ${tier}, which the contract doesn't have`)
    }
    const known = new Set(
      familiesOf(sdk, contract).flatMap(family => casesOf(family, contract, repository).map(({id}) => `${family.name}/${id}`)),
    )
    for (const key of Object.keys(gaps.gaps[sdk.language] ?? {})) {
      count++
      if (!known.has(key)) problems.push(`gaps.json: ${sdk.language} names ${key}, which isn't a case of a family it runs`)
    }
  }
  for (const language of Object.keys(gaps.gaps)) {
    if (!sdks.some(sdk => sdk.language === language)) problems.push(`gaps.json names ${language}, which .sdks/ doesn't declare`)
  }
  if (count !== gaps.ceiling) {
    problems.push(
      `gaps.json declares ${count} gaps and a ceiling of ${gaps.ceiling}: gaps can only be removed, so lower the ceiling to ${count}`,
    )
  }
  return problems
}

/** The families whose answers hold the paths of the case's files, which Windows writes with `\\`. */
const pathFamilies = new Set(['protocol'])

/** `value` with Windows separators written as `/`, as the cases are, in a family whose answers hold paths. */
const portable = (family, value) => (pathFamilies.has(family) ? JSON.parse(JSON.stringify(value).replaceAll('\\\\', '/')) : value)

/** `value`'s fields that `wanted` has. */
const pick = (value, wanted) => Object.fromEntries(Object.keys(wanted).map(key => [key, value?.[key]]))

/** The families whose cases are judged their own way, beyond comparing a successful answer with what is expected. */
const ownVerdicts = {
  failures: (family, testCase, answer) => failuresVerdict(testCase, answer, logged => matched(family, testCase, logged)),
  result: (_family, testCase, answer) => resultVerdict(testCase, answer),
}

/** Whether a driver's answer is what the case expects, and if not, why. */
export function verdict(family, testCase, answer) {
  if (testCase.error !== undefined) {
    return answer.error === testCase.error
      ? undefined
      : `expected the error ${JSON.stringify(testCase.error)}, got ${JSON.stringify(answer)}`
  }
  if (testCase.errorStartsWith !== undefined) {
    return answer.error?.startsWith(testCase.errorStartsWith)
      ? undefined
      : `expected an error starting ${JSON.stringify(testCase.errorStartsWith)}, got ${JSON.stringify(answer)}`
  }
  if (answer.error !== undefined) return `failed: ${answer.error}`
  return (ownVerdicts[family] ?? matched)(family, testCase, answer)
}

/** Whether a successful `answer` is what `testCase` expects. */
function matched(family, testCase, answer) {
  const expected = portable(family, expectation(family, testCase))
  const value = family === 'tokens' && !testCase.pieces ? {expected: answer.value?.expected} : portable(family, answer.value)
  const wanted = family === 'tokens' && answer.value?.pieces === undefined ? {expected: expected.expected} : expected
  return isDeepStrictEqual(family === 'tokens' ? pick(value, wanted) : value, wanted)
    ? undefined
    : `expected ${JSON.stringify(wanted)}, got ${JSON.stringify(value)}`
}

/** What a successful answer's value must be. */
function expectation(family, testCase) {
  switch (family) {
    case 'protocol':
      return testCase.expected ?? testCase.report
    case 'round-trip':
      return testCase.value
    case 'tokens':
      return {expected: testCase.expected, ...(testCase.pieces ? {pieces: testCase.pieces} : {})}
    default:
      return testCase.expected
  }
}

/** The first of `python3` and `python` (Windows has only the second) that is Python 3.9 or later. */
function python() {
  const launchers = ['python3', 'python']
  const found = launchers.find(
    name => spawnSync(name, ['-c', 'import sys; assert sys.version_info >= (3, 9)'], {stdio: 'ignore'}).status === 0,
  )
  if (!found) throw new Error(`No Python 3.9 or later: none of ${launchers.join(', ')} is one`)
  return found
}

/**
 * A command of `.sdks/`, its placeholders filled: `{out}`, the driver's build directory, `{cargo-target}` and
 * `{python}`. Cargo and Python are looked for only by a command that names them.
 */
function command(spec, places) {
  const fill = text =>
    text
      .replaceAll('{out}', places.out)
      .replaceAll('{cargo-target}', () => places.cargoTarget())
      .replaceAll('{python}', () => places.python())
  const env = Object.fromEntries(Object.entries(spec.env ?? {}).map(([name, value]) => [name, fill(value)]))
  return {argv: spec.argv.map(fill), cwd: join(root, spec.cwd ?? ''), env: {...process.env, ...env}}
}

/**
 * What an SDK runs for `options`, known before any driver builds: the `cases` of its families that `--family` and
 * `--filter` select, the IDs of every case it would run without the filter (`eligible`), and those the filter selects
 * that it declares as gaps (`gapped`, as `family/id`).
 */
export function selection(sdk, {contract, gaps}, options, repository = root) {
  const skipped = gaps.gaps[sdk.language] ?? {}
  const selected = {cases: [], eligible: [], gapped: []}
  for (const family of familiesOf(sdk, contract)) {
    if (options.family && family.name !== options.family) continue
    for (const given of casesOf(family, contract, repository)) {
      const matches = !options.filter || given.id.includes(options.filter)
      if (`${family.name}/${given.id}` in skipped) {
        if (matches) selected.gapped.push(`${family.name}/${given.id}`)
        continue
      }
      selected.eligible.push(given.id)
      if (matches) selected.cases.push({family, given})
    }
  }
  return selected
}

/** Runs the cases `selected` gives one SDK, building its driver first: each failure, and how many cases ran. */
function runSdk(sdk, selected) {
  const out = mkdtempSync(join(tmpdir(), `projections-conformance-${sdk.language}-`))
  let target
  let launcher
  const places = {out, cargoTarget: () => (target ??= cargoTargetDirectory(root)), python: () => (launcher ??= python())}
  const failures = []
  let ran = 0
  const runnable = selected.cases.filter(({given}) => !unrunnable(given))
  const unrun = selected.cases.length - runnable.length
  try {
    if (sdk.driver.build) {
      const build = command(sdk.driver.build, places)
      const built = spawnSync(build.argv[0], build.argv.slice(1), {cwd: build.cwd, env: build.env, encoding: 'utf8'})
      if (built.status !== 0) {
        return {failures: [{family: '-', id: '-', message: `the driver didn't build: ${built.stderr || built.error}`}], ran}
      }
    }
    const run = command(sdk.driver.run, places)
    for (const {family, given} of runnable) {
      const {testCase, cleanup} = prepared(family.name, given)
      try {
        const answered = spawnSync(run.argv[0], run.argv.slice(1), {
          cwd: run.cwd,
          env: run.env,
          input: JSON.stringify({family: family.name, case: testCase}),
          encoding: 'utf8',
        })
        ran++
        // A driver answers an SDK's failure as JSON and exits 0: a crash or another exit is the driver's own failure.
        if (answered.error || answered.status !== 0) {
          const why = answered.error?.message ?? `exited with ${answered.status ?? answered.signal}`
          failures.push({family: family.name, id: given.id, message: `the driver ${why}: ${answered.stderr}`})
          continue
        }
        let answer
        try {
          answer = JSON.parse(answered.stdout)
        } catch {
          failures.push({family: family.name, id: given.id, message: `the driver answered no JSON: ${answered.stdout}${answered.stderr}`})
          continue
        }
        const message = verdict(family.name, testCase, answer)
        if (message) failures.push({family: family.name, id: given.id, message})
      } finally {
        cleanup?.()
      }
    }
  } finally {
    rmSync(out, {recursive: true, force: true})
  }
  return {failures, ran, unrun}
}

/** A selector that names no SDK or family, which would otherwise run nothing and pass. */
function selectorProblems({contract, sdks}, options) {
  const problems = []
  for (const language of options.sdk ?? []) {
    if (!sdks.some(sdk => sdk.language === language)) {
      problems.push(`--sdk ${language}: .sdks/ declares ${sdks.map(sdk => sdk.language).join(', ')}`)
    }
  }
  if (options.family && !contract.families.some(family => family.name === options.family)) {
    problems.push(`--family ${options.family}: the contract's families are ${contract.families.map(family => family.name).join(', ')}`)
  }
  return problems
}

/** Edit distance for ranking case names after a miss. Keep one row, bounded by the case name. */
function distance(filter, id) {
  const row = Array.from({length: id.length + 1}, (_, i) => i)
  for (const character of filter) {
    let diagonal = row[0]++
    for (let i = 1; i <= id.length; i++) {
      const above = row[i]
      row[i] = Math.min(above + 1, row[i - 1] + 1, diagonal + Number(character !== id[i - 1]))
      diagonal = above
    }
  }
  return row[id.length]
}

/**
 * What's wrong with an explicit `filter` that selects no case in any of `selections` (each SDK's [`selection`]): it
 * matches only cases those SDKs declare as gaps, which it names, or nothing, with the eligible case IDs nearest it. One
 * SDK may select none, as it may lack a tier or skip a case: only the whole selection needs to match.
 */
export function filterProblem(filter, selections) {
  if (filter === undefined || selections.some(({selected}) => selected.cases.length)) return
  const gapped = selections.flatMap(({sdk, selected}) => selected.gapped.map(id => `${id} (${sdk.language})`))
  if (gapped.length) {
    return `--filter ${filter} matches only cases the selected SDKs declare as gaps in packages/schemas/fixtures/sdk/gaps.json: ${gapped.join(', ')}`
  }
  const eligible = new Set(selections.flatMap(({selected}) => selected.eligible))
  const closest = [...eligible]
    .map(id => ({id, score: distance(filter, id)}))
    .toSorted((a, b) => a.score - b.score)
    .slice(0, 3)
  const hint = closest.length ? `: closest case IDs: ${closest.map(item => item.id).join(', ')}` : ''
  return `--filter ${filter} matched no cases across the selected SDKs${hint}`
}

function main() {
  const {values: options} = parseArgs({
    options: {
      sdk: {type: 'string', multiple: true},
      family: {type: 'string'},
      filter: {type: 'string'},
      base: {type: 'string'},
      json: {type: 'boolean', default: false},
    },
  })
  const loaded = suite()
  const problems = [...gapProblems(loaded), ...ratchet(loaded.gaps, root), ...selectorProblems(loaded, options)]
  const selections = loaded.sdks
    .filter(sdk => !options.sdk || options.sdk.includes(sdk.language))
    .map(sdk => ({sdk, selected: selection(sdk, loaded, options)}))
  // A filter that selects nothing fails before any driver builds.
  const missed = filterProblem(options.filter, selections)
  if (missed && !problems.length) problems.push(missed)
  const results = missed ? [] : selections.map(({sdk, selected}) => ({sdk: sdk.language, ...runSdk(sdk, selected)}))
  const failed = problems.length > 0 || results.some(result => result.failures.length > 0)
  if (options.json) process.stdout.write(`${JSON.stringify({status: failed ? 'fail' : 'pass', problems, results}, null, 2)}\n`)
  else {
    for (const problem of problems) console.error(problem)
    for (const {sdk, failures, ran, unrun} of results) {
      console.log(`${sdk}: ${ran - failures.length} of ${ran} cases pass${unrunNote(unrun)}`)
      for (const {family, id, message} of failures) console.log(`  ${family}/${id}: ${message}`)
    }
  }
  process.exitCode = failed ? 1 : 0
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
