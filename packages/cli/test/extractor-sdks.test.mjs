// The extractor SDKs stay consistent: every name docs/contracts/extractors.md#sdk-consistency gives an SDK is one its
// sources declare, every cell names something or says why it is a deliberate gap (`— why`), and every SDK column is an
// SDK `.sdks/` declares, whose packages are its sources. A new SDK adds a column to the contract and a file to .sdks/.
import assert from 'node:assert/strict'
import {readFileSync, readdirSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {test} from 'node:test'
import {parse} from 'yaml'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const read = path => readFileSync(join(root, path), 'utf8')
/** Files under `directory` whose names `keep` accepts, recursively. */
const files = (directory, keep) =>
  readdirSync(join(root, directory), {withFileTypes: true, recursive: true})
    .filter(entry => entry.isFile() && keep(entry.name))
    .map(entry => join(entry.parentPath, entry.name).slice(root.length))

const escape = name => name.replaceAll('$', '\\$')

/** Each language's source files, and the patterns by which they declare `name`. */
const languages = {
  typescript: {
    source: name => name.endsWith('.ts'),
    declares: name => [
      new RegExp(`export\\s+(?:async\\s+)?(?:function|const|class|interface|type)\\s+${escape(name)}\\b`, 'u'),
      new RegExp(`export\\s*\\{[^}]*\\b${escape(name)}\\b[^}]*\\}`, 'u'),
      new RegExp(`^\\s*(?:readonly\\s+)?(?:get\\s+)?${escape(name)}\\s*[(:<]`, 'mu'),
    ],
  },
  python: {
    source: name => name.endsWith('.py'),
    declares: name => [
      new RegExp(`^\\s*(?:def|class)\\s+${name}\\b`, 'mu'),
      new RegExp(`^${name}\\s*=`, 'mu'),
      new RegExp(`__all__\\s*=\\s*\\[[^\\]]*"${name}"`, 'u'),
    ],
  },
  rust: {
    source: name => name.endsWith('.rs'),
    declares: name => [
      new RegExp(`\\bpub\\s+(?:fn|struct|enum|const|type|trait|mod)\\s+${name}\\b`, 'u'),
      // A re-export under its SDK name (`pub use projections_tokens::{estimate as estimate_tokens}`).
      new RegExp(`\\bas\\s+${name}\\b`, 'u'),
    ],
  },
  go: {
    source: name => name.endsWith('.go') && !name.endsWith('_test.go'),
    declares: name => [
      new RegExp(`^func\\s+(?:\\([^)]*\\)\\s+)?${name}[[(]`, 'mu'),
      new RegExp(`^(?:type|const|var|package)\\s+${name}\\b`, 'mu'),
      // A constant in a block, or a struct's field.
      new RegExp(`^\\t+${name}\\s+[\\w*[\\].]+`, 'mu'),
    ],
  },
  dotnet: {
    source: name => name.endsWith('.cs'),
    declares: name => [
      new RegExp(`\\b(?:class|record|struct|interface|enum)\\s+${name}\\b`, 'u'),
      // A public member: a method, a property or a constant.
      new RegExp(`^\\s*public\\s+[^;=(){}\\n]*\\b${name}\\s*(?:[({<=;]|=>)`, 'mu'),
    ],
  },
  elixir: {
    source: name => name.endsWith('.ex'),
    declares: name => {
      // A name may end with `?`, which a regular expression reads as syntax, or `!`.
      const literal = name.replaceAll('?', '\\?')
      return [
        // A module, by its last segment (`defmodule Projections.Request`).
        new RegExp(`^\\s*defmodule\\s+(?:[\\w.]+\\.)?${literal}\\s+do\\b`, 'mu'),
        // A public function.
        new RegExp(`^\\s*def\\s+${literal}(?:[\\s(,]|$)`, 'mu'),
      ]
    },
  },
  ruby: {
    source: name => name.endsWith('.rb'),
    declares: name => {
      const quoted = name.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&')
      return [
        new RegExp(`^\\s*(?:class|module)\\s+(?:\\w+::)*${quoted}\\b`, 'mu'),
        // A method, the module's own or an instance's.
        new RegExp(`^\\s*def\\s+(?:self\\.)?${quoted}(?=[\\s(;=]|$)`, 'mu'),
        // A constant, or a reader.
        new RegExp(`^\\s*${quoted}\\s*=[^=]`, 'mu'),
        new RegExp(`^\\s*attr_(?:reader|accessor)\\s[^\\n]*:${quoted}\\b`, 'mu'),
      ]
    },
  },
  java: {
    source: name => name.endsWith('.java'),
    declares: name => [
      new RegExp(`\\b(?:class|record|interface|enum)\\s+${escape(name)}\\b`, 'u'),
      // A public method or constant.
      new RegExp(`^\\s*public\\s+[^;=(){}\\n]*\\b${escape(name)}\\s*[(=]`, 'mu'),
    ],
  },
  swift: {
    source: name => name.endsWith('.swift'),
    declares: name => [
      new RegExp(`\\b(?:class|struct|enum|protocol|actor|typealias)\\s+${name}\\b`, 'u'),
      // A public method, property or constant.
      new RegExp(`^\\s*public\\s+(?:(?:static|final|convenience|mutating|nonisolated)\\s+)*(?:func|var|let)\\s+${name}\\b`, 'mu'),
    ],
  },
  php: {
    source: name => name.endsWith('.php'),
    declares: name => [
      new RegExp(`\\b(?:class|interface|trait|enum)\\s+${escape(name)}\\b`, 'u'),
      // A public method or constant.
      new RegExp(`^\\s*(?:final\\s+)?public\\s+(?:static\\s+)?function\\s+${escape(name)}\\s*\\(`, 'mu'),
      new RegExp(`^\\s*(?:final\\s+)?public\\s+const\\s+(?:\\w+\\s+)?${escape(name)}\\s*=`, 'mu'),
    ],
  },
}

/** Each SDK `.sdks/` declares, by the title its column has: its packages' sources and how they declare a name. */
const sdks = Object.fromEntries(
  readdirSync(join(root, '.sdks'))
    .filter(name => name.endsWith('.yaml'))
    .map(name => parse(read(`.sdks/${name}`)))
    .map(({title, language, packages}) => {
      const {source, declares} = languages[language]
      const sources = packages.flatMap(path => (source(path) ? [path] : files(path, source)))
      return [title, {sources, declares}]
    }),
)

/** The consistency table: its header's SDK columns and each concept's cells. */
function table() {
  const text = read('docs/contracts/extractors.md')
  const section = text.split(/^## SDK consistency$/mu)[1]?.split(/^## /mu)[0]
  assert.ok(section, 'docs/contracts/extractors.md has an "SDK consistency" section')
  const rows = section
    .split('\n')
    .filter(line => line.startsWith('|'))
    .map(line =>
      line
        .slice(1, -1)
        .split('|')
        .map(cell => cell.trim()),
    )
  const [header, , ...concepts] = rows
  assert.equal(header?.[0], 'Concept')
  return {columns: header.slice(1), concepts: concepts.map(([concept, ...cells]) => ({concept, cells}))}
}

test('every SDK in the consistency table has sources to check, and every SDK with sources is in it', () => {
  const {columns} = table()
  assert.deepEqual(columns.toSorted(), Object.keys(sdks).toSorted())
  for (const [sdk, {sources}] of Object.entries(sdks)) assert.ok(sources.length, `${sdk} has no sources`)
})

test('every SDK declares each name the consistency table gives it, or says why it has none', () => {
  const {columns, concepts} = table()
  assert.ok(concepts.length >= 20, 'the table lists the shared concepts')
  const text = Object.fromEntries(Object.entries(sdks).map(([sdk, {sources}]) => [sdk, sources.map(read).join('\n')]))
  for (const {concept, cells} of concepts) {
    assert.equal(cells.length, columns.length, `${concept}: one cell per SDK`)
    cells.forEach((cell, index) => {
      const sdk = columns[index]
      if (cell.startsWith('—')) {
        assert.match(cell, /^—\s+\S/u, `${concept} in ${sdk}: a gap says why`)
        return
      }
      const names = [...cell.matchAll(/\x60([^\x60]+)\x60/gu)].map(match => match[1])
      assert.ok(names.length, `${concept} in ${sdk}: name it, or write "— why" for a deliberate gap`)
      for (const name of names) {
        // `Owner.member`, `Owner::member`, Ruby's `Owner#member` or `name()`: the owner and the member are each declared.
        for (const part of name.replace(/\(\)$/u, '').split(/::|\.|#/u)) {
          assert.ok(
            sdks[sdk].declares(part).some(pattern => pattern.test(text[sdk])),
            `${concept}: the ${sdk} SDK declares no ${part} (${name}), which docs/contracts/extractors.md#sdk-consistency names`,
          )
        }
      }
    })
  }
})

/** The hooks every built-ins check adapter has (tools/scripts/check-built-ins/languages/index.mjs). */
const hooks = ['libraryKind', 'libraryProblems', 'ownsFile', 'entryProblems', 'conformanceEvidence', 'testsThroughLibrary']

test("each SDK's gate is an adapter the built-ins check runs, and the check runs only those", async () => {
  const declared = readdirSync(join(root, '.sdks'))
    .filter(name => name.endsWith('.yaml'))
    .map(name => parse(read(`.sdks/${name}`)))
    .filter(sdk => sdk.gate)
  const {adapters} = await import(pathToFileURL(join(root, 'tools/scripts/check-built-ins/languages/index.mjs')).href)
  const named = []
  for (const sdk of declared) {
    const exported = Object.values(await import(pathToFileURL(join(root, sdk.gate)).href))
    assert.equal(exported.length, 1, `${sdk.gate}: one adapter, and nothing else`)
    for (const hook of hooks) assert.equal(typeof exported[0][hook], 'function', `${sdk.gate} has no ${hook}`)
    named.push(exported[0])
  }
  assert.deepEqual(new Set(named), new Set(adapters), '.sdks/ gates and check-built-ins/languages/index.mjs agree')
})
