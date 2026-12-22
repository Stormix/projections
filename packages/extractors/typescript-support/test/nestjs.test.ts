import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {existsSync, rmSync} from 'node:fs'
import {cp, mkdir, readFile, rm, writeFile} from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {test, type TestContext} from 'node:test'
import {compareExtractions, installPackages, runHelper} from './support.ts'
import {createNativeEngine} from '@githubnext/projections-engine/native'
import type {Entity, Extraction, Relationship} from '../src/types.js'

const fixtures = fileURLToPath(new URL('../../nestjs-di/tests/fixtures/', import.meta.url))
const scratch = fileURLToPath(new URL('./fixtures/', import.meta.url))
const engine = createNativeEngine()
const packages = ['@nestjs/core', '@nestjs/common', 'reflect-metadata', 'rxjs', 'typescript']

// One repository checkout with the application's packages installed; revisions are
// materialized beside it without node_modules, as the CLI materializes them.
const checkoutDirectory = path.join(scratch, `.toolchain-nestjs-${process.pid}`)
let prepared: Promise<string> | undefined
function checkout(): Promise<string> {
  prepared ??= (async () => {
    await rm(checkoutDirectory, {recursive: true, force: true})
    await installPackages(checkoutDirectory, packages)
    // An exit listener runs synchronously: work it starts asynchronously never finishes.
    process.once('exit', () => {
      rmSync(checkoutDirectory, {recursive: true, force: true})
    })
    return checkoutDirectory
  })()
  return prepared
}

/** A materialized revision: the fixture application, optionally with the `after` overlay and extra files. */
async function revision(
  t: TestContext,
  {after = false, files = {}}: {after?: boolean; files?: Record<string, string>} = {},
): Promise<string> {
  const root = path.join(scratch, `.checkout-${randomUUID()}`)
  t.after(() => rm(root, {recursive: true, force: true}))
  await cp(path.join(fixtures, 'app'), root, {recursive: true})
  if (after) await cp(path.join(fixtures, 'after'), root, {recursive: true})
  for (const [file, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), {recursive: true})
    await writeFile(path.join(root, file), text)
  }
  return root
}

function request(root: string, inputs: Record<string, unknown> = {}, trusted = true) {
  return {
    protocolVersion: 0,
    projection: {id: 'services', definition: {id: 'services', extractor: 'nestjs-di', renderer: 'dependency-injection', inputs}},
    repository: {root, revision: {kind: 'working-tree', ref: 'WORKTREE', commit: 'fixture', dirty: false}},
    capabilities: {trusted, network: false},
  }
}

async function collect(root: string, inputs: Record<string, unknown> = {}, from?: string): Promise<Extraction> {
  const result = await runHelper('nestjs-di', request(root, inputs), from ?? (await checkout()))
  assert.equal(result.status, 0, result.stderr)
  const state = JSON.parse(result.stdout) as Extraction
  await engine.normalize(state)
  return state
}

const entity = (state: Extraction, id: string): Entity => {
  const found = state.entities.find(item => item.id === id)
  assert.ok(found, `${id} in ${state.entities.map(item => item.id).join(', ')}`)
  return found
}
const edges = (state: Extraction, kind: string, from?: string): Relationship[] =>
  state.relationships.filter(item => item.kind === kind && (from === undefined || item.from === from))

test('the container NestJS composes in preview mode: tokens, scopes, factories, aliases and module boundaries', async t => {
  const root = await revision(t)
  const state = await collect(root)
  assert.equal(state.schema, 'architecture/v0')
  assert.equal(state.metadata?.rootModule, 'AppModule')
  assert.equal(state.metadata.entry, 'src/main.ts')

  // Class, string and symbol tokens; services are scoped to the module that provides them.
  assert.equal(entity(state, 'service:OrdersModule:class:OrdersService').data?.tokenKind, 'class')
  assert.equal(entity(state, 'service:ConfigModule:string:APP_CONFIG').data?.exported, true)
  assert.equal(entity(state, 'service:OrdersModule:symbol:clock').label, 'Symbol(clock)')

  // The abstract-class contract and the class that satisfies it.
  const gateway = entity(state, 'service:PaymentsModule:class:PaymentGateway:registration')
  assert.equal(gateway.data?.registrationKind, 'class')
  assert.equal(entity(state, 'implementation:PaymentsModule:class:PaymentGateway').label, 'StripeGateway')
  assert.equal(entity(state, 'service:ConfigModule:string:APP_CONFIG:registration').data?.registrationKind, 'value')
  const clock = entity(state, 'service:OrdersModule:symbol:clock:registration')
  assert.equal(clock.data?.registrationKind, 'factory')
  assert.equal(entity(state, 'implementation:OrdersModule:symbol:clock').label, 'systemClock()')

  // useExisting is a registration that forwards to another service, not an implementation.
  assert.equal(entity(state, 'service:PaymentsModule:string:PAYMENTS:registration').data?.registrationKind, 'alias')
  assert.deepEqual(
    edges(state, 'aliases').map(edge => edge.to),
    ['service:PaymentsModule:class:PaymentGateway'],
  )
  assert.ok(!state.entities.some(item => item.id === 'implementation:PaymentsModule:string:PAYMENTS'))

  // Scopes: TRANSIENT and REQUEST map to lifetimes; a singleton injecting a
  // request-scoped provider is re-created per request, and says so.
  assert.deepEqual(
    [
      entity(state, 'service:OrdersModule:class:AuditLogger:registration').data?.lifetime,
      entity(state, 'service:OrdersModule:class:AuditLogger:registration').data?.scope,
    ],
    ['transient', 'TRANSIENT'],
  )
  assert.deepEqual(
    [
      entity(state, 'service:OrdersModule:class:RequestContext:registration').data?.lifetime,
      entity(state, 'service:OrdersModule:class:RequestContext:registration').data?.scope,
    ],
    ['scoped', 'REQUEST'],
  )
  const controller = entity(state, 'service:OrdersModule:class:OrdersController:registration')
  assert.deepEqual(
    [controller.data?.lifetime, controller.data?.declaredLifetime, controller.data?.role],
    ['scoped', 'singleton', 'controller'],
  )
  assert.equal(entity(state, 'service:OrdersModule:class:OrdersService:registration').data?.lifetime, 'singleton')

  // Constructor, @Inject and property dependencies resolve across module boundaries;
  // the unprovided optional METRICS dependency resolves to nothing.
  const service = edges(state, 'dependsOn', 'implementation:OrdersModule:class:OrdersService')
  assert.deepEqual(
    service.map(edge => [edge.data?.parameter, edge.to] as const).toSorted(([, a], [, b]) => a.localeCompare(b)),
    [
      ['audit', 'service:OrdersModule:class:AuditLogger'],
      ['repository', 'service:OrdersModule:class:OrdersRepository'],
      ['clock', 'service:OrdersModule:symbol:clock'],
      ['payments', 'service:PaymentsModule:class:PaymentGateway'],
    ],
  )
  assert.equal(service.find(edge => edge.data?.parameter === 'audit')?.data?.injection, 'property')
  assert.ok(service.every(edge => edge.confidence === 'authoritative'))
  assert.deepEqual(
    edges(state, 'dependsOn', 'implementation:PaymentsModule:class:PaymentGateway').map(edge => edge.to),
    ['service:ConfigModule:string:APP_CONFIG'],
  )

  // Modules and their declared imports; the global ConfigModule is not an import of every module.
  assert.deepEqual(
    state.entities.filter(item => item.kind === 'module').map(item => item.label),
    ['AppModule', 'ConfigModule', 'OrdersModule', 'PaymentsModule'],
  )
  assert.deepEqual(
    edges(state, 'imports').map(edge => `${edge.from}→${edge.to}`),
    ['module:AppModule→module:ConfigModule', 'module:AppModule→module:OrdersModule', 'module:OrdersModule→module:PaymentsModule'],
  )
  assert.equal(entity(state, 'module:ConfigModule').data?.global, true)
  // Only application code: no Nest internals, and the bootstrap never ran.
  assert.ok(!state.entities.some(item => /ModuleRef|ApplicationConfig|InternalCoreModule/u.test(item.id)))
  assert.ok(!existsSync(path.join(root, 'started.txt')), 'main.ts is never run')
  assert.ok(
    state.entities
      .filter(item => item.kind === 'implementation' && Boolean(item.data?.type))
      .every(item => item.evidence?.[0]?.source.startsWith('src/')),
  )
})

