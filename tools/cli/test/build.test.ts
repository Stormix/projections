// `check --fast`, `build` and `test --filter`: the cheap steps before a full check, and when a dependency needs rebuilding.
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import test from 'node:test'
import type {Affected} from '../src/lib/affected.ts'
import {buildInputs, buildReason, buildState, inputSignature, recordBuild, staleness} from '../src/lib/builds.ts'
import {gates, type GateContext} from '../src/lib/gates.ts'
import {hasScripts, type Unit} from '../src/lib/packages.ts'
import {readJson, workspaceRoot} from '../src/lib/repo.ts'
import {recordSuccess, restoreIfUnchanged, snapshot} from '../src/commands/work/build.ts'
import {nodeTestPattern, testPlan, testReport} from '../src/commands/work/test.ts'
import {present} from '../src/lib/guards.ts'

const unit = (path: string, overrides: Partial<Unit> = {}): Unit => ({
  path,
  kinds: ['npm'],
  readme: undefined,
  names: [`@fixture/${path.replace('/', '-')}`],
  description: undefined,
  source: 'missing',
  dependsOn: [],
  scripts: ['build', 'typecheck'],
  ...overrides,
})

const affected = (changed: string[], dependants: string[], kinds: Affected['kinds']): Affected => ({
  changed,
  dependants,
  unowned: [],
  regenerate: [],
  kinds,
})

/** A workspace with a src and a dist file, files and directories modified at the given times (seconds). */
function workspace(root: string, path: string, times: {src: number; dist?: number}) {
  mkdirSync(join(root, path, 'src'), {recursive: true})
  writeFileSync(join(root, path, 'src/index.ts'), '')
  utimesSync(join(root, path, 'src/index.ts'), times.src, times.src)
  utimesSync(join(root, path, 'src'), times.src, times.src)
  if (times.dist === undefined) return
  mkdirSync(join(root, path, 'dist'), {recursive: true})
  writeFileSync(join(root, path, 'dist/index.js'), '')
  utimesSync(join(root, path, 'dist/index.js'), times.dist, times.dist)
  utimesSync(join(root, path, 'dist'), times.dist, times.dist)
}

const plan = (name: string, context: GateContext) =>
  present(
    gates.find(gate => gate.name === name),
    `The ${name} gate`,
  ).plan(context)
/** Why a planned gate is skipped; it fails the test when the gate runs. */
const skipOf = (planned: ReturnType<typeof plan>) => {
  assert.ok('skip' in planned, `Expected the gate to be skipped: ${JSON.stringify(planned)}`)
  return planned.skip
}
/** The note a planned gate runs with; it fails the test when the gate is skipped or has none. */
const noteOf = (planned: ReturnType<typeof plan>) => {
  assert.ok('commands' in planned && planned.note !== undefined, `Expected the gate to run with a note: ${JSON.stringify(planned)}`)
  return planned.note
}
const argvs = (planned: ReturnType<typeof plan>) =>
  'commands' in planned ? planned.commands.map(command => command.argv.join(' ')) : planned

test('--fast leaves out every gate that builds, tests or reads the whole tree', () => {
  assert.deepEqual(
    gates.filter(gate => !gate.fast).map(gate => gate.name),
    ['tsdoc', 'dotnet-packages', 'swift', 'python-dists', 'build', 'notices', 'comparators', 'structural-rules', 'docs', 'clippy'],
  )
})

test('the Python distributions gate proves them only when what they are built from changed', () => {
  const context = (files: string[], deleted: string[] = []) => ({root: '.', units: [], affected: affected([], [], []), files, deleted})
  assert.equal(skipOf(plan('python-dists', context(['docs/README.md', 'packages/cli/src/python.rs']))), 'no Python distribution changed')
  assert.equal(
    skipOf(plan('python-dists', context([], ['docs/old.md']))),
    'no Python distribution changed',
    'a deletion elsewhere is still nothing of theirs',
  )
  const deletion = plan('python-dists', context([], ['packages/cli/python/projections/_tools.py']))
  assert.ok(!('skip' in deletion) || deletion.skip.includes('needs Python'), 'a deleted module, which an import may still name')
  for (const file of [
    'packages/cli/python/projections/_tools.py',
    'packages/extractors/sdk-python/django/pyproject.toml',
    'packages/extractors/sdk-python/scripts/release-asset.mjs',
  ]) {
    const planned = plan('python-dists', context([file]))
    assert.ok(!('skip' in planned) || planned.skip.includes('needs Python'), file)
    if ('commands' in planned) assert.deepEqual(argvs(planned), ['node packages/extractors/sdk-python/scripts/check-dists.mjs'])
  }
})

