import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {realpathSync} from 'node:fs'
import {cp, mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {compose} from '@githubnext/projections-sdk/extractor/testing'
import {
  type Analysis,
  analyze,
  defaults,
  EFFECT_DI,
  type ExtractorContext,
  type Pipeline,
  run,
} from '@githubnext/projections-sdk/extractors/effect-di'
import {stores, withStores} from './effect-di/stores.ts'

const fixture = fileURLToPath(new URL('fixtures/effect-shop/', import.meta.url))
// The repository's root, where the workspace installs `typescript` and `effect`, as a project's checkout would.
const checkout = realpathSync(fileURLToPath(new URL('../../../', import.meta.url)))

/** The extractor request for the shop, as the runner gives it. */
const request = {
  protocolVersion: 0,
  projection: {id: 'services', definition: {id: 'services', extractor: 'effect-di', renderer: 'dependency-injection', inputs: {}}},
  repository: {
    root: fixture,
    mode: 'materialized',
    revision: {kind: 'commit', commit: 'fixture', ref: 'HEAD', dirty: false},
  },
  capabilities: {trusted: false, network: false},
} as const

const extractorContext = (): ExtractorContext => ({
  extractor: 'effect-di',
  files: ['shop.ts', 'tsconfig.json'],
  toolchain: {checkout},
  input: structuredClone(request),
})

const extract = async (pipeline: Pipeline<Analysis>) => run(await analyze(extractorContext()), pipeline)

test('the shop convention adds its stores and keeps every item of the built-in', async () => {
  const {builtIn, extraction, added} = await compose({
    builtIn: () => extract(defaults()),
    extend: () => extract(withStores({})),
  })
  assert.deepEqual(
    builtIn.entities.filter(item => item.kind === 'service').map(item => item.id),
    ['service:shop%2FCheckout', 'service:shop%2FOrders', 'service:shop%2FStores'],
  )
  assert.ok(builtIn.entities.some(item => item.kind === 'registration'))
  assert.deepEqual(added, [
    'ownsStore:service:shop%2FOrders->store:orders',
    'ownsStore:service:shop%2FStores->store:stores',
    'store:orders',
    'store:stores',
  ])
  assert.deepEqual(
    extraction.entities.find(item => item.id === 'store:orders'),
    {
      id: 'store:orders',
      kind: 'store',
      label: 'orders',
      data: {name: 'orders'},
    },
  )
  assert.deepEqual(extraction.vocabularies, builtIn.vocabularies)
})

test('the default composition names its stages, and extensions keep to their own namespaces', async () => {
  assert.deepEqual(
    defaults().stages.map(stage => stage.name),
    [EFFECT_DI.SERVICES, EFFECT_DI.PROVISIONS, EFFECT_DI.LAYERS],
  )
  const claims = defaults().after(EFFECT_DI.SERVICES, {
    name: 'shop/claims',
    run(context) {
      context.graph.draw({id: 'service:shop%2FOrders', kind: 'service', label: 'Orders'})
    },
  })
  await assert.rejects(extract(claims), (error: unknown) => {
    assert.ok(error instanceof Error && error.cause instanceof RangeError)
    assert.match(error.cause.message, /reserved/u)
    return true
  })
  assert.throws(() => withStores({}).after(EFFECT_DI.LAYERS, stores), /the pipeline has two stages named/u)
})

// The runner's preload for an extractor it runs with `node`, which maps `@githubnext/projections-sdk/extractor` to its own.
const preload = fileURLToPath(new URL('../../cli/node/register.cjs', import.meta.url))
const storesModule = JSON.stringify(new URL('effect-di/stores.ts', import.meta.url).href)

/** Run `script` as a custom extractor with `node`, as the runner does: the request on stdin, the preload loaded. */
function runExtractor(script: string, inputs: Record<string, string> = {}) {
  const definition = {...request.projection.definition, inputs}
  const input = {...request, projection: {...request.projection, definition}, repository: {...request.repository, checkout}}
  const ran = spawnSync(process.execPath, ['--require', preload, '--input-type=module', '--eval', script], {
    cwd: fixture,
    input: JSON.stringify(input),
    encoding: 'utf8',
  })
  const output: unknown = ran.stdout ? JSON.parse(ran.stdout) : undefined
  assert.ok(typeof output === 'object' && output !== null, ran.stderr)
  return {status: ran.status, stderr: ran.stderr, output}
}

/** The IDs of an extraction's entities. */
const entityIds = (output: object): unknown[] =>
  'entities' in output && Array.isArray(output.entities) ? output.entities.map((item: {id?: unknown}) => item.id) : []

test("main runs the extension as a custom extractor, sharing the runner's extractor module", () => {
  const {status, stderr, output} = runExtractor(`import {warn} from '@githubnext/projections-sdk/extractor'
import {EFFECT_DI, main} from '@githubnext/projections-sdk/extractors/effect-di'
import {withStores} from ${storesModule}
await main(options => withStores(options).after(EFFECT_DI.SERVICES, {name: 'noted', run: () => warn('noted by the shop')}))`)
  assert.equal(status, 0, stderr)
  assert.ok('schema' in output && output.schema === 'architecture/v0')
  assert.ok(entityIds(output).includes('store:stores'))
  assert.ok(entityIds(output).includes('service:shop%2FCheckout'))
  assert.ok('warnings' in output)
  assert.deepEqual(output.warnings, [{message: 'noted by the shop'}])
})

test('main reports an absent declared tsconfig without analyzing the project', () => {
  const {status, stderr, output} = runExtractor(
    `import {main} from '@githubnext/projections-sdk/extractors/effect-di'
await main(() => { throw new Error('An absent project must not compose stages') })`,
    {tsconfig: 'missing/tsconfig.json'},
  )
  assert.equal(status, 0, stderr)
  assert.deepEqual(output, {
    protocolVersion: 0,
    schema: 'architecture/v0',
    entities: [],
    relationships: [],
    vocabularies: ['dependency-injection/v0'],
    missingInputs: ['missing/tsconfig.json'],
    presence: 'absent',
  })
})

test('main reports invalid configuration as a failure report', () => {
  const {status, output} = runExtractor(
    `import {main} from '@githubnext/projections-sdk/extractors/effect-di'
await main()`,
    {tsconfig: 'shop.ts'},
  )
  assert.equal(status, 1)
  assert.ok('failure' in output && typeof output.failure === 'object' && output.failure !== null && 'summary' in output.failure)
  assert.ok(String(output.failure.summary).trim())
})

test('main preserves a throwing stage diagnostic and its stage name', () => {
  const {status, stderr, output} =
    runExtractor(`import {defaults, EFFECT_DI, ExtractorFailure, main} from '@githubnext/projections-sdk/extractors/effect-di'
await main(options => defaults(options).after(EFFECT_DI.SERVICES, {
  name: 'house-rules',
  run() {
    throw new ExtractorFailure('A service needs an owner', {message: 'Missing owner', path: 'shop.ts', line: 1}, 'Add an owner to the service')
  },
}))`)
  assert.equal(status, 1)
  assert.deepEqual(output, {
    protocolVersion: 0,
    failure: {
      summary: 'A service needs an owner',
      first: {message: 'Missing owner', path: 'shop.ts', line: 1},
    },
  })
  assert.match(stderr, /Stage "house-rules" failed/u)
  assert.match(stderr, /Add an owner to the service/u)
})

test('main flushes a complete long explanation to piped stderr before failing', () => {
  const {status, stderr} =
    runExtractor(`import {defaults, EFFECT_DI, ExtractorFailure, main} from '@githubnext/projections-sdk/extractors/effect-di'
await main(options => defaults(options).after(EFFECT_DI.SERVICES, {
  name: 'house-rules',
  run() {
    throw new ExtractorFailure('A service needs an owner', undefined, 'Add an owner to the service\\n'.repeat(8192))
  },
}))`)
  assert.equal(status, 1)
  assert.ok(stderr.startsWith(`Stage "house-rules" failed\n${'Add an owner to the service\n'.repeat(8192)}\n`))
})

test('analyze reads the configuration its options name', async () => {
  await assert.rejects(analyze(extractorContext(), {tsconfig: 'missing/tsconfig.json'}), /effect-shop[\\/]missing/u)
})

test('analyses and runs started together take turns and match those run alone', async () => {
  const alone = [await extract(defaults()), await extract(withStores({}))]
  const together = await Promise.all([extract(defaults()), extract(withStores({}))])
  assert.deepEqual(together, alone)
})

test('concurrent projects use their own compiler, program and explicitly selected configuration', async t => {
  await mkdir(path.join(checkout, 'tmp'), {recursive: true})
  const root = await mkdtemp(path.join(checkout, 'tmp/effect-compilers-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const actualCompiler = createRequire(import.meta.url).resolve('typescript')
  const projects = [
    {name: 'first', strict: true},
    {name: 'second', strict: false},
  ]
  const files = projects.flatMap(({name}) => [`${name}/index.ts`, `${name}/tsconfig.${name}.json`])
  const contexts = await Promise.all(
    projects.map(async project => {
      const {name} = project
      await cp(new URL(`fixtures/effect-compilers/${name}/`, import.meta.url), path.join(root, name), {recursive: true})
      const directory = path.join(root, name, 'node_modules/typescript')
      await mkdir(directory, {recursive: true})
      await writeFile(path.join(directory, 'package.json'), JSON.stringify({name: 'typescript', version: '5.9.3', main: 'index.cjs'}))
      // Separate compiler objects backed by the installed API. Mark programs at creation, not after analysis, so
      // using another project's selected compiler while awaiting source loading cannot pass unnoticed.
      await writeFile(
        path.join(directory, 'index.cjs'),
        `const ts = require(${JSON.stringify(actualCompiler)})
const marker = ${JSON.stringify(name)}
module.exports = {
  ...ts,
  version: marker,
  createProgram(...args) {
    const program = ts.createProgram(...args)
    const options = program.getCompilerOptions()
    program.getCompilerOptions = () => ({...options, locale: marker})
    return program
  },
}
`,
      )
      const base = extractorContext()
      const item: ExtractorContext = {
        ...base,
        files,
        toolchain: {checkout: root},
        input: {
          ...base.input,
          repository: {...base.input.repository, root},
          projection: {
            ...base.input.projection,
            definition: {...base.input.projection.definition, inputs: {tsconfig: 'missing.json'}},
          },
        },
      }
      return {project, item}
    }),
  )
  const examine = async (item: ExtractorContext, name: string) => {
    const analysis = await analyze(item, {tsconfig: `${name}/tsconfig.${name}.json`})
    const extraction = await run(
      analysis,
      defaults().after(EFFECT_DI.SERVICES, {
        name: 'shop/compiler',
        run(context) {
          context.graph.draw({id: `compiler:${name}`, kind: 'compiler', label: context.analysis.compiler.version})
        },
      }),
    )
    return {analysis, extraction}
  }
  // TypeScript names files with forward slashes on every platform.
  const entryFile = (name: string) => path.join(root, name, 'index.ts').split(path.sep).join('/')
  const concurrent = await Promise.all(contexts.map(async ({project, item}) => ({project, item, ...(await examine(item, project.name))})))
  for (const {project, item, analysis, extraction} of concurrent) {
    const {name, strict} = project
    assert.equal(analysis.compiler.version, name)
    assert.deepEqual(
      analysis.project.sources.map(({source}) => source.fileName),
      [entryFile(name)],
    )
    assert.equal(analysis.project.context.input.projection.definition.inputs?.tsconfig, `${name}/tsconfig.${name}.json`)
    for (const program of analysis.project.programs) {
      assert.equal(program.getCompilerOptions().locale, name)
      assert.equal(program.getCompilerOptions().strict, strict)
      assert.deepEqual(program.getRootFileNames(), [entryFile(name)])
    }
    assert.deepEqual(extraction, (await examine(item, name)).extraction)
  }
  const [first, second] = concurrent
  assert.ok(first && second)
  assert.notEqual(first.analysis.compiler, second.analysis.compiler)
})

test("a service type the checker names by its file's host path is labeled by its module, nowhere by the path", async t => {
  const root = realpathSync(await mkdtemp(path.join(tmpdir(), 'effect-host-path-')))
  t.after(() => rm(root, {recursive: true, force: true}))
  const files: Record<string, string> = {
    'tsconfig.json': JSON.stringify({
      compilerOptions: {target: 'ES2022', module: 'NodeNext', strict: true, skipLibCheck: true},
      include: ['*.ts'],
    }),
    'schemas.ts': 'export interface Shape { id: string }\n',
    // A namespace's symbol is named by its file's path, and a tuple, which has no symbol, is written by the checker as
    // `[typeof import("<root>/schemas", { with: { "resolution-mode": "import" } })]`.
    'app.ts': `import {Context, Effect, Layer} from "effect"
      import * as schemas from "./schemas.js"
      const Whole = Context.GenericTag<typeof schemas, {run: () => number}>("whole")
      const Pair = Context.GenericTag<[typeof schemas], {run: () => number}>("pair")
      export const main = Effect.gen(function* () {
        return (yield* Whole).run() + (yield* Pair).run()
      }).pipe(Effect.provide(Layer.mergeAll(Layer.succeed(Whole, {run: () => 1}), Layer.succeed(Pair, {run: () => 2}))))`,
  }
  for (const [file, text] of Object.entries(files)) await writeFile(path.join(root, file), text)
  const context: ExtractorContext = {...extractorContext(), files: Object.keys(files)}
  context.input = {...context.input, repository: {...context.input.repository, root}}
  const extraction = await run(await analyze(context), defaults())
  const serialized = JSON.stringify(extraction)
  for (const form of [root.replaceAll('\\', '/'), JSON.stringify(root).slice(1, -1)]) {
    assert.ok(!serialized.includes(form), `no text names the host path ${form}`)
  }
  const labels = extraction.entities.filter(item => item.kind === 'service').map(item => item.label)
  assert.deepEqual(labels.toSorted(), ['[typeof import("schemas")]', 'typeof import("schemas")'])
})
