import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync, realpathSync} from 'node:fs'
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import path from 'node:path'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {compose} from '@githubnext/projections-sdk/extractor/testing'
import {
  type Analysis,
  analyze,
  build,
  defaults,
  extract,
  type ExtractorContext,
  NESTJS_DI,
  type Pipeline,
} from '@githubnext/projections-sdk/extractors/nestjs-di'
import {queues, withQueues} from './nestjs-di/queues.ts'

const fixture = fileURLToPath(new URL('fixtures/nestjs-shop/', import.meta.url))
// The repository's root, where the workspace installs `typescript` and NestJS, as a project's checkout would.
const checkout = realpathSync(fileURLToPath(new URL('../../../', import.meta.url)))
const files = [
  'package.json',
  'tsconfig.json',
  'src/main.ts',
  'src/app.module.ts',
  'src/queues.ts',
  'src/orders/orders.module.ts',
  'src/orders/orders.service.ts',
  'src/orders/orders.worker.ts',
  'src/orders/refunds.worker.ts',
]

/** The extractor request for the shop, as the runner gives it: trusted, since nestjs-di runs the application's code. */
const request = {
  protocolVersion: 0,
  projection: {id: 'services', definition: {id: 'services', extractor: 'nestjs-di', renderer: 'dependency-injection', inputs: {}}},
  repository: {
    root: fixture,
    mode: 'materialized',
    revision: {kind: 'commit', commit: 'fixture', ref: 'HEAD', dirty: false},
  },
  capabilities: {trusted: true, network: false},
} as const

const extractorContext = (trusted = true, inputs: Record<string, string> = {}): ExtractorContext => {
  const input = structuredClone(request)
  return {
    extractor: 'nestjs-di',
    files,
    toolchain: {checkout},
    input: {
      ...input,
      projection: {...input.projection, definition: {...input.projection.definition, inputs}},
      capabilities: {...input.capabilities, trusted},
    },
  }
}

const extractWith = async (pipeline: Pipeline<Analysis>) => build(await analyze(extractorContext()), pipeline)

test('the shop convention adds its queues and keeps every item of the built-in', async () => {
  const {builtIn, extraction, added} = await compose({
    builtIn: () => extractWith(defaults()),
    extend: () => extractWith(withQueues({})),
  })
  assert.deepEqual(
    builtIn.entities.filter(item => item.kind === 'service').map(item => item.id),
    [
      'service:OrdersModule:class:OrdersService',
      'service:OrdersModule:class:OrdersWorker',
      'service:OrdersModule:class:RefundsWorker',
      'service:OrdersModule:string:SHOP_NAME',
    ],
  )
  assert.ok(builtIn.relationships.some(item => item.kind === 'dependsOn'))
  assert.deepEqual(added, [
    'consumes:service:OrdersModule:class:OrdersWorker->queue:orders',
    'consumes:service:OrdersModule:class:RefundsWorker->queue:refunds',
    'queue:orders',
    'queue:refunds',
  ])
  assert.deepEqual(
    extraction.entities.find(item => item.id === 'queue:orders'),
    {id: 'queue:orders', kind: 'queue', label: 'orders', data: {name: 'orders'}},
  )
  assert.deepEqual(extraction.metadata, builtIn.metadata)
})

test('the default composition names its stages, and extensions keep to their own namespaces', async () => {
  assert.deepEqual(
    defaults().stages.map(stage => stage.name),
    [NESTJS_DI.MODULES, NESTJS_DI.REGISTRATIONS, NESTJS_DI.DEPENDENCIES],
  )
  const claims = defaults().after(NESTJS_DI.MODULES, {
    name: 'shop/claims',
    run(context) {
      context.graph.draw({id: 'module:OrdersModule', kind: 'module', label: 'OrdersModule'})
    },
  })
  await assert.rejects(extractWith(claims), (error: unknown) => {
    assert.ok(error instanceof Error && error.cause instanceof RangeError)
    assert.match(error.cause.message, /reserved/u)
    return true
  })
  assert.throws(() => withQueues({}).after(NESTJS_DI.DEPENDENCIES, queues), /the pipeline has two stages named/u)
})

test('loading the application needs a trusted run, checked before its inputs', async () => {
  await assert.rejects(analyze(extractorContext(false)), /pass --trust/u)
  await assert.rejects(analyze(extractorContext(false, {include: 'some'})), /pass --trust/u)
  await assert.rejects(extract(extractorContext(false, {include: 'some'})), /pass --trust/u)
  await assert.rejects(extract(extractorContext(true, {include: 'some'})), /inputs\.include must be "application" or "all"/u)
})