test('adding a service, changing a lifetime and swapping an implementation', async t => {
  const before = await collect(await revision(t))
  const after = await collect(await revision(t, {after: true}))
  const comparison = await compareExtractions(before, after)
  const changed = (status: string) =>
    comparison.changes
      .filter(change => change.status === status)
      .flatMap(change => (change.status === 'removed' ? change.before : change.after))
  assert.ok(changed('added').includes('service:OrdersModule:class:NotificationsService'))
  assert.ok(changed('added').includes('implementation:OrdersModule:class:OrdersService:dependsOn:constructor:class:NotificationsService'))
  assert.ok(changed('modified').includes('service:OrdersModule:class:AuditLogger:registration'), 'TRANSIENT became DEFAULT')
  assert.equal(entity(after, 'service:OrdersModule:class:AuditLogger:registration').data?.lifetime, 'singleton')
  assert.ok(
    changed('modified').includes('service:PaymentsModule:class:PaymentGateway:registration'),
    'the implementation behind the same token changed',
  )
  assert.equal(entity(after, 'implementation:PaymentsModule:class:PaymentGateway').label, 'AdyenGateway')
})

/** A base class providers inherit their constructor from, as immich's `BaseService` is, and a module providing two. */
function inherited(parameters: string): Record<string, string> {
  return {
    'src/orders/base.service.ts': `import { Inject, Injectable } from '@nestjs/common';
import { PaymentGateway } from '../payments/payment-gateway';
import { AuditLogger } from './audit.logger';
import { OrdersRepository } from './orders.repository';
@Injectable()
export abstract class BaseService {
  constructor(${parameters}, @Inject('CACHE') protected cache: unknown, @Inject('CACHE') protected copy: unknown, @Inject('CACHE#2') protected other: unknown) {}
}
`,
    'src/orders/reports.service.ts': `import { Injectable } from '@nestjs/common';
import { BaseService } from './base.service';
@Injectable() export class ReportsService extends BaseService {}
@Injectable() export class ExportsService extends BaseService {}
`,
    'src/orders/orders.module.ts': `import { Module } from '@nestjs/common';
import { PaymentsModule } from '../payments/payments.module';
import { AuditLogger } from './audit.logger';
import { OrdersController } from './orders.controller';
import { OrdersRepository } from './orders.repository';
import { OrdersService } from './orders.service';
import { ExportsService, ReportsService } from './reports.service';
import { RequestContext } from './request-context';
import { CLOCK, type Clock } from './tokens';
export function systemClock(): Clock {
  return { now: () => new Date() };
}
@Module({
  imports: [PaymentsModule],
  controllers: [OrdersController],
  providers: [OrdersService, OrdersRepository, RequestContext, AuditLogger, ReportsService, ExportsService, { provide: CLOCK, useFactory: systemClock }, { provide: 'CACHE', useValue: 1 }, { provide: 'CACHE#2', useValue: 2 }],
})
export class OrdersModule {}
`,
  }
}

test('a parameter inserted into an inherited constructor adds one dependency per provider, and shifts none', async t => {
  const parameters = 'protected repository: OrdersRepository, protected payments: PaymentGateway, protected archive: OrdersRepository'
  const before = await collect(await revision(t, {files: inherited(parameters)}))
  const after = await collect(await revision(t, {files: inherited(`protected audit: AuditLogger, ${parameters}`)}))
  const reports = 'implementation:OrdersModule:class:ReportsService'
  const comparison = await compareExtractions(before, after)
  const relationships = comparison.changes.filter(change => change.collection === 'relationships')
  // On positional IDs, every parameter after the inserted one read as retargeted to the next parameter's service.
  assert.deepEqual(
    relationships.map(change => `${change.status} ${change.after.join(' ')}`).toSorted((x, y) => x.localeCompare(y)),
    [
      'added implementation:OrdersModule:class:ExportsService:dependsOn:constructor:class:AuditLogger',
      'added implementation:OrdersModule:class:ReportsService:dependsOn:constructor:class:AuditLogger',
    ],
  )
  // A dependency is its requested token, and the same token requested again its occurrence: never its position.
  assert.deepEqual(
    edges(before, 'dependsOn', reports)
      .map(edge => edge.id.slice(reports.length))
      .toSorted((x, y) => x.localeCompare(y)),
    [
      ':dependsOn:constructor:class:OrdersRepository',
      ':dependsOn:constructor:class:OrdersRepository#2',
      ':dependsOn:constructor:class:PaymentGateway',
      // The second CACHE, and a token whose own name ends in `#2`, escaped so the two never collide.
      ':dependsOn:constructor:string:CACHE',
      ':dependsOn:constructor:string:CACHE#2',
      ':dependsOn:constructor:string:CACHE%232',
    ].toSorted((x, y) => x.localeCompare(y)),
  )
})

test('loading the application requires trust', async t => {
  const root = await revision(t)
  const result = await runHelper('nestjs-di', request(root, {}, false), await checkout())
  assert.equal(result.status, 1)
  assert.match(result.stderr, /pass --trust/u)
})

