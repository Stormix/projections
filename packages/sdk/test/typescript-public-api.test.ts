import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {realpathSync} from 'node:fs'
import {cp, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import test, {type TestContext} from 'node:test'
import {fileURLToPath} from 'node:url'
import {
  analyze,
  type Api,
  defaults,
  type Entity,
  exportId,
  extract,
  type Extraction,
  type ExtractorContext,
  failureOf,
  type Pipeline,
  run,
  TYPESCRIPT_PUBLIC_API,
  type Warned,
} from '@githubnext/projections-sdk/extractors/typescript-public-api'
import {BETA, withConventions} from './typescript-public-api/conventions.ts'
import {extractAt, scratch, writePackage} from './typescript-public-api/package.ts'

const fixture = fileURLToPath(new URL('fixtures/ledger/', import.meta.url))
// The repository's root, where the workspace installs `typescript`, as a project's checkout would.
const checkout = realpathSync(fileURLToPath(new URL('../../../', import.meta.url)))
const files = ['package.json', 'tsconfig.json', 'src/index.ts', 'src/ledger.ts', 'src/accounts.ts', 'src/generated/client.ts']
const PACKAGE = '@acme/ledger'

/** The extractor request for the ledger, as the runner gives it. */
const request = {
  protocolVersion: 0,
  projection: {id: 'api', definition: {id: 'api', extractor: 'typescript-public-api', renderer: 'api', inputs: {}}},
  repository: {root: fixture, mode: 'materialized', revision: {kind: 'commit', commit: 'fixture', ref: 'HEAD', dirty: false}},
  capabilities: {trusted: false, network: false},
} as const

const extractorContext = (root = fixture): ExtractorContext => {
  const input = structuredClone(request)
  return {extractor: 'typescript-public-api', files, toolchain: {checkout}, input: {...input, repository: {...input.repository, root}}}
}

const extractWith = async (pipeline: Pipeline<Api>, root = fixture): Promise<Warned<Extraction>> =>
  run(await analyze(extractorContext(root)), pipeline)

const byId = (extraction: Extraction): Map<string, Entity> => new Map(extraction.entities.map(entity => [entity.id, entity]))

test("the team's conventions hide generated, repeated and internal API and mark beta exports, keeping the rest", async () => {
  const builtIn = byId(await extractWith(defaults()))
  const extended = await extractWith(withConventions({}))
  const kept = byId(extended)
  const root = (name: string) => exportId(PACKAGE, '.', name)
  const hidden = [
    root('createClient'),
    root('LedgerClient'),
    root('resetForTests'),
    exportId(PACKAGE, './accounts', 'openAccount'),
    `${root('Ledger')}:instance:debugDump`,
  ]
  for (const id of hidden) {
    assert.ok(builtIn.has(id), `the built-in draws ${id}`)
    assert.ok(!kept.has(id), `the conventions hide ${id}`)
  }
  // A generated client's members go with it.
  assert.ok(![...kept.keys()].some(id => id.startsWith(`${root('LedgerClient')}:`)))
  assert.equal(kept.get(root('forecast'))?.data?.release, BETA)
  assert.ok(kept.has(root('openAccount')))
  assert.ok(kept.has(exportId(PACKAGE, './accounts', 'closeAccount')))
  // Everything else the built-in draws is there, as the built-in draws it, under the same ID.
  for (const [id, entity] of builtIn) {
    if (hidden.includes(id) || id.startsWith(`${root('LedgerClient')}:`)) continue
    const {release: _release, ...data} = kept.get(id)?.data ?? {}
    assert.deepEqual({...kept.get(id), data}, entity, id)
  }
  assert.ok(extended.relationships.every(edge => kept.has(edge.from) && kept.has(edge.to)))
  assert.ok(extended.relationships.some(edge => edge.to === `${root('Ledger')}:instance:add`))
})

test('the default composition names its stages, and extensions keep to their own namespaces', async () => {
  assert.deepEqual(
    defaults().stages.map(stage => stage.name),
    [
      TYPESCRIPT_PUBLIC_API.ENTRIES,
      TYPESCRIPT_PUBLIC_API.EXPORTS,
      TYPESCRIPT_PUBLIC_API.DECLARATIONS,
      TYPESCRIPT_PUBLIC_API.MEMBERS,
      TYPESCRIPT_PUBLIC_API.STRIP_INTERNAL,
    ],
  )
  assert.throws(
    () => defaults().before('shop/routes', {name: 'shop/mine', run: () => undefined}),
    /the pipeline was to run a stage before \x60shop\/routes\x60, which it doesn't have; its stages are typescript-public-api\/entries, typescript-public-api\/exports/u,
  )
  const claims = defaults().after(TYPESCRIPT_PUBLIC_API.MEMBERS, {
    name: 'shop/claims',
    run(context) {
      context.graph.draw({id: exportId(PACKAGE, '.', 'Mine'), kind: 'export', label: 'Mine'})
    },
  })
  await assert.rejects(extractWith(claims), (error: unknown) => {
    assert.ok(error instanceof Error && error.message === 'Stage "shop/claims" failed' && error.cause instanceof RangeError)
    assert.match(error.cause.message, /reserved/u)
    return true
  })
  const owned = await extractWith(
    defaults().after(TYPESCRIPT_PUBLIC_API.MEMBERS, {
      name: 'shop/owners',
      run(context) {
        context.graph.draw({id: 'owner:payments', kind: 'owner', label: 'payments'})
        context.graph.connect({kind: 'owns', from: 'owner:payments', to: exportId(PACKAGE, '.', 'Ledger')})
        context.metadata.owners = ['payments']
      },
    }),
  )
  assert.ok(owned.entities.some(entity => entity.id === 'owner:payments'))
  assert.ok(owned.relationships.some(edge => edge.kind === 'owns'))
  assert.deepEqual(owned.metadata?.owners, ['payments'])
})

/** A copy of the ledger whose package exports `exports`. */
async function ledgerExporting(t: TestContext, exports: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'ledger-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  await cp(fixture, root, {recursive: true})
  await writeFile(path.join(root, 'package.json'), JSON.stringify({name: PACKAGE, private: true, type: 'module', exports}))
  return root
}

/** A copy of the ledger whose generated client has an error, exported through the barrel and its own subpath too. */
async function brokenClient(t: TestContext): Promise<string> {
  const root = await ledgerExporting(t, {'.': './src/index.ts', './accounts': './src/accounts.ts', './client': './src/generated/client.ts'})
  await writeFile(
    path.join(root, 'src/generated/client.ts'),
    '// @generated DO NOT EDIT.\nexport declare function createClient(baseUrl: string): MissingClient\n',
  )
  return root
}

test('an export left out before its declaration is read neither fails the extraction nor reaches it', async t => {
  const root = await brokenClient(t)
  await assert.rejects(extractWith(defaults(), root), /didn't resolve|TypeScript reported/u)
  const extended = await extractWith(withConventions({}), root)
  assert.ok(!extended.entities.some(entity => entity.label === 'createClient'))
  // The error is in a file declaring none of the API, the `./client` entry point's included once its every export is
  // left out, so it is tolerated, as the built-in tolerates one in a test.
  assert.equal(extended.warnings?.length, 1)
})

test("an extension's failing stage fails the extraction as it threw, though the project has tolerated errors", async t => {
  const root = await brokenClient(t)
  const failing = withConventions({}).after(TYPESCRIPT_PUBLIC_API.MEMBERS, {
    name: 'shop/owners',
    run() {
      throw new Error('No owner for Ledger')
    },
  })
  await assert.rejects(extractWith(failing, root), (error: unknown) => {
    assert.ok(error instanceof Error && error.message === 'Stage "shop/owners" failed')
    assert.equal(failureOf(error).summary, 'No owner for Ledger')
    return true
  })
})

test("a stage replacing a built-in stage under its name fails as an extension's, though the project has tolerated errors", async t => {
  const root = await brokenClient(t)
  const replaced = withConventions({}).replace(TYPESCRIPT_PUBLIC_API.MEMBERS, {
    name: TYPESCRIPT_PUBLIC_API.MEMBERS,
    run() {
      throw new Error('No members for Ledger')
    },
  })
  await assert.rejects(extractWith(replaced, root), (error: unknown) => {
    assert.ok(error instanceof Error && error.message === `Stage "${TYPESCRIPT_PUBLIC_API.MEMBERS}" failed`)
    assert.equal(failureOf(error).summary, 'No members for Ledger')
    return true
  })
})

test('an export a wildcard subpath reaches is drawn under it once the subpath that reported it is left out', async t => {
  const root = await ledgerExporting(t, {'.': './src/index.ts', './*': './src/*.ts'})
  const barrel = exportId(PACKAGE, '.', 'Ledger')
  const wildcard = exportId(PACKAGE, './ledger', 'Ledger')
  const built = byId(await extractWith(defaults(), root))
  assert.ok(built.has(barrel) && !built.has(wildcard), 'the barrel reports what it exports')
  const withoutBarrel = defaults().after(TYPESCRIPT_PUBLIC_API.EXPORTS, {
    name: 'shop/without-barrel',
    run(context) {
      context.analysis.exports = context.analysis.exports.filter(item => item.entry.subpath !== '.')
    },
  })
  const kept = byId(await extractWith(withoutBarrel, root))
  assert.ok(!kept.has(barrel))
  assert.ok(kept.has(wildcard), 'the wildcard subpath reports what the barrel no longer does')
})

test('extract runs the default composition over the definition, as the built-in does', async () => {
  const extraction = await extract(extractorContext())
  assert.deepEqual(extraction, await extractWith(defaults()))
  assert.equal(extraction.metadata?.ecosystem, 'typescript')
})

// The runner's preload for an extractor it runs with `node`, which maps `@githubnext/projections-sdk/extractor` to its own.
const preload = fileURLToPath(new URL('../../cli/node/register.cjs', import.meta.url))
const conventionsModule = JSON.stringify(new URL('typescript-public-api/conventions.ts', import.meta.url).href)

/** Run `script` as a custom extractor with `node`, as the runner does: the request on stdin, the preload loaded. */
function runExtractor(script: string, inputs: Record<string, unknown> = {}, repository: Record<string, unknown> = {}) {
  const definition = {...request.projection.definition, inputs}
  const input = {...request, projection: {...request.projection, definition}, repository: {...request.repository, checkout, ...repository}}
  const ran = spawnSync(process.execPath, ['--require', preload, '--input-type=module', '--eval', script], {
    cwd: fixture,
    input: JSON.stringify(input),
    encoding: 'utf8',
    // An extractor that never exits fails here rather than hanging the suite.
    timeout: 60_000,
  })
  const output: unknown = ran.stdout ? JSON.parse(ran.stdout) : undefined
  assert.ok(typeof output === 'object' && output !== null, ran.stderr)
  return {status: ran.status, stderr: ran.stderr, output}
}

test('main runs the conventions as a custom extractor', () => {
  const {status, stderr, output} = runExtractor(`import {main} from '@githubnext/projections-sdk/extractors/typescript-public-api'
import {withConventions} from ${conventionsModule}
await main(withConventions)`)
  assert.equal(status, 0, stderr)
  assert.ok('presence' in output && output.presence === 'present')
  assert.ok('schema' in output && output.schema === 'api/v0')
  const ids = 'entities' in output && Array.isArray(output.entities) ? output.entities.map((item: {id?: unknown}) => item.id) : []
  assert.ok(ids.includes(exportId(PACKAGE, '.', 'forecast')))
  assert.ok(!ids.includes(exportId(PACKAGE, '.', 'createClient')))
})

test('main reports a declared tsconfig absent from the revision without reading the project, and failures as reports', () => {
  const absent = runExtractor(
    `import {main} from '@githubnext/projections-sdk/extractors/typescript-public-api'
await main(() => { throw new Error('An absent project must not compose stages') })`,
    {tsconfig: 'packages/missing/tsconfig.json'},
  )
  assert.equal(absent.status, 0, absent.stderr)
  assert.ok('presence' in absent.output && absent.output.presence === 'absent')
  const failed = runExtractor(
    `import {main} from '@githubnext/projections-sdk/extractors/typescript-public-api'
await main()`,
    {tsconfig: 'tsconfig.json', tsconfigs: ['tsconfig.json']},
  )
  assert.notEqual(failed.status, 0)
  assert.ok('failure' in failed.output, failed.stderr)
  assert.match(JSON.stringify(failed.output), /not both/u)
})

test('main reads entry point patterns as the extractor matches them to tell whether the API is in the revision', () => {
  const absent = runExtractor(
    `import {main} from '@githubnext/projections-sdk/extractors/typescript-public-api'
await main(() => { throw new Error('An absent project must not compose stages') })`,
    {entrypoints: {'./*': './lib/*.ts'}},
  )
  assert.equal(absent.status, 0, absent.stderr)
  assert.ok('presence' in absent.output && absent.output.presence === 'absent')
  // A pattern that matches nothing is a missing input, as a path is.
  assert.ok('missingInputs' in absent.output)
  assert.deepEqual(absent.output.missingInputs, ['lib/*.ts'])
  // One outside a declared scope can't be examined: that's an error, not absence.
  const outside = runExtractor(
    `import {main} from '@githubnext/projections-sdk/extractors/typescript-public-api'
await main(() => { throw new Error('An out-of-scope pattern must not compose stages') })`,
    {entrypoints: {'./*': 'internal/*.ts'}},
    {scope: ['src']},
  )
  assert.notEqual(outside.status, 0)
  assert.match(JSON.stringify(outside.output), /outside its declared scope/u, outside.stderr)
  const present = runExtractor(
    `import {main} from '@githubnext/projections-sdk/extractors/typescript-public-api'
await main()`,
    {entrypoints: {'.': 'src/missing.ts', './*': 'src/*.ts'}},
  )
  // Present, so read: the missing source then fails, as a composition doesn't leave it out as the built-in does.
  assert.ok(!('presence' in present.output), present.stderr)
  assert.ok('failure' in present.output, present.stderr)
})

test("a type the checker names by its file's host path is written by its module, nowhere by the path", async t => {
  // Under `nodenext` the checker names the namespace `typeof import("<root>/src/schemas", { with: { "resolution-mode": "import" } })`.
  const root = scratch(t, 'host-path-')
  const written = writePackage(root, {
    'src/schemas.ts': 'export interface Shape { id: string }\nexport const shape: Shape = {id: "a"}\n',
    'src/index.ts': 'import * as schemas from "./schemas.js"\nexport const registry = {schemas}\nexport const namespace = schemas\n',
  })
  const extraction = await extractAt(root, written)
  // Every field, `contract.printed` included, as the engine checks it: the root as TypeScript writes it (with `/`) and
  // as written on Windows (with `\`, escaped in JSON).
  const serialized = JSON.stringify(extraction)
  for (const form of [root.replaceAll('\\', '/'), JSON.stringify(root).slice(1, -1)]) {
    assert.ok(!serialized.includes(form), `no text names the host path ${form}`)
  }
  const signatures = new Map(extraction.entities.map(entity => [entity.label, entity.data?.signature]))
  assert.equal(signatures.get('namespace'), 'namespace: typeof import("schemas")')
  assert.equal(signatures.get('registry'), 'registry: { schemas: typeof import("schemas") }')
})

/** `U0` expanded until a type it names runs past the budget: the nested-types test's longest that fits. */
const UNION_0 =
  '{ kind: "u0"; value: T0 } | { kind: "v0"; other: { kind: "u1"; value: T1 } | { kind: "v1"; other: { kind: "u2"; value: T2 } | { kind: "v2"; other: { kind: "u3"; value: T3 } | { kind: "v3"; other: U4 } } } }'

/** Members of type `B` the recurring-type test's hidden `X` has: past the budget written out, within it by name. */
const RECURRING_FIELDS = 24
/** Fields the scoped-type test's hidden type has: within the budget as `T`, past it as `T#1`. */
const SCOPED_FIELDS = 33

/** How many unexported types the nested-types test declares, each naming several of the next few. */
const NESTED_TYPES = 40
/** Far longer than the nested-types test takes, far shorter than it took when every expansion was rendered again. */
const NESTED_TIMEOUT_MS = 60_000

/** How many kinds of element, and of helper, the recursive-types test declares, each naming the union of all elements. */
const RECURSIVE_KINDS = 10
const RECURSIVE_HELPERS = 3

/**
 * Unexported element and helper types that all name each other through one union, as a drawing application's scene
 * graph does: nearly every expansion meets a type already being expanded around it, so its text depends on what's
 * around it, and expanding each again whenever it's named grew exponentially with how many there are.
 */
function recursiveTypes(kinds: number, helpers: number): string {
  const lines: string[] = []
  const elements = Array.from({length: kinds}, (_, index) => `Kind${index}Element`)
  for (let index = 0; index < helpers; index++) {
    lines.push(
      `type Helper${index} = { owner: Element; next: Helper${(index + 1) % helpers} | null; items: ReadonlyArray<Element>; map: ReadonlyMap<string, Element> }`,
    )
  }
  const fields = Array.from({length: helpers}, (_, helper) => `h${helper}: Helper${helper} | null`).join('; ')
  for (let index = 0; index < kinds; index++) {
    lines.push(`type Kind${index}Element = { type: 'kind${index}'; id: string; parent: Element | null; ${fields} }`)
  }
  lines.push(`type Element = ${elements.join(' | ')}`)
  for (let index = 0; index < 40; index++) {
    lines.push(`export function op${index}(element: Element, helper: Helper${index % helpers}): Element | null { return null }`)
  }
  return `${lines.join('\n')}\n`
}

/**
 * Unexported types that nest deeply and name each other many times, as a large application's do: expanding each
 * whenever it's named grew exponentially with their depth.
 */
function nestedTypes(count: number): string {
  const lines: string[] = []
  for (let index = 0; index < count; index++) {
    const next = (step: number): number => Math.min(index + step, count - 1)
    lines.push(
      `interface T${index} {`,
      `  p0: T${next(1)}`,
      `  p1: T${next(2)}[]`,
      `  p2: T${next(3)}`,
      `  p3: T${next(1)}[]`,
      `  q0: { a: string; b: number | null; c?: (x: T${next(1)}) => void }`,
      `  q1: { a: string; b: number | null; c?: (x: T${next(2)}) => void }`,
      '}',
      `type U${index} = { kind: 'u${index}'; value: T${index} } | { kind: 'v${index}'; other: U${next(1)} }`,
    )
  }
  for (let index = 0; index < count; index += 4) {
    lines.push(`export interface E${index} { a: T${index}; b: U${index}; c(x: T${index}): U${index} }`)
    lines.push(`export function f${index}(x: T${index}, y: U${index}): T${index} { return x }`)
  }
  return `${lines.join('\n')}\n`
}

test('deeply nested unexported types are each expanded once past the budget, not every time they are named', t => {
  const root = scratch(t, 'nested-')
  const nestedFiles = writePackage(root, {'src/index.ts': nestedTypes(NESTED_TYPES)})
  // In a process of its own: rendering is synchronous, so only a deadline outside it stops one that would never end.
  // By its `file:` URL: an import of a Windows path (`C:\…`) is refused.
  const helper = new URL('typescript-public-api/package.ts', import.meta.url).href
  const script = `import {extractAt} from ${JSON.stringify(helper)}
const extraction = await extractAt(${JSON.stringify(root)}, ${JSON.stringify(nestedFiles)}, {printed: false})
process.stdout.write(JSON.stringify(Object.fromEntries(extraction.entities.map(entity => [entity.id, entity.data?.signature]))))`
  const ran = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {encoding: 'utf8', timeout: NESTED_TIMEOUT_MS})
  assert.equal(ran.status, 0, ran.error ? ran.error.message : ran.stderr)
  const signatures: unknown = JSON.parse(ran.stdout)
  assert.ok(typeof signatures === 'object' && signatures !== null)
  /** An export's signature, or its member's (`:instance:a`). */
  const signature = (name: string, member = ''): unknown => Reflect.get(signatures, `${exportId('@fixture/widgets', '.', name)}${member}`)
  // A type whose expansion runs past the budget is written by name, wherever it's named; one that fits is expanded.
  assert.equal(signature('E0', ':instance:a'), 'a: T0')
  assert.equal(signature('f0'), `f0(x: T0, y: ${UNION_0}): T0`)
  assert.equal(signature('E36', ':instance:b'), 'b: { kind: "u36"; value: T36 } | { kind: "v36"; other: U37 }')
})

test('mutually recursive unexported types are expanded once in each context, not every time they are named', t => {
  const root = scratch(t, 'recursive-')
  const recursiveFiles = writePackage(root, {'src/index.ts': recursiveTypes(RECURSIVE_KINDS, RECURSIVE_HELPERS)})
  // In a process of its own, by its `file:` URL, as the nested-types test runs.
  const helper = new URL('typescript-public-api/package.ts', import.meta.url).href
  const script = `import {extractAt} from ${JSON.stringify(helper)}
const extraction = await extractAt(${JSON.stringify(root)}, ${JSON.stringify(recursiveFiles)}, {printed: false})
process.stdout.write(JSON.stringify(Object.fromEntries(extraction.entities.map(entity => [entity.id, entity.data?.signature]))))`
  const ran = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {encoding: 'utf8', timeout: NESTED_TIMEOUT_MS})
  assert.equal(ran.status, 0, ran.error ? ran.error.message : ran.stderr)
  const signatures: unknown = JSON.parse(ran.stdout)
  assert.ok(typeof signatures === 'object' && signatures !== null)
  const kinds = Array.from({length: RECURSIVE_KINDS}, (_, index) => index)
  const fields = Array.from({length: RECURSIVE_HELPERS}, (_, index) => `h${index}: Helper${index} | null`).join('; ')
  // What is written out and what by name depends on which types are around each part: the same text as when every
  // expansion was rendered again.
  const elements = kinds.map(index => `Kind${index}Element`).join(' | ')
  const expanded = kinds.map(index => `{ ${fields}; id: string; parent: Element | null; type: "kind${index}" }`).join(' | ')
  assert.equal(
    Reflect.get(signatures, exportId('@fixture/widgets', '.', 'op0')),
    `op0(element: ${elements}, helper: Helper0): null | ${expanded}`,
  )
})

