// `orders/v1` and `v2` are a NestJS orders service a few changes apart (v2 adds `GET /api/orders/:id`); `monorepo` is
// two applications and a shared library with the edge cases: array paths, header and URI versioning, a global prefix's
// exclusions, `RouterModule` children, computed paths, versions and prefixes, and decorators in comments, strings,
// templates and regular expressions. The expected routes below follow NestJS's own path building. The `api` renderer's
// scenario fixtures are the extractions of `orders/v1` and `v2`.
import assert from 'node:assert/strict'
import {mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {type BuiltExtraction, type Diagnostic, extraction as built} from '@githubnext/projections-sdk/extractor'
import {type FixtureOptions, fixtureRequest, isolated} from '@githubnext/projections-sdk/extractor/testing'
import {
  defaults,
  extract as compose,
  NESTJS_ROUTES,
  type Options,
  type Pipeline,
  type Routing,
} from '@githubnext/projections-sdk/extractors/nestjs-routes'

const fixtures = fileURLToPath(new URL('../../extractors/nestjs-routes/tests/fixtures/', import.meta.url))
const renderer = fileURLToPath(new URL('../../renderers/api/fixtures/', import.meta.url))

type Inputs = NonNullable<FixtureOptions['inputs']>

/** An extraction, and the warnings reported beside it. */
interface Extracted {
  readonly extraction: BuiltExtraction
  readonly warnings: Diagnostic[]
}

/** The extraction of the revision in `root` by the composition `pipeline` makes, the built-in's by default. */
async function collect(root: string, inputs: Inputs = {}, pipeline: (given: Options) => Pipeline<Routing> = defaults): Promise<Extracted> {
  return isolated(async () => {
    const warnings: Diagnostic[] = []
    const fields = await compose(fixtureRequest(root, {id: 'routes', inputs}), pipeline, {
      warn: warning => {
        warnings.push(warning)
      },
    })
    return {extraction: built(fields), warnings}
  })
}

async function extract(root: string, inputs: Inputs = {}): Promise<BuiltExtraction> {
  return (await collect(root, inputs)).extraction
}

/** The warnings as lines, each `path:line: message`. */
function diagnostics(warnings: readonly Diagnostic[]): string {
  return warnings
    .map(warning => {
      const line = warning.line === undefined ? '' : `:${warning.line}`
      return `${warning.path ?? ''}${line}: ${warning.message}`
    })
    .join('\n')
}

/** The value at `keys` in `value`, each a property's name or an index. */
function at(value: unknown, ...keys: readonly (string | number)[]): unknown {
  let current = value
  for (const key of keys) {
    if (typeof current !== 'object' || current === null) return undefined
    current = Reflect.get(current, key)
  }
  return current
}

function text(value: unknown): string {
  if (typeof value !== 'string') assert.fail(`not a string: ${JSON.stringify(value)}`)
  return value
}

function list(value: unknown): readonly unknown[] {
  if (!Array.isArray(value)) assert.fail(`not an array: ${JSON.stringify(value)}`)
  return value
}

/** Each route's `METHOD path Controller.handler`, in ID order. */
function table(extraction: BuiltExtraction): string[] {
  return extraction.entities
    .filter(item => item.kind === 'route')
    .map(item => {
      const data = item.data
      return `${text(at(data, 'verbs', 0))} ${text(at(data, 'path'))} ${text(at(data, 'controller'))}.${text(at(data, 'handler'))}`
    })
}

function entity(extraction: BuiltExtraction, id: string): BuiltExtraction['entities'][number] {
  const found = extraction.entities.find(candidate => candidate.id === id)
  if (!found) assert.fail(`no ${id}`)
  return found
}

/** A fresh directory, removed after `body` runs in it. */
async function inTemporary<T>(body: (root: string) => Promise<T>): Promise<T> {
  const root = mkdtempSync(path.join(tmpdir(), 'nestjs-routes-'))
  try {
    return await body(root)
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
}

function write(file: string, contents: string | Uint8Array): void {
  mkdirSync(path.dirname(file), {recursive: true})
  writeFileSync(file, contents)
}

/** The extraction of a repository holding `files`, with `inputs`. */
async function extractFiles(files: readonly (readonly [string, string])[], inputs: Inputs = {}): Promise<BuiltExtraction> {
  return inTemporary(async root => {
    for (const [file, contents] of files) write(path.join(root, file), contents)
    return extract(root, inputs)
  })
}

/** Each unresolved entity's ID and reason. */
function unresolved(extraction: BuiltExtraction): [string, string][] {
  return extraction.entities
    .filter(candidate => candidate.kind === 'unresolved')
    .map(candidate => [candidate.id, text(at(candidate.data, 'reason'))])
}

/** Each unresolved entity's ID and data. */
function unresolvedData(extraction: BuiltExtraction): [string, unknown][] {
  return extraction.entities.filter(candidate => candidate.kind === 'unresolved').map(candidate => [candidate.id, candidate.data])
}

const CONTROLLER =
  "import { Controller, Get } from '@nestjs/common';\n@Controller('orders')\nexport class OrdersController {\n  @Get()\n  list() {}\n}\n"

test('a handler added to a controller is a route', async () => {
  const before = await extract(path.join(fixtures, 'orders/v1'))
  const after = await extract(path.join(fixtures, 'orders/v2'))
  assert.ok(!table(before).includes('GET /api/orders/:id OrdersController.findOne'))
  assert.deepEqual(table(after), [
    // RouterModule gives AdminModule's controllers its path, under the global prefix.
    'GET /api/admin/reports/daily ReportsController.daily',
    'GET /api/admin/reports/export ReportsController.export',
    'GET /api/events/orders EventsController.orders',
    'GET /api/orders OrdersController.findAll',
    'POST /api/orders OrdersController.create',
    'DELETE /api/orders/:id OrdersController.remove',
    'GET /api/orders/:id OrdersController.findOne',
    'POST /api/orders/:id/cancel OrdersController.cancel',
    // URI versioning: the controller's version, an array of paths, and a handler's own versions.
    'GET /api/v1/customers CustomersController.findAll',
    'GET /api/v1/customers/:customerId/orders CustomersController.orders',
    'GET /api/v1/customers/list CustomersController.findAll',
    'GET /api/v2/customers/:customerId/orders CustomersController.orders',
    // Excluded from the global prefix.
    'GET /health HealthController.check',
  ])
  const find = entity(after, 'route:/api/orders/:id GET').data
  assert.deepEqual(at(find, 'params'), ['id'])
  assert.deepEqual(at(find, 'guards'), ['JwtAuthGuard'])
  assert.deepEqual(at(find, 'parameters'), ["@Param('id', ParseUUIDPipe) id: string"])
  const remove = entity(after, 'route:/api/orders/:id DELETE').data
  assert.equal(at(remove, 'status'), 204)
  assert.deepEqual(at(remove, 'decorators'), ["@Roles('admin')"])
  assert.equal(at(entity(after, 'route:/api/events/orders GET').data, 'decorator'), 'Sse')
  // A comment, a string and a test file's controller are not routes.
  assert.equal(list(at(before.metadata, 'controllers')).length, 4)
})

test('edge cases are read as nest reads them or listed as unresolved', async () => {
  const extraction = await extract(path.join(fixtures, 'monorepo'))
  const routes = table(extraction)
  // Header versioning: the version is beside the path, so two handlers can share it.
  const listed = entity(extraction, 'route:apps/storefront:/store/catalog GET version 2').data
  assert.deepEqual([at(listed, 'handler'), at(listed, 'versioning')], ['listV2', 'HEADER'])
  for (const expected of [
    'SEARCH /store/catalog/search CatalogController.search',
    'ALL /store/catalog/legacy/*path CatalogController.legacy',
    'ALL /products/legacy/*path CatalogController.legacy',
    'GET /catalog/docs CatalogController.docs',
    'GET /store/products/docs CatalogController.docs',
    'GET /store/products/by-slug/:slug CatalogController.show',
    'GET /store/catalog/plain-template CatalogController.plain',
    // A template literal of a `const` string is read as the path it is.
    'GET /store/catalog/promotions/new CatalogController.promotions',
    'GET /store/products/promotions/new CatalogController.promotions',
    // RouterModule children and URI versioning with VERSION_NEUTRAL, under the global prefix.
    'GET /admin/console/users/accounts/:id UsersController.show',
    'GET /admin/v1/console/users/accounts/:id UsersController.show',
    'GET /admin/console/status ConsoleController.status',
    'GET /admin/console/audit/recent AuditController.recent',
    // Handlers inherited from the class a controller extends, unless it overrides them.
    'GET /admin/tenants TenantsController.list',
    'DELETE /admin/tenants/:id TenantsController.remove',
    'GET /admin/tenants/:id TenantsController.one',
  ]) {
    assert.ok(routes.includes(expected), `${expected}: ${routes.join('\n')}`)
  }
  // An application whose global prefix the source doesn't show has no guessed routes, and nor does a library's
  // controller, which an application the source doesn't name mounts.
  assert.ok(!routes.some(row => row.includes('DailyController') || row.includes('PingController')), routes.join('\n'))
  // The first request method decorator wins; widgets and other frameworks' controllers aren't routes.
  assert.ok(!routes.some(row => row.startsWith('POST') || row.includes('Widget') || row.includes('OtherFramework')))
  const reasons = unresolved(extraction).map(([, reason]) => reason)
  for (const reason of [
    'the path is computed',
    "the controller's path is computed",
    'the version is computed',
    'the global prefix is computed',
    "it is outside every application's directory, so which application's global prefix and versioning apply can't be told",
  ]) {
    assert.ok(reasons.includes(reason), `${reason}: ${reasons.join(', ')}`)
  }
  const inherited = entity(extraction, 'route:apps/admin:/admin/tenants/:id DELETE')
  assert.equal(at(inherited.data, 'inheritedFrom'), 'CrudController')
  assert.equal(at(inherited.evidence, 0, 'source'), 'apps/admin/src/crud.controller.ts')
  assert.equal(at(entity(extraction, 'route:apps/admin:/admin/tenants/:id GET').data, 'inheritedFrom'), null)
  const docs = entity(extraction, 'route:apps/storefront:/store/products/docs GET version 1').data
  assert.deepEqual(at(docs, 'redirect'), {url: 'https://docs.example.com/catalog', status: 301})
  assert.equal(at(extraction.metadata, 'unresolved'), 6)
})

test("configuration the source doesn't show leaves routes unresolved until an input says it", async () => {
  const main =
    "import { NestFactory } from '@nestjs/core';\nconst app = await NestFactory.create(AppModule);\napp.setGlobalPrefix(process.env.PREFIX ?? 'api');\n"
  const files = [
    ['src/main.ts', main],
    ['src/orders.controller.ts', CONTROLLER],
  ] as const
  const extraction = await extractFiles(files)
  assert.deepEqual(table(extraction), [], 'no guessed, unprefixed route')
  assert.ok(
    unresolved(extraction).some(
      ([id, reason]) => id === 'unresolved:src/orders.controller.ts:OrdersController.list' && reason === 'the global prefix is computed',
    ),
  )
  assert.deepEqual(table(await extractFiles(files, {globalPrefix: 'api'})), ['GET /api/orders OrdersController.list'])
  // Versioning, two calls that disagree, and module paths are no different.
  for (const configured of [
    "import { NestFactory } from '@nestjs/core';\nconst app = await NestFactory.create(AppModule);\napp.enableVersioning(options);\n",
    "import { NestFactory } from '@nestjs/core';\nconst app = await NestFactory.create(AppModule);\napp.setGlobalPrefix('a');\napp.setGlobalPrefix('b');\n",
    "import { NestFactory, RouterModule } from '@nestjs/core';\nconst app = await NestFactory.create(AppModule);\nRouterModule.register(routes);\n",
    "import { NestFactory } from '@nestjs/core';\nconst app = await NestFactory.create(AppModule);\napp.setGlobalPrefix('api', { exclude: excluded });\n",
  ]) {
    const extracted = await extractFiles([
      ['src/main.ts', configured],
      ['src/orders.controller.ts', CONTROLLER],
    ])
    assert.deepEqual(table(extracted), [], configured)
  }
})

test('configuration is read from helpers and through aliases', async () => {
  const main =
    "import { NestFactory as Factory, RouterModule as Router } from '@nestjs/core';\nimport { Module } from '@nestjs/common';\nconst app = await Factory.create(AppModule);\nconfigure(app);\n@Module({ imports: [Router.register([{ path: 'shop', module: ShopModule }])] })\nclass AppModule {}\n@Module({ controllers: [OrdersController] })\nclass ShopModule {}\n"
  const setup = "export function configure(app) {\n  app.setGlobalPrefix('api');\n}\n"
  const extraction = await extractFiles([
    ['src/main.ts', main],
    ['src/setup.ts', setup],
    ['src/orders.controller.ts', CONTROLLER],
  ])
  assert.deepEqual(table(extraction), ['GET /api/shop/orders OrdersController.list'])
  assert.deepEqual(at(extraction.metadata, 'applications', 0, 'bootstraps'), ['src/main.ts'])
})

test("nest's own forwarding calls configure nothing", async () => {
  const main =
    "import { NestFactory } from '@nestjs/core';\nimport { configure } from './setup';\nasync function bootstrap() {\n  const app: INestApplication = await NestFactory.create(AppModule);\n  configure(app);\n}\n"
  // NestJS's own implementation of the method, outside every application's directory, configures none of them.
  const framework =
    'export class NestApplication {\n  private readonly config: ApplicationConfig;\n  public setGlobalPrefix(prefix: string, options?: GlobalPrefixOptions): this {\n    this.config.setGlobalPrefix(prefix);\n    return this;\n  }\n  public enableVersioning(options: VersioningOptions): this {\n    this.config.enableVersioning(options);\n    return this;\n  }\n}\n'
  // A helper in the application's directory configures it; tests, which discovery skips, configure none.
  const setup =
    "export function configure(app: INestApplication): void {\n  [1].forEach(() => versions(app));\n}\nexport const versions = async (application) =>\n  application.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });\n"
  const spec = 'const app = moduleRef.createNestApplication();\napp.setGlobalPrefix(prefix);\n'
  const extraction = await extractFiles([
    ['sample/cats/src/main.ts', main],
    ['sample/cats/src/setup.ts', setup],
    ['sample/cats/src/cats.controller.ts', CONTROLLER],
    ['packages/core/nest-application.ts', framework],
    ['integration/versioning/e2e/uri-versioning.spec.ts', spec],
  ])
  assert.deepEqual(table(extraction), ['GET /v1/orders OrdersController.list'], JSON.stringify(unresolved(extraction)))
  assert.deepEqual(unresolved(extraction), [])
})

test('calls on what may be the application configure it', async () => {
  const core = "import { NestFactory } from '@nestjs/core';\n"
  const factory = `${core}export function createApp() {\n  return NestFactory.create(AppModule);\n}\n`
  const main = "import { createApp } from './app.factory';\nconst app = await createApp();\napp.setGlobalPrefix('api');\n"
  const then = `${core}NestFactory.create(AppModule).then((app) => app.setGlobalPrefix('api'));\n`
  const awaited = `${core}(await NestFactory.create(AppModule)).setGlobalPrefix('api');\n`
  const unused = "export function configure(app) {\n  app.setGlobalPrefix('api');\n}\n"
  // A helper named as the method, called on its parameter, is a use of it, not an implementation forwarding it.
  const sameNamed = "export function setGlobalPrefix(app) {\n  app.setGlobalPrefix('api');\n}\n"
  const created = `${core}const app = await NestFactory.create(AppModule);\n`
  const cases: (readonly [string, string])[][] = [
    [
      ['src/app.factory.ts', factory],
      ['src/main.ts', main],
    ],
    [['src/main.ts', then]],
    [['src/main.ts', awaited]],
    // A helper that no application is passed to by name may still be given one, through an import or a callback.
    [
      ['src/main.ts', created],
      ['src/setup.ts', unused],
    ],
    [
      ['src/main.ts', created],
      ['src/setup.ts', sameNamed],
    ],
  ]
  for (const files of cases) {
    const extraction = await extractFiles([...files, ['src/orders.controller.ts', CONTROLLER]])
    assert.deepEqual(table(extraction), ['GET /api/orders OrdersController.list'], JSON.stringify(files))
    assert.deepEqual(unresolved(extraction), [])
  }
})

test("an application bootstrapped below its src folder is that folder's parent", async () => {
  const worker =
    "import { NestFactory } from '@nestjs/core';\nimport { configure } from '../app.common';\nconst app = await NestFactory.create(ApiModule);\nconfigure(app);\n"
  const common = (prefix: string) => `export function configure(app) {\n  app.setGlobalPrefix(${prefix});\n}\n`
  const files = (configuration: string): (readonly [string, string])[] => [
    ['server/src/workers/api.ts', worker],
    ['server/src/workers/microservices.ts', worker],
    ['server/src/app.common.ts', configuration],
    ['server/src/controllers/orders.controller.ts', CONTROLLER],
  ]
  const extraction = await extractFiles(files(common("'api'")))
  assert.deepEqual(table(extraction), ['GET /api/orders OrdersController.list'])
  assert.equal(at(extraction.metadata, 'applications', 0, 'root'), 'server')
  assert.deepEqual(at(extraction.metadata, 'applications', 0, 'bootstraps'), [
    'server/src/workers/api.ts',
    'server/src/workers/microservices.ts',
  ])
  // A prefix from configuration is the input's, now that the controller is in the application.
  const computed = files(common('process.env.PREFIX'))
  assert.deepEqual(table(await extractFiles(computed)), [])
  assert.deepEqual(table(await extractFiles(computed, {globalPrefix: 'api'})), ['GET /api/orders OrdersController.list'])
})

test('options a spread may set and handlers an ancestor overrides are unresolved', async () => {
  const source =
    "import { Controller, Get } from '@nestjs/common';\n@Controller({ ...options })\nexport class A {\n  @Get()\n  a() {}\n}\n@Controller({ path: 'safe', ...options })\nexport class B {\n  @Get()\n  b() {}\n}\nabstract class Base {\n  @Get('x')\n  foo() {}\n  @Get('y')\n  bar() {}\n}\nclass Middle extends Base {\n  foo() {}\n}\n@Controller('c')\nexport class C extends Middle {}\n"
  const extraction = await extractFiles([['src/c.controller.ts', source]])
  assert.deepEqual(table(extraction), ['GET /c/y C.bar'])
  assert.deepEqual(unresolved(extraction), [
    ['unresolved:src/c.controller.ts:A.a', "the controller's path is computed"],
    ['unresolved:src/c.controller.ts:B.b', "the controller's path is computed"],
    ['unresolved:src/c.controller.ts:C.foo', 'Middle.foo overrides it without a request method decorator'],
  ])
})

test('controllers in unsupported languages are reported and the supported extensions are detected', async () => {
  const {extraction, warnings} = await inTemporary(async root => {
    for (const file of ['src/page.controller.tsx', 'src/orders.controller.mts']) write(path.join(root, file), CONTROLLER)
    return collect(root)
  })
  assert.deepEqual(table(extraction), ['GET /orders OrdersController.list'])
  const written = diagnostics(warnings)
  assert.ok(
    written.includes('src/page.controller.tsx: not read: nestjs-routes reads TypeScript controllers (.ts, .mts, .cts), not .tsx'),
    written,
  )
  // That the descriptor detects `**/*.controller.mts` and `**/*.controller.cts` is the Rust descriptor's to check, in
  // packages/extractors/nestjs-routes/src/lib.rs.
})

/**
 * A `.ts` file that is an MPEG transport stream video segment (`seg_000.ts`): 188-byte packets, each starting with the
 * sync byte `0x47`, and bytes that aren't UTF-8.
 */
function videoSegment(): Uint8Array {
  const packet = new Uint8Array(188).fill(0xff)
  packet[0] = 0x47
  return Buffer.concat([packet, packet, packet, packet])
}

test('a ts file that is not typescript is skipped and listed', async () => {
  const {extraction, warnings} = await inTemporary(async root => {
    write(path.join(root, 'src/orders.controller.ts'), CONTROLLER)
    write(path.join(root, 'apps/console/public/videos/seg_000.ts'), videoSegment())
    write(path.join(root, 'src/latin1.ts'), Buffer.concat([Buffer.from('export const caf'), Buffer.from([0xe9]), Buffer.from(' = 1;\n')]))
    return collect(root)
  })
  assert.deepEqual(table(extraction), ['GET /orders OrdersController.list'])
  assert.deepEqual(at(extraction.metadata, 'skipped'), [
    {file: 'apps/console/public/videos/seg_000.ts', reason: 'an MPEG transport stream (video), not TypeScript'},
    {file: 'src/latin1.ts', reason: 'not UTF-8 text, so not TypeScript source'},
  ])
  const written = diagnostics(warnings)
  assert.ok(written.includes("src/latin1.ts: skipped, as it isn't UTF-8 text: save it as UTF-8 if it is TypeScript source"), written)
  assert.ok(!written.includes('seg_000.ts'), written)
  const metadata = (await extract(path.join(fixtures, 'orders/v1'))).metadata ?? {}
  assert.ok(!Object.hasOwn(metadata, 'skipped'))
})

// `the descriptor reads files only and detects controllers` checks the Rust descriptor and `relevance`: it stays in
// packages/extractors/nestjs-routes/src/lib.rs.

test('a revision without controllers is absent', async () => {
  const empty = await inTemporary(async root => {
    write(path.join(root, 'src/main.ts'), 'export const ready = true;\n')
    return extract(root)
  })
  assert.equal(empty.presence, 'absent')
  assert.equal((await extract(path.join(fixtures, 'orders/v1'))).presence, 'present')
})

/** The `api` renderer's scenario fixtures are these revisions' extractions, as the runner normalizes them. */
test("the api renderer scenario is this extractor's output", async () => {
  for (const [revision, name] of [
    ['v1', 'nestjs-before.json'],
    ['v2', 'nestjs-after.json'],
  ] as const) {
    const extraction = await extract(path.join(fixtures, 'orders', revision))
    const golden: unknown = JSON.parse(readFileSync(path.join(renderer, name), 'utf8'))
    assert.deepEqual(extraction, golden, name)
  }
})

test('exclusions are read when the input says the prefix', async () => {
  const health =
    "import { Controller, Get } from '@nestjs/common';\n@Controller('health')\nexport class HealthController {\n  @Get()\n  check() {}\n}\n"
  const main = (options: string) =>
    `import { NestFactory } from '@nestjs/core';\nconst app = await NestFactory.create(AppModule);\napp.setGlobalPrefix(process.env.X ?? 'api', ${options});\n`
  const known = main("{ exclude: ['health'] }")
  assert.deepEqual(
    table(
      await extractFiles(
        [
          ['src/main.ts', known],
          ['src/health.controller.ts', health],
          ['src/orders.controller.ts', CONTROLLER],
        ],
        {globalPrefix: 'api'},
      ),
    ),
    ['GET /api/orders OrdersController.list', 'GET /health HealthController.check'],
  )
  // Exclusions the source doesn't show may leave out any route: none is prefixed by a guess.
  const unknown = main('{ exclude: unknown }')
  const extraction = await extractFiles(
    [
      ['src/main.ts', unknown],
      ['src/health.controller.ts', health],
      ['src/orders.controller.ts', CONTROLLER],
    ],
    {globalPrefix: 'api'},
  )
  assert.deepEqual(table(extraction), [])
  assert.ok(
    unresolved(extraction).some(
      ([id, reason]) =>
        id === 'unresolved:src/health.controller.ts:HealthController.check' && reason === 'an exclusion from the global prefix is computed',
    ),
  )
})

test('a controller with a const type parameter has routes', async () => {
  const source =
    "import { Controller, Get } from '@nestjs/common';\n@Controller('items')\nexport class C<const T extends string> {\n  @Get()\n  list() {}\n}\n"
  assert.deepEqual(table(await extractFiles([['src/c.controller.ts', source]])), ['GET /items C.list'])
})

test('inheriting many handlers takes linear time', async () => {
  const methods = 100_000
  let source =
    "import { Controller, Get } from '@nestjs/common';\nabstract class Base {\n  @Get('base')\n  base() {}\n}\n@Controller('c')\nexport class C extends Base {\n"
  for (let index = 0; index < methods; index++) source += `  @Get('p${index}')\n  m${index}() {}\n`
  source += '}\n'
  // Only reading the controllers, whose stage inherits handlers: building routes and entities isn't measured.
  const pipeline = (given: Options) =>
    defaults(given).without(NESTJS_ROUTES.APPLICATIONS).without(NESTJS_ROUTES.ROUTES).without(NESTJS_ROUTES.ENTITIES)
  const {extraction} = await inTemporary(async root => {
    write(path.join(root, 'src/c.controller.ts'), source)
    return collect(root, {}, pipeline)
  })
  assert.equal(list(at(extraction.metadata, 'controllers')).length, 1)
})

test('a division after a property named return keeps the later handlers', async () => {
  for (const [access, pattern] of [
    ['.', '/}/'],
    ['?.', '/}/'],
    ['.', '/"/'],
  ] as const) {
    const source = `import { Controller, Get } from '@nestjs/common';\n@Controller('c') export class C {\n  @Get('first') first() { const obj = { return: 8 }; const n = obj${access}return / '['.length; const r = ${pattern}; }\n  @Get('later') later() {}\n}\n`
    const extraction = await extractFiles([['src/c.controller.ts', source]])
    assert.deepEqual(table(extraction), ['GET /c/first C.first', 'GET /c/later C.later'], source)
  }
})

test("paths built from static values are read through the repository's modules", async () => {
  // A string enum, a sibling member in a template literal, a `const` with an assertion, a namespace and an ESM `.js`
  // specifier, reached through a barrel, a tsconfig path (its JSON with comments and a trailing comma) and `baseUrl`.
  const tsconfig =
    '{\n  // The workspace\'s libraries.\n  "compilerOptions": {\n    "baseUrl": ".",\n    "paths": { "@app/*": ["libs/*/src"], },\n  },\n}\n'
  const enumeration = `export enum ApiPath {\n  Rest = 'rest',\n  Metadata = \`\${Rest}/metadata\`,\n}\nexport const enum Numbered { First, Second }\n`
  const barrel =
    "export * from './api-path.enum';\nexport { ORDERS as ORDERS_PATH } from './segments.js';\nexport * as admin from './admin';\n"
  const segments = `export const ORDERS = 'orders' as const\nexport const ORDER = \`\${ORDERS}/:id\`;\n`
  const admin = "export const Users = 'admin/users';\n"
  const controller = `import { Controller, Get, Post } from '@nestjs/common';\nimport { ApiPath, ORDERS_PATH, admin } from '@app/common';\nimport { ORDER } from 'libs/common/src/segments';\n\n@Controller(ApiPath.Rest)\nexport class OrdersController {\n  @Get(ORDERS_PATH)\n  list() {}\n\n  @Get(ORDER)\n  one() {}\n\n  @Post([\`\${ORDERS_PATH}/bulk\`, ApiPath.Metadata])\n  bulk() {}\n}\n\n@Controller(admin.Users)\nexport class UsersController {\n  @Get()\n  list() {}\n}\n`
  const extraction = await extractFiles(
    [
      ['tsconfig.json', tsconfig],
      ['libs/common/src/index.ts', barrel],
      ['libs/common/src/api-path.enum.ts', enumeration],
      ['libs/common/src/segments.ts', segments],
      ['libs/common/src/admin.ts', admin],
      ['apps/api/src/orders.controller.ts', controller],
    ],
    {sources: ['apps']},
  )
  assert.deepEqual(table(extraction), [
    'GET /admin/users UsersController.list',
    'GET /rest/orders OrdersController.list',
    'GET /rest/orders/:id OrdersController.one',
    'POST /rest/orders/bulk OrdersController.bulk',
    'POST /rest/rest/metadata OrdersController.bulk',
  ])
  assert.deepEqual(unresolved(extraction), [])
})

test('only static strings are read and a cycle of references ends', async () => {
  const controller = (written: string) =>
    `import { Controller, Get } from '@nestjs/common';\nimport { Loop, Missing } from './a';\nimport { Package } from 'some-package';\n\nlet Mutable = 'mutable';\nconst Ping = Pong;\nconst Pong = Ping;\nenum Numbered { First }\nconst Routes = { list: 'list' };\nconst Called = route('orders');\nconst Joined = 'a' + 'b';\n\n@Controller(${written})\nexport class OrdersController {\n  @Get()\n  list() {}\n}\n`
  // Two modules that re-export everything from each other, neither declaring the name.
  const a = "export * from './b';\nexport const Loop = Missing;\nimport { Missing } from './b';\n"
  const b = "export * from './a';\n"
  for (const written of [
    'Mutable',
    'Ping',
    'Numbered.First',
    'Routes.list',
    'Called',
    'Joined',
    'Loop',
    'Missing',
    'Package',
    `\`\${Ping}/x\``,
    'Undeclared',
  ]) {
    const extraction = await extractFiles([
      ['src/a.ts', a],
      ['src/b.ts', b],
      ['src/orders.controller.ts', controller(written)],
    ])
    assert.deepEqual(table(extraction), [], written)
    assert.deepEqual(
      unresolved(extraction),
      [['unresolved:src/orders.controller.ts:OrdersController.list', "the controller's path is computed"]],
      written,
    )
  }
  // Through the same cycle, a name one of the modules declares is found.
  const found = "export * from './b';\nexport const Found: string = 'found';\n"
  const declaring =
    "import { Controller, Get } from '@nestjs/common';\nimport { Found } from './b';\n@Controller(Found)\nexport class OrdersController {\n  @Get()\n  list() {}\n}\n"
  const extraction = await extractFiles([
    ['src/a.ts', found],
    ['src/b.ts', b],
    ['src/orders.controller.ts', declaring],
  ])
  assert.deepEqual(table(extraction), ['GET /found OrdersController.list'])
})

test('a computed path keeps its method the rest of its path and its guards', async () => {
  const source =
    "import { Controller, Get, Post, UseGuards, UseInterceptors } from '@nestjs/common';\n\n@UseGuards(JwtAuthGuard)\n@Controller(process.env.BASE)\nexport class OrdersController {\n  @UseGuards(RolesGuard)\n  @UseInterceptors(CacheInterceptor)\n  @Get([':id', ':id/items'])\n  one() {}\n}\n\n@Controller('carts')\nexport class CartsController {\n  @Post(route('checkout'))\n  checkout() {}\n}\n"
  const extraction = await extractFiles([['src/orders.controller.ts', source]])
  assert.deepEqual(table(extraction), [])
  const data = unresolvedData(extraction)
  const [id, one] = data[1] ?? assert.fail('no second unresolved entity')
  assert.equal(id, 'unresolved:src/orders.controller.ts:OrdersController.one')
  assert.deepEqual(at(one, 'verbs'), ['GET'])
  assert.deepEqual(at(one, 'paths'), [`/\${process.env.BASE}/:id`, `/\${process.env.BASE}/:id/items`])
  assert.deepEqual(at(one, 'guards'), ['JwtAuthGuard', 'RolesGuard'])
  assert.deepEqual(at(one, 'interceptors'), ['CacheInterceptor'])
  assert.equal(
    at(one, 'signature'),
    `the controller's path is computed: process.env.BASE; GET /\${process.env.BASE}/:id, /\${process.env.BASE}/:id/items guards [JwtAuthGuard, RolesGuard] interceptors [CacheInterceptor]`,
  )
  const [checkoutId, checkout] = data[0] ?? assert.fail('no unresolved entity')
  assert.equal(checkoutId, 'unresolved:src/orders.controller.ts:CartsController.checkout')
  assert.deepEqual(at(checkout, 'verbs'), ['POST'])
  assert.deepEqual(at(checkout, 'paths'), [`/carts/\${route('checkout')}`])
  assert.deepEqual(at(checkout, 'guards'), [])
})

const controllerWith = (before: string, written: string) =>
  `import { Controller, Get } from '@nestjs/common';\n${before}\n@Controller(${written})\nexport class C {\n  @Get()\n  list() {}\n}\n`

const routesOf = async (files: readonly (readonly [string, string])[]) => table(await extractFiles(files))

const ORDERS = ['GET /orders C.list']

test("static values follow typescript's scoping and stay bounded", async () => {
  // A declarator after one the reader doesn't read is still read.
  let source = controllerWith("import { ORDERS } from './constants';", 'ORDERS')
  const constants = "export const LIMIT = 10, ORDERS = 'orders';\n"
  assert.deepEqual(
    await routesOf([
      ['src/constants.ts', constants],
      ['src/c.controller.ts', source],
    ]),
    ORDERS,
  )
  // A module's private declaration doesn't hide the export it re-exports under the same name.
  source = controllerWith("import { PATH } from './barrel';", 'PATH')
  const barrel = "const PATH = 'internal';\nexport * from './public';\n"
  const exported = "export const PATH = 'orders';\n"
  assert.deepEqual(
    await routesOf([
      ['src/barrel.ts', barrel],
      ['src/public.ts', exported],
      ['src/c.controller.ts', source],
    ]),
    ORDERS,
  )
  // An enum member's sibling isn't the module's binding of the same name.
  source = controllerWith(`enum E { Part = 'orders', Full = \`\${Part}/:id\` }\nconst Part = E.Full;`, 'Part')
  assert.deepEqual(await routesOf([['src/c.controller.ts', source]]), ['GET /orders/:id C.list'])
  // A later base in an `extends` list keeps the paths an earlier one maps.
  source = controllerWith("import { ORDERS } from '@paths';", 'ORDERS')
  assert.deepEqual(
    await routesOf([
      ['tsconfig.json', '{ "extends": ["./tsconfig.paths.json", "./tsconfig.strict.json"] }\n'],
      ['tsconfig.paths.json', '{ "compilerOptions": { "paths": { "@paths": ["src/paths.ts"] } } }\n'],
      ['tsconfig.strict.json', '{ "compilerOptions": { "strict": true } }\n'],
      ['src/paths.ts', "export const ORDERS = 'orders';\n"],
      ['src/c.controller.ts', source],
    ]),
    ORDERS,
  )
  // Inside a function, a parameter may shadow the module's constant.
  const nested =
    "import { Controller, Get } from '@nestjs/common';\nconst PREFIX = 'public';\nexport function make(PREFIX: string) {\n  @Controller(PREFIX)\n  class C {\n    @Get()\n    list() {}\n  }\n  return C;\n}\n"
  assert.deepEqual(await routesOf([['src/c.controller.ts', nested]]), [])
  // A template that repeats another, nested, grows past any path's length and stays computed.
  let repeated = "const P0 = 'x';\n"
  for (let level = 1; level <= 5; level++) {
    const previous = `\${P${level - 1}}`.repeat(100)
    repeated += `const P${level} = \`${previous}\`;\n`
  }
  source = controllerWith(repeated, 'P5')
  const extraction = await extractFiles([['src/c.controller.ts', source]])
  assert.deepEqual(table(extraction), [])
  assert.deepEqual(unresolved(extraction), [['unresolved:src/c.controller.ts:C.list', "the controller's path is computed"]])
})

test('a tsconfig maps module specifiers as typescript does', async () => {
  const controller = (imported: string) => controllerWith(imported, 'ORDERS')
  const wrong = "export const ORDERS = 'wrong';\n"
  // Only the best matching pattern's targets are tried: one that's absent doesn't fall through to a shorter prefix.
  let source = controller("import { ORDERS } from '@app/orders';")
  assert.deepEqual(
    await routesOf([
      ['tsconfig.json', '{ "compilerOptions": { "paths": { "@app/orders": ["libs/absent.ts"], "@app/*": ["libs/*"] } } }\n'],
      ['libs/orders.ts', wrong],
      ['src/c.controller.ts', source],
    ]),
    [],
  )
  // An inherited pattern's targets are relative to the `baseUrl` a later tsconfig sets.
  source = controller("import { ORDERS } from '@paths/paths';")
  assert.deepEqual(
    await routesOf([
      ['tsconfig.base.json', '{ "compilerOptions": { "baseUrl": ".", "paths": { "@paths/*": ["src/*"] } } }\n'],
      ['tsconfig.json', '{ "extends": "./tsconfig.base.json", "compilerOptions": { "baseUrl": "./app" } }\n'],
      ['src/paths.ts', wrong],
      ['app/src/paths.ts', "export const ORDERS = 'orders';\n"],
      ['app/src/c.controller.ts', source],
    ]),
    ORDERS,
  )
  // A `baseUrl` outside the checkout maps nothing, rather than the tsconfig's own directory.
  source = controller("import { ORDERS } from '@path';")
  assert.deepEqual(
    await routesOf([
      ['apps/tsconfig.json', '{ "compilerOptions": { "baseUrl": "../..", "paths": { "@path": ["inside.ts"] } } }\n'],
      ['apps/inside.ts', wrong],
      ['apps/c.controller.ts', source],
    ]),
    [],
  )
  // Bases many tsconfigs share are each read once: eight levels of sixteen, every one extending the whole next level.
  const level = (depth: number) => Array.from({length: 16}, (_, index) => `t${depth}-${index}.json`)
  const extending = (depth: number) =>
    `{ "extends": [${level(depth)
      .map(base => `"./${base}"`)
      .join(', ')}] }\n`
  const configs: [string, string][] = [['tsconfig.json', extending(1)]]
  for (let depth = 1; depth < 8; depth++) configs.push(...level(depth).map((config): [string, string] => [config, extending(depth + 1)]))
  const paths = '{ "compilerOptions": { "paths": { "@paths": ["src/paths.ts"] } } }\n'
  configs.push(...level(8).map((config): [string, string] => [config, paths]))
  source = controller("import { ORDERS } from '@paths';")
  assert.deepEqual(
    await routesOf([...configs, ['src/paths.ts', "export const ORDERS = 'orders';\n"], ['src/c.controller.ts', source]]),
    ORDERS,
  )
})

test('static values are read as typescript declares and exports them', async () => {
  // An ambient `const` without a semicolon ends at its line: it has no value, and the next declaration is read.
  const ambient = "declare const PREFIX: string\nconst ORDERS = 'orders';"
  assert.deepEqual(await routesOf([['src/c.controller.ts', controllerWith(ambient, 'ORDERS')]]), ORDERS)
  assert.deepEqual(await routesOf([['src/c.controller.ts', controllerWith(ambient, 'PREFIX')]]), [])
  // A module's own exported `let` is what it exports by that name, not a re-exported module's `const`.
  let source = controllerWith("import { PATH } from './barrel';", 'PATH')
  assert.deepEqual(
    await routesOf([
      ['src/barrel.ts', "export let PATH = 'dynamic';\nexport * from './public';\n"],
      ['src/public.ts', "export const PATH = 'orders';\n"],
      ['src/c.controller.ts', source],
    ]),
    [],
  )
  // Of `paths` patterns with prefixes as long, the first written is TypeScript's.
  source = controllerWith("import { ORDERS } from '@app/orders/special';", 'ORDERS')
  assert.deepEqual(
    await routesOf([
      ['tsconfig.json', '{ "compilerOptions": { "paths": { "@app/*/special": ["right/*"], "@app/*": ["wrong/*"] } } }\n'],
      ['right/orders.ts', "export const ORDERS = 'orders';\n"],
      ['wrong/orders/special.ts', "export const ORDERS = 'wrong';\n"],
      ['src/c.controller.ts', source],
    ]),
    ORDERS,
  )
  // An enum member that repeats a sibling, nested, is read once per member however often it's repeated.
  const members = ["P0 = 'orders'"]
  for (let level = 1; level <= 5; level++) members.push(`P${level} = \`\${P${level - 1}}\``)
  const empty = ["Q0 = ''"]
  for (let level = 1; level <= 5; level++) empty.push(`Q${level} = \`${`\${Q${level - 1}}`.repeat(100)}\``)
  const enums = `enum E { ${members.join(', ')} }\nenum F { ${empty.join(', ')} }`
  const written = `\`\${E.P5}\${F.Q5}\``
  assert.deepEqual(await routesOf([['src/c.controller.ts', controllerWith(enums, written)]]), ORDERS)
  // A value read first through a long search of modules without it still reads as an alias's, deeper in.
  const aliased =
    "import { Controller, Get } from '@nestjs/common';\nimport { PATH } from './barrel';\nconst ALIAS = PATH;\n@Controller(PATH)\nexport class A {\n  @Get()\n  list() {}\n}\n@Controller(ALIAS)\nexport class B {\n  @Get()\n  list() {}\n}\n"
  const chain = Array.from({length: 20}, (_, index): [string, string] => [`src/d${index + 1}.ts`, `export * from './d${index + 2}';\n`])
  assert.deepEqual(
    await routesOf([
      ...chain,
      ['src/barrel.ts', "export * from './d1';\nexport * from './public';\n"],
      ['src/public.ts', "export const PATH = 'orders';\n"],
      ['src/c.controller.ts', aliased],
    ]),
    ['GET /orders A.list', 'GET /orders B.list'],
  )
  // A module's own exported generator or destructured `const` is what it exports by that name; a destructuring
  // declarator doesn't end its declaration; and a line starting with `*` goes on multiplying.
  for (const barrel of [
    "export function* PATH() {}\nexport * from './public';\n",
    "export const { PATH } = config;\nexport * from './public';\n",
  ]) {
    source = controllerWith("import { PATH } from './barrel';", 'PATH')
    assert.deepEqual(
      await routesOf([
        ['src/barrel.ts', barrel],
        ['src/public.ts', "export const PATH = 'orders';\n"],
        ['src/c.controller.ts', source],
      ]),
      [],
      barrel,
    )
  }
  const destructured = controllerWith("const { ignored } = config, ORDERS = 'orders';", 'ORDERS')
  assert.deepEqual(await routesOf([['src/c.controller.ts', destructured]]), ORDERS)
  // A name in a destructuring default is read, not declared.
  source = controllerWith("import { PATH } from './barrel';", 'PATH')
  assert.deepEqual(
    await routesOf([
      ['src/barrel.ts', "const PATH = 'private';\nexport const { x = PATH } = {};\nexport * from './public';\n"],
      ['src/public.ts', "export const PATH = 'orders';\n"],
      ['src/c.controller.ts', source],
    ]),
    ORDERS,
  )
  const multiplied = controllerWith("const BASE: any = '2';\nconst PATH = BASE\n* 3;", 'PATH as any')
  assert.deepEqual(await routesOf([['src/c.controller.ts', multiplied]]), [])
  // A module's own exported namespace is what it exports by that name, not a re-exported module's enum; an enum it
  // merges with is still read.
  source = controllerWith("import { Paths } from './barrel';", 'Paths.Rest')
  for (const keyword of ['namespace', 'module']) {
    const barrel = `export ${keyword} Paths {\n  export const Rest = process.env.REST;\n}\nexport * from './public';\n`
    assert.deepEqual(
      await routesOf([
        ['src/barrel.ts', barrel],
        ['src/public.ts', "export enum Paths { Rest = 'orders' }\n"],
        ['src/c.controller.ts', source],
      ]),
      [],
      keyword,
    )
  }
  const merged = "export enum Paths { Rest = 'orders' }\nexport namespace Paths {\n  export function helper() {}\n}\n"
  assert.deepEqual(
    await routesOf([
      ['src/barrel.ts', merged],
      ['src/c.controller.ts', source],
    ]),
    ORDERS,
  )
  // A specifier without an extension names `.ts` or a folder's `index.ts`, never `.mts`.
  source = controllerWith("import { ORDERS } from './paths';", 'ORDERS')
  assert.deepEqual(
    await routesOf([
      ['src/paths.mts', "export const ORDERS = 'wrong';\n"],
      ['src/paths/index.ts', "export const ORDERS = 'orders';\n"],
      ['src/c.controller.ts', source],
    ]),
    ORDERS,
  )
  // A JavaScript file it may name before a folder's index, or the folder's own `package.json`, leaves it unread.
  for (const [unread, contents] of [
    ['src/paths.js', "export const ORDERS = 'actual';\n"],
    ['src/paths/package.json', '{ "main": "./actual.js" }\n'],
  ] as const) {
    assert.deepEqual(
      await routesOf([
        [unread, contents],
        ['src/paths/index.ts', "export const ORDERS = 'wrong';\n"],
        ['src/c.controller.ts', source],
      ]),
      [],
      unread,
    )
  }
  // Of a `paths` pattern's targets, the first that names a module is TypeScript's, read here or not.
  source = controllerWith("import { ORDERS } from '@paths';", 'ORDERS')
  assert.deepEqual(
    await routesOf([
      ['tsconfig.json', '{ "compilerOptions": { "paths": { "@paths": ["first", "second"] } } }\n'],
      ['first.tsx', "export const ORDERS = 'first';\n"],
      ['second.ts', "export const ORDERS = 'wrong';\n"],
      ['src/c.controller.ts', source],
    ]),
    [],
  )
  // `const` in an assertion or a type parameter declares nothing.
  const asserted = "let PATH = 'old';\n'checked' as const\nPATH = 'first';\nPATH = 'actual';"
  assert.deepEqual(await routesOf([['src/c.controller.ts', controllerWith(asserted, 'PATH')]]), [])
  const parameter = "import { PREFIX } from './paths';\nclass Holder<const PREFIX extends string> {}"
  assert.deepEqual(
    await routesOf([
      ['src/paths.ts', "export const PREFIX = 'orders';\n"],
      ['src/c.controller.ts', controllerWith(parameter, 'PREFIX')],
    ]),
    ORDERS,
  )
})

test('static values are read only inside the checkout and never through a symlink', async () => {
  await inTemporary(async parent => {
    const root = path.join(parent, 'repo')
    const outside = path.join(parent, 'outside')
    write(path.join(outside, 'secret.ts'), "export const SECRET = 'leaked';\n")
    write(path.join(outside, 'tsconfig.base.json'), '{ "compilerOptions": { "baseUrl": ".", "paths": { "@leak": ["secret.ts"] } } }\n')
    // A package's tsconfig isn't followed, even one a checkout holds.
    write(
      path.join(root, 'node_modules/@tsconfig/node20/tsconfig.json'),
      '{ "compilerOptions": { "baseUrl": "../../..", "paths": { "@pkg": ["src/inside.ts"] } } }\n',
    )
    write(path.join(root, 'tsconfig.json'), '{ "extends": ["../outside/tsconfig.base.json", "@tsconfig/node20/tsconfig.json"] }\n')
    write(
      path.join(root, 'apps/tsconfig.json'),
      '{ "compilerOptions": { "baseUrl": "../..", "paths": { "@up/*": ["../../outside/*"] } } }\n',
    )
    write(path.join(root, 'src/inside.ts'), "export const INSIDE = 'inside';\n")
    const controller = (name: string, imported: string) =>
      `import { Controller, Get } from '@nestjs/common';\n${imported}\n@Controller(VALUE)\nexport class ${name} {\n  @Get()\n  list() {}\n}\n`
    const leaks: [string, string, string][] = [
      ['src/relative.controller.ts', 'Relative', "import { SECRET as VALUE } from '../../outside/secret';"],
      ['src/extended.controller.ts', 'Extended', "import { SECRET as VALUE } from '@leak';"],
      ['src/package.controller.ts', 'Package', "import { INSIDE as VALUE } from '@pkg';"],
      ['apps/up.controller.ts', 'Up', "import { SECRET as VALUE } from '@up/secret';"],
      ['apps/base.controller.ts', 'Base', "import { SECRET as VALUE } from 'outside/secret';"],
    ]
    if (process.platform !== 'win32') {
      symlinkSync(path.join(outside, 'secret.ts'), path.join(root, 'src/link.ts'))
      symlinkSync(outside, path.join(root, 'src/linked'))
      leaks.push(['src/link.controller.ts', 'Link', "import { SECRET as VALUE } from './link';"])
      leaks.push(['src/linked.controller.ts', 'Linked', "import { SECRET as VALUE } from './linked/secret';"])
    }
    for (const [file, name, imported] of leaks) write(path.join(root, file), controller(name, imported))
    // The same read, inside the checkout, is read.
    write(path.join(root, 'src/inside.controller.ts'), controller('Inside', "import { INSIDE as VALUE } from './inside';"))
    // Selected, the links are reached only through imports: the files stage itself refuses to read a symlink.
    const extraction = await extract(root, {sources: ['src/*.controller.ts', 'apps/*.controller.ts']})
    assert.deepEqual(table(extraction), ['GET /inside Inside.list'])
    const reasons = unresolved(extraction)
    assert.equal(reasons.length, leaks.length, JSON.stringify(reasons))
    for (const [file, name] of leaks) {
      const id = `unresolved:${file}:${name}.list`
      assert.ok(
        reasons.some(([unresolvedId, reason]) => unresolvedId === id && reason === "the controller's path is computed"),
        `${id}: ${JSON.stringify(reasons)}`,
      )
    }
  })
})
