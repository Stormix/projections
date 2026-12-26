import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {posix} from 'node:path'
import {fileURLToPath} from 'node:url'
import test from 'node:test'
import {Value} from 'typebox/value'
import {pushBase} from '../src/lib/ci-change.ts'
import {repoFacts, tomlStrings} from '../src/lib/ci-facts.ts'
import {rendererGrep} from '../src/lib/ci-browser.ts'
import {ciPlan, executions, planOutputs, type CiPlan} from '../src/lib/ci-plan.ts'
import {ruleProblems, sliceProblems} from '../src/lib/ci-rules-check.ts'
import {FULL, loadCiRules, reach, type CiRules} from '../src/lib/ci-rules.ts'
import {CiRules as Schema} from '../src/lib/ci-rules.schema.ts'
import {CiPlanCases, type CiPlanCase} from '../src/lib/ci-plan-cases.schema.ts'
import {matches, readText} from '../src/lib/repo.ts'
import {arrayOf, firstGroups, isRecord, isString, parseJson, present, recordOf, shape} from '../src/lib/guards.ts'

// The plan is checked against this repository's own graph and rules, which it exists to read.
const root = fileURLToPath(new URL('../../../', import.meta.url))
const facts = repoFacts(root)
const rules = loadCiRules(root)
const suites = facts.browserSuites.map(suite => suite.path)
const names = (jobs: {name: string}[]) => jobs.map(job => job.name)

const everything = ciPlan(facts, rules, {paths: [], event: 'schedule'})
const pushBaseFull = (base: ReturnType<typeof pushBase>) => ('full' in base ? base.full : undefined)
// The working tree's files, which `contains` reads; with no earlier version, a lockfile still runs everything.
const contents = {before: () => undefined, after: (path: string) => readText(root, path)}

function check(plan: CiPlan, expect: CiPlanCase['expect'], label: string) {
  if (expect.full !== undefined) assert.equal(plan.full.length > 0, expect.full, `${label}: full (${plan.full.join('; ')})`)
  if (expect.docsOnly !== undefined) assert.equal(plan.docsOnly, expect.docsOnly, `${label}: docsOnly`)
  if (expect.mode !== undefined) assert.equal(plan.mode, expect.mode, `${label}: mode`)
  if (expect.platforms !== undefined) {
    assert.equal(plan.platforms.length > 0, expect.platforms, `${label}: platforms (${plan.platforms.join('; ')})`)
  }
  for (const [job, value] of Object.entries(expect.jobs ?? {})) assert.deepEqual(plan.jobs[job], value, `${label}: ${job}`)
  const products = plan.jobs['public-product']
  for (const os of expect.productIncludes ?? []) assert.ok(Array.isArray(products) && products.includes(os), `${label}: ${os}`)
  if (expect.renderers) assert.deepEqual(plan.renderers, expect.renderers, `${label}: renderers`)
  if (expect.browser) assert.deepEqual(names(plan.browser), expect.browser, `${label}: browser`)
  if (expect.macos) assert.deepEqual(names(plan.browserMacos), expect.macos, `${label}: browser-macos`)
  if (expect.allBrowserJobs) {
    assert.deepEqual(names(plan.browser), names(everything.browser), `${label}: browser`)
    assert.deepEqual(names(plan.browserMacos), names(everything.browserMacos), `${label}: browser-macos`)
  }
  if (expect.harnessJobs !== undefined) {
    assert.equal(
      plan.browser.filter(job => job.suite === 'packages/renderers/harness').length,
      expect.harnessJobs,
      `${label}: harness jobs`,
    )
  }
  for (const suite of expect.suitesInclude ?? []) assert.ok(plan.suites.includes(suite), `${label}: runs ${suite}`)
  for (const suite of expect.suitesExclude ?? []) assert.ok(!plan.suites.includes(suite), `${label}: doesn't run ${suite}`)
  for (const unit of expect.changedInclude ?? []) assert.ok(plan.changed.includes(unit), `${label}: changes ${unit}`)
  for (const unit of expect.dependantsInclude ?? []) assert.ok(unit in plan.dependants, `${label}: reaches ${unit}`)
  for (const unit of expect.dependantsExclude ?? []) assert.ok(!(unit in plan.dependants), `${label}: doesn't reach ${unit}`)
  if (expect.classes) {
    assert.deepEqual(
      plan.files.map(file => file.class),
      expect.classes,
      `${label}: classes (${plan.files.map(file => file.rule).join('; ')})`,
    )
  }
}

