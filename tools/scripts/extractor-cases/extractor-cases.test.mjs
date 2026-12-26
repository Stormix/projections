import assert from 'node:assert/strict'
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {discover, inside, readCase, select} from './case.mjs'
import {failureOf, judge, portable, rendered, warningsOf} from './outcome.mjs'
import {atLeast, probe, required, requirement, unmet} from './toolchains.mjs'
import {cliEnvironment, definitionOf} from './run.mjs'

/** A checkout holding one extractor, `demo`, with the files `files` names (path to text). */
function checkout(files) {
  const root = mkdtempSync(join(tmpdir(), 'extractor-cases-test-'))
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), {recursive: true})
    writeFileSync(join(root, path), text)
  }
  return root
}

const cases = 'packages/extractors/demo/tests/cases'

test('a requirement names a toolchain this runner probes, alone or with its oldest version', () => {
  assert.deepEqual(requirement('go>=1.24'), {name: 'go', minimum: '1.24', text: 'go>=1.24'})
  assert.deepEqual(requirement('dotnet'), {name: 'dotnet', minimum: undefined, text: 'dotnet'})
  assert.throws(() => requirement('cobol>=1'), /isn't a toolchain this runner knows/u)
  assert.throws(() => requirement('go 1.24'), /name>=version/u)
  assert.ok(atLeast('1.25.7', '1.24') && atLeast('1.24', '1.24.0') && !atLeast('1.23.9', '1.24'))
  assert.deepEqual([...required(' go, java ')], ['go', 'java'])
  assert.throws(() => required('go,cobol'), /PROJECTIONS_REQUIRE_TOOLCHAINS names cobol/u)
})

test("a toolchain that is missing or too old is a reason the case can't run", () => {
  const installed = name => (name === 'go' ? {version: '1.23.1'} : {missing: "java isn't installed"})
  assert.deepEqual(
    unmet([requirement('go>=1.24'), requirement('java'), requirement('go')], installed).map(({reason}) => reason),
    ['needs go>=1.24: go is 1.23.1', "needs java: java isn't installed"],
  )
})

test("a failure is the CLI's code, the extractor's summary and its first error, without where the whole error was written", () => {
  const message =
    "Extractor demo exited with exit status: 1: Go isn't installed. First: `go` didn't start. The whole error is in ~/.cache/projections/logs/2026-01-01T00-00-00Z-x-demo.log"
  assert.deepEqual(failureOf({error: {code: 'EXTRACTOR_FAILED', message}}), {
    code: 'EXTRACTOR_FAILED',
    summary: "Go isn't installed.",
    first: "`go` didn't start.",
  })
  assert.deepEqual(failureOf({error: {code: 'TRUST_REQUIRED', message: 'Explicit --trust is required'}}), {
    code: 'TRUST_REQUIRED',
    summary: 'Explicit --trust is required',
  })
})

test("warnings are those the extractor reported, among the document's limitations", () => {
  const document = {provenance: {limitations: ['Local execution is not a sandbox.', 'The extractor warned: a.sql: skipped']}}
  assert.deepEqual(warningsOf(document), ['a.sql: skipped'])
})

test('paths to the scratch copy and the home directory are placeholders where they are whole paths, the longest first', () => {
  const places = [
    ['/tmp/s/tests/cases/a/repo', '<repository>'],
    ['/tmp/s', '<scratch>'],
    ['/home/me', '~'],
  ]
  assert.deepEqual(
    portable({a: ['/tmp/s/tests/cases/a/repo/x.go', 'in /tmp/s: /tmp/sx', 'GET /home/me2 at /home/me/.cache'], n: 1}, places),
    {a: ['<repository>/x.go', 'in <scratch>: /tmp/sx', 'GET /home/me2 at ~/.cache'], n: 1},
  )
  // A home directory that is the root names no machine: every path starts with it.
  assert.equal(portable('GET /api/orders', [['/', '~']]), 'GET /api/orders')
})

test('a case reads its case.yaml, and its repository is repo/, before/ and after/, or the one it names', () => {
  const root = checkout({
    [`${cases}/single/case.yaml`]: 'description: One.\nrequires: [go>=1.24]\ntrust: true\ninputs: {module: api}\n',
    [`${cases}/single/repo/go.mod`]: 'module example.com/a\n',
    [`${cases}/pair/case.yaml`]:
      'description: Two.\nexpected: {before: ../../../../../renderers/x/fixtures/before.json, after: ../../../../../renderers/x/fixtures/after.json}\n',
    [`${cases}/pair/before/a.txt`]: 'a',
    [`${cases}/pair/after/a.txt`]: 'b',
    [`${cases}/shared/case.yaml`]: 'description: Shared.\nrepository: ../single/repo\n',
    [`${cases}/broken/case.yaml`]: 'trust: yes please\nrequires: [cobol]\nsurprise: 1\n',
    'packages/extractors/other/README.md': '',
  })
  try {
    const all = discover(root).map(found => readCase(root, found))
    assert.deepEqual(
      all.map(testCase => testCase.id),
      ['demo/broken', 'demo/pair', 'demo/shared', 'demo/single'],
    )
    const [broken, pair, shared, single] = all
    assert.deepEqual(single.problems, [])
    assert.deepEqual(single.requires, [{name: 'go', minimum: '1.24', text: 'go>=1.24'}])
    assert.equal(single.trust, true)
    assert.deepEqual(single.inputs, {module: 'api'})
    assert.deepEqual(
      single.sides.map(side => [side.side, side.expected.extraction.slice(root.length)]),
      [[undefined, `/${cases}/single/expected.json`]],
    )
    assert.equal(single.comparison, undefined)
    assert.deepEqual(pair.problems, [])
    assert.deepEqual(
      pair.sides.map(side => [side.side, side.expected.extraction.slice(root.length), side.expected.shared]),
      [
        ['before', '/packages/renderers/x/fixtures/before.json', true],
        ['after', '/packages/renderers/x/fixtures/after.json', true],
      ],
    )
    assert.equal(pair.comparison.slice(root.length), `/${cases}/pair/expected-comparison.json`)
    assert.equal(shared.sides[0].repository, single.sides[0].repository)
    assert.deepEqual(
      broken.problems.toSorted(),
      [
        "requires names cobol, which isn't a toolchain this runner knows: go, python, java, dotnet, node",
        'case.yaml has an unknown field, surprise',
        'case.yaml has no description',
        'trust is true or false',
        `its repository, ${cases}/broken/repo, doesn't exist`,
      ].toSorted(),
    )
    assert.deepEqual(
      select(all, {filter: 'demo/s'}).map(testCase => testCase.name),
      ['shared', 'single'],
    )
    assert.deepEqual(select(all, {extractors: ['other']}), [])
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test("a case's outcome is checked byte for byte, and blessing writes it and removes what it no longer has", () => {
  const root = checkout({
    [`${cases}/one/case.yaml`]: 'description: One.\n',
    [`${cases}/one/repo/a.txt`]: 'a',
    [`${cases}/one/expected-failure.json`]: rendered({code: 'OLD', summary: 'It failed.'}),
  })
  try {
    const [testCase] = discover(root).map(found => readCase(root, found))
    const outcome = {sides: [{extraction: {schema: 'graph/v0', entities: []}, warnings: ['a.txt: skipped']}]}
    const checked = judge(root, testCase, outcome)
    assert.deepEqual(
      checked.problems.map(({file, message}) => [file, message.split(':')[0]]),
      [
        [`${cases}/one/expected.json`, 'is missing'],
        [`${cases}/one/expected-warnings.json`, 'is missing'],
        [`${cases}/one/expected-failure.json`, 'is there, but the run gave none'],
      ],
    )
    const blessed = judge(root, testCase, outcome, {bless: true})
    assert.deepEqual(blessed.problems, [])
    assert.equal(existsSync(join(root, cases, 'one/expected-failure.json')), false)
    assert.equal(readFileSync(join(root, cases, 'one/expected.json'), 'utf8'), '{\n  "schema": "graph/v0",\n  "entities": []\n}\n')
    assert.deepEqual(judge(root, testCase, outcome), {problems: [], written: []})
    const changed = judge(root, testCase, {sides: [{extraction: {schema: 'graph/v0', entities: [1]}, warnings: ['a.txt: skipped']}]})
    assert.equal(changed.problems.length, 1)
    assert.match(changed.problems[0].diff, /^- {2}"entities": \[\]$/mu)
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test('a case holds no symbolic link, whose copy would point back into the checkout, and inside() sees through links', () => {
  const root = checkout({
    [`${cases}/linked/case.yaml`]: 'description: A linked repository.\n',
    [`${cases}/file/case.yaml`]: 'description: A linked file.\n',
    [`${cases}/file/repo/a.txt`]: 'a',
    'packages/extractors/demo/tests/fixtures/real/b.txt': 'b',
  })
  try {
    symlinkSync(join(root, 'packages/extractors/demo/tests/fixtures/real'), join(root, cases, 'linked/repo'))
    symlinkSync(join(root, cases, 'file/repo/a.txt'), join(root, cases, 'file/repo/b.txt'))
    const [file, linked] = discover(root).map(found => readCase(root, found))
    assert.deepEqual(file.problems, [
      `${cases}/file/repo/b.txt is a symbolic link: a case's files and repositories are plain files and directories`,
    ])
    assert.deepEqual(linked.problems, [
      `${cases}/linked/repo is a symbolic link: a case's files and repositories are plain files and directories`,
    ])
    // Through the link, the repository is outside the case, wherever its name says it is.
    assert.equal(inside(join(root, cases, 'linked'), join(root, cases, 'linked/repo/b.txt')), false)
    assert.equal(inside(join(root, 'packages/extractors/demo/tests'), join(root, cases, 'linked/repo/missing')), true)
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test('the CLI runs in CI everywhere, with no run to link, so a failure says the same words on a laptop and in a job', () => {
  const environment = cliEnvironment({PATH: '/bin', GITHUB_ACTIONS: 'true', GITHUB_RUN_ID: '1', GITHUB_SERVER_URL: 'https://github.com'})
  assert.deepEqual(environment, {PATH: '/bin', CI: 'true'})
})

test("a link in the shared fixtures may stay inside tests/, but one out of it is every case's problem", () => {
  const root = checkout({
    [`${cases}/one/case.yaml`]: 'description: One.\nrepository: ../../fixtures/alias/repo\n',
    'packages/extractors/demo/tests/fixtures/real/repo/a.txt': 'a',
    'elsewhere/repo/a.txt': 'a',
  })
  try {
    const fixtures = join(root, 'packages/extractors/demo/tests/fixtures')
    symlinkSync('real', join(fixtures, 'kept'))
    symlinkSync(join(root, 'elsewhere'), join(fixtures, 'alias'))
    const [one] = discover(root).map(found => readCase(root, found))
    // Through the link, its repository isn't in tests/ either.
    assert.deepEqual(one.problems, [
      "its repository, packages/extractors/demo/tests/fixtures/alias/repo, isn't in packages/extractors/demo/tests",
      "packages/extractors/demo/tests/fixtures/alias is a symbolic link out of packages/extractors/demo/tests, which a case's copy of it can't keep inside itself",
    ])
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test("a case's inputs and execution go over the extractor's template", () => {
  const template = {id: 'openapi-spec', title: 'OpenAPI', extractor: 'openapi-spec', renderer: 'api', inputs: {document: 'openapi.yaml'}}
  const definition = definitionOf({extractor: 'openapi-spec', inputs: {extensions: true}, execution: {timeoutMs: 1}}, template)
  assert.deepEqual(definition, {
    id: 'extractor-case',
    extractor: 'openapi-spec',
    renderer: 'api',
    inputs: {document: 'openapi.yaml', extensions: true},
    execution: {timeoutMs: 1},
  })
})

test('Java is the JDK in JAVA_HOME when it names one', {skip: process.platform === 'win32' && 'the stand-in JDK is a POSIX script'}, () => {
  const home = mkdtempSync(join(tmpdir(), 'extractor-cases-jdk-'))
  try {
    mkdirSync(join(home, 'bin'))
    writeFileSync(join(home, 'bin/java'), '#!/bin/sh\necho \'openjdk version "17.0.9" 2023-10-17\' >&2\n')
    chmodSync(join(home, 'bin/java'), 0o755)
    assert.deepEqual(probe('java', {JAVA_HOME: home}), {version: '17.0.9'})
    assert.match(probe('java', {JAVA_HOME: join(home, 'missing')}).missing, /missing.bin.java isn't installed$/u)
  } finally {
    rmSync(home, {recursive: true, force: true})
  }
})
