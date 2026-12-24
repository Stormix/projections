import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import test from 'node:test'
import {ciExplainReport} from '../src/commands/work/ci.ts'
import {repoFacts} from '../src/lib/ci-facts.ts'
import {explain} from '../src/lib/ci-explain.ts'
import {ciPlan, executions} from '../src/lib/ci-plan.ts'
import {loadCiRules} from '../src/lib/ci-rules.ts'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const facts = repoFacts(root)
const rules = loadCiRules(root)
const why = (explanation: ReturnType<typeof explain>, check: string) =>
  explanation.jobs.find(job => job.check === check)?.why ?? explanation.suites.find(suite => suite.suite === check)?.why

test("explain names each file's rule, the chain that reached each unit, and why each job ran or didn't", () => {
  const plan = ciPlan(facts, rules, {paths: ['packages/renderers/database/src/styles.css']})
  const explanation = explain(plan, rules, facts)
  assert.deepEqual(explanation.files, [
    {path: 'packages/renderers/database/src/styles.css', class: 'code', rule: 'A file of packages/renderers/database'},
  ])
  assert.deepEqual(explanation.reached.find(item => item.unit === 'packages/cli')?.through, [
    'packages/host/inspector',
    'packages/renderers/database',
  ])
  // A skipped job shows every predicate that didn't hold; one that ran, the one that did. A platform job without the
  // platforms says so first.
  assert.deepEqual(why(explanation, 'verus'), ['✗ touches engine'])
  assert.deepEqual(why(explanation, 'windows'), [`✗ macOS, Windows and WebKit don't run: ${rules.platforms.description}`])
  assert.deepEqual(explanation.platforms, [])
  assert.ok(
    why(explanation, 'package')?.includes('  ✓ reaches cli: packages/cli (through packages/host/inspector ← packages/renderers/database)'),
  )
  assert.ok(why(explanation, 'packages/renderers/harness')?.some(line => line.startsWith('narrowed to database')))
  assert.deepEqual(explanation.checks, executions(plan, rules))
  assert.equal(explanation.jobs.length, 23)
})

test('explain says a full run runs everything, and why', () => {
  const explanation = explain(ciPlan(facts, rules, {paths: ['README.md'], labels: ['ci:full']}), rules, facts)
  assert.deepEqual(why(explanation, 'verus'), ['Everything runs: the ci:full label'])
  assert.deepEqual(
    explanation.jobs.filter(job => !job.runs).map(job => job.check),
    ['quick'],
  )
  assert.deepEqual(why(explanation, 'quick'), ['✗ drafts alone run it'])
})

test("explain says what a draft and a push's smoke set leave out, and the platform-dependent code that runs the platforms", () => {
  const draft = explain(ciPlan(facts, rules, {paths: ['packages/engine/src/lib.rs'], draft: true}), rules, facts)
  assert.equal(draft.mode, 'draft')
  assert.deepEqual(why(draft, 'verus'), [`✗ a draft runs only ${rules.draft.jobs.join(', ')}`])
  assert.ok(draft.jobs.find(job => job.check === 'quick')?.runs)
  const push = explain(ciPlan(facts, rules, {paths: ['packages/engine/src/lib.rs'], event: 'push'}), rules, facts)
  assert.equal(push.mode, 'smoke')
  assert.deepEqual(why(push, 'verus'), ['✗ the smoke set leaves it out'])
  assert.deepEqual(why(push, 'public-product (ubuntu-latest, Rust)'), [`✓ ${rules.smoke.description}`])
  const contents = {before: () => undefined, after: () => '#[cfg(windows)]\nfn job_object() {}\n'}
  const plan = ciPlan(facts, rules, {paths: ['packages/cli/src/doctor.rs'], contents})
  assert.equal(plan.platforms[0], rules.conditions['platform-dependent']?.description)
  assert.equal(plan.jobs.windows, true)
})

test('explain says a job limited to other events is left out for that reason, not by its `when`', () => {
  const explanation = explain(ciPlan(facts, rules, {paths: ['packages/engine/src/lib.rs']}), rules, facts)
  assert.ok(explanation.jobs.filter(job => why(explanation, job.check)?.[0]?.startsWith('✓')).every(job => job.runs))
  const push = explain(ciPlan(facts, rules, {paths: [], event: 'push'}), rules, facts)
  assert.deepEqual(why(push, 'mutants-diff'), ['✗ runs for pull_request only, not push'])
})

test('ci explain plans named files, and compares a lockfile with its version at the merge base', () => {
  const report = ciExplainReport(root, {files: ['README.md', 'docs/guides/host.md'], base: 'HEAD', event: 'pull_request', labels: []})
  assert.deepEqual(
    report.jobs.filter(job => job.runs).map(job => job.check),
    ['docs'],
  )
  // Unchanged from the merge base, so its resolved dependencies reach nothing.
  const lock = ciExplainReport(root, {files: ['package-lock.json'], base: 'HEAD', event: 'pull_request', labels: []})
  assert.deepEqual(lock.full, [])
})

test('the generated table of what runs for what is current', () => {
  const check = spawnSync(process.execPath, ['tools/scripts/ci-table.mjs', '--check'], {cwd: root, encoding: 'utf8'})
  assert.equal(check.status, 0, check.stderr)
})

test('ci explain reads named files as repository paths', () => {
  const plain = ciExplainReport(root, {
    files: ['packages/renderers/database/src/styles.css'],
    base: 'HEAD',
    event: 'pull_request',
    labels: [],
  })
  for (const file of ['./packages/renderers/database/src/styles.css', `${root}packages/renderers/database/src/styles.css`]) {
    const report = ciExplainReport(root, {files: [file], base: 'HEAD', event: 'pull_request', labels: []})
    assert.deepEqual(report.files, plain.files, file)
  }
})
