// The extension conformance test (docs/design/built-ins-from-public-parts.md): a team's controller decorator composed on
// top of nestjs-routes' default composition, through the public library alone, without changing the built-in. Its stage
// is the example the README's "Extending" section shows. And the built-in's output, pinned: the extraction (or failure)
// and the diagnostics it writes for each fixture and input, byte for byte, as the Rust built-in wrote them
// (packages/extractors/nestjs-routes/tests/fixtures/goldens).
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {after, test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {extraction, type Json} from '@githubnext/projections-sdk/extractor'
import {compose, type FixtureOptions, fixtureRequest, isolated} from '@githubnext/projections-sdk/extractor/testing'
import {
  applications,
  controllersStage,
  controllerWith,
  defaults,
  extract,
  inherit,
  Nest,
  NESTJS_ROUTES,
  nestPackages,
  type Options,
  type Pipeline,
  type Routing,
  type RoutesStage,
} from '@githubnext/projections-sdk/extractors/nestjs-routes'

const fixtures = fileURLToPath(new URL('../../extractors/nestjs-routes/tests/fixtures/', import.meta.url))
const runner = fileURLToPath(new URL('nestjs-routes/run.mjs', import.meta.url))

const directories: string[] = []
after(() => {
  for (const directory of directories) rmSync(directory, {recursive: true, force: true})
})

/** A fresh directory holding `files`, removed after the tests. */
function written(files: Readonly<Record<string, string>>, from?: string): string {
  const root = mkdtempSync(path.join(tmpdir(), 'projections-nestjs-routes-'))
  directories.push(root)
  if (from) cpSync(from, root, {recursive: true})
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), {recursive: true})
    writeFileSync(path.join(root, file), text)
  }
  return root
}

const MAIN = "import { NestFactory } from '@nestjs/core';\nconst app = await NestFactory.create(AppModule);\napp.setGlobalPrefix('api');\n"

const ORDERS = `import { Controller, Get } from '@nestjs/common';

@Controller('orders')
export class OrdersController {
  @Get()
  list() {}
}
`

/** A controller declared with the team's own decorator, `applyDecorators(Controller(path), UseGuards(ApiKeyGuard))`. */
const REPORTS = `import { Get } from '@nestjs/common';
import { ApiController } from '../common/api-controller';

@ApiController('reports')
export class ReportsController {
  @Get(':id')
  show() {}
}
`

/** The team's convention: a class `@ApiController` decorates is a controller, with its arguments, behind the API key guard. */
function apiControllers(): RoutesStage {
  return {
    name: 'shop/api-controllers',
    run({analysis}) {
      const packages = nestPackages()
      for (const file of analysis.files) {
        const nest = Nest.of(file.scanned.imports, packages)
        for (const declared of file.scanned.classes) {
          const decorator = declared.decorators.find(found => found.name === 'ApiController')
          if (!decorator) continue
          const controller = controllerWith(file.path, declared, nest, decorator)
          controller.enhancers.guards.unshift('ApiKeyGuard')
          analysis.controllers.push(controller)
        }
      }
      // The handlers they inherit, as the controllers stage adds the built-in's: theirs alone, once.
      inherit(analysis, packages)
    },
  }
}

/** A stage name the composition doesn't have: the bare name, without the built-in's namespace. */
// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- deliberately a name the type rules out
const MISSING = 'controllers' as typeof NESTJS_ROUTES.CONTROLLERS

/** Drops a warning: these tests check extractions. */
function ignore(): void {
  // Nothing to keep.
}

/** The conventions on top of the built-in. */
const withApiControllers = (options: Options) => defaults(options).after(NESTJS_ROUTES.CONTROLLERS, apiControllers())

/** The extraction `composition` makes of `root`, with `inputs`, as `extraction()` builds it. */
const extracted = (
  root: string,
  composition: (options: Options) => Pipeline<Routing>,
  inputs: NonNullable<FixtureOptions['inputs']> = {},
) => isolated(async () => extraction(await extract(fixtureRequest(root, {id: 'routes', inputs}), composition, {warn: ignore})))

