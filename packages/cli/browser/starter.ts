// Shared by the starter renderer specs: one scaffolded, installed and built
// renderer per worker, and its development server.
import {execFileSync, spawn} from 'node:child_process'
import {existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import type {CheckId} from '@githubnext/projections-renderer-testing/playwright'
import {checked, cliPath, isRecord} from './support.js'

// `projections init --renderer custom` scaffolds the renderer package every
// custom renderer starts from. Built the way an author builds it (npm install,
// npm run build), it must pass the checks every built-in renderer is held to.
// It installs @githubnext/projections-sdk from this workspace's npm pack tarball
// (build it first: npm run build), as a renderer built from a submodule does.
const cli = cliPath()
const workspace = resolve(import.meta.dirname, '../../..')
const packages = mkdtempSync(join(tmpdir(), 'projections-packages-'))
// The npm that runs these tests, so they work whatever is on PATH.
const npmCli = process.env.npm_execpath
const npm = (args: string[], cwd: string, env = process.env) =>
  npmCli
    ? execFileSync(process.execPath, [npmCli, ...args], {cwd, env, stdio: 'pipe'})
    : execFileSync('npm', args, {cwd, env, stdio: 'pipe'})
// The scaffold installs outside the workspace, with the workspace's registry (the committed .npmrc, or CI's
// npm_config_registry) rather than npm's default. npm retries a request that fails on the network or with a 5xx, never
// a missing version; a few more times here.
const registry = {
  ...process.env,
  npm_config_registry: npm(['config', 'get', 'registry'], workspace).toString().trim(),
  npm_config_fetch_retries: process.env.npm_config_fetch_retries ?? '5',
}
npm(['pack', '--workspace', 'packages/sdk', '--pack-destination', packages], workspace)
// The long path: Vite's development server refuses a Windows 8.3 short name (RUNNER~1 in a runner's temporary
// directory).
export const repository = realpathSync.native(mkdtempSync(join(tmpdir(), 'projections-starter-')))
execFileSync('git', ['init', '-q'], {cwd: repository})
execFileSync(cli, ['init', 'service-map', '--language', 'node', '--renderer', 'custom'], {
  cwd: repository,
  env: {...process.env, PROJECTIONS_RENDERER_PACKAGES: packages},
})
export const renderer = join(repository, '.github/projections/service-map/renderer')
// With the versions this workspace's lockfile installed rather than whatever the registry newly lists for the
// scaffold's ranges (a release its mirror hasn't caught up with fails the install: `ETARGET No matching version`).
// JSON read as plain records, checked where it matters.
const readJson = (path: string) => checked(JSON.parse(readFileSync(path, 'utf8')), isRecord, path)
const scaffold = readJson(join(renderer, 'package.json'))
for (const field of ['dependencies', 'devDependencies'] as const) {
  const ranges = scaffold[field]
  if (typeof ranges !== 'object' || ranges === null) continue
  for (const [name, range] of Object.entries(ranges)) {
    const installed = join(workspace, 'node_modules', name, 'package.json')
    if (typeof range !== 'string' || !/^[\^~]?\d/u.test(range) || !existsSync(installed)) continue
    const version = String(readJson(installed).version)
    if (version.split('.')[0] !== range.replace(/^[\^~]/u, '').split('.')[0]) {
      throw new Error(`The scaffold asks for ${name}@${range}, but this workspace installs ${version}`)
    }
    Reflect.set(ranges, name, version)
  }
}
writeFileSync(join(renderer, 'package.json'), `${JSON.stringify(scaffold, null, 2)}\n`)
// Two more scenarios, for these specs only: a `data.label` changes under a title that stays, and a title changes over a
// `data.label` that stays; and a card with more fields than it lists, one of them changed.
const scenarios = readJson(join(renderer, 'scenarios.json'))
if (!Array.isArray(scenarios.scenarios)) throw new TypeError('The scaffold has no scenarios')
const labelled = (save: string, store: string, saveData: string, storeData: string) => ({
  protocolVersion: 0,
  schema: 'graph/v0',
  entities: [
    {id: 'action:save', kind: 'action', label: save, data: {label: saveData}},
    {id: 'action:store', kind: 'action', label: store, data: {label: storeData}},
  ],
  relationships: [{id: 'calls:save->store', kind: 'calls', from: 'action:save', to: 'action:store'}],
})
scenarios.scenarios.push({
  id: 'labels',
  title: 'A data field named label',
  before: labelled('Save', 'Store', 'Save file', 'Keep'),
  after: labelled('Save', 'Persist', 'Save as', 'Keep'),
})
const fielded = (zone: string) => ({
  protocolVersion: 0,
  schema: 'graph/v0',
  entities: [
    {
      id: 'service:gateway',
      kind: 'service',
      label: 'Gateway',
      data: {owner: 'edge', language: 'go', port: 8080, protocol: 'http', replicas: 3, runtime: 'linux', tier: 'one', zone},
    },
  ],
  relationships: [],
})
scenarios.scenarios.push({id: 'fields', title: 'A card with many fields', before: fielded('east'), after: fielded('west')})
// And a model as large as a real one, 98 entities and 230 relationships (an SDK's resources by service, and the
// customizations injected into them), with one customization added: its cards hold more elements than the kit's scope
// glide measures one by one, and switching between Changes and All must still move them.
const resourceCounts = {
  cloudformation: 4,
  cloudwatch: 4,
  dynamodb: 2,
  ec2: 20,
  glacier: 7,
  iam: 16,
  opsworks: 3,
  s3: 14,
  sns: 4,
  sqs: 2,
  lambda: 1,
}
const modelEntities: Record<string, unknown>[] = []
const modelRelationships: Record<string, unknown>[] = []
const resourceId = (service: string, index: number) => `resource:${service}.Resource${index}`
for (const [service, count] of Object.entries(resourceCounts)) {
  modelEntities.push({
    id: `service:${service}`,
    kind: 'service',
    label: service,
    data: {apiVersion: '2016-04-01', actions: ['Create', 'Delete']},
  })
  for (let index = 0; index < count; index += 1) {
    const id = resourceId(service, index)
    const actions = ['Load', 'Delete', 'Tag', 'Untag', 'Reboot', 'Stop', 'Start', 'Wait', 'Copy'].slice(0, 3 + (index % 7))
    modelEntities.push({
      id,
      kind: 'resource',
      label: `${service} resource ${index}`,
      data: {identifiers: ['Id'], actions, shape: `Shape${index}`},
    })
    modelRelationships.push({id: `collection:${id}`, kind: 'collection', from: `service:${service}`, to: id})
    modelRelationships.push({id: `has:${id}`, kind: 'has', from: `service:${service}`, to: id})
    if (index > 0) modelRelationships.push({id: `sub-resource:${id}`, kind: 'sub-resource', from: resourceId(service, index - 1), to: id})
  }
}
const customization = (name: string, into: string) =>
  [
    {id: `customization:${name}`, kind: 'customization', label: name, data: {event: `creating-resource-class.${into}`}},
    {id: `injects:${name}`, kind: 'injects into', from: `customization:${name}`, to: into},
  ] as const
const customizations = [
  ['inject_create_tags', resourceId('ec2', 1)],
  ['inject_s3_transfer', resourceId('s3', 1)],
  ['inject_bucket_methods', resourceId('s3', 2)],
  ['inject_object_methods', resourceId('s3', 3)],
  ['inject_object_summary', resourceId('s3', 4)],
  ['inject_load_object', resourceId('s3', 5)],
  ['inject_upload', resourceId('s3', 6)],
  ['inject_conditions', resourceId('dynamodb', 0)],
  ['inject_batch_writer', resourceId('dynamodb', 1)],
] as const
for (const [name, into] of customizations) {
  const [entity, relationship] = customization(name, into)
  modelEntities.push(entity)
  modelRelationships.push(relationship)
}
const model = (entities: Record<string, unknown>[], relationships: Record<string, unknown>[]) => ({
  protocolVersion: 0,
  schema: 'graph/v0',
  entities,
  relationships,
})
const [added, injection] = customization('inject_delete_tags', resourceId('ec2', 0))
const large = 'large'
scenarios.scenarios.push({
  id: large,
  title: 'A customization added to a large model',
  before: model(modelEntities, modelRelationships),
  after: model([...modelEntities, added], [...modelRelationships, injection]),
})
writeFileSync(join(renderer, 'scenarios.json'), `${JSON.stringify(scenarios, null, 2)}\n`)

/**
 * The checks a scenario of the starter's runs: every one, but the large model's only switching scope, what it is here
 * for, as every check on a page that large would take minutes.
 */
export function scenarioChecks(key: string): {checks?: CheckId[]} {
  return key === `renderer/${large}` ? {checks: ['scope-switch']} : {}
}
npm(['install', '--no-audit', '--no-fund'], renderer, registry)
npm(['run', 'build'], renderer)

// `npm run dev`: Vite's development server, which the Inspector prefers while it runs.
const vite = spawn(process.execPath, [join(renderer, 'node_modules/vite/bin/vite.js'), '--port', '0'], {cwd: renderer, stdio: 'ignore'})
process.once('exit', () => {
  vite.kill()
})
export const record = join(renderer, 'node_modules/.projections/renderer-dev-server.json')
for (let waited = 0; !existsSync(record); waited += 100) {
  if (waited > 30_000) throw new Error('The renderer development server did not start')
  await new Promise(done => {
    setTimeout(done, 100)
  })
}