test("extract runs the stages while the application is loaded, in the project's directory", async () => {
  const seen: string[] = []
  await extract(extractorContext(), options =>
    defaults(options).after(NESTJS_DI.MODULES, {
      name: 'shop/directory',
      run() {
        seen.push(process.cwd())
      },
    }),
  )
  assert.deepEqual(seen, [realpathSync(fixture)])
  assert.notEqual(process.cwd(), realpathSync(fixture))
})

test('analyze reads the root module its options name', async () => {
  const analysis = await analyze(extractorContext(), {module: 'src/orders/orders.module.ts#OrdersModule'})
  assert.equal(analysis.rootModule, 'OrdersModule')
  assert.equal(analysis.entry, undefined)
  assert.equal((await analyze(extractorContext())).entry, 'src/main.ts')
})

/** The shop as native ES modules: its package's `"type"` is `module`, and its imports name `.js` files. */
const esmShop: Record<string, string> = {
  'package.json': JSON.stringify({name: 'nest-shop-esm', private: true, type: 'module'}),
  'tsconfig.json': JSON.stringify({
    compilerOptions: {
      module: 'nodenext',
      moduleResolution: 'nodenext',
      target: 'ES2022',
      experimentalDecorators: true,
      emitDecoratorMetadata: true,
      isolatedModules: true,
    },
  }),
  'src/main.ts': `import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
void NestFactory.create(AppModule);
`,
  'src/app.module.ts': `import { Module } from '@nestjs/common';
import { OrdersModule } from './orders.module.js';
@Module({ imports: [OrdersModule] })
export class AppModule {}
`,
  'src/orders.module.ts': `import { Injectable, Module } from '@nestjs/common';
@Injectable()
export class OrdersService {}
@Injectable()
export class OrdersWorker {
  constructor(readonly orders: OrdersService) {}
}
@Module({ providers: [OrdersService, OrdersWorker] })
export class OrdersModule {}
`,
}

