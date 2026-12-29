import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {test} from 'node:test'
import {goPackages, nugetPackages, pythonLockPackages, requirementsPackages, scanned, vendoredCrate} from './osv-scan.mjs'

const fixtures = new URL('../../packages/extractors/python-dependencies/tests/fixtures/', import.meta.url)
const names = packages => packages.map(({name, version}) => `${name}@${version}`)

test('a NuGet lockfile gives every framework its packages, not its project references', () => {
  const lock = {
    version: 1,
    dependencies: {
      'net8.0': {
        'Newtonsoft.Json': {type: 'Direct', requested: '[13.0.3, )', resolved: '13.0.3'},
        'System.Memory': {type: 'Transitive', resolved: '4.5.5'},
        Shared: {type: 'Project'},
      },
      'netstandard2.0': {'System.Memory': {type: 'Transitive', resolved: '4.5.4'}},
    },
  }
  assert.deepEqual(nugetPackages(lock), [
    {ecosystem: 'NuGet', name: 'Newtonsoft.Json', version: '13.0.3'},
    {ecosystem: 'NuGet', name: 'System.Memory', version: '4.5.5'},
    {ecosystem: 'NuGet', name: 'System.Memory', version: '4.5.4'},
  ])
})

test('a go.mod gives its required modules after its replace directives, without local replacements', () => {
  const mod = [
    'module example.com/shop',
    '',
    'go 1.24.0',
    '',
    'require golang.org/x/net v0.30.0 // indirect',
    'require\tgolang.org/x/text v0.20.0',
    'require  (',
    '\tgithub.com/go-chi/chi/v5 v5.1.0',
    '\texample.com/forked v1.0.0',
    '\texample.com/local v0.0.0',
    '\texample.com/pinned v1.2.0',
    ')',
    'replace example.com/forked => example.com/fork v1.0.1',
    'replace (',
    '\texample.com/local => ../local',
    '\texample.com/pinned v1.1.0 => example.com/other v9.0.0',
    ')',
  ].join('\n')
  assert.deepEqual(names(goPackages(mod)), [
    'golang.org/x/net@v0.30.0',
    'golang.org/x/text@v0.20.0',
    'github.com/go-chi/chi/v5@v5.1.0',
    'example.com/fork@v1.0.1',
    'example.com/pinned@v1.2.0',
  ])
})

test('a requirements file gives its exact pins, hashed or continued, and skips ranges, options and comments', () => {
  const text = [
    '# tools',
    '--index-url https://example.com/simple/',
    'tiktoken==0.14.0',
    'uvicorn[standard] == 0.30.1 ; python_version >= "3.10"',
    'legacy===1.0  # an arbitrary-equality pin',
    'Django==4.2.0 --hash=sha256:aaaa --hash=sha256:bbbb',
    'idna==3.10 \\',
    '    --hash=sha256:cccc \\',
    '    --hash=sha256:dddd',
    '    # via requests',
    'numpy>=1.26,<3',
    'Django>=4.2,<6',
    '-e .',
  ].join('\n')
  assert.deepEqual(names(requirementsPackages(text)), ['tiktoken@0.14.0', 'uvicorn@0.30.1', 'legacy@1.0', 'Django@4.2.0', 'idna@3.10'])
})

test("uv and Poetry lockfiles give PyPI's packages, not workspace members", async () => {
  const uv = pythonLockPackages(await readFile(new URL('uv-workspace/uv.lock', fixtures), 'utf8'))
  assert.ok(names(uv).includes('anyio@4.16.0'))
  assert.ok(
    uv.every(({name}) => !name.startsWith('harbor')),
    'workspace members are editable or virtual sources',
  )
  const poetry = pythonLockPackages(await readFile(new URL('poetry/poetry.lock', fixtures), 'utf8'))
  assert.ok(names(poetry).includes('anyio@4.16.0'))
  const fromPath = '[[package]]\nname = "local"\nversion = "0.1.0"\n\n[package.source]\ntype = "directory"\nurl = "../local"\n'
  assert.deepEqual(pythonLockPackages(fromPath), [])
})

test('the scan reads dependency files outside test data', () => {
  const paths = [
    'packages/extractors/sdk-dotnet/GitHubNext.Projections.Extractor/packages.lock.json',
    'packages/extractors/sdk-go/go.mod',
    'packages/extractors/sdk-go/go.sum',
    'tools/scripts/tokens/requirements.txt',
    'service/requirements-dev.txt',
    'service/uv.lock',
    'service/poetry.lock',
    'packages/extractors/python-dependencies/tests/fixtures/uv-workspace/uv.lock',
    'packages/extractors/sdk-go/publicapi/testdata/ledger/go.mod',
    'README.md',
  ]
  assert.deepEqual(
    scanned(paths).map(({path}) => path),
    [
      'packages/extractors/sdk-dotnet/GitHubNext.Projections.Extractor/packages.lock.json',
      'packages/extractors/sdk-go/go.mod',
      'tools/scripts/tokens/requirements.txt',
      'service/requirements-dev.txt',
      'service/uv.lock',
      'service/poetry.lock',
    ],
  )
})

test("a vendored crate is scanned as the crates.io package it was copied from, by its manifest's [package]", () => {
  const manifest = '[package]\nedition = "2024"\nname = "starlark"\nversion = "0.14.3"\n\n[dependencies.serde]\nversion = "1.0"\n'
  assert.deepEqual(vendoredCrate(manifest), [{ecosystem: 'crates.io', name: 'starlark', version: '0.14.3'}])
  assert.deepEqual(vendoredCrate('[dependencies.serde]\nversion = "1.0"\n'), [])
  assert.deepEqual(
    scanned(['packages/vendor/starlark/Cargo.toml', 'packages/cli/Cargo.toml']).map(({path}) => path),
    ['packages/vendor/starlark/Cargo.toml'],
  )
})