test("the repository's own @nestjs/core is required, never a bundled one", async t => {
  const root = await revision(t)
  const bare = path.join(scratch, `.checkout-${randomUUID()}`)
  t.after(() => rm(bare, {recursive: true, force: true}))
  await installPackages(bare, ['typescript'])
  const result = await runHelper('nestjs-di', request(root), bare)
  assert.equal(result.status, 1)
  assert.match(result.stderr, /nestjs-di requires the repository's own \x60@nestjs\/core\x60 package/u)
})

test('an explicit root module, ECMAScript-style specifiers, path aliases, resolved optional dependencies and every framework provider', async t => {
  const root = await revision(t, {
    files: {
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          module: 'commonjs',
          target: 'ES2021',
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
          baseUrl: '.',
          paths: {'@shared/*': ['src/shared/*']},
        },
      }),
      'src/shared/metrics.ts': `import { Injectable } from '@nestjs/common';\n@Injectable() export class Metrics { increment(name: string): void { void name; } }\n`,
      'src/standalone.module.ts': `import { Global, Module } from '@nestjs/common';
import { Metrics } from '@shared/metrics';
import { ConfigModule } from './config/config.module.js';
import { OrdersModule } from './orders/orders.module.js';
import { METRICS } from './orders/tokens.js';
@Global()
@Module({ imports: [ConfigModule, OrdersModule], providers: [Metrics, { provide: METRICS, useExisting: Metrics }], exports: [METRICS] })
export class StandaloneModule {}
`,
    },
  })
  const state = await collect(root, {module: 'src/standalone.module.ts#StandaloneModule', include: 'all'})
  assert.equal(state.metadata?.rootModule, 'StandaloneModule')
  assert.equal(state.metadata.entry, undefined)
  assert.ok(state.entities.some(item => item.id === 'module:InternalCoreModule'))
  // A package's class carries its package, Nest's own included.
  assert.ok(state.entities.some(item => item.id === 'service:OrdersModule:class:ModuleRef@@nestjs/core' && item.kind === 'service'))
  assert.equal(entity(state, 'service:OrdersModule:class:ModuleRef@@nestjs/core:registration').data?.origin, 'framework')
  assert.equal(entity(state, 'service:OrdersModule:class:ModuleRef@@nestjs/core').label, 'ModuleRef')
  assert.equal(entity(state, 'service:StandaloneModule:class:Metrics:registration').data?.origin, 'application')
  // The global module's METRICS alias now satisfies the optional dependency.
  const metrics = edges(state, 'dependsOn', 'implementation:OrdersModule:class:OrdersService').find(
    edge => edge.data?.parameter === 'metrics',
  )
  assert.deepEqual(
    [metrics?.to, metrics?.data?.optional, metrics?.data?.position],
    ['service:StandaloneModule:string:METRICS', true, undefined],
  )
  const error = await runHelper('nestjs-di', request(root, {module: 'src/standalone.module.ts'}), await checkout())
  assert.match(error.stderr, /inputs\.module must be "<file>#<exported module class>"/u)
})

test('the bootstrap file imports the root module through a tsconfig paths or baseUrl alias with a .js specifier', async t => {
  const tsconfig = (compilerOptions: Record<string, unknown>) =>
    JSON.stringify({
      compilerOptions: {
        module: 'commonjs',
        target: 'ES2021',
        experimentalDecorators: true,
        emitDecoratorMetadata: true,
        ...compilerOptions,
      },
    })
  const main = (specifier: string) =>
    `import { NestFactory } from '@nestjs/core';\nimport { AppModule } from '${specifier}';\nvoid NestFactory.create(AppModule);\n`
  const paths = await revision(t, {
    files: {
      'tsconfig.json': tsconfig({module: 'nodenext', moduleResolution: 'nodenext', paths: {'@app/*': ['./src/*']}}),
      'src/main.ts': main('@app/app.module.js'),
    },
  })
  const aliased = await collect(paths)
  assert.equal(aliased.metadata?.rootModule, 'AppModule')
  assert.equal(entity(aliased, 'module:OrdersModule').label, 'OrdersModule')
  // Modules beneath baseUrl are imported by their path from it, in the bootstrap file and the modules it loads.
  const baseUrl = await revision(t, {
    files: {
      'tsconfig.json': tsconfig({baseUrl: '.'}),
      'src/main.ts': main('src/app.module.js'),
      'src/app.module.ts': `import { Module } from '@nestjs/common';
import { ConfigModule } from 'src/config/config.module.js';
import { OrdersModule } from 'src/orders/orders.module';
@Module({ imports: [ConfigModule, OrdersModule] })
export class AppModule {}
`,
    },
  })
  assert.deepEqual(
    (await collect(baseUrl)).entities.filter(item => item.kind === 'module').map(item => item.label),
    ['AppModule', 'ConfigModule', 'OrdersModule', 'PaymentsModule'],
  )
  // A package is still not a source file.
  const external = await revision(t, {files: {'src/main.ts': main('@acme/app')}})
  const error = await runHelper('nestjs-di', request(external), await checkout())
  assert.match(error.stderr, /imports AppModule from @acme\/app, which is neither a relative path nor a tsconfig/u)
})