const table: unknown = JSON.parse(readFileSync(new URL('ci-plan.cases.json', import.meta.url), 'utf8'))
// A table that doesn't match its schema fails the next test, and runs no cases.
const cases = Value.Check(CiPlanCases, table) ? table.cases : []
test('the table of cases matches its schema', () => {
  assert.deepEqual(
    [...Value.Errors(CiPlanCases, table)].map(error => `${error.instancePath} ${error.message}`),
    [],
  )
})
for (const item of cases) {
  test(item.name, () => {
    const changes = item.each ? item.files.map(file => [file]) : [item.files]
    for (const events of item.events ?? ['pull_request']) {
      for (const paths of changes) {
        const label = `${paths.join(', ') || 'no files'} (${events})`
        const draft = item.draft ?? false
        check(ciPlan(facts, rules, {paths, event: events, labels: item.labels ?? [], draft, contents}), item.expect, label)
      }
    }
  })
}

test('the rules file matches its schema, and its references resolve', () => {
  const errors = [...Value.Errors(Schema, rules)].map(error => `${error.instancePath} ${error.message}`)
  assert.deepEqual(errors, [])
  assert.deepEqual(ruleProblems(rules, suites), [])
})

test('the committed JSON Schemas are the ones their TypeBox sources generate', () => {
  const generated = spawnSync(process.execPath, ['tools/scripts/ci-schemas.mjs', '--check'], {cwd: root, encoding: 'utf8'})
  assert.equal(generated.status, 0, generated.stderr)
})

test('the rules checks catch references to groups, conditions and suites that do not exist', () => {
  const broken = structuredClone<CiRules>(rules)
  broken.jobs.verus = {description: 'x', when: {any: [{if: 'nope'}, {reaches: 'nobody'}, {not: {touches: 'none'}}]}}
  broken.browser.suites['packages/nothing'] = {description: 'x'}
  assert.deepEqual(ruleProblems(broken, suites), [
    'jobs.verus.any[0]: no condition nope',
    'jobs.verus.any[1]: no group nobody',
    'jobs.verus.any[2].not: no group none',
    'browser.suites: packages/nothing has no test:browser script',
  ])
  assert.throws(() => ciPlan(facts, broken, {paths: []}), /no condition nope/u)
})

test("a job's nextest slices are exactly 1/n to n/n of one n, so no slice's tests go unrun", () => {
  assert.deepEqual(sliceProblems(['1/2', '2/2'], 'x'), [])
  assert.deepEqual(sliceProblems(['2/3', '1/3', '3/3'], 'x'), [])
  assert.equal(sliceProblems(['1/3', '2/3'], 'x').length, 1)
  assert.equal(sliceProblems(['1/2', '2/3'], 'x').length, 1)
  assert.equal(sliceProblems(['1/2', '1/2'], 'x').length, 1)
  assert.equal(sliceProblems(['hash:1/2', 'hash:2/2'], 'x').length, 1)
  const broken = structuredClone<CiRules>(rules)
  const product = broken.jobs['public-product']
  assert.ok(product && 'matrix' in product)
  product.matrix = product.matrix.filter(entry => entry.with.partition !== 'slice:2/2')
  const slices = (problems: string[]) => problems.filter(problem => problem.includes('slices'))
  assert.equal(slices(ruleProblems(broken, suites)).length, 1)
  // Slices chosen under different conditions aren't one set: a pull request could run one without the other.
  const split = structuredClone<CiRules>(rules)
  const splitProduct = split.jobs['public-product']
  assert.ok(splitProduct && 'matrix' in splitProduct)
  const second = splitProduct.matrix.find(entry => entry.with.partition === 'slice:2/2')
  assert.ok(second)
  second.when = 'never'
  assert.equal(slices(ruleProblems(split, suites)).length, 2)
})

test('the workflow gates each job on the rules decision of the same name', () => {
  const workflow = readFileSync(new URL('../../../.github/workflows/ci.yml', import.meta.url), 'utf8')
  const gated = new Set(firstGroups(workflow, /needs\.changes\.outputs\.([\w-]+)/gu))
  const mapped = new Set(
    [...workflow.matchAll(/^ {6}([\w-]+): \$\{\{ steps\.plan\.outputs\.([\w-]+) \}\}$/gmu)].filter(m => m[1] === m[2]).map(m => m[1] ?? ''),
  )
  // Besides the jobs' decisions, the plan's mode, which ci-ok reads.
  const outputs = [...Object.keys(rules.jobs), 'browser', 'browser-macos', 'mode']
  assert.deepEqual([...gated].toSorted(), outputs.toSorted())
  assert.deepEqual([...mapped].toSorted(), outputs.toSorted())
  for (const job of Object.keys(rules.jobs)) assert.match(workflow, new RegExp(`^  ${job}:$`, 'm'), job)
})