test('an application that runs as native ES modules keeps its own modules when it is analyzed again', async t => {
  await mkdir(path.join(checkout, 'tmp'), {recursive: true})
  const root = await mkdtemp(path.join(checkout, 'tmp/nestjs-esm-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  await write(root, esmShop)
  const base = extractorContext()
  const esm: ExtractorContext = {
    ...base,
    files: Object.keys(esmShop),
    input: {...base.input, repository: {...base.input.repository, root}},
  }
  const services = async () => (await extract(esm)).entities.filter(item => item.kind === 'service').map(item => item.id)
  const first = await services()
  assert.deepEqual(first, ['service:OrdersModule:class:OrdersService', 'service:OrdersModule:class:OrdersWorker'])
  assert.deepEqual(await services(), first)
})

/** An ES module package that provides a Nest module, as a library a team shares between applications does. */
const library: Record<string, string> = {
  'package.json': JSON.stringify({name: 'shop-library', private: true, type: 'module', exports: './index.js'}),
  'index.js': `import { Injectable, Module } from '@nestjs/common';
export class LibraryService {}
Injectable()(LibraryService);
export class LibraryModule {}
Module({ providers: [LibraryService], exports: [LibraryService] })(LibraryModule);
`,
}

/** An application that injects the library's service. */
const libraryApplication: Record<string, string> = {
  ...esmShop,
  'src/app.module.ts': `import { Injectable, Module } from '@nestjs/common';
import { LibraryModule, LibraryService } from 'shop-library';
@Injectable()
export class Checkout {
  constructor(readonly library: LibraryService) {}
}
@Module({ imports: [LibraryModule], providers: [Checkout] })
export class AppModule {}
`,
}

/**
 * Install workspace packages and what they depend on into a checkout's flat `node_modules`, as its package manager
 * would, so nothing it loads resolves from the workspace above it.
 */
async function install(root: string, names: readonly string[]): Promise<void> {
  const pending: [name: string, from: string][] = names.map(name => [name, checkout])
  const installed = new Set<string>()
  for (let next = pending.shift(); next; next = pending.shift()) {
    const [name, from] = next
    if (installed.has(name)) continue
    installed.add(name)
    const manifest = createRequire(path.join(from, 'package.json'))
      .resolve.paths(name)
      ?.map(directory => path.join(directory, name, 'package.json'))
      .find(file => existsSync(file))
    assert.ok(manifest, `${name} is installed in the workspace`)
    const source = path.dirname(manifest)
    await cp(source, path.join(root, 'node_modules', name), {recursive: true, dereference: true})
    const parsed: unknown = JSON.parse(await readFile(manifest, 'utf8'))
    const dependencies: unknown = typeof parsed === 'object' && parsed !== null ? Reflect.get(parsed, 'dependencies') : undefined
    const required = typeof dependencies === 'object' && dependencies !== null ? Object.keys(dependencies) : []
    for (const dependency of required) pending.push([dependency, source])
  }
}

/** Write `sources` under `root`. */
async function write(root: string, sources: Record<string, string>): Promise<void> {
  for (const [file, text] of Object.entries(sources)) {
    await mkdir(path.dirname(path.join(root, file)), {recursive: true})
    await writeFile(path.join(root, file), text)
  }
}

test("two applications that import one ES module package each know its classes as the package's", async t => {
  await mkdir(path.join(checkout, 'tmp'), {recursive: true})
  const shared = await mkdtemp(path.join(checkout, 'tmp/nestjs-library-'))
  t.after(() => rm(shared, {recursive: true, force: true}))
  await install(shared, ['@nestjs/common', '@nestjs/core', 'reflect-metadata', 'rxjs', 'typescript'])
  await write(path.join(shared, 'node_modules/shop-library'), library)
  const ids = async (name: string) => {
    const root = path.join(shared, name)
    await write(root, libraryApplication)
    const base = extractorContext()
    const application: ExtractorContext = {
      ...base,
      files: Object.keys(libraryApplication),
      toolchain: {checkout: shared},
      input: {...base.input, repository: {...base.input.repository, root}},
    }
    return (await extract(application)).entities.map(item => item.id).filter(id => id.includes('LibraryService'))
  }
  const first = await ids('first')
  assert.ok(first.includes('service:LibraryModule:class:LibraryService@shop-library'), first.join(', '))
  assert.deepEqual(await ids('second'), first)
})

// The runner's preload for an extractor it runs with `node`, which maps `@githubnext/projections-sdk/extractor` to its own.
const preload = fileURLToPath(new URL('../../cli/node/register.cjs', import.meta.url))
const queuesModule = JSON.stringify(new URL('nestjs-di/queues.ts', import.meta.url).href)

/** Run `script` as a custom extractor with `node`, as the runner does: the request on stdin, the preload loaded. */
function runExtractor(script: string, inputs: Record<string, string> = {}) {
  const definition = {...request.projection.definition, inputs}
  const input = {...request, projection: {...request.projection, definition}, repository: {...request.repository, checkout}}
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

/** The IDs of an extraction's entities. */
const entityIds = (output: object): unknown[] =>
  'entities' in output && Array.isArray(output.entities) ? output.entities.map((item: {id?: unknown}) => item.id) : []

test("run runs the extension as a custom extractor, declaring the built-in's vocabulary and presence", () => {
  const {status, stderr, output} = runExtractor(`import {run} from '@githubnext/projections-sdk/extractors/nestjs-di'
import {withQueues} from ${queuesModule}
await run(withQueues)`)
  assert.equal(status, 0, stderr)
  assert.ok('schema' in output && output.schema === 'architecture/v0')
  assert.ok(entityIds(output).includes('queue:orders'))
  assert.ok(entityIds(output).includes('service:OrdersModule:class:OrdersService'))
  assert.ok('vocabularies' in output && 'presence' in output)
  assert.deepEqual(output.vocabularies, ['dependency-injection/v0'])
  assert.equal(output.presence, 'present')
})

test('run exits once the extraction is written, though the application left a timer running', () => {
  const {status, stderr, output} = runExtractor(`import {run} from '@githubnext/projections-sdk/extractors/nestjs-di'
setInterval(() => undefined, 60_000)
await run()`)
  assert.equal(status, 0, stderr)
  assert.ok(entityIds(output).includes('service:OrdersModule:class:OrdersService'))
})

test('run reports a declared root module absent from the revision without loading the application', () => {
  const {status, stderr, output} = runExtractor(
    `import {run} from '@githubnext/projections-sdk/extractors/nestjs-di'
await run(() => { throw new Error('An absent application must not compose stages') })`,
    {module: 'src/missing.module.ts#MissingModule', tsconfig: 'tsconfig.json'},
  )
  assert.equal(status, 0, stderr)
  assert.deepEqual(output, {
    protocolVersion: 0,
    schema: 'architecture/v0',
    entities: [],
    relationships: [],
    vocabularies: ['dependency-injection/v0'],
    missingInputs: ['src/missing.module.ts'],
    presence: 'absent',
  })
})

test('run reports invalid configuration, and a snapshot only the built-in reads, as failure reports', () => {
  for (const inputs of [{include: 'some'}, {snapshot: 'nestjs.json'}]) {
    const {status, output} = runExtractor(
      `import {run} from '@githubnext/projections-sdk/extractors/nestjs-di'
await run()`,
      inputs,
    )
    assert.equal(status, 1)
    assert.ok('failure' in output && typeof output.failure === 'object' && output.failure !== null && 'summary' in output.failure)
    assert.match(String(output.failure.summary), /inputs\.(include|snapshot)/u)
  }
})