test('an application that runs as native ES modules is imported as one', async t => {
  // What only an ES module accepts: import.meta, top-level await, and its own require and __dirname bindings.
  const esm = {
    'package.json': JSON.stringify({name: 'esm-fixture', private: true, type: 'module', imports: {'#tokens': './src/orders/tokens.ts'}}),
    'src/optional.ts': `throw new Error('an optional feature that is not configured');\n`,
    'tsconfig.json': JSON.stringify({
      compilerOptions: {
        module: 'nodenext',
        moduleResolution: 'nodenext',
        target: 'ES2022',
        experimentalDecorators: true,
        emitDecoratorMetadata: true,
        isolatedModules: true,
        paths: {'src/*': ['./src/*']},
      },
    }),
    'src/paths.mts': `import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const __dirname = dirname(fileURLToPath(import.meta.url));
const { requiredUrl } = require('./required.js');
export const here = { dirname: __dirname, metaDirname: import.meta.dirname, filename: import.meta.filename, metadata: require.resolve('reflect-metadata'), required: requiredUrl };
`,
    // Required, it still runs as the ES module its package makes it.
    'src/required.ts': `export const requiredUrl: string = import.meta.url;\n`,
    // The application's own JavaScript, and a CommonJS source that assigns its exports.
    'src/plain.mjs': `export class PlainService {}\n`,
    'src/legacy.cts': `import { Injectable } from '@nestjs/common';
@Injectable() class LegacyService {}
const api = { LegacyService };
export = api;
`,
    'src/app.module.ts': `import { Module } from '@nestjs/common';
import { ConfigModule } from './config/config.module.js';
import { OrdersModule } from 'src/orders/orders.module.js';
import { here } from './paths.mjs';
import { CLOCK } from '#tokens';
import { PlainService } from './plain.mjs';
import legacy from './legacy.cjs';
// An optional import that fails, which the application catches, doesn't stop it loading.
await import('./optional.js').catch(() => undefined);
if (typeof CLOCK !== 'symbol') throw new Error('#tokens does not name the revision source');
const settled = await Promise.resolve(here.dirname === here.metaDirname);
if (!settled || !here.filename.endsWith('paths.mts') || !here.required.endsWith('required.ts')) throw new Error('import.meta does not describe the module');
@Module({ imports: [ConfigModule, OrdersModule], providers: [PlainService, legacy.LegacyService] })
export class AppModule {}
`,
  }
  const root = await revision(t, {files: esm})
  const state = await collect(root)
  assert.equal(state.metadata?.rootModule, 'AppModule')
  assert.equal(entity(state, 'implementation:PaymentsModule:class:PaymentGateway').label, 'StripeGateway')
  assert.ok(edges(state, 'dependsOn', 'implementation:OrdersModule:class:OrdersService').length > 0)
  // The same application as CommonJS composes the same graph, and the application's JavaScript and CommonJS classes
  // are its own.
  const commonjs = await collect(await revision(t))
  const ids = new Set(state.entities.map(item => item.id))
  assert.deepEqual(
    commonjs.entities.map(item => item.id).filter(id => !ids.has(id)),
    [],
  )
  assert.deepEqual(entity(state, 'implementation:AppModule:class:PlainService').evidence, [{kind: 'nestjs', source: 'src/plain.mjs'}])
  assert.deepEqual(entity(state, 'implementation:AppModule:class:LegacyService').evidence, [{kind: 'nestjs', source: 'src/legacy.cts'}])

  // Node.js without module.registerHooks can't import it, and says which Node.js can.
  const older = await runHelper('nestjs-di', request(root), await checkout(), {
    args: ['--import', "data:text/javascript,import m from 'node:module'; delete m.registerHooks"],
  })
  assert.equal(older.status, 1)
  assert.match(
    older.stderr,
    /loads src\/app\.module\.ts as a native ES module, as Node runs it \(package\.json sets "type": "module"\), which needs Node\.js 22\.15 or newer/u,
  )

  // A type a decorated signature names, imported as a value, has no export at run time: the error says what to change.
  await writeFile(
    path.join(root, 'src/orders/tokens.ts'),
    `${await readFile(path.join(root, 'src/orders/tokens.ts'), 'utf8')}export interface Ledger { total(): number }\n`,
  )
  await writeFile(
    path.join(root, 'src/orders/orders.repository.ts'),
    `import { Inject, Injectable } from '@nestjs/common';\nimport { Ledger } from './tokens.js';\n@Injectable()\nexport class OrdersRepository { constructor(@Inject('LEDGER') readonly ledger: Ledger) {} save(order: string): void { void order; } }\n`,
  )
  const typed = await runHelper('nestjs-di', request(root), await checkout())
  assert.equal(typed.status, 1)
  assert.match(typed.stderr, /as a native ES module \(package\.json sets "type": "module"\)/u)
  assert.match(typed.stderr, /does not provide an export named 'Ledger'/u)
  assert.match(typed.stderr, /import it with \x60import type\x60/u)

  // A package installed in the checkout resolves its own imports inside it, never from a directory above it.
  const installed = path.join(await checkout(), 'node_modules/esm-only-dependency')
  const above = path.join(scratch, 'node_modules/outside-only')
  t.after(() =>
    Promise.all([rm(installed, {recursive: true, force: true}), rm(path.join(scratch, 'node_modules'), {recursive: true, force: true})]),
  )
  await mkdir(installed, {recursive: true})
  await mkdir(above, {recursive: true})
  await writeFile(
    path.join(installed, 'package.json'),
    JSON.stringify({name: 'esm-only-dependency', type: 'module', exports: './index.js'}),
  )
  await writeFile(path.join(installed, 'index.js'), `export * from 'outside-only';\n`)
  await writeFile(path.join(above, 'package.json'), JSON.stringify({name: 'outside-only', type: 'module', exports: './index.js'}))
  await writeFile(path.join(above, 'index.js'), `export const outside = true;\n`)
  await writeFile(
    path.join(root, 'src/app.module.ts'),
    `import { Module } from '@nestjs/common';\nimport 'esm-only-dependency';\n@Module({})\nexport class AppModule {}\n`,
  )
  const escaped = await runHelper('nestjs-di', request(root), await checkout())
  assert.equal(escaped.status, 1)
  assert.match(escaped.stderr, /Cannot find package 'outside-only' imported from .*esm-only-dependency.*outside the repository checkout/u)

  // A package the application imports resolves from the checkout, and a missing one says so.
  await writeFile(path.join(root, 'src/app.module.ts'), `import '@acme/missing';\nexport class AppModule {}\n`)
  const missing = await runHelper('nestjs-di', request(root), await checkout())
  assert.match(missing.stderr, /Cannot load the root module src\/app\.module\.ts as a native ES module/u)
  assert.match(missing.stderr, /Cannot find package '@acme\/missing'/u)
})