test("public-product's output is the workflow's matrix.include: each chosen entry's name, runner and part", () => {
  const include = (paths: string[], event = 'pull_request', labels: string[] = []) =>
    JSON.parse(present(planOutputs(ciPlan(facts, rules, {paths, event, labels}))['public-product'], 'The public-product output')) as unknown
  const linux = [
    {name: 'ubuntu-latest, checks', os: 'ubuntu-latest', part: 'checks'},
    {name: 'ubuntu-latest, Node', os: 'ubuntu-latest', part: 'node'},
    {name: 'ubuntu-latest, Rust', os: 'ubuntu-latest', part: 'rust'},
  ]
  // A Rust source runs the Rust suites offline too.
  const offline = [{name: 'ubuntu-latest, Rust offline', os: 'ubuntu-latest', part: 'rust-offline'}]
  // So does the code that extracts and compares: the upgrade test.
  const upgrade = [{name: 'ubuntu-latest, upgrade', os: 'ubuntu-latest', part: 'upgrade'}]
  const macos = [
    {name: 'macos-latest, Rust 1/2', os: 'macos-latest', part: 'rust', partition: 'slice:1/2'},
    {name: 'macos-latest, Rust 2/2', os: 'macos-latest', part: 'rust', partition: 'slice:2/2'},
    {name: 'macos-latest, Node', os: 'macos-latest', part: 'checks node'},
  ]
  assert.deepEqual(include(['README.md']), [])
  assert.deepEqual(include(['packages/renderers/database/src/styles.css']), linux)
  assert.deepEqual(include(['packages/engine/src/lib.rs']), [...linux, ...offline, ...upgrade])
  assert.deepEqual(include(['packages/engine/src/lib.rs'], 'pull_request', ['ci:platforms']), [...linux, ...offline, ...upgrade, ...macos])
  assert.deepEqual(include([], 'schedule'), [...linux, ...offline, ...upgrade, ...macos])
  // A job's decision is a string GitHub Actions compares with 'true'.
  assert.equal(planOutputs(ciPlan(facts, rules, {paths: ['README.md']})).docs, 'true')
})

test("the workflow cancels only a pull request's older run, and ci-ok needs every job", () => {
  const workflow = readFileSync(new URL('../../../.github/workflows/ci.yml', import.meta.url), 'utf8')
  const [triggers = '', body = ''] = workflow.split(/^jobs:$/mu)
  // A pull request's newer commit cancels its older run; nothing else is cancelled.
  assert.match(triggers, /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/u)
  assert.match(triggers, /group: \$\{\{ github\.workflow \}\}-\$\{\{ github\.event\.pull_request\.number \|\| github\.sha \}\}/u)
  const jobs = [...body.matchAll(/^ {2}([\w-]+):$/gmu)].map(match => match[1] ?? '')
  // ci-ok's `needs`, one job a line: a job left out of it would fail without failing ci-ok.
  const okNeeds = /^ {2}ci-ok:\n(?: {4}.*\n)*? {4}needs:\n((?: {6}- [\w-]+\n)+)/mu.exec(body)?.[1] ?? ''
  const needs = [...okNeeds.matchAll(/- ([\w-]+)/gu)].map(match => match[1] ?? '')
  assert.deepEqual(needs.toSorted(), jobs.filter(job => job !== 'ci-ok' && job !== 'ci-miss').toSorted())
})

test('the facts come from the repository', () => {
  for (const suite of Object.keys(rules.browser.suites)) assert.ok(suites.includes(suite), suite)
  assert.ok(facts.browserSuites.find(suite => suite.path === 'packages/host/core')?.uses.includes('tools/storybook'))
  assert.ok(facts.harnessRenderers.includes('database') && !facts.harnessRenderers.includes('kit'))
  assert.deepEqual(facts.coverage, ['packages/engine', 'packages/comparators/default', 'packages/comparators/rules'])
  assert.ok(facts.coverageWatch.includes('packages/cli/src/verification.rs'))
  assert.ok(facts.mutants.examine.includes('packages/engine/src/**/*.rs'))
  assert.ok(facts.mutants.examine.includes('packages/cli/src/verification.rs'))
})