test('the .NET packages gate packs each .NET solution with a pack check, after publishing the helper', () => {
  const root = mkdtempSync(join(tmpdir(), 'tools-dotnet-packages-'))
  try {
    mkdirSync(join(root, 'sdk/scripts'), {recursive: true})
    writeFileSync(join(root, 'sdk/scripts/check-pack.mjs'), '')
    const units = [unit('sdk', {kinds: ['dotnet']}), unit('other', {kinds: ['dotnet']})]
    assert.equal(
      skipOf(plan('dotnet-packages', {root, units, affected: affected(['other'], [], ['dotnet'])})),
      'no packed .NET solution changed',
    )
    assert.equal(skipOf(plan('dotnet-packages', {root, units: [unit('other', {kinds: ['dotnet']})]})), 'no packed .NET solution')
    const planned = plan('dotnet-packages', {root, units})
    // Without a .NET SDK the gate is skipped, or a problem in CI; the commands are what runs with one.
    if ('commands' in planned) {
      assert.deepEqual(argvs(planned), ['node packages/extractors/dotnet-support/scripts/publish.mjs', 'node sdk/scripts/check-pack.mjs'])
    } else assert.ok('skip' in planned || 'internal' in planned)
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test('the Swift gate builds each changed Swift package, its conformance driver and its lint, and needs Swift only in CI', () => {
  const root = mkdtempSync(join(tmpdir(), 'tools-swift-'))
  const saved = {path: process.env.PATH, ci: process.env.CI}
  try {
    mkdirSync(join(root, 'sdk/Conformance'), {recursive: true})
    writeFileSync(join(root, 'sdk/Conformance/Package.swift'), '')
    writeFileSync(join(root, 'sdk/.swift-format'), '{}')
    mkdirSync(join(root, 'bin'))
    // A stand-in for the toolchain: planning only looks for it on PATH.
    writeFileSync(join(root, 'bin', process.platform === 'win32' ? 'swift.exe' : 'swift'), '')
    const units = [unit('sdk', {kinds: ['swift']}), unit('plain', {kinds: ['swift']}), unit('app')]
    assert.equal(skipOf(plan('swift', {root, units, affected: affected(['app'], [], ['ts'])})), 'no Swift package changed')
    assert.equal(skipOf(plan('swift', {root, units: [unit('app')]})), 'no Swift package')
    process.env.PATH = join(root, 'bin')
    const build = 'swift build --build-tests -Xswiftc -warnings-as-errors'
    assert.deepEqual(argvs(plan('swift', {root, units, affected: affected(['plain'], [], ['swift'])})), [build])
    const planned = plan('swift', {root, units})
    assert.deepEqual(argvs(planned), [
      build,
      'swift build --package-path Conformance -Xswiftc -warnings-as-errors',
      'swift format lint --strict --recursive --configuration .swift-format .',
      build,
    ])
    assert.deepEqual('commands' in planned && planned.commands.map(command => command.cwd), ['sdk', 'sdk', 'sdk', 'plain'])
    // Without it: a skip on a machine, a problem in CI.
    process.env.PATH = join(root, 'none')
    delete process.env.CI
    assert.match(skipOf(plan('swift', {root, units})), /needs Swift 6\.4/u)
    process.env.CI = 'true'
    const missing = plan('swift', {root, units})
    assert.ok('internal' in missing, JSON.stringify(missing))
  } finally {
    process.env.PATH = saved.path
    if (saved.ci === undefined) delete process.env.CI
    else process.env.CI = saved.ci
    rmSync(root, {recursive: true, force: true})
  }
})

test("the structural rules gate enforces the repository's own rules with the built CLI, except for documentation alone", () => {
  const units = [unit('app')]
  assert.deepEqual(plan('structural-rules', {root: '.', units, affected: affected([], [], ['docs'])}), {skip: 'documentation alone'})
  const planned = plan('structural-rules', {root: '/nonexistent', units})
  assert.deepEqual(planned, {skip: 'needs the built CLI: npm run build'})
})

test("the format gate runs CI's format check, whatever changed and however scoped", () => {
  const ci = ['npm run --silent format:check']
  const units = [unit('app')]
  // A Markdown change (and every other file oxfmt formats) is checked with --fast, as CI checks it.
  for (const files of [['docs/guide.md'], ['packages/app/test/x.test.mjs'], []]) {
    assert.deepEqual(argvs(plan('format', {root: '.', units, affected: affected(['app'], [], ['ts']), files, fast: true})), ci)
  }
  assert.deepEqual(argvs(plan('format', {root: '.', units})), ci)
  const scripts = readJson(workspaceRoot, 'package.json', hasScripts)?.scripts ?? {}
  assert.equal(scripts['format:check'], 'oxfmt --check')
  assert.match(scripts['check:no-test'] ?? '', /npm run format:check/u)
})

test('cargo check covers the changed crates with --fast, and their dependants with --affected', () => {
  const units = [
    unit('core', {kinds: ['crate'], names: ['core'], scripts: []}),
    unit('app', {kinds: ['crate'], names: ['app'], dependsOn: ['core']}),
  ]
  const change = affected(['core'], ['app'], ['rust'])
  assert.deepEqual(argvs(plan('cargo-check', {root: '.', units, affected: change, fast: true})), [
    'cargo check -p core --all-targets --locked --message-format short',
  ])
  assert.deepEqual(argvs(plan('cargo-check', {root: '.', units, affected: change})), [
    'cargo check -p core -p app --all-targets --locked --message-format short',
  ])
  assert.deepEqual(plan('cargo-check', {root: '.', units, affected: affected(['docs'], [], ['docs']), fast: true}), {
    skip: 'no Rust changed',
  })
  // The workspace's own manifest, lockfile or toolchain affect every crate, alone or beside a crate's change.
  for (const changed of [[], ['core']]) {
    assert.deepEqual(
      argvs(plan('cargo-check', {root: '.', units, affected: affected(changed, [], ['rust']), files: ['Cargo.lock'], fast: true})),
      ['cargo check --workspace --all-targets --locked --message-format short'],
    )
  }
})

test("the serde_json feature check runs when Rust or Cargo's manifests change", () => {
  const units = [unit('core', {kinds: ['crate'], names: ['core'], scripts: []})]
  assert.deepEqual(argvs(plan('serde-json', {root: '.', units, affected: affected(['core'], [], ['rust']), fast: true})), [
    'npm run --silent check:serde-json',
  ])
  assert.deepEqual(
    argvs(plan('serde-json', {root: '.', units, affected: affected([], [], ['manifests']), files: ['Cargo.lock'], fast: true})),
    ['npm run --silent check:serde-json'],
  )
  assert.deepEqual(plan('serde-json', {root: '.', units, affected: affected(['docs'], [], ['docs']), fast: true}), {
    skip: 'no crate or Cargo manifest changed',
  })
})

test('--fast typechecks only the changed workspaces, once their dependencies are built and current', () => {
  const root = mkdtempSync(join(tmpdir(), 'tools-fast-'))
  const units = [unit('lib'), unit('app', {dependsOn: ['lib']}), unit('other', {dependsOn: ['lib']})]
  workspace(root, 'lib', {src: 100, dist: 200})
  const context = {root, units, affected: affected(['app'], [], ['ts']), fast: true}
  assert.deepEqual(argvs(plan('typecheck', context)), ['npm run typecheck --workspace @fixture/app'])
  workspace(root, 'lib', {src: 300, dist: 200})
  assert.match(skipOf(plan('typecheck', context)), /app \(lib unbuilt, unfinished or out of date\)/u)
  // One that can be checked still is; the other waits, noted.
  const both = plan('typecheck', {...context, affected: affected(['app', 'lib'], ['other'], ['ts'])})
  assert.deepEqual(argvs(both), ['npm run typecheck --workspace @fixture/lib'])
  assert.match(noteOf(both), /app/u)
})

test('--fast waits for transitive dependencies too, and for one built after a dependency of its own', () => {
  const root = mkdtempSync(join(tmpdir(), 'tools-fast-deep-'))
  const units = [unit('base'), unit('lib', {dependsOn: ['base']}), unit('app', {dependsOn: ['lib']})]
  workspace(root, 'base', {src: 100, dist: 200})
  workspace(root, 'lib', {src: 100, dist: 300})
  const context = {root, units, affected: affected(['app'], [], ['ts']), fast: true}
  assert.deepEqual(argvs(plan('typecheck', context)), ['npm run typecheck --workspace @fixture/app'])
  // base rebuilt after lib: lib's declarations may describe the old base.
  workspace(root, 'base', {src: 100, dist: 400})
  assert.match(skipOf(plan('typecheck', context)), /app \(lib unbuilt, unfinished or out of date\)/u)
  workspace(root, 'lib', {src: 100, dist: 500})
  workspace(root, 'base', {src: 600, dist: 400})
  assert.match(skipOf(plan('typecheck', context)), /app \(base unbuilt, unfinished or out of date\)/u)
})

test('lint: a process per workspace; --fast lints changed TypeScript once its dependencies are current, and JavaScript always', () => {
  const root = mkdtempSync(join(tmpdir(), 'tools-lint-'))
  const units = [unit('lib'), unit('app', {dependsOn: ['lib']}), unit('other')]
  workspace(root, 'lib', {src: 100, dist: 200})
  const files = ['app/src/a.ts', 'app/scripts/b.mjs', 'app/src/view.jsx', 'other/src/c.ts', 'tools/d.mjs']
  for (const file of files) {
    mkdirSync(join(root, file, '..'), {recursive: true})
    writeFileSync(join(root, file), '')
  }
  const eslint = (...paths: string[]) => `npx --no-install eslint --quiet --no-warn-ignored ${paths.join(' ')}`
  const fast = {root, units, affected: affected(['app', 'other'], [], ['ts']), files, fast: true}
  assert.deepEqual(argvs(plan('lint', fast)), [
    eslint('tools/d.mjs'),
    eslint('app/src/a.ts', 'app/scripts/b.mjs', 'app/src/view.jsx'),
    eslint('other/src/c.ts'),
  ])
  workspace(root, 'lib', {src: 300, dist: 200})
  const waiting = plan('lint', fast)
  assert.deepEqual(argvs(waiting), [eslint('tools/d.mjs'), eslint('app/scripts/b.mjs', 'app/src/view.jsx'), eslint('other/src/c.ts')])
  assert.match(noteOf(waiting), /app \(lib/u)
  assert.deepEqual(argvs(plan('lint', {...fast, files: ['app/src/view.jsx']})), [eslint('app/src/view.jsx')])
  // --affected lints whole workspaces, dependants included; the lint configuration, or everything, is npm run lint.
  const affectedOnly = {root, units, affected: affected(['lib'], ['app'], ['ts']), files: ['lib/src/index.ts']}
  assert.deepEqual(argvs(plan('lint', affectedOnly)), [eslint('lib'), eslint('app')])
  assert.deepEqual(argvs(plan('lint', {...affectedOnly, files: ['eslint.config.js']})), ['npm run --silent lint'])
  assert.deepEqual(argvs(plan('lint', {root, units})), ['npm run --silent lint'])
})

test('build: a dependency is current until its src, or a dependency of its own, is newer than its dist', () => {
  const root = mkdtempSync(join(tmpdir(), 'tools-build-'))
  const [lib, app] = [unit('lib'), unit('app', {dependsOn: ['lib']})]
  const units = [lib, app, unit('core', {kinds: ['crate'], scripts: []})]
  workspace(root, 'lib', {src: 100, dist: 200})
  workspace(root, 'app', {src: 100, dist: 300})
  assert.equal(staleness(root, units, app, new Set()), undefined)
  assert.equal(staleness(root, units, app, new Set(['lib'])), 'lib was rebuilt')
  workspace(root, 'lib', {src: 100, dist: 400})
  assert.equal(staleness(root, units, app, new Set()), 'lib was built after it')
  workspace(root, 'lib', {src: 500, dist: 400})
  assert.equal(staleness(root, units, lib, new Set()), 'src is newer than dist')
  workspace(root, 'new', {src: 100})
  assert.equal(staleness(root, units, unit('new'), new Set()), 'not built')
  assert.equal(staleness(root, units, unit('wasm', {dependsOn: ['core']}), new Set()), 'builds Rust, which Cargo keeps current')
  // A Rust-backed workspace's output known to be out of date says so; current, Cargo decides.
  workspace(root, 'wasm', {src: 100, dist: 200})
  assert.equal(staleness(root, units, unit('wasm', {dependsOn: ['core']}), new Set()), 'builds Rust, which Cargo keeps current')
  workspace(root, 'wasm', {src: 300, dist: 200})
  assert.equal(staleness(root, units, unit('wasm', {dependsOn: ['core']}), new Set()), 'src is newer than dist')
})

test('build: a target is always built; before tests, only when it or a dependency is out of date', () => {
  const root = mkdtempSync(join(tmpdir(), 'tools-build-'))
  const lib = unit('lib')
  const app = unit('app', {dependsOn: ['lib']})
  const units = [lib, app]
  workspace(root, 'lib', {src: 100, dist: 200})
  workspace(root, 'app', {src: 100, dist: 300})
  assert.equal(buildReason(root, units, app, new Set(), {target: true}), 'asked for')
  assert.equal(buildReason(root, units, app, new Set(), {target: true, force: true}), 'forced')
  // Before tests, a current target is no more built than a current dependency is.
  assert.equal(buildReason(root, units, app, new Set(), {target: true, stale: true}), undefined)
  assert.equal(buildReason(root, units, lib, new Set(), {target: false, stale: true}), undefined)
  // An edited source makes the target's tests wait for its build, and a rebuilt dependency its dependant's.
  workspace(root, 'app', {src: 400, dist: 300})
  assert.equal(buildReason(root, units, app, new Set(), {target: true, stale: true}), 'src is newer than dist')
  workspace(root, 'app', {src: 100, dist: 300})
  assert.equal(buildReason(root, units, app, new Set(['lib']), {target: true, stale: true}), 'lib was rebuilt')
})

test('build: a deleted source file, or a build that did not finish, makes a workspace stale', () => {
  const root = mkdtempSync(join(tmpdir(), 'tools-stale-'))
  const lib = unit('lib')
  workspace(root, 'lib', {src: 100, dist: 200})
  writeFileSync(join(root, 'lib/src/extra.ts'), '')
  utimesSync(join(root, 'lib/src/extra.ts'), 100, 100)
  utimesSync(join(root, 'lib/src'), 100, 100)
  assert.equal(buildState(root, lib), 'current')
  unlinkSync(join(root, 'lib/src/extra.ts'))
  assert.equal(buildState(root, lib), 'stale')
  workspace(root, 'lib', {src: 100, dist: 200})
  // A failed build can leave outputs newer than their src; only a successful one clears this.
  recordBuild(root, 'lib', {building: true})
  assert.equal(staleness(root, [lib], lib, new Set()), 'its last build did not finish')
  recordBuild(root, 'lib', {})
  assert.equal(staleness(root, [lib], lib, new Set()), undefined)
})

test('build: a workspace checked unchanged after its dependency rebuilt stays current against it', () => {
  const root = mkdtempSync(join(tmpdir(), 'tools-checked-'))
  const app = unit('app', {dependsOn: ['lib']})
  const units = [unit('lib'), app]
  workspace(root, 'lib', {src: 100, dist: 400})
  workspace(root, 'app', {src: 100, dist: 300})
  assert.equal(staleness(root, units, app, new Set()), 'lib was built after it')
  recordBuild(root, 'app', {checked: 500_000})
  assert.equal(staleness(root, units, app, new Set()), undefined)
})

test('build: outputs written again unchanged keep their times, so nothing above them rebuilds', () => {
  const root = mkdtempSync(join(tmpdir(), 'tools-unchanged-'))
  const lib = unit('lib')
  workspace(root, 'lib', {src: 100, dist: 200})
  const before = snapshot(root, lib)
  workspace(root, 'lib', {src: 100, dist: 900})
  assert.equal(restoreIfUnchanged(before, snapshot(root, lib)), true)
  assert.equal(statSync(join(root, 'lib/dist/index.js')).mtimeMs, 200_000)
  // A build that empties and refills its output directories gets their times back too (Cargo watches directories).
  const emptied = snapshot(root, lib)
  rmSync(join(root, 'lib/dist'), {recursive: true})
  mkdirSync(join(root, 'lib/dist'))
  writeFileSync(join(root, 'lib/dist/index.js'), '')
  assert.equal(restoreIfUnchanged(emptied, snapshot(root, lib)), true)
  assert.equal(statSync(join(root, 'lib/dist')).mtimeMs, 200_000)
  // Its src, rewritten, is newer than those kept times; the recorded check says it is current all the same.
  workspace(root, 'lib', {src: 500, dist: 200})
  assert.equal(buildState(root, lib), 'stale')
  recordBuild(root, 'lib', {checked: 600_000})
  assert.equal(buildState(root, lib), 'current')
  writeFileSync(join(root, 'lib/dist/index.js'), 'changed')
  assert.equal(restoreIfUnchanged(before, snapshot(root, lib)), false)
})

/**
 * A workspace as `workspace` makes it, with the build inputs beside its src: a manifest whose build runs a script, a
 * tsconfig extending the root's and a script outside its scripts directory that the build names.
 */
function configured(root: string, path: string, times: {src: number; dist?: number}) {
  workspace(root, path, times)
  const build = 'tsc -p tsconfig.json && node scripts/css.mjs && node build/assets.mjs'
  writeFileSync(join(root, path, 'package.json'), JSON.stringify({scripts: {build}}))
  writeFileSync(join(root, path, 'tsconfig.json'), '{"extends": "../tsconfig.base.json"}')
  writeFileSync(join(root, 'tsconfig.base.json'), '{}')
  mkdirSync(join(root, path, 'scripts'), {recursive: true})
  writeFileSync(join(root, path, 'scripts/css.mjs'), '')
  mkdirSync(join(root, path, 'build'), {recursive: true})
  writeFileSync(join(root, path, 'build/assets.mjs'), '')
  for (const file of ['package.json', 'tsconfig.json', 'scripts/css.mjs', 'build/assets.mjs']) {
    utimesSync(join(root, path, file), times.src, times.src)
  }
  utimesSync(join(root, 'tsconfig.base.json'), times.src, times.src)
}

/** A successful `tools build` of `unit`: its inputs' signature first, then the outputs `write` leaves. */
function built(root: string, target: Unit, write: () => void, started = Date.now()): boolean {
  const inputs = inputSignature(root, buildInputs(root, target))
  const before = snapshot(root, target)
  write()
  return recordSuccess(root, target, inputs, before, started)
}

test('build: an edit to a build script or configuration outside src makes a built workspace stale', () => {
  const root = mkdtempSync(join(tmpdir(), 'tools-inputs-'))
  const [lib, app] = [unit('lib'), unit('app', {dependsOn: ['lib']})]
  const units = [lib, app]
  configured(root, 'lib', {src: 100, dist: 200})
  workspace(root, 'app', {src: 100, dist: 300})
  assert.deepEqual(buildInputs(root, lib), [
    'lib/build/assets.mjs',
    'lib/package.json',
    'lib/scripts/css.mjs',
    'lib/tsconfig.json',
    'tsconfig.base.json',
  ])
  // Built outside `tools build`, it has only times to go by: a script newer than its dist makes it stale.
  assert.equal(buildState(root, lib), 'current')
  utimesSync(join(root, 'lib/scripts/css.mjs'), 250, 250)
  assert.equal(staleness(root, units, lib, new Set()), 'lib/scripts/css.mjs is newer than dist')
  built(root, lib, () => writeFileSync(join(root, 'lib/dist/index.js'), 'built'))
  utimesSync(join(root, 'lib/dist/index.js'), 200, 200)
  // Recorded, its inputs' content decides, not their times; untouched, it and what depends on it stay current.
  assert.equal(buildState(root, lib), 'current')
  assert.equal(staleness(root, units, app, new Set()), undefined)
  for (const input of ['lib/scripts/css.mjs', 'lib/build/assets.mjs', 'lib/tsconfig.json', 'tsconfig.base.json', 'lib/package.json']) {
    const path = join(root, input)
    const content = readFileSync(path)
    writeFileSync(path, `${content.toString()} `)
    assert.equal(staleness(root, units, lib, new Set()), 'its build inputs changed since its last build', input)
    writeFileSync(path, content)
    assert.equal(buildState(root, lib), 'current', input)
  }
  // A new configuration file counts too.
  writeFileSync(join(root, 'lib/vite.config.ts'), '')
  assert.equal(buildState(root, lib), 'stale')
  // Rebuilt since by `npm run build`, which records nothing, its outputs are newer than that record: times decide.
  utimesSync(join(root, 'lib/vite.config.ts'), 300, 300)
  writeFileSync(join(root, 'lib/dist/index.js'), 'rebuilt')
  utimesSync(join(root, 'lib/dist/index.js'), Date.now() / 1000 + 60, Date.now() / 1000 + 60)
  assert.equal(buildState(root, lib), 'current')
})

test('build: stylesheets, assets and templates outside src are inputs; test scaffolding, docs and nested packages are not', () => {
  const root = mkdtempSync(join(tmpdir(), 'tools-files-'))
  const lib = unit('lib')
  configured(root, 'lib', {src: 100, dist: 200})
  for (const file of ['styles/base.css', 'icons.css', 'templates/page.html', 'test/a.test.mjs', 'browser/a.spec.ts', 'fixtures/a.json']) {
    mkdirSync(dirname(join(root, 'lib', file)), {recursive: true})
    writeFileSync(join(root, 'lib', file), '')
  }
  writeFileSync(join(root, 'lib/scenarios.json'), '{}')
  writeFileSync(join(root, 'lib/README.md'), '')
  mkdirSync(join(root, 'lib/nested/src'), {recursive: true})
  writeFileSync(join(root, 'lib/nested/package.json'), '{}')
  writeFileSync(join(root, 'lib/nested/src/index.ts'), '')
  assert.deepEqual(buildInputs(root, lib), [
    'lib/build/assets.mjs',
    'lib/icons.css',
    'lib/package.json',
    'lib/scripts/css.mjs',
    'lib/styles/base.css',
    'lib/templates/page.html',
    'lib/tsconfig.json',
    'tsconfig.base.json',
  ])
  built(root, lib, () => writeFileSync(join(root, 'lib/dist/index.js'), 'built'))
  utimesSync(join(root, 'lib/dist/index.js'), 200, 200)
  // Recorded, its inputs' content decides: an edited stylesheet makes it stale.
  assert.equal(buildState(root, lib), 'current')
  writeFileSync(join(root, 'lib/styles/base.css'), '.a {}')
  assert.equal(staleness(root, [lib], lib, new Set()), 'its build inputs changed since its last build')
  writeFileSync(join(root, 'lib/styles/base.css'), '')
  for (const file of ['test/a.test.mjs', 'browser/a.spec.ts', 'fixtures/a.json', 'scenarios.json', 'README.md', 'nested/src/index.ts']) {
    writeFileSync(join(root, 'lib', file), 'edited')
    assert.equal(buildState(root, lib), 'current', file)
  }
})

test('build: a dependency rebuilt from changed inputs into the same outputs still makes what depends on it stale', () => {
  const root = mkdtempSync(join(tmpdir(), 'tools-changed-'))
  const lib = unit('lib')
  const app = unit('app', {dependsOn: ['lib']})
  const units = [lib, app]
  configured(root, 'lib', {src: 100, dist: 200})
  mkdirSync(join(root, 'lib/styles'), {recursive: true})
  writeFileSync(join(root, 'lib/styles/base.css'), '.a {}')
  workspace(root, 'app', {src: 100, dist: 300})
  // Its first recorded build: no earlier inputs to compare, so what depends on it stays current.
  built(root, lib, () => writeFileSync(join(root, 'lib/dist/index.js'), 'built'))
  utimesSync(join(root, 'lib/dist/index.js'), 200, 200)
  assert.equal(staleness(root, units, app, new Set()), undefined)
  // A stylesheet edit: built again, its dist comes out the same and keeps its times, but app may bundle the stylesheet.
  writeFileSync(join(root, 'lib/styles/base.css'), '.a { color: red }')
  assert.equal(
    built(root, lib, () => writeFileSync(join(root, 'lib/dist/index.js'), 'built')),
    true,
  )
  assert.equal(statSync(join(root, 'lib/dist/index.js')).mtimeMs, 200_000)
  assert.equal(staleness(root, units, app, new Set()), 'lib was built after it')
  // Built again from the same inputs, it changes nothing more: app, rebuilt since, stays current.
  utimesSync(join(root, 'app/dist/index.js'), Date.now() / 1000 + 60, Date.now() / 1000 + 60)
  built(root, lib, () => writeFileSync(join(root, 'lib/dist/index.js'), 'built'))
  assert.equal(staleness(root, units, app, new Set()), undefined)
})

test("build: a shared tsconfig a workspace's own config extends through another of its files is an input", () => {
  const root = mkdtempSync(join(tmpdir(), 'tools-extends-'))
  const lib = unit('lib')
  configured(root, 'lib', {src: 100, dist: 200})
  mkdirSync(join(root, 'lib/config'), {recursive: true})
  writeFileSync(join(root, 'lib/tsconfig.json'), '{"extends": "./config/compiler.json"}')
  writeFileSync(join(root, 'lib/config/compiler.json'), '{"extends": "../../tsconfig.base.json"}')
  assert.ok(buildInputs(root, lib).includes('lib/config/compiler.json'))
  assert.ok(buildInputs(root, lib).includes('tsconfig.base.json'))
})

test('build: in a git checkout, files git ignores are not inputs', () => {
  const root = mkdtempSync(join(tmpdir(), 'tools-git-'))
  const lib = unit('lib')
  configured(root, 'lib', {src: 100, dist: 200})
  writeFileSync(join(root, '.gitignore'), 'dist/\ngenerated.css\n')
  writeFileSync(join(root, 'lib/styles.css'), '')
  writeFileSync(join(root, 'lib/generated.css'), '')
  assert.equal(spawnSync('git', ['init', '--quiet'], {cwd: root}).status, 0)
  assert.ok(buildInputs(root, lib).includes('lib/styles.css'))
  assert.ok(!buildInputs(root, lib).includes('lib/generated.css'))
})

test('build: a recorded output gone missing, or a deleted source, makes a built workspace stale', () => {
  const root = mkdtempSync(join(tmpdir(), 'tools-outputs-'))
  const lib = unit('lib')
  configured(root, 'lib', {src: 100, dist: 200})
  writeFileSync(join(root, 'lib/src/extra.ts'), '')
  utimesSync(join(root, 'lib/src/extra.ts'), 100, 100)
  utimesSync(join(root, 'lib/src'), 100, 100)
  built(root, lib, () => writeFileSync(join(root, 'lib/dist/styles.css'), ''))
  assert.equal(buildState(root, lib), 'current')
  unlinkSync(join(root, 'lib/dist/styles.css'))
  assert.equal(staleness(root, [lib], lib, new Set()), 'lib/dist/styles.css is missing')
  // Rebuilt with the same bytes, its outputs keep their times and it is current by the recorded check.
  writeFileSync(join(root, 'lib/dist/styles.css'), '')
  utimesSync(join(root, 'lib/dist/styles.css'), 200, 200)
  assert.equal(
    built(root, lib, () => writeFileSync(join(root, 'lib/dist/index.js'), ''), 300_000),
    true,
  )
  assert.equal(statSync(join(root, 'lib/dist/index.js')).mtimeMs, 200_000)
  assert.equal(buildState(root, lib), 'current')
  unlinkSync(join(root, 'lib/src/extra.ts'))
  assert.equal(staleness(root, [lib], lib, new Set()), 'src is newer than dist')
})

test('test --filter narrows each runner to the matching tests, and needs a target', () => {
  const fixture = fileURLToPath(new URL('fixtures/repo/', import.meta.url))
  const runs = testPlan(fixture, {target: 'app', rust: true, filter: 'parses'}).runs.map(run => run.command)
  assert.deepEqual(
    runs.map(command => command.argv.join(' ')),
    ['npm test --workspace @fixture/app', 'cargo test --locked -p fixture-app parses'],
  )
  assert.match(runs[0]?.env?.NODE_OPTIONS ?? '', /--test-name-pattern="parses"/u)
  assert.throws(() => testPlan(fixture, {filter: 'parses'}), /needs a target/u)
})

test("test runs the built-in extractors' end-to-end cases through the CLI it builds first: all of them, or one extractor's", () => {
  const planned = (target: string) =>
    testPlan(workspaceRoot, {target, filter: 'chi'}).runs.map(run => [run.command.argv.join(' '), run.prepares ?? ''])
  const [runnerTests, cases] = planned('extractor-cases')
  assert.match(runnerTests?.[0] ?? '', /^node --test tools\/scripts\/extractor-cases\/\S+\.test\.mjs/u)
  assert.deepEqual(cases, ['node tools/scripts/extractor-cases.mjs --filter chi', 'packages/cli'])
  assert.deepEqual(planned('packages/extractors/go-request-flows'), [
    ['cargo test --locked -p projections-extractor-go-request-flows chi', ''],
    ['node tools/scripts/extractor-cases.mjs --extractor go-request-flows --allow-none --filter chi', 'packages/cli'],
  ])
  // An extractor without cases runs its crate's tests alone.
  assert.equal(planned('packages/extractors/sql-schema').length, 1)
})

test("test --filter gives a Ruby project's rake the pattern quoted, as the shell its test task runs reads it", () => {
  const planned = (filter: string) =>
    testPlan(workspaceRoot, {target: 'packages/extractors/sdk-ruby', filter}).runs.map(run => run.command.argv.at(-1))
  assert.deepEqual(planned('test_a|test_b'), ['TESTOPTS=--name="/test_a|test_b/"'])
  assert.deepEqual(planned('a/b "c" $d `e` \\d'), ['TESTOPTS=--name="/a/b \\"c\\" \\$d \\`e\\` \\\\d/"'])
})

test("test runs a Java project's tests on its floor JDK too, apart from the newer one's build, where CI installed it", () => {
  const saved = {x64: process.env.JAVA_HOME_17_X64, arm: process.env.JAVA_HOME_17_AARCH64}
  const planned = () =>
    testPlan(workspaceRoot, {target: 'packages/extractors/sdk-java', filter: 'GoldenTest'}).runs.map(run => run.command.argv.join(' '))
  const withFloor = [
    'java Build.java test GoldenTest',
    `${join('/jdk', '17', 'bin', 'java')} Build.java test --out build/java-17 GoldenTest`,
  ]
  try {
    delete process.env.JAVA_HOME_17_X64
    delete process.env.JAVA_HOME_17_AARCH64
    assert.deepEqual(planned(), ['java Build.java test GoldenTest'])
    // setup-java names the JDK by the runner's architecture: x64 (Linux, Windows) or Arm (macOS).
    process.env.JAVA_HOME_17_X64 = join('/jdk', '17')
    assert.deepEqual(planned(), withFloor)
    delete process.env.JAVA_HOME_17_X64
    process.env.JAVA_HOME_17_AARCH64 = join('/jdk', '17')
    assert.deepEqual(planned(), withFloor)
  } finally {
    if (saved.x64 === undefined) delete process.env.JAVA_HOME_17_X64
    else process.env.JAVA_HOME_17_X64 = saved.x64
    if (saved.arm === undefined) delete process.env.JAVA_HOME_17_AARCH64
    else process.env.JAVA_HOME_17_AARCH64 = saved.arm
  }
})

test("test: a failed build of out-of-date output fails the run with the build's problems, and the tests never run", async () => {
  const root = mkdtempSync(join(tmpdir(), 'tools-test-build-'))
  writeFileSync(join(root, 'package.json'), JSON.stringify({name: 'fixture', private: true, workspaces: ['lib']}))
  mkdirSync(join(root, 'lib'))
  const fail = "console.error('src/index.ts(1,1): error TS2304: Cannot find name broken.');process.exit(1)"
  const scripts = {build: `node -e "${fail}"`, test: `node -e "require('fs').writeFileSync('ran', '')"`}
  writeFileSync(join(root, 'lib/package.json'), JSON.stringify({name: '@fixture/lib', scripts}))
  workspace(root, 'lib', {src: 300, dist: 200})
  const report = await testReport(root, {target: 'lib'})
  assert.equal(report.status, 'fail')
  const [failed] = report.runs
  assert.ok(failed)
  assert.equal(failed.status, 'fail')
  assert.match(JSON.stringify(failed), /TS2304/u)
  assert.match(failed.tail?.[0] ?? '', /lib failed to build, so lib's tests didn't run/u)
  assert.equal(existsSync(join(root, 'lib/ran')), false)
})

test('test --filter: node --test with named files runs only the matching tests', () => {
  const directory = mkdtempSync(join(tmpdir(), 'tools-filter-'))
  writeFileSync(join(directory, 'a.test.mjs'), "import test from 'node:test'\ntest('alpha one', () => {})\ntest('beta', () => {})\n")
  // As a workspace's script runs it: the files named, the pattern from the environment.
  // Without the outer test runner's context, which makes a nested node --test skip its files.
  const {NODE_TEST_CONTEXT: _context, ...env} = process.env
  const ran = spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'a.test.mjs'], {
    cwd: directory,
    env: {...env, NODE_OPTIONS: nodeTestPattern('alpha one')},
    encoding: 'utf8',
  })
  assert.equal(ran.status, 0, ran.stderr)
  assert.match(ran.stdout, /^# tests 1$/mu)
  assert.match(ran.stdout, /ok 1 - alpha one/u)
})