test(".tsx, .cts and .mts sources load, with JSX compiled as the tsconfig's jsx settings say", async t => {
  // A JSX runtime installed in the checkout, whose elements say which of its functions made them.
  const runtime = path.join(await checkout(), 'node_modules/tiny-jsx')
  t.after(() => rm(runtime, {recursive: true, force: true}))
  await mkdir(runtime, {recursive: true})
  const element = (made: string) => `(type, props) => ({ made: '${made}', type, props })`
  await writeFile(
    path.join(runtime, 'package.json'),
    JSON.stringify({
      name: 'tiny-jsx',
      exports: {'.': './index.js', './jsx-runtime': './jsx-runtime.js', './jsx-dev-runtime': './jsx-dev-runtime.js'},
    }),
  )
  await writeFile(path.join(runtime, 'index.js'), `exports.h = ${element('h')};\nexports.Fragment = 'fragment';\n`)
  await writeFile(path.join(runtime, 'jsx-runtime.js'), `exports.jsx = exports.jsxs = ${element('jsx')};\nexports.Fragment = 'fragment';\n`)
  await writeFile(path.join(runtime, 'jsx-dev-runtime.js'), `exports.jsxDEV = ${element('jsxDEV')};\nexports.Fragment = 'fragment';\n`)

  const application = (jsx: Record<string, string>, view: string) =>
    revision(t, {
      files: {
        'tsconfig.json': JSON.stringify({
          compilerOptions: {module: 'commonjs', target: 'ES2021', experimentalDecorators: true, emitDecoratorMetadata: true, ...jsx},
        }),
        // No JSX, only a type annotation, as in #860.
        'src/greeting.tsx': `export function greeting(name: string): string {\n  return \`Hello, \${name}\`;\n}\n`,
        'src/view.tsx': view,
        'src/legacy.cts': `export const legacy: string = 'cts';\n`,
        // An ES module the application requires, with decorators Node can't strip, importing a .tsx source, a class
        // the CommonJS sources require too (which must stay one class for Nest to inject it), and the application's
        // own JavaScript ES module, whose Nest module nothing else names.
        'src/modern.mts': `import { Injectable, Module } from '@nestjs/common';
import { greeting } from './greeting.js';
import { Clock } from './clock.js';
import { HelperModule, HelperService } from './helper.mjs';
@Injectable()
export class ModernService {
  readonly modern: string = greeting('mts');
  constructor(readonly clock: Clock, readonly helper: HelperService) {}
}
@Module({ imports: [HelperModule], providers: [Clock, ModernService], exports: [Clock, ModernService] })
export class ModernModule {}
`,
        'src/helper.mjs': `import { Injectable, Module } from '@nestjs/common';
export class HelperService {}
Injectable()(HelperService);
export class HelperModule {}
Module({ providers: [HelperService], exports: [HelperService] })(HelperModule);
`,
        'src/clock.ts': `import { Injectable } from '@nestjs/common';\n@Injectable()\nexport class Clock {}\n`,
        'src/greeter.service.ts': `import { Injectable } from '@nestjs/common';
import { greeting } from './greeting';
import { made } from './view';
import { legacy } from './legacy.cjs';
import { ModernService } from './modern.mjs';
import { Clock } from './clock';
@Injectable()
export class GreeterService {
  readonly loaded = [made, legacy].join(' ');
  constructor(readonly modern: ModernService, readonly clock: Clock) {}
  greet(name: string): string { return greeting(name); }
}
`,
        'src/app.module.ts': `import { Module } from '@nestjs/common';
import { GreeterService } from './greeter.service';
import { ModernModule } from './modern.mjs';
@Module({ imports: [ModernModule], providers: [GreeterService] })
export class AppModule {}
`,
      },
    })
  const greeter = 'implementation:AppModule:class:GreeterService'
  const view = (imports = '') =>
    `${imports}import { greeting } from './greeting';\nexport const made: string = (<><span>{greeting('JSX')}</span></>).made;\n`
  const supported: [string, Record<string, string>, string][] = [
    ['jsx', {jsx: 'react-jsx', jsxImportSource: 'tiny-jsx'}, ''],
    ['jsxDEV', {jsx: 'react-jsxdev', jsxImportSource: 'tiny-jsx'}, ''],
    ['h', {jsx: 'react', jsxFactory: 'h', jsxFragmentFactory: 'Fragment'}, `import { h, Fragment } from 'tiny-jsx';\n`],
  ]
  for (const [expected, jsx, imports] of supported) {
    // The element is made by the runtime function the settings name, or loading stops.
    const checked = `${view(imports)}if (made !== '${expected}') throw new Error(\`made by \${made}, not ${expected}\`);\n`
    entity(await collect(await application(jsx, checked)), greeter)
  }
  // "preserve" leaves JSX for another tool, so a .tsx file without any loads, and one with JSX says what to change.
  const preserved = await collect(await application({jsx: 'preserve'}, `export const made: string = 'none';\n`))
  assert.deepEqual(
    edges(preserved, 'dependsOn', greeter)
      .map(edge => edge.to)
      .toSorted(),
    ['service:ModernModule:class:Clock', 'service:ModernModule:class:ModernService'],
  )
  assert.deepEqual(entity(preserved, 'implementation:ModernModule:class:ModernService').evidence, [
    {kind: 'nestjs', source: 'src/modern.mts'},
  ])
  assert.deepEqual(entity(preserved, 'implementation:HelperModule:class:HelperService').evidence, [
    {kind: 'nestjs', source: 'src/helper.mjs'},
  ])
  const jsxView = view()
  for (const [jsx, setting] of [
    [{jsx: 'preserve'}, `which tsconfig.json's "jsx": "preserve" leaves for another tool to compile`],
    [{}, 'but tsconfig.json has no "jsx" setting to compile it with'],
  ] as const) {
    const failed = await runHelper('nestjs-di', request(await application(jsx, jsxView)), await checkout())
    assert.equal(failed.status, 1)
    assert.match(failed.stderr, /Cannot load the root module src\/app\.module\.ts/u)
    assert.ok(failed.stderr.includes(`src/view.tsx contains JSX, ${setting}, so Node can't run it`), failed.stderr)
    assert.match(failed.stderr, /set "jsx" to "react-jsx", "react-jsxdev" or "react"/u)
    // What Node said is the failure's first error, never its summary, which shared diagnostics show.
    const report: unknown = JSON.parse(failed.stdout)
    const summary = String(Reflect.get(Reflect.get(new Object(report), 'failure') ?? {}, 'summary'))
    const said = String(Reflect.get(Reflect.get(Reflect.get(new Object(report), 'failure') ?? {}, 'first') ?? {}, 'message'))
    assert.match(summary, /^Cannot load the root module src\/app\.module\.ts/u)
    assert.ok(said !== 'undefined' && !summary.includes(said), failed.stdout)
  }

  // A package an .mts source imports resolves its own imports inside the checkout, never from a directory above it.
  const installed = path.join(await checkout(), 'node_modules/esm-bridge-dependency')
  const above = path.join(scratch, 'node_modules/outside-bridge-only')
  t.after(() =>
    Promise.all([rm(installed, {recursive: true, force: true}), rm(path.join(scratch, 'node_modules'), {recursive: true, force: true})]),
  )
  for (const [directory, name, source] of [
    [installed, 'esm-bridge-dependency', `export * from 'outside-bridge-only';\n`],
    [above, 'outside-bridge-only', `export const outside = true;\n`],
  ] as const) {
    await mkdir(directory, {recursive: true})
    await writeFile(path.join(directory, 'package.json'), JSON.stringify({name, type: 'module', exports: './index.js'}))
    await writeFile(path.join(directory, 'index.js'), source)
  }
  const bridged = await application({jsx: 'react-jsx'}, `export const made: string = 'none';\n`)
  await writeFile(
    path.join(bridged, 'src/modern.mts'),
    `import 'esm-bridge-dependency';\n${await readFile(path.join(bridged, 'src/modern.mts'), 'utf8')}`,
  )
  const escaped = await runHelper('nestjs-di', request(bridged), await checkout())
  assert.equal(escaped.status, 1)
  assert.match(
    escaped.stderr,
    /Cannot find package 'outside-bridge-only' imported from .*esm-bridge-dependency.*outside the repository checkout/u,
  )
})