test("a team's controller decorator composes on the default", async () => {
  const root = written({'src/main.ts': MAIN, 'src/orders/orders.controller.ts': ORDERS, 'src/reports/reports.controller.ts': REPORTS})
  const {
    builtIn,
    extraction: extended,
    added,
  } = await compose({
    builtIn: () => extracted(root, defaults),
    extend: () => extracted(root, withApiControllers),
  })
  // The built-in can't know the team's decorator: the reports controller has no routes.
  assert.deepEqual(
    builtIn.entities.map(entity => entity.id),
    ['route:/api/orders GET'],
  )
  assert.deepEqual(added, ['route:/api/reports/:id GET'])
  const reports = extended.entities.find(entity => entity.id === 'route:/api/reports/:id GET')
  assert.ok(reports)
  assert.equal(reports.data?.controller, 'ReportsController')
  assert.deepEqual(reports.data.guards, ['ApiKeyGuard'])
  assert.equal(reports.evidence?.[0]?.location?.line, 7)
})

test("a team's controller inherits its base class's handlers, and the built-in's aren't listed twice", async () => {
  const BASE = "import { Get } from '@nestjs/common';\n\nexport abstract class Resource {\n  @Get('health')\n  health() {}\n}\n"
  const root = written({
    'src/main.ts': MAIN,
    'src/resource.ts': BASE,
    'src/orders/orders.controller.ts': ORDERS.replace(
      "import { Controller, Get } from '@nestjs/common';",
      "import { Controller, Get } from '@nestjs/common';\nimport { Resource } from '../resource';",
    ).replace('export class OrdersController {', 'export class OrdersController extends Resource {'),
    'src/reports/reports.controller.ts': REPORTS.replace(
      "import { ApiController } from '../common/api-controller';",
      "import { ApiController } from '../common/api-controller';\nimport { Resource } from '../resource';",
    ).replace('export class ReportsController {', 'export class ReportsController extends Resource {'),
  })
  const ids = (await extracted(root, withApiControllers)).entities.map(entity => entity.id)
  assert.deepEqual(ids, [
    'route:/api/orders GET',
    'route:/api/orders/health GET',
    'route:/api/reports/:id GET',
    'route:/api/reports/health GET',
  ])
})

test("a package that re-exports Nest's decorators is read as Nest", async () => {
  const reExported = [...nestPackages(), '../common/api-controller']
  const source = REPORTS.replaceAll('ApiController', 'Controller').replace(
    "{ Get } from '@nestjs/common'",
    "{ Get } from '../common/api-controller'",
  )
  const root = written({'src/reports.controller.ts': source})
  const builtIn = await extracted(root, defaults)
  assert.equal(builtIn.presence, 'absent')
  const extended = await extracted(root, options =>
    defaults(options)
      .replace(NESTJS_ROUTES.CONTROLLERS, controllersStage(reExported))
      .replace(NESTJS_ROUTES.APPLICATIONS, applications(options.globalPrefix, reExported)),
  )
  assert.equal(extended.entities[0]?.id, 'route:/reports/:id GET')
})

test('a composition naming a stage it lacks fails', async () => {
  const root = written({})
  await assert.rejects(
    () => extracted(root, options => defaults(options).after(MISSING, apiControllers())),
    (error: Error) =>
      error.message.includes('controllers') &&
      error.message.includes(
        'nestjs-routes/files, nestjs-routes/scan, nestjs-routes/controllers, nestjs-routes/values, nestjs-routes/applications, nestjs-routes/routes, nestjs-routes/entities',
      ),
  )
})

test('a missing stage fails the composition before an earlier stage that fails', async () => {
  const root = written({})
  let ran = false
  const failing: RoutesStage = {
    name: 'shop/fails',
    run: () => {
      ran = true
      throw new Error('an earlier stage failed')
    },
  }
  await assert.rejects(
    () => extracted(root, options => defaults(options).before(NESTJS_ROUTES.FILES, failing).after(MISSING, apiControllers())),
    /controllers/u,
  )
  assert.equal(ran, false)
})

/** Writes `text` at `file` under `root`. */
function write(root: string, file: string, text: string): void {
  mkdirSync(path.dirname(path.join(root, file)), {recursive: true})
  writeFileSync(path.join(root, file), text)
}

