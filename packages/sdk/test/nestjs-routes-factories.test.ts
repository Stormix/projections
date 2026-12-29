// The factories and helpers work as their inputs do: they reject what the definition's inputs reject, and read the
// global prefix as `inputs.globalPrefix` is read.
import assert from 'node:assert/strict'
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {after, test} from 'node:test'
import {extraction, Request} from '@githubnext/projections-sdk/extractor'
import {type FixtureOptions, fixtureRequest, isolated} from '@githubnext/projections-sdk/extractor/testing'
import {
  applications,
  controllersStage,
  defaults,
  entitiesStage,
  extract,
  files,
  globalPrefix,
  NESTJS_ROUTES,
  nestPackages,
  options,
  type Options,
  Pipeline,
  type Routing,
  RoutesFailure,
  routesStage,
  scanStage,
  select,
  valuesStage,
} from '@githubnext/projections-sdk/extractors/nestjs-routes'

const directories: string[] = []
after(() => {
  for (const directory of directories) rmSync(directory, {recursive: true, force: true})
})

/** A fresh directory holding `files`, removed after the tests. */
function written(contents: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'projections-nestjs-routes-'))
  directories.push(root)
  for (const [file, text] of Object.entries(contents)) {
    mkdirSync(path.dirname(path.join(root, file)), {recursive: true})
    writeFileSync(path.join(root, file), text)
  }
  return root
}

/** Drops a warning: these tests check extractions. */
function ignore(): void {
  // Nothing to keep.
}

/** The extraction `compose` makes of `root`, whose definition's inputs are `inputs`. */
const run = (root: string, compose: (given: Options) => Pipeline<Routing>, inputs: NonNullable<FixtureOptions['inputs']> = {}) =>
  isolated(async () => extraction(await extract(fixtureRequest(root, {id: 'routes', inputs}), compose, {warn: ignore})))

/** The built-in's stages, made by hand. */
function byHand(sources: readonly string[] | undefined, prefix: string | undefined): Pipeline<Routing> {
  return new Pipeline([
    files(sources),
    scanStage(),
    controllersStage(nestPackages()),
    valuesStage(),
    applications(prefix, nestPackages()),
    routesStage(),
    entitiesStage(),
  ])
}

/** What `body` throws, which must be a `RoutesFailure`. */
async function failure(body: () => unknown): Promise<RoutesFailure> {
  try {
    await body()
  } catch (error) {
    let cause: unknown = error
    while (cause instanceof Error && !(cause instanceof RoutesFailure)) cause = cause.cause
    assert.ok(cause instanceof RoutesFailure, String(error))
    return cause
  }
  throw new Error('nothing thrown')
}

const CONTROLLER =
  "import { Controller, Get } from '@nestjs/common';\n\n@Controller('orders')\nexport class OrdersController {\n  @Get()\n  list() {}\n}\n"

test('the files stage and select reject what inputs.sources rejects', async () => {
  const root = written({})
  for (const [given, inputs] of [
    [[], {sources: []}],
    [[''], {sources: ''}],
    [[' '], {sources: ' '}],
    [['src', 'a\0b'], {sources: ['src', 'a\0b']}],
  ] as const) {
    const input = await failure(() => options({inputs}))
    const stage = await failure(() => run(root, () => byHand(given, undefined)))
    assert.equal(stage.message, input.message, JSON.stringify(inputs))
    const helper = await failure(() => select(fixtureRequest(root), given))
    assert.equal(helper.message, input.message, JSON.stringify(inputs))
  }
  // Its summary is the built-in's own words; what's wrong with the input is its first error.
  const read = await failure(() => options({inputs: {sources: []}}))
  assert.equal(
    read.summary,
    'inputs.sources names nothing: name at least one file, folder or glob, or leave it out to find the controllers',
  )
  assert.deepEqual(read.first, {message: 'inputs.sources must name at least one file, folder or glob'})
})

test('the applications stage reads its prefix as inputs.globalPrefix is', async () => {
  const root = written({'src/orders.controller.ts': CONTROLLER})
  for (const prefix of ['api', '', '/']) {
    const builtIn = await run(root, () => defaults({globalPrefix: prefix}))
    assert.deepEqual(await run(root, () => byHand(undefined, prefix)), builtIn, JSON.stringify(prefix))
  }
  assert.equal(globalPrefix('//'), null)
  assert.equal(globalPrefix('api'), 'api')
  assert.equal(globalPrefix(undefined), undefined)
})

test("the files stage's selection decides presence as inputs.sources does", async () => {
  const root = written({'src/main.ts': 'export const port = 3000;\n'})
  const declared = await run(root, defaults, {sources: ['src']})
  assert.deepEqual(await run(root, () => defaults({sources: ['src']})), declared)
  // And a pipeline that discovers the files decides presence as a definition without sources does.
  const discovered = await run(root, () => defaults({}), {sources: ['src']})
  assert.deepEqual(discovered, await run(root, defaults))
})

