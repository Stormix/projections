// `test`: workspace suites, Rust crates, built-in extractors' end-to-end cases and, only when asked, one browser project.
import {existsSync, mkdtempSync, readdirSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {coverageTable, measure, writeSummary, type WorkspaceCoverage} from '../../lib/coverage.ts'
import {bound, TOOLS} from '../../lib/gates.ts'
import {crateName, findUnit, hasScripts, inDependencyOrder, loadUnits, npmName, type Unit, unitsAt} from '../../lib/packages.ts'
import {parseProblems, plain, tail, type Problem} from '../../lib/problems.ts'
import {type Command, readJson, run} from '../../lib/repo.ts'
import {availableMemory, gigabytes} from '../../lib/machine.ts'
import {builds, cargoDecides} from '../../lib/builds.ts'
import {buildReport} from './build.ts'
import {changeSet, UsageError} from './change-set.ts'
import {failedStepTailLines, lowMemoryBytes, millisecondsPerSecond, testFailureLimit, testNextCommands} from '../../constants.ts'
import {present} from '../../lib/guards.ts'
import {solutionIn} from '../../lib/dotnet.ts'
import {elixirTestCommand} from '../../lib/elixir.ts'
import {floorJdk, floorOutput, javaBuild} from '../../lib/java.ts'
import {phpTests} from '../../lib/php.ts'
import {rake} from '../../lib/ruby.ts'

export interface TestOptions {
  target?: string | undefined
  affected?: boolean | undefined
  since?: string | undefined
  rust?: boolean | undefined
  /** Build each tested workspace's out-of-date dist and dependencies first (default); `false` tests the output as it is. */
  build?: boolean | undefined
  browser?: string | undefined
  /** Only tests whose name matches: node's --test-name-pattern, cargo test's filter, Playwright's --grep. */
  filter?: string | undefined
  limit?: number | undefined
  /**
   * Measure the line, branch and function coverage of each workspace's Node tests over its src/, writing reports to
   * coverage/; with no target, every renderer workspace's.
   */
  coverage?: boolean | undefined
}

export interface Run {
  target: string
  command: Command
  /** The workspace to build first when it is out of date, when not `target`: the CLI, which an end-to-end case runs. */
  prepares?: string
  /** Measure the run's coverage: its Node processes record it (NODE_V8_COVERAGE) for `measure` to read. */
  coverage?: boolean
}

export interface TestRun {
  target: string
  command: string
  status: 'pass' | 'fail'
  durationMs: number
  passed?: number
  failed?: number
  problems?: Problem[]
  moreProblems?: number
  tail?: string[]
  coverage?: WorkspaceCoverage
}

/** The workspaces `test --coverage` measures without a target: the renderer SDK, kit, testing and built-in renderers. */
const COVERED_BY_DEFAULT = 'packages/renderers/'

/** Counts from node:test (TAP and spec reporters), cargo test and Playwright summaries. */
export function counts(printed: string): {passed?: number; failed?: number} {
  // Colored or with Windows' CRLF, as dotnet test's summary is on Windows, `$` wouldn't match a line's end.
  const output = plain(printed)
  let passed = 0
  let failed = 0
  let seen = false
  for (const match of output.matchAll(/^(?:# |ℹ )(pass|fail) (\d+)$/gmu)) {
    seen = true
    if (match[1] === 'pass') passed += Number(match[2])
    else failed += Number(match[2])
  }
  for (const match of output.matchAll(/test result: \w+\. (\d+) passed; (\d+) failed/gu)) {
    seen = true
    passed += Number(match[1])
    failed += Number(match[2])
  }
  for (const match of output.matchAll(/^\s+(\d+) (passed|failed|flaky)\b/gmu)) {
    seen = true
    if (match[2] === 'passed') passed += Number(match[1])
    else if (match[2] === 'failed') failed += Number(match[1])
  }
  // ExUnit's summary (mix test): `1 doctest, 12 tests, 0 failures, 11 excluded` (`(11 excluded)` from Elixir 1.19), its
  // doctests counted beside its tests and those it didn't run (excluded, skipped) among them; from Elixir 1.20,
  // `Result: 13 passed` or `Result: 12/13 passed`, of those that ran.
  for (const match of output.matchAll(/^(?:(\d+) doctests?, )?(\d+) tests?, (\d+) failures?([^\r\n]*)/gmu)) {
    seen = true
    const failures = Number(match[3])
    const notRun = [...(match[4] ?? '').matchAll(/\b(\d+) (?:excluded|skipped)\b/gu)].reduce((sum, item) => sum + Number(item[1]), 0)
    passed += Number(match[1] ?? 0) + Number(match[2]) - failures - notRun
    failed += failures
  }
  for (const match of output.matchAll(/^Result: (\d+)(?:\/(\d+))? passed\b/gmu)) {
    seen = true
    passed += Number(match[1])
    failed += Number(match[2] ?? match[1]) - Number(match[1])
  }
  // Microsoft.Testing.Platform's summary (dotnet test): `  succeeded: 4` and `  failed: 0`.
  for (const match of output.matchAll(/^\s+(succeeded|failed): (\d+)\s*$/gmu)) {
    seen = true
    if (match[1] === 'succeeded') passed += Number(match[2])
    else failed += Number(match[2])
  }
  return seen ? {passed, failed} : {}
}

const MAX_BROWSER_WORKERS = 2

/**
 * NODE_OPTIONS selecting the tests whose name matches. Workspaces' test scripts name their files
 * (`node --test test/*.test.mjs`), and node reads options only before those, so an appended one is ignored.
 */
export function nodeTestPattern(filter: string): string {
  return [process.env.NODE_OPTIONS, `--test-name-pattern="${filter.replaceAll(/[\\"]/gu, '\\$&')}"`].filter(Boolean).join(' ')
}

/** A Go module's tests: every package in it, uncached, the tests whose name matches `filter` when there is one. */
function goTest(unit: Unit, filter: string | undefined): Run {
  return {
    target: unit.path,
    command: {argv: ['go', 'test', '-count=1', ...(filter === undefined ? [] : ['-run', filter]), './...'], cwd: unit.path},
  }
}

/**
 * A Java project's tests, by its own JDK-only build (`java Build.java test`), those whose name holds `filter`; and again
 * on the floor JDK where CI installed it, where macOS and Windows refuse to read a revision on disk, as the libraries' tests then assert.
 */
function javaTests(unit: Unit, filter: string | undefined): Run[] {
  const filtered = filter === undefined ? [] : [filter]
  const floor = floorJdk()
  return [
    {target: unit.path, command: {argv: ['java', javaBuild, 'test', ...filtered], cwd: unit.path}},
    ...(floor === undefined
      ? []
      : [
          {
            target: unit.path,
            command: {argv: [join(floor, 'bin', 'java'), javaBuild, 'test', '--out', floorOutput, ...filtered], cwd: unit.path},
          },
        ]),
  ]
}

/** A Swift package's Swift Testing tests (`swift test`; it has no XCTest ones), those whose name matches `filter`. */
function swiftTest(unit: Unit, filter: string | undefined): Run {
  const argv = ['swift', 'test', '--disable-xctest', ...(filter === undefined ? [] : ['--filter', filter])]
  return {target: unit.path, command: {argv, cwd: unit.path}}
}

/** A Mix project's tests (`mix test`), those whose full name is `filter`. */
function elixirTest(unit: Unit, filter: string | undefined): Run {
  return {target: unit.path, command: {...elixirTestCommand(filter), cwd: unit.path}}
}

/** A PHP project's tests, by its own runner (`php -n tests/run.php`), those whose name holds `filter`. */
function phpTest(unit: Unit, filter: string | undefined): Run {
  return {target: unit.path, command: {argv: ['php', '-n', phpTests, ...(filter === undefined ? [] : [filter])], cwd: unit.path}}
}

/** A Ruby project's tests, by its own `Rakefile` (`rake test`), those whose name matches `filter` when there is one. */
function rubyTest(unit: Unit, filter: string | undefined): Run {
  // Rake's test task puts TESTOPTS into a shell command, so the pattern is quoted there, as a shell reads it. Minitest
  // reads a pattern as everything between the first and the last `/`, so one inside it needs no escaping.
  const named = filter === undefined ? [] : [`TESTOPTS=--name="/${filter.replaceAll(/["$\x60\\]/gu, '\\$&')}/"`]
  return {target: unit.path, command: {argv: rake('test', ...named), cwd: unit.path}}
}

/** The target that runs the extractor SDKs' conformance suite (tools/scripts/sdk-conformance.mjs). */
export const SDK_CONFORMANCE = 'sdk-conformance'

/** The target that runs every built-in extractor's end-to-end cases (tools/scripts/extractor-cases.mjs). */
export const EXTRACTOR_CASES = 'extractor-cases'

/** The target that runs the upgrade test (tools/scripts/upgrade.mjs): the latest release's extractions, compared by this checkout. */
export const UPGRADE = 'upgrade'

/** The workspace whose build is the CLI the end-to-end cases run. */
const CLI_WORKSPACE = 'packages/cli'

/** Where a built-in extractor's end-to-end cases are, in its directory. */
const CASES_DIRECTORY = 'tests/cases'

/** The end-to-end cases' runner, run with `args`, after building the CLI it runs when it is out of date. */
function casesRun(target: string, args: string[], filter: string | undefined): Run {
  return {
    target,
    command: {argv: ['node', 'tools/scripts/extractor-cases.mjs', ...args, ...(filter === undefined ? [] : ['--filter', filter])]},
    prepares: CLI_WORKSPACE,
  }
}

/** The end-to-end cases of `unit`, when it is a built-in extractor that has them: the runner for its ID alone. */
function extractorCases(root: string, unit: Unit, filter: string | undefined): Run | undefined {
  const match = /^packages\/extractors\/([^/]+)$/u.exec(unit.path)
  if (!match?.[1] || !existsSync(join(root, unit.path, CASES_DIRECTORY))) return undefined
  // Beside the crate's tests, a filter may name only those: selecting no case then passes, as cargo's does.
  return casesRun(`${unit.path} (cases)`, ['--extractor', match[1], ...(filter === undefined ? [] : ['--allow-none'])], filter)
}

/** The end-to-end cases runner's own tests. */
function casesRunnerTests(root: string): string[] {
  const directory = 'tools/scripts/extractor-cases'
  return readdirSync(join(root, directory))
    .filter(name => name.endsWith('.test.mjs'))
    .toSorted()
    .map(name => `${directory}/${name}`)
}

/**
 * A .NET solution's tests (dotnet test on Microsoft.Testing.Platform, which its global.json selects), restored with its
 * lock files enforced, the test methods whose name contains `filter` when there is one.
 */
function dotnetTest(root: string, unit: Unit, filter: string | undefined): Run {
  const solution = solutionIn(root, unit.path)
  return {
    target: unit.path,
    command: {
      argv: [
        'dotnet',
        'test',
        '--solution',
        solution,
        '-p:RestoreLockedMode=true',
        ...(filter === undefined ? [] : ['--filter-method', `*${filter}*`]),
      ],
      cwd: unit.path,
    },
  }
}

/** The test commands for the options: workspace suites, Rust crates and, only when asked, one browser project. */
export function testPlan(root: string, options: TestOptions): {runs: Run[]; notes: string[]} {
  const units = loadUnits(root)
  const notes: string[] = []
  const runs: Run[] = []
  const filter = options.filter
  if (filter !== undefined && !options.target && !options.affected && options.since === undefined) {
    throw new UsageError('--filter needs a target or --affected', `${TOOLS} test packages/renderers/graph --filter layout`)
  }
  if (options.coverage && options.browser) {
    throw new UsageError('--coverage measures the Node tests, not a browser suite', `${TOOLS} test packages/renderers/graph --coverage`)
  }
  let targets: Unit[] | undefined
  if (options.coverage && !options.target && !options.affected && options.since === undefined) {
    targets = units.filter(unit => unit.path.startsWith(COVERED_BY_DEFAULT))
  }
  if (options.target === SDK_CONFORMANCE) {
    // The extractor SDKs' shared conformance suite: one runner, a driver per SDK (.sdks/).
    // The runner's own tests first, then the runner.
    const tests = ['node', '--test', 'tools/scripts/sdk-conformance/ratchet.test.mjs', 'tools/scripts/sdk-conformance/filter.test.mjs']
    const argv = ['node', 'tools/scripts/sdk-conformance.mjs', ...(filter === undefined ? [] : ['--filter', filter])]
    return {
      runs: [
        {target: SDK_CONFORMANCE, command: {argv: tests}},
        {target: SDK_CONFORMANCE, command: {argv}},
      ],
      notes,
    }
  }
  if (options.target === UPGRADE) {
    // The runner's own tests, then the runner, on the CLI this checkout builds first; --filter picks one extractor.
    const argv = ['node', 'tools/scripts/upgrade.mjs', ...(filter === undefined ? [] : ['--extractor', filter])]
    return {
      runs: [
        {
          target: UPGRADE,
          command: {argv: ['node', '--test', 'tools/scripts/upgrade/verdicts.test.mjs', 'tools/scripts/upgrade/suite.test.mjs']},
        },
        {target: UPGRADE, command: {argv}, prepares: CLI_WORKSPACE},
      ],
      notes,
    }
  }
  if (options.target === EXTRACTOR_CASES) {
    // Every built-in extractor's end-to-end cases, through the built CLI: the runner's own tests first, then the runner.
    return {
      runs: [
        {target: EXTRACTOR_CASES, command: {argv: ['node', '--test', ...casesRunnerTests(root)]}},
        casesRun(EXTRACTOR_CASES, [], filter),
      ],
      notes,
    }
  }
  if (options.target) {
    const unit = findUnit(units, options.target)
    if (!unit) throw new UsageError(`No workspace or crate ${options.target}`, `${TOOLS} map lists them`)
    targets = [unit]
  } else if (options.affected || options.since !== undefined) {
    const set = changeSet(root, options.since)
    const paths = inDependencyOrder(units, [...set.affected.changed, ...set.affected.dependants])
    targets = unitsAt(units, paths)
    if (!targets.length) notes.push('No workspace or crate changed.')
  }
  if (options.browser) {
    const project = options.browser
    const candidates = (targets ?? units).filter(unit => unit.scripts.includes('test:browser'))
    if (!candidates.length) notes.push('No selected workspace has browser tests.')
    for (const unit of candidates) {
      const manifest = `${unit.path}/package.json`
      const script = present(readJson(root, manifest, hasScripts)?.scripts?.['test:browser'], `${manifest}'s test:browser script`)
      const playwright = /playwright test\s*$/u.test(script)
      runs.push({
        target: `${unit.path} (browser)`,
        command: {
          argv: [
            'npm',
            'run',
            'test:browser',
            '--workspace',
            npmName(unit),
            ...(playwright
              ? ['--', '--project', project, '--workers', String(MAX_BROWSER_WORKERS), ...(filter === undefined ? [] : ['--grep', filter])]
              : []),
          ],
        },
      })
      if (!playwright) notes.push(`${unit.path}'s browser suite isn't Playwright; it runs as its script defines.`)
    }
    const memory = availableMemory()
    if (memory.available < lowMemoryBytes) {
      notes.push(
        `Only ${gigabytes(memory.available)} memory available; browser suites run one at a time with ${MAX_BROWSER_WORKERS} workers.`,
      )
    }
    return {runs, notes}
  }
  if (!targets) {
    runs.push({target: 'all workspaces', command: {argv: ['npm', 'test']}})
    if (options.rust) runs.push({target: 'all crates', command: {argv: ['cargo', 'test', '--locked', '--workspace']}})
    runs.push(...units.filter(unit => unit.kinds.includes('go')).map(unit => goTest(unit, filter)))
    runs.push(...units.filter(unit => unit.kinds.includes('dotnet')).map(unit => dotnetTest(root, unit, filter)))
    runs.push(...units.filter(unit => unit.kinds.includes('java')).flatMap(unit => javaTests(unit, filter)))
    runs.push(...units.filter(unit => unit.kinds.includes('swift')).map(unit => swiftTest(unit, filter)))
    runs.push(...units.filter(unit => unit.kinds.includes('elixir')).map(unit => elixirTest(unit, filter)))
    runs.push(...units.filter(unit => unit.kinds.includes('php')).map(unit => phpTest(unit, filter)))
    runs.push(...units.filter(unit => unit.kinds.includes('ruby')).map(unit => rubyTest(unit, filter)))
    return {runs, notes}
  }
  const crates: string[] = []
  const cases: Run[] = []
  for (const unit of targets) {
    if (unit.kinds.includes('go') && !options.coverage) runs.push(goTest(unit, filter))
    if (unit.kinds.includes('dotnet') && !options.coverage) runs.push(dotnetTest(root, unit, filter))
    if (unit.kinds.includes('java') && !options.coverage) runs.push(...javaTests(unit, filter))
    if (unit.kinds.includes('swift') && !options.coverage) runs.push(swiftTest(unit, filter))
    if (unit.kinds.includes('elixir') && !options.coverage) runs.push(elixirTest(unit, filter))
    if (unit.kinds.includes('php') && !options.coverage) runs.push(phpTest(unit, filter))
    if (unit.kinds.includes('ruby') && !options.coverage) runs.push(rubyTest(unit, filter))
    if (unit.kinds.includes('npm') && unit.scripts.includes('test')) {
      runs.push({
        target: unit.path,
        command: {
          argv: ['npm', 'test', '--workspace', npmName(unit)],
          ...(filter === undefined ? {} : {env: {NODE_OPTIONS: nodeTestPattern(filter)}}),
        },
        ...(options.coverage ? {coverage: true} : {}),
      })
    } else if (options.coverage && unit.kinds.includes('npm')) {
      notes.push(`${unit.path} has no test script, so no coverage.`)
    }
    if (options.coverage) continue
    // A crate-only target, or any crate when Rust is asked for or affected.
    const rust = options.rust === true || !unit.kinds.includes('npm') || options.affected === true || options.since !== undefined
    if (unit.kinds.includes('crate') && rust) crates.push(crateName(unit))
    const extractor = extractorCases(root, unit, filter)
    if (extractor) cases.push(extractor)
  }
  if (crates.length) {
    runs.push({
      target: crates.length === 1 ? crates.join(', ') : `${crates.length} crates`,
      command: {argv: ['cargo', 'test', '--locked', ...crates.flatMap(crate => ['-p', crate]), ...(filter === undefined ? [] : [filter])]},
    })
  }
  // After the crates' tests: the cases run the CLI, which builds the extractors in again.
  runs.push(...cases)
  if (
    options.coverage &&
    targets.some(unit =>
      unit.kinds.some(
        kind =>
          kind === 'crate' ||
          kind === 'go' ||
          kind === 'dotnet' ||
          kind === 'java' ||
          kind === 'swift' ||
          kind === 'elixir' ||
          kind === 'php' ||
          kind === 'ruby',
      ),
    )
  ) {
    notes.push('--coverage measures Node tests alone: Go, Rust, .NET, Java, Swift, Elixir, PHP and Ruby tests did not run.')
  }
  if (!runs.length && targets.length) notes.push('The selected targets have no test script; pass --rust for their crates.')
  return {runs, notes}
}

/**
 * Builds what a workspace's unit tests read that is out of date, its own dist and its dependencies', as `tools build`
 * would, so they never run against old output; with `build: false` (`--no-build`), only says what is out of date. Undefined for a
 * target that builds nothing.
 */
async function prepare(root: string, unit: Unit | undefined, options: TestOptions, progress?: (line: string) => void) {
  if (!unit?.kinds.includes('npm') || (!builds(unit) && !unit.dependsOn.length)) return undefined
  const report = await buildReport(root, {target: unit.path, stale: true, dryRun: options.build === false, limit: options.limit}, progress)
  return report.steps
}

/** Measures what a run recorded, then removes the record. */
async function measured(root: string, workspace: string, directory: string): Promise<WorkspaceCoverage> {
  try {
    return await measure(root, workspace, directory)
  } finally {
    rmSync(directory, {recursive: true, force: true})
  }
}

export async function testReport(root: string, options: TestOptions, progress?: (line: string) => void) {
  const {runs, notes} = testPlan(root, options)
  const units = loadUnits(root)
  const results: TestRun[] = []
  // Every run's workspace is built before any test runs: a suite may read another selected workspace's output, as the
  // renderer SDK's notices test reads each built-in renderer's.
  // A workspace two runs read (the CLI every end-to-end cases run runs) builds once, and each run sees how it went.
  const preparedBuilds = new Map<string, Awaited<ReturnType<typeof prepare>>>()
  const prepared = []
  for (const {target, prepares} of runs) {
    const workspace = prepares ?? target
    if (!options.browser && !preparedBuilds.has(workspace)) {
      preparedBuilds.set(
        workspace,
        await prepare(
          root,
          units.find(unit => unit.path === workspace),
          options,
          progress,
        ),
      )
    }
    prepared.push(preparedBuilds.get(workspace))
  }
  for (const [index, {target, command, coverage}] of runs.entries()) {
    const steps = prepared[index]
    for (const step of steps ?? []) {
      const built = `Built ${step.workspace} first (${step.reason}).`
      if (step.status === 'built' && !notes.includes(built)) notes.push(built)
      if (step.status !== 'planned' || step.reason === cargoDecides) continue
      notes.push(`${step.workspace} is out of date (${step.reason}): ${target}'s tests ran against its old output.`)
    }
    const broken = steps?.find(step => step.status === 'failed')
    if (broken) {
      // Its tests would run against old output: the build's failure is the run's.
      results.push({
        target,
        command: `${TOOLS} build ${target}`,
        status: 'fail',
        durationMs: 0,
        ...(broken.problems ? {problems: broken.problems} : {}),
        ...(broken.moreProblems === undefined ? {} : {moreProblems: broken.moreProblems}),
        tail: [`${broken.workspace} failed to build, so ${target}'s tests didn't run`, ...(broken.tail ?? [])],
      })
      continue
    }
    progress?.(`▸ ${target}: ${command.argv.join(' ')}`)
    const recording = coverage ? mkdtempSync(join(tmpdir(), 'tools-coverage-')) : undefined
    const ran = await run(root, recording === undefined ? command : {...command, env: {...command.env, NODE_V8_COVERAGE: recording}})
    const status = ran.exitCode === 0 ? 'pass' : 'fail'
    const cwd = units.find(unit => unit.path === target)?.path ?? ''
    const problems =
      status === 'fail' ? parseProblems(ran.output, root, cwd).filter(problem => !/subtests? failed/u.test(problem.message)) : []
    progress?.(`  ${status} (${Math.round(ran.durationMs / millisecondsPerSecond)}s)`)
    results.push({
      target,
      command: ran.command,
      status,
      durationMs: ran.durationMs,
      ...counts(ran.output),
      ...(status === 'fail' ? bound(problems, options.limit ?? testFailureLimit) : {}),
      ...(status === 'fail' && !problems.length
        ? {tail: ran.missing ? [`${ran.missing} is not installed`] : tail(ran.output, failedStepTailLines)}
        : {}),
      ...(recording === undefined ? {} : {coverage: await measured(root, target, recording)}),
    })
    if (recording !== undefined && status === 'fail') notes.push(`${target}'s tests failed: its coverage counts only what ran.`)
  }
  const measuredRuns = results.flatMap(result => (result.coverage ? [result.coverage] : []))
  if (measuredRuns.length) {
    notes.push(
      `Coverage (also in ${writeSummary(root, measuredRuns)}; HTML and lcov per workspace beside it):\n${coverageTable(measuredRuns)}`,
    )
  }
  const failed = results.filter(result => result.status === 'fail')
  return {
    status: failed.length ? ('fail' as const) : ('pass' as const),
    runs: results,
    notes,
    next: failed.length
      ? [
          ...failed.flatMap(
            result =>
              result.problems
                ?.filter(problem => problem.file !== undefined)
                .slice(0, 1)
                .map(problem => `${TOOLS} explain ${problem.file}`) ?? [],
          ),
          `${TOOLS} test ${options.target ?? '--affected'}`,
        ].slice(0, testNextCommands)
      : [options.browser ? `${TOOLS} check --affected` : `${TOOLS} check --affected`],
  }
}