test("a package.json that can't be read is named in the failure's summary, and what it holds only in the log", async t => {
  const canary = 'pj-canary-manifest-3f1a'
  const root = await revision(t, {
    files: {
      'src/package.json': `{"name": "orders", "token": "${canary}" oops}`,
      'src/app.module.ts': `import '@acme/missing';\nexport class AppModule {}\n`,
    },
  })
  const failed = await runHelper('nestjs-di', request(root), await checkout())
  assert.equal(failed.status, 1)
  const report: unknown = JSON.parse(failed.stdout)
  const summary = String(Reflect.get(Reflect.get(new Object(report), 'failure') ?? {}, 'summary'))
  assert.match(
    summary,
    /^Cannot load the root module src\/app\.module\.ts \(src\/package\.json can't be read, so Node runs it as CommonJS\)/u,
  )
  assert.ok(!summary.includes('oops') && !summary.includes(canary), failed.stdout)
  assert.ok(failed.stderr.includes('src/package.json cannot be read: '), failed.stderr)
})

test('a root module that throws while loading is located where it threw: a package by line, a source by file', async t => {
  // A package the root module requires throws as it loads, as a CommonJS package reading an API Node removed does.
  const installed = path.join(await checkout(), 'node_modules/throws-on-load')
  t.after(() => rm(installed, {recursive: true, force: true}))
  await mkdir(installed, {recursive: true})
  await writeFile(path.join(installed, 'package.json'), JSON.stringify({name: 'throws-on-load', main: 'index.js'}))
  await writeFile(path.join(installed, 'index.js'), `'use strict';\nconst removed = undefined;\nmodule.exports = removed.prototype;\n`)
  const first = async (files: Record<string, string>): Promise<{summary: unknown; first: object}> => {
    const failed = await runHelper('nestjs-di', request(await revision(t, {files})), await checkout())
    assert.equal(failed.status, 1, failed.stderr)
    const failure: unknown = Reflect.get(new Object(JSON.parse(failed.stdout)), 'failure')
    return {summary: Reflect.get(new Object(failure), 'summary'), first: new Object(Reflect.get(new Object(failure), 'first'))}
  }
  const inPackage = await first({'src/app.module.ts': `import 'throws-on-load';\nexport class AppModule {}\n`})
  assert.equal(inPackage.summary, 'Cannot load the root module src/app.module.ts')
  assert.deepEqual(
    ['path', 'line', 'column'].map((key): unknown => Reflect.get(inPackage.first, key)),
    ['node_modules/throws-on-load/index.js', 3, 26],
  )
  // Node ran a TypeScript source compiled, without a source map, so its stack's line isn't the source's.
  const inSource = await first({
    'src/broken.ts': `const removed: {prototype: unknown} | undefined = undefined;\nexport const read = removed!.prototype;\n`,
    'src/app.module.ts': `import './broken';\nexport class AppModule {}\n`,
  })
  assert.equal(Reflect.get(inSource.first, 'path'), 'src/broken.ts')
  assert.ok(!('line' in inSource.first) && !('column' in inSource.first), JSON.stringify(inSource))
})

test("a package's own imports resolve as the revision's package.json maps them", async t => {
  const root = await revision(t, {
    files: {
      'package.json': JSON.stringify({name: 'imports-fixture', private: true, imports: {'#tokens': './src/orders/tokens.ts'}}),
      'src/app.module.ts': `import { Module } from '@nestjs/common';
import { ConfigModule } from './config/config.module';
import { OrdersModule } from './orders/orders.module';
import { CLOCK } from '#tokens';
if (typeof CLOCK !== 'symbol') throw new Error('#tokens does not name the revision source');
@Module({ imports: [ConfigModule, OrdersModule] })
export class AppModule {}
`,
    },
  })
  assert.equal((await collect(root)).metadata?.rootModule, 'AppModule')
})

test('a bootstrap file is required when none is conventional', async t => {
  const root = await revision(t, {
    files: {
      'src/worker.ts': `import { NestFactory } from '@nestjs/core';\nimport { AppModule } from './app.module';\nvoid NestFactory.createApplicationContext(AppModule);\n`,
    },
  })
  await rm(path.join(root, 'src/main.ts'))
  await writeFile(
    path.join(root, 'src/server.ts'),
    `import { NestFactory } from '@nestjs/core';\nimport { AppModule } from './app.module';\nvoid NestFactory.create(AppModule);\n`,
  )
  const ambiguous = await runHelper('nestjs-di', request(root), await checkout())
  assert.match(ambiguous.stderr, /More than one bootstrap file calls NestFactory \(src\/server\.ts, src\/worker\.ts\)/u)
  const state = await collect(root, {entry: 'src/worker.ts'})
  assert.equal(state.metadata?.entry, 'src/worker.ts')
})

test('a module class imported with several dynamic configurations keeps its identity when imports are reordered', async t => {
  const feature = (name: string) => `import { Inject, Injectable, Module } from '@nestjs/common';
import { FeatureModule } from './feature.module';
@Injectable() export class ${name}Service { constructor(@Inject('${name}_REPOSITORY') readonly repository: unknown) {} }
@Module({ imports: [FeatureModule.forFeature('${name}')], providers: [${name}Service] })
export class ${name}Module {}
`
  const files = (order: string) => ({
    'src/feature.module.ts': `import { DynamicModule, Module } from '@nestjs/common';
@Module({})
export class FeatureModule {
  static forFeature(name: string): DynamicModule {
    return { module: FeatureModule, providers: [{ provide: \`\${name}_REPOSITORY\`, useValue: { name } }], exports: [\`\${name}_REPOSITORY\`] };
  }
}
`,
    'src/a.module.ts': feature('A'),
    'src/b.module.ts': feature('B'),
    'src/root.module.ts': `import { Module } from '@nestjs/common';
import { AModule } from './a.module';
import { BModule } from './b.module';
@Module({ imports: [${order}] })
export class RootModule {}
`,
  })
  const ids = async (order: string) => {
    const state = await collect(await revision(t, {files: files(order)}), {module: 'src/root.module.ts#RootModule'})
    return state.entities
      .filter(item => item.id.includes('FeatureModule'))
      .map(item => item.id)
      .toSorted()
  }
  const forward = await ids('AModule, BModule')
  assert.ok(forward.includes('service:FeatureModule@AModule:string:A_REPOSITORY'), forward.join(', '))
  assert.ok(forward.includes('service:FeatureModule@BModule:string:B_REPOSITORY'), forward.join(', '))
  assert.deepEqual(await ids('BModule, AModule'), forward)
})

test('tokens Nest names at random on every boot keep the same IDs, and each dynamic configuration its own', async t => {
  // Like `BullModule.registerQueue`: each queue's options come through a `mixin()` class, which Nest renames to 21
  // random hex digits, and a ConfigurableModuleBuilder without a moduleName puts random digits in its options token.
  const root = await revision(t)
  await cp(path.join(fixtures, 'random-tokens'), root, {recursive: true})
  const inputs = {module: 'src/root.module.ts#RootModule', include: 'all'}
  const first = await collect(root, inputs)
  const random = /[0-9a-f]{21}/u
  assert.deepEqual(
    [...first.entities, ...first.relationships].map(item => item.id).filter(id => random.test(id)),
    [],
  )
  assert.deepEqual(await collect(root, inputs), first)

  // Each configuration keeps its own options token and holders, named by what doesn't change.
  for (const id of [
    'service:QueueModule@MailModule:string:CONFIGURABLE_MODULE_OPTIONS[QueueModule]',
    'service:QueueModule@NotifyModule:string:CONFIGURABLE_MODULE_OPTIONS[QueueModule]',
    'service:QueueModule@MailModule:class:QueueOptionsHolder',
    'service:QueueModule@NotifyModule:class:QueueOptionsHolder#1',
    'service:QueueModule@NotifyModule:class:QueueOptionsHolder#2',
  ]) {
    entity(first, id)
  }
  assert.equal(entity(first, 'service:QueueModule@MailModule:class:QueueOptionsHolder').label, 'QueueOptionsHolder')
  assert.equal(entity(first, 'implementation:QueueModule@MailModule:class:QueueOptionsHolder').label, 'QueueOptionsHolder')
  assert.deepEqual(
    edges(first, 'dependsOn', 'implementation:QueueModule@NotifyModule:string:Queue_push').map(edge => edge.to),
    ['service:QueueModule@NotifyModule:class:QueueOptionsHolder#2'],
  )
})

test("a mixin's ID is never another token's in a module that registers it, nor its dependencies' IDs", async t => {
  // Two mixins declared as Holder, first registered apart, then together beside an ordinary class named Holder.
  const root = await revision(t, {
    files: {
      'src/holders.module.ts': `import { Inject, Injectable, Module, mixin } from '@nestjs/common';
@Injectable() export class Holder {}
const holder = () => mixin(class Holder {});
const first = holder();
const second = holder();
@Module({ providers: [first] }) export class AModule {}
@Module({ providers: [second] }) export class BModule {}
@Module({ providers: [Holder, first, second] }) export class CModule {}
// Two more, each registered by its own module only, so they share an ID, and one consumer injects both.
const third = holder();
const fourth = holder();
@Module({ providers: [third], exports: [third] }) export class DModule {}
@Module({ providers: [fourth], exports: [fourth] }) export class EModule {}
@Injectable() export class Consumer { constructor(@Inject(third) readonly a: unknown, @Inject(fourth) readonly b: unknown) {} }
@Module({ imports: [DModule, EModule], providers: [Consumer] }) export class FModule {}
class Base {}
@Module({ providers: [mixin(class extends Base {})] }) export class GModule {}
@Module({ imports: [AModule, BModule, CModule, FModule, GModule] }) export class RootModule {}
`,
    },
  })
  const state = await collect(root, {module: 'src/holders.module.ts#RootModule'})
  const services = state.entities.filter(item => item.kind === 'service' && item.id.startsWith('service:CModule:class:Holder'))
  assert.deepEqual(
    services.map(item => item.id),
    ['service:CModule:class:Holder', 'service:CModule:class:Holder#1', 'service:CModule:class:Holder#2'],
  )
  entity(state, 'service:AModule:class:Holder#1')
  entity(state, 'service:BModule:class:Holder#2')
  assert.deepEqual(
    edges(state, 'dependsOn', 'implementation:FModule:class:Consumer').map(edge => [edge.id, edge.to]),
    [
      ['implementation:FModule:class:Consumer:dependsOn:constructor:class:Holder', 'service:DModule:class:Holder'],
      ['implementation:FModule:class:Consumer:dependsOn:constructor:class:Holder#2', 'service:EModule:class:Holder'],
    ],
  )
  // An anonymous mixin that extends a class has no declared name.
  assert.equal(entity(state, 'service:GModule:class:<mixin>').label, '<mixin>')
})

test('every boot keeps the same framework registrations: those the application injects, not what they inject', async t => {
  // Like `@nestjs/bullmq`: each queue injects its options, which inject a holder, which injects the shared
  // configuration. Nest names `mixin()` classes at random, and with them the graph's edges, whose order then differs
  // on every boot.
  const library = path.join(await checkout(), 'node_modules/@acme/queues')
  await mkdir(library, {recursive: true})
  await writeFile(path.join(library, 'package.json'), JSON.stringify({name: '@acme/queues', version: '1.0.0', main: 'index.js'}))
  await writeFile(
    path.join(library, 'index.js'),
    `const { Inject, Injectable, Module, mixin } = require('@nestjs/common');
class QueueConfig {}
Injectable()(QueueConfig);
const injecting = (Target, Dependency) => { Inject(Dependency)(Target, undefined, 0); Injectable()(Target); return Target; };
class QueuesModule {
  static forRoot() { return { global: true, module: QueuesModule, providers: [QueueConfig], exports: [QueueConfig] }; }
  static register(name) {
    const Holder = injecting(mixin(class Holder { constructor(config) { this.config = config; } }), QueueConfig);
    const Options = injecting(mixin(class Options { constructor(holder) { this.holder = holder; } }), Holder);
    const Queue = injecting(mixin(class Queue { constructor(options) { this.options = options; } }), Options);
    return { module: QueuesModule, providers: [Holder, Options, { provide: 'Queue_' + name, useClass: Queue }], exports: ['Queue_' + name] };
  }
}
Module({})(QueuesModule);
module.exports = { QueuesModule };
`,
  )
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
  const root = await revision(t, {
    files: {
      'src/root.module.ts': `import { Inject, Injectable, Module } from '@nestjs/common';
import { QueuesModule } from '@acme/queues';
@Injectable() export class Dispatcher {
  constructor(${names.map(name => `@Inject('Queue_${name}') readonly ${name}: unknown`).join(', ')}) {}
}
@Module({ imports: [QueuesModule.forRoot(), ${names.map(name => `QueuesModule.register('${name}')`).join(', ')}], providers: [Dispatcher] })
export class RootModule {}
`,
    },
  })
  const inputs = {module: 'src/root.module.ts#RootModule'}
  const first = await collect(root, inputs)
  for (let boot = 2; boot <= 4; boot++) assert.deepEqual(await collect(root, inputs), first, `boot ${boot}`)

  const kept = (kind: string) => first.entities.filter(item => item.kind === 'service' && item.id.includes(kind)).length
  assert.deepEqual([kept(':string:Queue_'), kept(':class:Options'), kept(':class:Holder'), kept(':class:QueueConfig')], [8, 0, 0, 0])
})

/** Libraries installed in the checkout whose modules provide classes named like the fixture application's own. */
async function installLibraries(): Promise<void> {
  const library = path.join(await checkout(), 'node_modules/@acme/api-keys')
  await mkdir(library, {recursive: true})
  await writeFile(path.join(library, 'package.json'), JSON.stringify({name: '@acme/api-keys', version: '1.0.0', main: 'index.js'}))
  await writeFile(
    path.join(library, 'index.js'),
    `const { Injectable, Module } = require('@nestjs/common');
// The module's own provider, which nothing exports.
class AuditLogger {}
Injectable()(AuditLogger);
class OrdersService {}
Injectable()(OrdersService);
class OrdersRepository {}
Injectable()(OrdersRepository);
class ApiKeysModule {}
Module({ providers: [OrdersService, OrdersRepository, AuditLogger], exports: [OrdersService] })(ApiKeysModule);
module.exports = { ApiKeysModule, OrdersService, OrdersRepository };
`,
  )
  // A second package that only re-exports the first one's OrdersService, and sorts before it.
  const reexport = path.join(await checkout(), 'node_modules/@aaa/reexport')
  await mkdir(reexport, {recursive: true})
  await writeFile(path.join(reexport, 'package.json'), JSON.stringify({name: '@aaa/reexport', version: '1.0.0', main: 'index.js'}))
  await writeFile(path.join(reexport, 'index.js'), `module.exports = { OrdersService: require('@acme/api-keys').OrdersService };\n`)
}

test("a package's class never renames an application class with the same name", async t => {
  await installLibraries()
  const root = await revision(t, {
    files: {
      'src/app.module.ts': `import { Module } from '@nestjs/common';
import { ApiKeysModule } from '@acme/api-keys';
import '@aaa/reexport';
import { ConfigModule } from './config/config.module';
import { OrdersModule } from './orders/orders.module';
import { ReportsModule } from './reports/reports.module';
@Module({ imports: [ConfigModule, OrdersModule, ApiKeysModule, ReportsModule] })
export class AppModule {}
`,
      // The application's OrdersRepository, registered again by a second module: still one class.
      'src/reports/reports.module.ts': `import { Module } from '@nestjs/common';
import { OrdersRepository } from '../orders/orders.repository';
@Module({ providers: [OrdersRepository] })
export class ReportsModule {}
`,
    },
  })
  // The library's module is dropped by default, and its classes don't count as collisions; the application's
  // OrdersRepository, registered by two modules, is one class and keeps its name.
  const application = await collect(root)
  assert.ok(application.entities.some(item => item.id === 'service:OrdersModule:class:OrdersService'))
  assert.ok(application.entities.some(item => item.id === 'service:OrdersModule:class:OrdersRepository'))
  assert.ok(application.entities.some(item => item.id === 'service:ReportsModule:class:OrdersRepository'))
  assert.ok(!application.entities.some(item => item.id.includes('acme')))

  // Kept with include: all, the library's classes carry their package and the application's keep their names.
  const all = await collect(root, {include: 'all'})
  assert.equal(entity(all, 'service:OrdersModule:class:OrdersService').data?.token, 'class:OrdersService')
  assert.equal(entity(all, 'service:ApiKeysModule:class:OrdersService@@acme/api-keys').data?.token, 'class:OrdersService@@acme/api-keys')
  assert.ok(all.entities.some(item => item.id === 'service:ApiKeysModule:class:OrdersRepository@@acme/api-keys:registration'))
  assert.ok(all.entities.some(item => item.id === 'service:OrdersModule:class:OrdersRepository:registration'))
  // The module-private provider is the package's too, though nothing exports it, and the application's AuditLogger
  // keeps its name.
  assert.ok(all.entities.some(item => item.id === 'service:ApiKeysModule:class:AuditLogger@@acme/api-keys'))
  assert.ok(all.entities.some(item => item.id === 'service:OrdersModule:class:AuditLogger'))
  assert.ok(!all.entities.some(item => item.id.includes('@aaa/reexport')))
})

test('two application classes with the same name carry their files', async t => {
  const root = await revision(t, {
    files: {
      'src/reports/orders.service.ts': `import { Injectable } from '@nestjs/common';\n@Injectable() export class OrdersService {}\n`,
      'src/reports/reports.module.ts': `import { Module } from '@nestjs/common';
import { OrdersService } from './orders.service';
@Module({ providers: [OrdersService] })
export class ReportsModule {}
`,
      'src/app.module.ts': `import { Module } from '@nestjs/common';
import { ConfigModule } from './config/config.module';
import { OrdersModule } from './orders/orders.module';
import { ReportsModule } from './reports/reports.module';
@Module({ imports: [ConfigModule, OrdersModule, ReportsModule] })
export class AppModule {}
`,
    },
  })
  const state = await collect(root)
  assert.ok(state.entities.some(item => item.id === 'service:OrdersModule:class:OrdersService@src/orders/orders.service.ts'))
  assert.ok(state.entities.some(item => item.id === 'service:ReportsModule:class:OrdersService@src/reports/orders.service.ts'))
  // A package's same-named class beside them keeps its package, never a file.
  await installLibraries()
  await writeFile(
    path.join(root, 'src/app.module.ts'),
    `import { Module } from '@nestjs/common';
import { ApiKeysModule } from '@acme/api-keys';
import { ConfigModule } from './config/config.module';
import { OrdersModule } from './orders/orders.module';
import { ReportsModule } from './reports/reports.module';
@Module({ imports: [ConfigModule, OrdersModule, ReportsModule, ApiKeysModule] })
export class AppModule {}
`,
  )
  const all = await collect(root, {include: 'all'})
  assert.ok(all.entities.some(item => item.id === 'service:ApiKeysModule:class:OrdersService@@acme/api-keys'))
  assert.ok(all.entities.some(item => item.id === 'service:ReportsModule:class:OrdersService@src/reports/orders.service.ts'))
})

test("a package's exports are listed without running its getters, and one that can't be listed is skipped", async t => {
  const modules = path.join(await checkout(), 'node_modules')
  // Express 5's request.js exports a bare request prototype whose `query` getter throws when read outside a request.
  const getters = path.join(modules, 'getter-exports')
  await mkdir(getters, {recursive: true})
  await writeFile(path.join(getters, 'package.json'), JSON.stringify({name: 'getter-exports', version: '1.0.0', main: 'index.js'}))
  await writeFile(
    path.join(getters, 'index.js'),
    `const getters = Object.create({});
Object.defineProperty(getters, 'query', { enumerable: true, get() { return this.app.get('query parser fn'); } });
module.exports = getters;
`,
  )
  // Exports whose keys can't even be listed.
  const hostile = path.join(modules, 'hostile-exports')
  await mkdir(hostile, {recursive: true})
  await writeFile(path.join(hostile, 'package.json'), JSON.stringify({name: 'hostile-exports', version: '1.0.0', main: 'index.js'}))
  await writeFile(path.join(hostile, 'index.js'), `module.exports = new Proxy({}, { ownKeys() { throw new Error('no keys'); } });\n`)
  const root = await revision(t, {
    files: {
      'src/app.module.ts': `import { Module } from '@nestjs/common';
import 'getter-exports';
import 'hostile-exports';
import { ConfigModule } from './config/config.module';
import { OrdersModule } from './orders/orders.module';
@Module({ imports: [ConfigModule, OrdersModule] })
export class AppModule {}
`,
    },
  })
  const state = await collect(root)
  assert.ok(state.entities.some(item => item.id === 'service:OrdersModule:class:OrdersService'))
  assert.deepEqual(state.metadata?.unreadModules, ['node_modules/hostile-exports/index.js'])
})