test('a selection of ./ is the project, as . is', async () => {
  const root = written({'src/orders.controller.ts': CONTROLLER})
  const project = await run(root, defaults, {sources: '.'})
  assert.deepEqual(
    project.entities.map(entity => entity.id),
    ['route:/orders GET'],
  )
  assert.deepEqual(await run(root, defaults, {sources: './'}), project)
  assert.deepEqual(await run(root, defaults, {sources: ['./', 'src']}), project)
  // A nested project with no file yet is still a folder: nothing is read, and nothing fails.
  const empty = written({'web/index.ts': 'export {}\n'})
  mkdirSync(path.join(empty, 'api'))
  for (const sources of ['.', './']) {
    const nothing = await isolated(async () =>
      extraction(
        await extract(
          new Request({
            protocolVersion: 0,
            projection: {id: 'routes', definition: {id: 'routes', extractor: 'nestjs-routes', renderer: 'api', inputs: {sources}}},
            repository: {
              mode: 'materialized',
              root: empty,
              project: 'api',
              revision: {kind: 'commit', ref: 'HEAD', commit: 'c', dirty: false},
            },
            capabilities: {trusted: false, network: false},
          }),
          defaults,
          {warn: ignore},
        ),
      ),
    )
    assert.deepEqual(nothing.entities, [], sources)
  }
  // Slashes alone name no folder of the project: nothing is read, though the project is there.
  for (const sources of ['/', '//']) {
    const nothing = await run(root, defaults, {sources})
    assert.deepEqual(nothing.entities, [], sources)
    assert.equal(nothing.presence, 'present', sources)
  }
})

test('a selection with . or .. segments is read lexically, out of the project but not the repository', async () => {
  const root = written({'api/src/orders.controller.ts': CONTROLLER, 'libs/shared.controller.ts': CONTROLLER.replaceAll('orders', 'shared')})
  const nested = (sources: string | string[]) =>
    isolated(async () =>
      extraction(
        await extract(
          new Request({
            protocolVersion: 0,
            projection: {id: 'routes', definition: {id: 'routes', extractor: 'nestjs-routes', renderer: 'api', inputs: {sources}}},
            repository: {mode: 'materialized', root, project: 'api', revision: {kind: 'commit', ref: 'HEAD', commit: 'c', dirty: false}},
            capabilities: {trusted: false, network: false},
          }),
          defaults,
          {warn: ignore},
        ),
      ),
    )
  const ids = async (sources: string | string[]) => (await nested(sources)).entities.map(entity => entity.id)
  assert.deepEqual(await ids('src/./orders.controller.ts'), ['route:/orders GET'])
  assert.deepEqual(await ids('src/x/../orders.controller.ts'), ['route:/orders GET'])
  assert.deepEqual(await ids(['src', '../libs']), ['route:/orders GET'])
  assert.deepEqual(await ids('../libs/shared.controller.ts'), ['route:/shared GET'])
  const missing = await nested('src/./gone.ts')
  assert.equal(missing.presence, 'absent')
  assert.deepEqual(missing.missingInputs, ['src/./gone.ts'])
  // A file the declared scope's globs cover, which this revision doesn't have, is absent, as an anchor there is.
  const scoped = await isolated(async () =>
    extraction(
      await extract(
        new Request({
          protocolVersion: 0,
          projection: {
            id: 'routes',
            definition: {id: 'routes', extractor: 'nestjs-routes', renderer: 'api', inputs: {sources: 'src/./gone.ts'}},
          },
          repository: {
            mode: 'materialized',
            root,
            project: 'api',
            scope: ['api/src/orders.controller.ts'],
            declaredScope: ['api/src/**/*.ts'],
            revision: {kind: 'commit', ref: 'HEAD', commit: 'c', dirty: false},
          },
          capabilities: {trusted: false, network: false},
        }),
        defaults,
        {warn: ignore},
      ),
    ),
  )
  assert.equal(scoped.presence, 'absent')
  assert.deepEqual(scoped.missingInputs, ['src/./gone.ts'])
  // Out of the repository, it fails as an anchor out of the project does.
  const refused = await failure(() => nested('../../outside'))
  assert.match(refused.message, /The anchor "\.\.\/\.\.\/outside" isn't within the project/u)
})

test('the controllers and applications stages read Nest from the packages they were made with', async () => {
  const root = written({
    'src/reports.controller.ts':
      "import { Controller, Get } from '../common/nest';\n\n@Controller('reports')\nexport class ReportsController {\n  @Get(':id')\n  show() {}\n}\n",
  })
  const packages = [...nestPackages(), '../common/nest']
  const routes = (extracted: Awaited<ReturnType<typeof run>>) =>
    extracted.entities.filter(entity => entity.kind === 'route').map(entity => entity.id)
  assert.deepEqual(routes(await run(root, defaults)), [])
  const made = new Pipeline<Routing>([
    files(),
    scanStage(),
    controllersStage(packages),
    valuesStage(),
    applications(undefined, packages),
    routesStage(),
    entitiesStage(),
  ])
  const byHandRoutes = routes(await run(root, () => made))
  assert.deepEqual(byHandRoutes, ['route:/reports/:id GET'])
  const replaced = await run(root, given =>
    defaults(given)
      .replace(NESTJS_ROUTES.CONTROLLERS, controllersStage(packages))
      .replace(NESTJS_ROUTES.APPLICATIONS, applications(given.globalPrefix, packages)),
  )
  assert.deepEqual(routes(replaced), byHandRoutes)
})