test('TOML arrays skip comments, read either quote and end at the first bracket outside a string', () => {
  assert.deepEqual(tomlStrings('a = [\n  # "not this"\n  "x", \'y\',\n]\nb = ["z"]\n', 'a'), ['x', 'y'])
  assert.deepEqual(tomlStrings('a = ["x[0-9]", \'y]\'] # "not this"\nb = ["z"]\n', 'a'), ['x[0-9]', 'y]'])
  assert.deepEqual(tomlStrings('b = ["z"]\n', 'a'), [])
})

test('a renderer grep matches its specs and the tests titled for it alone; inverted, it keeps the rest', () => {
  // Playwright matches --grep-invert against the project, file and title, joined by spaces.
  const grep = new RegExp(rendererGrep(['graph']))
  assert.ok(grep.test('chromium-desktop graph/browser/dag.spec.ts dag layout'))
  assert.ok(grep.test('chromium-desktop harness/browser/checks.spec.ts graph/service-platform: built-in renderer checks pass'))
  assert.ok(grep.test('chromium-desktop harness/browser/identifiers.spec.ts graph: identifiers are marked'))
  // Tests that span renderers, or name none, stay.
  assert.ok(!grep.test('chromium-desktop harness/browser/diff.spec.ts graph diffs at 1440px: data whole, opening fitted'))
  assert.ok(!grep.test('chromium-desktop harness/browser/annotations.spec.ts annotation badges stay clear (graph/service-platform)'))
  assert.ok(!grep.test('chromium-desktop database/browser/diff.spec.ts the graph-free diff'))
  assert.ok(!grep.test('chromium-desktop harness/browser/harness.spec.ts the harness runs a bundle in the real host frame'))
})

test('a full run says why, and a run following the change gives each job its reasons', () => {
  const labelled = ciPlan(facts, rules, {paths: ['README.md'], labels: ['ci:full']})
  assert.deepEqual(labelled.full, ['the ci:full label'])
  assert.deepEqual(labelled.why.verus, [FULL])
  const plan = ciPlan(facts, rules, {paths: ['packages/engine/src/lib.rs'], labels: ['ci:platforms']})
  assert.deepEqual(plan.platforms, ['the ci:platforms label'])
  assert.deepEqual(plan.why.windows, [rules.conditions.rust?.description])
  // A predicate on files or units, with no condition to name: the job's own description.
  assert.deepEqual(plan.why['mutants-diff'], [rules.jobs['mutants-diff']?.description])
  assert.deepEqual(plan.why.verus, [rules.jobs.verus?.description])
  assert.deepEqual(ciPlan(facts, rules, {paths: ['README.md']}).why.docs, [rules.jobs.docs?.description])
})

test("a lockfile change runs the jobs for what its changed packages reach; the root's own tooling, everything", () => {
  const lock = readFileSync(new URL('../../../package-lock.json', import.meta.url), 'utf8')
  const packages = parseJson(lock, shape({packages: recordOf(isRecord)}), 'package-lock.json').packages
  const bump = (key: string) => {
    const changed = structuredClone(packages)
    present(changed[key], `package-lock.json's ${key}`).version = '999.0.0'
    return JSON.stringify({...JSON.parse(lock), packages: changed})
  }
  const plan = (after: string, before: string | undefined) =>
    ciPlan(facts, rules, {paths: ['package-lock.json'], contents: {before: () => before, after: () => after}})
  // A dependency of the VS Code extension alone: that extension, nothing else.
  const vscode = plan(bump('node_modules/@vscode/test-electron'), lock)
  assert.deepEqual(vscode.full, [])
  assert.deepEqual(vscode.changed, ['packages/integrations/vscode'])
  assert.deepEqual(plan(bump('node_modules/eslint'), lock).full.length, 1)
  assert.match(present(plan(lock, undefined).full[0], 'Why it runs everything'), /no earlier version/u)
})

test('a unit is reached through what it depends on, not through a crate whose tests alone read the change', () => {
  const units = [
    {path: 'a', dependsOn: []},
    {path: 'b', dependsOn: ['a']},
    {path: 'c', dependsOn: ['b']},
    {path: 't', dependsOn: ['a']},
    {path: 'u', dependsOn: ['t']},
  ]
  assert.deepEqual(Object.fromEntries(reach(units, ['a'], new Set())), {a: 'a', b: 'a', t: 'a', c: 'b', u: 't'})
  // Only t's tests read the change: t's suites run, u is not reached.
  assert.deepEqual(Object.fromEntries(reach(units, ['t'], new Set(['t']))), {t: 't'})
  // t is tested-only and also depends on the built a: its dependants are reached through it.
  assert.deepEqual(Object.fromEntries(reach(units, ['a', 't'], new Set(['t']))), {a: 'a', t: 't', b: 'a', c: 'b', u: 't'})
})