/** The diagnostics of a run as the Rust built-in wrote them: its warnings, then how many declarations weren't read. */
function diagnostics(stderr: string): string {
  return stderr
    .split('\n')
    .filter(line => line.startsWith('warning: ') || line.includes(" routing declarations weren't read; "))
    .map(line => `${line}\n`)
    .join('')
}

/** `value` with every object's keys sorted, as the Rust built-in wrote its goldens. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted)
  else if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.keys(value)
        .toSorted()
        .map(key => [key, sorted(Reflect.get(value, key))]),
    )
  } else return value
}

/**
 * Checks what running the built-in on `root` with `inputs` writes against the goldens named `name`: the extraction as
 * `<name>.json` (or the failure as `<name>.txt`), and its diagnostics as `<name>.diagnostics.txt` when it has any.
 */
function check(name: string, root: string, inputs: Record<string, Json>): void {
  const request = {
    protocolVersion: 0,
    projection: {id: 'routes', definition: {id: 'routes', extractor: 'nestjs-routes', renderer: 'api', inputs}},
    repository: {mode: 'materialized', root, revision: {kind: 'commit', ref: 'HEAD', commit: 'fixture', dirty: false}},
    capabilities: {trusted: false, network: false},
  }
  const run = spawnSync(process.execPath, [...process.execArgv, runner], {input: JSON.stringify(request), encoding: 'utf8'})
  const goldens = path.join(fixtures, 'goldens')
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the helper's output, which the goldens check
  const document = JSON.parse(run.stdout) as {
    failure?: {summary: string; first?: {message: string; path?: string}}
    warnings?: unknown
  }
  if (document.failure) {
    const {summary, first} = document.failure
    const stop = /[.!?:]$/u.test(summary) ? '' : '.'
    const located = first?.path === undefined ? first?.message : `${first.path}: ${first.message}`
    assert.equal(`${summary}${stop} First: ${located}\n`, readFileSync(path.join(goldens, `${name}.txt`), 'utf8'), name)
  } else {
    const {warnings: _warnings, ...output} = document
    assert.equal(`${JSON.stringify(sorted(output), null, 2)}\n`, readFileSync(path.join(goldens, `${name}.json`), 'utf8'), name)
  }
  const file = path.join(goldens, `${name}.diagnostics.txt`)
  const logged = diagnostics(run.stderr)
  if (logged || existsSync(file)) assert.equal(logged, readFileSync(file, 'utf8'), `${name} diagnostics`)
}

const HELPERS: Record<string, string> = {
  'src/main.ts':
    "import { NestFactory as Factory } from '@nestjs/core';\nimport { configure } from './setup';\n\nconst app = await Factory.create(AppModule);\nconfigure(app);\n",
  'src/setup.ts': "export function configure(app) {\n  app.setGlobalPrefix('api');\n  app.enableVersioning();\n}\n",
  'src/app.module.ts':
    "import { Module } from '@nestjs/common';\nimport * as core from '@nestjs/core';\nimport { RouterModule as Router } from '@nestjs/core';\n\n@Module({ imports: [Router.register([{ path: 'admin', module: AdminModule }]), core.RouterModule.register([{ path: 'ops', module: OpsModule }])] })\nexport class AppModule {}\n\n@Module({ controllers: [UsersController] })\nexport class AdminModule {}\n\n@Module({ controllers: [HealthController] })\nexport class OpsModule {}\n",
  'src/users.controller.ts':
    // eslint-disable-next-line no-template-curly-in-string -- TypeScript source, whose template literal the scanner reads
    "import {} {x} from '@nestjs/common';\nimport { Controller, Get } from '@nestjs/common';\n\n@Controller('users')\nexport class UsersController {\n  @Get()\n  list() {\n    if (true) /}/.test('x');\n  }\n\n  @Get(':id')\n  one() {}\n}\n\n@Controller('health')\nexport class HealthController {\n  @Get()\n  check() {\n    return `${/`/.test('x')}`;\n  }\n}\n",
  'src/options.controller.ts':
    "import { Controller, Get } from '@nestjs/common';\nimport { options } from './options';\n\n@Controller({ ...options })\nexport class SpreadController {\n  @Get()\n  a() {}\n}\n\n@Controller({ path: 'safe', ...options })\nexport class SafeController {\n  @Get()\n  b() {}\n}\n\nabstract class Base {\n  @Get('x')\n  foo() {}\n\n  @Get('y')\n  bar() {}\n}\n\nclass Middle extends Base {\n  foo() {}\n}\n\n@Controller('c')\nexport class LeafController extends Middle {}\n",
  'src/page.controller.tsx':
    "import { Controller, Get } from '@nestjs/common';\n\n@Controller('page')\nexport class PageController {\n  @Get()\n  render() {\n    return <main />;\n  }\n}\n",
}