test('a type past the budget where a type around it is absent is expanded again where that type recurs', async t => {
  const root = scratch(t, 'recurring-')
  const fields = Array.from({length: RECURRING_FIELDS}, (_, index) => `  p${String(index).padStart(2, '0')}: B`)
  const source = [
    'interface A { x: X }',
    'interface B { x: X }',
    'interface X {',
    ...fields,
    '}',
    'export function f(a: A, b: B): void {}',
  ].join('\n')
  const extraction = await extractAt(root, writePackage(root, {'src/index.ts': `${source}\n`}), {printed: false})
  // Under `a`, `X` names `B` in full and runs past the budget; under `b`, each `B` recurs and is written by name, so it fits.
  const expanded = fields.map(field => field.trim()).join('; ')
  assert.equal(extraction.entities.find(entity => entity.label === 'f')?.data?.signature, `f(a: { x: X }, b: { x: { ${expanded} } }): void`)
})

test('a type past the budget under one type-parameter scope is expanded again under another that names its parameter shorter', async t => {
  const root = scratch(t, 'scoped-')
  const fields = Array.from({length: SCOPED_FIELDS}, (_, index) => `p${String(index).padStart(2, '0')}: T`).join('; ')
  const source = [
    `type Hidden<T> = { ${fields} }`,
    'export function f<T>(value: Hidden<T>) {',
    '  return { a: <T>() => value, b: <U>() => value }',
    '}',
  ].join('\n')
  const extraction = await extractAt(root, writePackage(root, {'src/index.ts': `${source}\n`}), {printed: false})
  // Under `a`, its own `T` shadows `f`'s, which is written `T#1` and runs past the budget; under `b` it fits.
  assert.equal(
    extraction.entities.find(entity => entity.label === 'f')?.data?.signature,
    `f<T>(value: { ${fields} }): { a: <T>() => Hidden<T#1>; b: <U>() => { ${fields} } }`,
  )
})