test('the execution plan names each check with the suites, projects, shards and filters it runs', () => {
  const plan = ciPlan(facts, rules, {paths: ['packages/renderers/database/src/styles.css']})
  const run = executions(plan, rules)
  const rest = run.find(item => item.check === 'browser (rest)')
  assert.deepEqual(
    rest?.suites,
    plan.suites.filter(suite => rules.browser.suites[suite]?.shards === undefined),
  )
  const harness = run.filter(item => item.suites?.includes('packages/renderers/harness'))
  assert.ok(harness.length > 0 && harness.every(item => item.grepInvert && item.project))
  assert.deepEqual(
    run.filter(item => item.job === 'public-product').map(item => item.with),
    [
      {os: 'ubuntu-latest', part: 'checks'},
      {os: 'ubuntu-latest', part: 'node'},
      {os: 'ubuntu-latest', part: 'rust'},
    ],
  )
  assert.equal(run.filter(item => item.job === 'browser').length, plan.browser.length)
})

test("a job the workflow shards is one check per shard, and a job limited to some events doesn't run for others", () => {
  const workflow = readFileSync(new URL('../../../.github/workflows/ci.yml', import.meta.url), 'utf8')
  for (const [job, definition] of Object.entries(rules.jobs)) {
    if (!('shards' in definition) || !definition.shards) continue
    const block = new RegExp(`^  ${job}:\\n([\\s\\S]*?)\\n  \\S`, 'm').exec(workflow)?.[1] ?? ''
    const shards = /shard: \[([\d, ]+)\]/u.exec(block)?.[1]?.split(',').map(Number)
    assert.deepEqual(
      shards,
      Array.from({length: definition.shards}, (_, index) => index),
      `${job}'s matrix`,
    )
    assert.match(block, new RegExp(`shard: \\$\\{\\{ matrix\\.shard \\}\\}/${definition.shards}`), `${job}'s shard argument`)
  }
  const engine = ciPlan(facts, rules, {paths: ['packages/engine/src/lib.rs']})
  assert.deepEqual(
    executions(engine, rules)
      .filter(item => item.job === 'mutants-diff')
      .map(item => item.check),
    ['mutants-diff (0)', 'mutants-diff (1)', 'mutants-diff (2)', 'mutants-diff (3)', 'mutants-diff (4)', 'mutants-diff (5)'],
  )
  assert.equal(ciPlan(facts, rules, {paths: [], event: 'push'}).jobs['mutants-diff'], false)
  assert.equal(ciPlan(facts, rules, {paths: ['README.md'], labels: ['ci:full']}).jobs['mutants-diff'], true)
})

test('every file guarded whole for one OS is a platform-dependent path, whatever its contents say', () => {
  const condition = rules.conditions['platform-dependent']?.when
  const items = typeof condition === 'object' && 'any' in condition ? condition.any : []
  const globs = items.flatMap(item => (typeof item === 'object' && 'changes' in item && Array.isArray(item.changes) ? item.changes : []))
  const guarded = spawnSync('git', ['grep', '-lE', String.raw`^#!\[cfg\([^]]*(windows|unix|target_os|target_family)`, '--', '*.rs'], {
    cwd: root,
    encoding: 'utf8',
  })
    .stdout.split('\n')
    .filter(Boolean)
  assert.ok(guarded.includes('packages/cli/tests/windows.rs'))
  assert.deepEqual(
    guarded.filter(path => !matches(path, globs)),
    [],
  )
})