const COMPUTED: Record<string, string> = {
  'src/main.ts':
    "import { NestFactory } from '@nestjs/core';\n\nconst app = await NestFactory.create(AppModule);\napp.setGlobalPrefix(process.env.PREFIX ?? 'api');\n",
  'src/orders.controller.ts':
    "import { Controller, Get } from '@nestjs/common';\n\n@Controller('orders')\nexport class OrdersController {\n  @Get()\n  list() {}\n}\n",
}

const OUTSIDE: Record<string, string> = {
  'apps/api/src/main.ts': "import { NestFactory } from '@nestjs/core';\nconst app = await NestFactory.create(ApiModule);\n",
  'apps/api/src/orders.controller.ts':
    "import { Controller, Get } from '@nestjs/common';\n@Controller('orders')\nexport class OrdersController {\n  @Get()\n  list() {}\n}\n",
  'apps/admin/src/main.ts':
    "import { NestFactory } from '@nestjs/core';\nconst app = await NestFactory.create(AdminModule);\napp.setGlobalPrefix('admin');\n",
  'apps/admin/src/users.controller.ts':
    "import { Controller, Get } from '@nestjs/common';\n@Controller('users')\nexport class UsersController {\n  @Get()\n  list() {}\n}\n",
  'libs/shared/src/setup.ts':
    "export function configure(app) {\n  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });\n}\n",
}

test("nestjs-routes' output is pinned", () => {
  for (const revision of ['v1', 'v2']) check(`orders-${revision}`, written({}, path.join(fixtures, 'orders', revision)), {})
  const orders = written({}, path.join(fixtures, 'orders/v2'))
  check('prefix-input', orders, {globalPrefix: 'internal'})
  check('prefix-none', orders, {globalPrefix: ''})
  check('prefix-not-text', orders, {globalPrefix: 7})

  const monorepo = written(
    {
      'node_modules/@nestjs/core/router/dummy.controller.ts':
        "import { Controller } from '@nestjs/common';\n@Controller('dependency')\nexport class DependencyController {}\n",
    },
    path.join(fixtures, 'monorepo'),
  )
  check('monorepo', monorepo, {})
  check('monorepo-prefix-input', monorepo, {globalPrefix: 'edge'})
  check('selected', monorepo, {sources: ['apps/admin/src', 'apps/missing', 'libs/**/*.controller.ts']})
  check('selected-missing', monorepo, {sources: 'apps/missing'})
  check('selected-none', monorepo, {sources: []})
  check('selected-not-typescript', monorepo, {sources: 'package.json'})

  // Configuration in a helper without NestJS's name in it, read through aliases; options a spread may set; a handler an
  // intermediate class overrides without a decorator; a regular expression after a control head; a malformed import; a
  // controller in TSX.
  check('helpers', written(HELPERS), {})

  // Configuration the source doesn't show: every route depending on it is unresolved, until an input says it.
  const computed = written(COMPUTED)
  check('computed', computed, {})
  check('computed-input', computed, {globalPrefix: 'api'})
  write(
    computed,
    'src/app.module.ts',
    "import { Module } from '@nestjs/common';\nimport { RouterModule } from '@nestjs/core';\n@Module({ imports: [RouterModule.register(routes)], controllers: [OrdersController] })\nexport class AppModule {}\n",
  )
  check('computed-modules', computed, {globalPrefix: 'api'})

  // A configuration call outside every application's directory may configure any of them.
  check('outside', written(OUTSIDE), {})

  check('absent', written({'README.md': 'No application yet\n', 'src/main.ts': "console.log('not yet')\n"}), {})
})