test("platform-dependent's patterns find OS-conditional code as Git's hunks show it, and nothing else", () => {
  const condition = rules.conditions['platform-dependent']?.when
  const items = typeof condition === 'object' && 'any' in condition ? condition.any : []
  const patterns = items.flatMap(item => (typeof item === 'object' && 'contains' in item ? item.contains : []))
  assert.ok(patterns.length > 0)
  const compiled = patterns.map(pattern => new RegExp(pattern, 'mu'))
  const found = (hunk: string) => compiled.some(pattern => pattern.test(hunk))
  for (const hunk of [
    '+#[cfg(windows)]',
    ' #[cfg(any(\n+    target_os = "linux",\n     target_os = "macos",\n ))]',
    '+    target_os = "linux",',
    "+if (os.platform() === 'win32') {",
    '+if platform.system() == "Windows":',
    '+//go:build windows',
    "+const exe = process.platform === 'win32' ? '.exe' : ''",
  ]) {
    assert.ok(found(hunk), hunk)
  }
  for (const hunk of ['+#[cfg(test)]', '+#[cfg(feature = "unix-sockets")]\n+fn windows_title() {}', '+const platform = "linux"']) {
    assert.ok(!found(hunk), hunk)
  }
})

test('the scripts CI runs, and every module they import, run everything when changed', () => {
  const scripts = ['ci-plan.mjs', 'ci-shard.mjs', 'ci-miss.mjs', 'browser-diagnostics.mjs', 'workspaces.mjs'].map(
    name => `tools/scripts/${name}`,
  )
  const seen = new Set<string>()
  for (let queue = [...scripts], file = queue.shift(); file !== undefined; file = queue.shift()) {
    if (seen.has(file)) continue
    seen.add(file)
    const text = present(readText(root, file), file)
    for (const [, relative = ''] of text.matchAll(/(?:from|import)\s*(?:\(\s*)?'(\.[^']+)'/gu)) {
      queue.push(posix.normalize(posix.join(posix.dirname(file), relative)))
    }
  }
  assert.ok(seen.has('tools/cli/src/lib/git.ts') && seen.has('tools/cli/src/lib/packages.ts'))
  const plan = ciPlan(facts, rules, {paths: [...seen].toSorted()})
  assert.deepEqual(
    plan.files.filter(file => file.class !== 'full').map(file => file.path),
    [],
  )
})

test("a push is compared with the branch's commit before it, or runs everything when there's none", () => {
  const sha = 'a'.repeat(40)
  const known = () => true
  assert.deepEqual(pushBase(sha, false, known), {since: sha})
  assert.match(present(pushBaseFull(pushBase('0'.repeat(40), false, known)), 'zeros'), /new branch/u)
  assert.match(present(pushBaseFull(pushBase('', false, known)), 'missing'), /new branch/u)
  assert.match(present(pushBaseFull(pushBase(sha, true, known)), 'forced'), /force-push/u)
  assert.match(present(pushBaseFull(pushBase(sha, false, () => false)), 'unfetched'), /couldn't be fetched/u)
  // A push of a code commit then a documentation commit: the plan sees both, not just the last.
  const commits = ['packages/engine/src/lib.rs', 'README.md']
  assert.equal(ciPlan(facts, rules, {paths: commits, event: 'push'}).mode, 'smoke')
  assert.equal(ciPlan(facts, rules, {paths: commits.slice(1), event: 'push'}).mode, 'change')
  // With no commit to compare, everything runs, though the push holds documentation alone.
  const unknown = ciPlan(facts, rules, {paths: ['README.md'], event: 'push', reasons: ['a force-push']})
  assert.deepEqual(unknown.full, ['a force-push'])
  assert.ok(unknown.platforms.length > 0)
})

test('ci-plan.mjs plans a push from --before, across every commit since it', () => {
  // This checkout's last two first-parent commits, as one push: the diff runs from HEAD~2, not HEAD^1.
  const run = (args: string[]) =>
    spawnSync(process.execPath, ['tools/scripts/ci-plan.mjs', ...args], {
      cwd: root,
      encoding: 'utf8',
      env: {...process.env, GITHUB_OUTPUT: ''},
    })
  const before = spawnSync('git', ['rev-parse', 'HEAD~2'], {cwd: root, encoding: 'utf8'}).stdout.trim()
  if (!before) return
  const files = (output: string) =>
    parseJson(output, shape({files: arrayOf(shape({path: isString}))}), 'The plan').files.map(file => file.path)
  const twoCommits = files(run(['--event', 'push', '--before', before]).stdout)
  const changed = spawnSync('git', ['diff', '--name-only', '--no-renames', before, 'HEAD'], {cwd: root, encoding: 'utf8'})
    .stdout.split('\n')
    .filter(Boolean)
  assert.deepEqual(twoCommits.toSorted(), changed.toSorted())
  const zeros = parseJson(run(['--event', 'push', '--before', '0'.repeat(40)]).stdout, shape({full: arrayOf(isString)}), 'The plan')
  assert.equal(zeros.full.length > 0, true)
})
