import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createNativeEngine} from '@githubnext/projections-engine/native'
import {comparisonModel, extractionModel, refinedNouns} from '@githubnext/projections-renderer-kit'
import {summaryCountText, summaryItems} from '@githubnext/projections-renderer-sdk/presentation'
import {badgeIconNames} from '@githubnext/projections-renderer-sdk/protocol'
import {dependencyFacts, dependencyNouns} from '../node_modules/.cache/test/dependencies/facts.js'
import {versionBump, versionStatus} from '../node_modules/.cache/test/dependencies/versions.js'
import {rootChanges} from '../node_modules/.cache/test/dependencies/project-data.js'
import {packageFields} from '../node_modules/.cache/test/dependencies/package-fields.js'
import {actionPart, attributeChanges, infrastructureStatus, presentsPlan} from '../node_modules/.cache/test/infrastructure/resources.js'
import {infrastructureFacts, planFacts} from '../node_modules/.cache/test/infrastructure/facts.js'
import {declaredNouns} from '../node_modules/.cache/test/declared-nouns.js'
import {graphNounsOf} from '../node_modules/.cache/test/summary-nouns.js'

const engine = createNativeEngine()
const fixture = name => JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), 'utf8'))
const compare = async (before, after) => comparisonModel(before, after, await engine.compare(before, after))
/** Facts as the host's summary bar words them. */
const words = facts => facts.map(fact => summaryCountText(fact.count, fact.noun))
/** The summary bar's counts of one extraction on `renderer`, in its words: its static nouns, refined for the document. */
const counted = (renderer, extraction) => {
  const nouns = refinedNouns(declaredNouns, graphNounsOf({model: extractionModel(extraction), rendererName: renderer}))
  return summaryItems({mode: 'extraction', extraction}, nouns).map(item => summaryCountText(item.count, item.noun, undefined, item.kind))
}
const named = (id, kind) => ({id, kind, label: id})
const relate = (kind, from, to) => ({id: `${kind}:${from}>${to}`, kind, from, to})

test("a project's own changes are lines on its card: the toolchain its lockfile pins, not where it is", () => {
  const scenario = JSON.parse(readFileSync(new URL('../scenarios.json', import.meta.url), 'utf8')).scenarios.find(
    item => item.id === 'bundler-ruby-update',
  )
  const root = side => scenario[side].entities.find(entity => entity.id === 'project-root')
  const row = (before, after) => ({id: before.id, status: 'modified', before, after})
  assert.deepEqual(rootChanges(row(root('before'), root('after'))), [{key: 'ruby', before: '3.4.4p34', after: '3.4.13'}])
  // Go's toolchain, and a list that gains a member.
  const module = data => ({id: 'project-root', kind: 'project', label: 'example.com/tool', data: {path: '.', ...data}})
  assert.deepEqual(
    rootChanges(row(module({go: '1.22', tools: ['a']}), module({go: '1.24', tools: ['a', 'b']}))).map(line => line.key),
    ['go', 'tools'],
  )
  // Where it is isn't a change about it, and its own version (a workspace member's, a Mix app's) is its detail line.
  assert.equal(rootChanges(row(module({path: '.'}), module({path: 'cmd'}))), undefined)
  const member = version => ({id: 'workspace:api', kind: 'package', label: '@shop/api', data: {workspaceMember: true, version}})
  assert.equal(rootChanges(row(member('1.4.0'), member('1.5.0'))), undefined)
  const gem = version => ({id: 'package:rack', kind: 'package', label: 'rack', data: {version}})
  assert.equal(rootChanges(row(gem('3.1.13'), gem('3.1.14'))), undefined)
})

test('a version change names the part that moved', () => {
  assert.equal(versionBump('4.21.2', '5.1.0'), 'major')
  assert.equal(versionBump('^18.2.0', '^18.3.1'), 'minor')
  assert.equal(versionBump('1.2.3', '1.2.4'), 'patch')
  assert.equal(versionBump('1.0.0.0', '1.0.0.1'), 'patch')
  assert.equal(versionBump('2.0.0-rc.1', '2.0.0'), 'prerelease')
  assert.equal(versionBump('main', 'next'), undefined)
  const change = (before, after) => ({
    id: 'p',
    status: 'modified',
    before: {id: 'p', kind: 'package', label: 'p', data: {version: before}},
    after: {id: 'p', kind: 'package', label: 'p', data: {version: after}},
  })
  assert.deepEqual(
    versionStatus(change('4.21.2', '5.1.0'))?.map(part => part.label),
    ['Major upgrade'],
  )
  assert.deepEqual(
    versionStatus(change('1.2.4', '1.2.3'))?.map(part => part.label),
    ['Patch downgrade'],
  )
})

test("the express 5 facts count packages upgraded by bump, in the cards' words, and the direct dependencies changed", async () => {
  const model = await compare(fixture('npm-workspace-v1'), fixture('npm-workspace-v2'))
  const facts = dependencyFacts(model)
  assert.deepEqual(words(facts), ['18 major upgrades', '6 minor upgrades', '4 patch upgrades', '5 direct dependencies changed'])
  assert.deepEqual(
    facts.map(fact => fact.icon),
    ['upgraded', 'upgraded', 'upgraded', undefined],
  )
  // Each fact filters to its packages, the comparison's own changed rows, and the bumps match the cards' words.
  for (const fact of facts.slice(0, 3)) {
    for (const id of fact.ids) {
      const row = model.entities.find(item => item.id === id)
      assert.equal(versionStatus(row, {bump: true})[0].label.toLowerCase(), fact.noun.singular)
    }
  }
  // Packages added and removed are the bar's kind counts, not facts.
  const packages = model.entities.filter(row => row.status === 'modified' && !(row.after ?? row.before).data?.workspaceMember)
  assert.equal(
    packages.length,
    facts.slice(0, 3).reduce((sum, fact) => sum + fact.count, 0),
  )
})

test('workspaces added and dependencies rewired between existing workspaces are kind counts; nothing else is a fact', async () => {
  const workspace = (name, version = '1.0.0') => ({
    id: `workspace:@demo/${name}`,
    kind: 'package',
    label: `@demo/${name}`,
    data: {path: `packages/${name}`, version, workspaceMember: true},
  })
  const dependency = (from, to) => ({
    id: `dependency:["@demo/${from}","dependencies","@demo/${to}"]`,
    kind: 'dependencies',
    label: '1.0.0',
    from: `workspace:@demo/${from}`,
    to: `workspace:@demo/${to}`,
    data: {type: 'dependencies', version: '1.0.0'},
  })
  const extraction = (entities, relationships) => ({protocolVersion: 0, schema: 'graph/v0', entities, relationships})
  const before = extraction(
    [workspace('shared'), workspace('api'), workspace('web')],
    [dependency('api', 'shared'), dependency('web', 'api'), dependency('web', 'shared')],
  )
  const after = extraction(
    [workspace('shared'), workspace('api'), workspace('web'), workspace('auth'), workspace('billing')],
    [
      dependency('api', 'shared'),
      dependency('api', 'auth'),
      dependency('auth', 'shared'),
      dependency('web', 'api'),
      dependency('web', 'billing'),
      dependency('billing', 'api'),
    ],
  )
  const model = await compare(before, after)
  assert.deepEqual(dependencyFacts(model), [])
  const comparison = await engine.compare(before, after)
  const items = summaryItems({mode: 'comparison', before, after, comparison}, dependencyNouns(model))
  assert.deepEqual(
    items.map(item => [item.noun.plural, item.count, item.added ?? 0, item.removed ?? 0]),
    [
      ['workspaces', 5, 2, 0],
      ['dependencies', 6, 4, 1],
    ],
  )
  assert.deepEqual(dependencyFacts(await compare(before, before)), [])
})

test('the react update and NuGet facts', async () => {
  assert.deepEqual(words(dependencyFacts(await compare(fixture('npm-workspace-v2'), fixture('npm-workspace-v3')))), [
    '3 minor upgrades',
    '3 direct dependencies changed',
  ])
  const nuget = dependencyFacts(await compare(fixture('nuget-before'), fixture('nuget-after')))
  assert.deepEqual(words(nuget), ['4 major upgrades', '1 minor upgrade', '1 minor downgrade', '8 direct dependencies changed'])
  assert.deepEqual(
    nuget.map(fact => fact.icon),
    ['upgraded', 'upgraded', 'downgraded', undefined],
  )
})

test('the terraform plan facts are the planned actions of each resource, filtering to them', async () => {
  const model = await compare(fixture('terraform-before'), fixture('terraform-after'))
  const plan = planFacts(model)
  assert.deepEqual(words(plan), ['2 to add', '3 to change', '1 to replace', '1 to destroy', '1 to move'])
  assert.deepEqual(
    plan.map(fact => fact.icon),
    ['added', 'modified', 'replace', 'removed', 'moved'],
  )
  // Each word is the card's own status word for that resource.
  const statuses = model.entities.flatMap(row => infrastructureStatus(row).map(part => part.label))
  assert.equal(statuses.filter(label => label === 'Create').length, 2)
  assert.equal(statuses.filter(label => label === 'Destroy').length, 1)
  assert.equal(statuses.filter(label => label === 'Replace').length, 1)
  assert.deepEqual(
    plan.find(fact => fact.id === 'to-destroy').ids,
    model.entities
      .filter(row => row.status === 'removed' && (row.before.kind === 'resource' || row.before.kind === 'data-source'))
      .map(row => row.id),
  )
  // One revision's plan counts each resource's own pending action, as the plan's summary line does.
  const after = fixture('terraform-after')
  const single = planFacts(extractionModel(after))
  const pending = after.entities.filter(entity => entity.data?.action && entity.data.action !== 'no-op' && entity.kind !== 'module')
  assert.ok(single.length > 0)
  assert.equal(
    single.reduce((sum, fact) => sum + fact.count, 0),
    pending.length,
  )
})

test('what terraform modules declare is no plan: no plan facts, and changes to code keep their plain words', async () => {
  const model = await compare(fixture('terraform-modules-before'), fixture('terraform-modules-after'))
  assert.equal(presentsPlan(model), false)
  assert.deepEqual(infrastructureFacts(model), [])
  assert.equal(presentsPlan(extractionModel(fixture('terraform-modules-after'))), false)
  // A plan keeps its facts.
  const plan = await compare(fixture('terraform-before'), fixture('terraform-after'))
  assert.equal(presentsPlan(plan), true)
  assert.deepEqual(words(infrastructureFacts(plan)), words(planFacts(plan)))
  // An edited resource's changed arguments are its expressions, before and after.
  const eip = model.entities.find(row => row.id === 'aws_eip.nat')
  assert.deepEqual(attributeChanges(eip), [
    {key: 'count', before: 'var.enable_nat_gateway ? 1 : 0', after: 'local.nat_gateway_count', dataField: 'values'},
  ])
})

test("a CRD bound past JavaScript's range shows exactly, as its number, never its exactNumber key", async () => {
  const model = await compare(fixture('crd-int64-before'), fixture('crd-int64-after'))
  const crd = model.entities.find(row => row.id === 'apiextensions.k8s.io/CustomResourceDefinition:jobs.queue.example.com')
  const schema = 'spec.versions[v1alpha1].schema.openAPIV3Schema.properties'
  assert.deepEqual(attributeChanges(crd), [
    {key: `${schema}.priority.maximum`, before: '1000', after: '9223372036854775807', dataField: 'values'},
    {key: `${schema}.timeoutSeconds.maximum`, before: '3600', after: '86400', dataField: 'values'},
  ])
})

test("a resource's own top-level data fields show when they change, never the plan's own", async () => {
  const model = await compare(fixture('route-gates-before'), fixture('route-gates-after'))
  const route = model.entities.find(row => row.id === 'aws_route.public_internet_gateway')
  assert.deepEqual(attributeChanges(route), [
    {key: 'count', before: 'var.create_igw ? 1 : 0', after: 'local.create_public_subnets && var.create_igw ? 1 : 0'},
  ])
  // Plan fields are said by the card's status words, and its address by its label and Moved word; values come first,
  // then the resource's other fields.
  const resource = (data, action) => ({id: 'r', kind: 'resource', label: 'r', data: {...data, ...(action ? {action} : {})}})
  const row = {
    id: 'r',
    status: 'modified',
    before: resource({values: {size: 1}, version: '1.0', replaceReason: 'a', address: 'a.r'}, 'update'),
    after: resource({values: {size: 2}, version: '1.1', replaceReason: 'b', address: 'b.r'}, 'replace'),
  }
  assert.deepEqual(attributeChanges(row), [
    {key: 'size', before: '1', after: '2', dataField: 'values'},
    {key: 'version', before: '1.0', after: '1.1'},
  ])
  // A module version bump: terraform-modules copies values.version to data.version, unquoted; its change shows once.
  const module = version => ({
    id: 'm',
    kind: 'module',
    label: 'm',
    data: {source: 'org/vpc/aws', version, values: {source: '"org/vpc/aws"', version: `"${version}"`}},
  })
  assert.deepEqual(attributeChanges({id: 'm', status: 'modified', before: module('5.0'), after: module('5.1')}), [
    {key: 'version', before: '"5.0"', after: '"5.1"', dataField: 'values'},
  ])
})

test('every planned action is a badge and a word, as the change kinds are', () => {
  const actions = ['create', 'delete', 'replace', 'update', 'deploy', 'read', 'import', 'forget']
  const parts = actions.map(action => actionPart(action))
  assert.deepEqual(
    parts.map(part => part.label),
    ['Create', 'Destroy', 'Replace', 'Update in place', 'Redeploy', 'Read', 'Import', 'Forget'],
  )
  for (const part of parts) assert.ok(badgeIconNames.includes(part.icon), `${part.label}: ${part.icon}`)
})

test('a changed resource shows its attribute changes, what forces a replacement first', async () => {
  const model = await compare(fixture('terraform-before'), fixture('terraform-after'))
  const main = model.entities.find(row => row.id === 'module.database.aws_db_instance.main')
  const lines = attributeChanges(main)
  assert.equal(lines[0].key, 'storage_encrypted')
  assert.deepEqual(lines[0], {key: 'storage_encrypted', before: 'false', after: 'true', dataField: 'values'})
  assert.ok(lines.findIndex(line => line.after === '(known after apply)') > lines.findIndex(line => line.after !== '(known after apply)'))
  const replica = model.entities.find(row => row.id === 'module.database.aws_db_instance.replica')
  assert.deepEqual(attributeChanges(replica), [
    {key: 'replicate_source_db', before: 'shop-prod', after: '(known after apply)', dataField: 'values'},
  ])
})

test('the bicep plan facts', async () => {
  assert.deepEqual(words(planFacts(await compare(fixture('azure-before'), fixture('azure-after')))), ['3 to add', '2 to change'])
})

test('the dependency graph names its kinds for the summary bar: workspaces, packages and dependencies, in count order', async () => {
  const before = fixture('npm-workspace-v1'),
    after = fixture('npm-workspace-v2')
  const model = await compare(before, after)
  const nouns = dependencyNouns(model)
  assert.deepEqual(nouns['package'], {singular: 'workspace', plural: 'workspaces'})
  assert.deepEqual(nouns['external-package'], {singular: 'package', plural: 'packages'})
  assert.deepEqual(nouns['dependencies'], {singular: 'dependency', plural: 'dependencies'})
  assert.deepEqual(nouns['devDependencies'], {singular: 'dev dependency', plural: 'dev dependencies'})
  assert.equal(nouns['resolved'], false)
  const items = summaryItems({mode: 'comparison', before, after, comparison: await engine.compare(before, after)}, nouns)
  const workspaces = items.find(item => item.kind === 'package')
  assert.deepEqual(workspaces?.noun.plural, 'workspaces')
  assert.equal(workspaces.count, after.entities.filter(entity => entity.kind === 'package').length)
  assert.equal(items.find(item => item.kind === 'external-package')?.noun.plural, 'packages')
  // Entities, then relationships, each by count: the nouns don't order them.
  const entities = items.filter(item => item.collection === 'entities').map(item => item.count)
  assert.deepEqual(
    entities,
    entities.toSorted((a, b) => b - a),
  )
})

test("the Composer monorepo's summary bar counts projects, packages and dependencies, and its root's PHP is a line", async () => {
  const before = fixture('composer-storefront-2024'),
    after = fixture('composer-storefront-2025')
  const model = await compare(before, after)
  const nouns = dependencyNouns(model)
  assert.deepEqual(nouns.project, {singular: 'project', plural: 'projects'})
  assert.deepEqual(nouns.replaces, {singular: 'replaced project', plural: 'replaced projects'})
  // The search package arrives as a project; PHPUnit and its sebastian/version cross a major version, Guzzle a minor.
  assert.equal(model.entities.find(row => row.id === 'project:packages%2Fsearch').status, 'added')
  const facts = words(dependencyFacts(model))
  assert.ok(facts.includes('2 major upgrades') && facts.some(fact => fact.endsWith('minor upgrades')), facts.join(', '))
  const root = model.entities.find(row => row.id === 'project:.')
  assert.deepEqual(
    rootChanges(root).map(line => line.key),
    ['php', 'platform'],
  )
})

test('only the DAG counts precedes relationships as dependencies, not as a verb: another graph counts them as written', () => {
  const extraction = {
    protocolVersion: 0,
    schema: 'dag/v0',
    entities: [named('build', 'job'), named('test', 'job'), named('deploy', 'job')],
    relationships: [relate('precedes', 'build', 'test'), relate('precedes', 'test', 'deploy')],
  }
  assert.deepEqual(counted('dag', extraction), ['3 jobs', '2 dependencies'])
  assert.equal(counted('dag', {...extraction, relationships: [relate('precedes', 'build', 'test')]})[1], '1 dependency')
  for (const renderer of ['graph', 'graph-horizontal', 'architecture']) {
    assert.deepEqual(counted(renderer, {...extraction, schema: 'graph/v0'}), ['3 jobs', 'precedes (2)'], renderer)
  }
})

test("only an Aspire app model's architecture counts waits-for as start-up dependencies", async () => {
  const entities = [named('api', 'project'), named('cache', 'cache')]
  const relationships = [relate('waits-for', 'api', 'cache')]
  const aspire = {protocolVersion: 0, schema: 'architecture/v0', entities: [named('apphost', 'app-host'), ...entities], relationships}
  assert.equal(counted('architecture', aspire).at(-1), '1 start-up dependency')
  // Without an AppHost, it is another extraction's kind; on another graph, it is no app model's.
  assert.equal(counted('architecture', {...aspire, entities}).at(-1), 'waits-for (1)')
  for (const renderer of ['graph', 'dag']) assert.equal(counted(renderer, aspire).at(-1), 'waits-for (1)', renderer)
  // An AppHost in either revision makes the comparison an app model, whichever way round it is compared.
  const host = {...aspire, entities: [named('apphost', 'project'), ...entities]}
  for (const [before, after] of [
    [aspire, host],
    [host, aspire],
  ]) {
    const model = await compare(before, after)
    const nouns = refinedNouns(declaredNouns, graphNounsOf({model, rendererName: 'architecture'}))
    const items = summaryItems({mode: 'comparison', before, after, comparison: await engine.compare(before, after)}, nouns)
    assert.equal(items.find(found => found.kind === 'waits-for')?.noun?.plural, 'start-up dependencies')
  }
})

test("resolved is counted as written outside the dependency graph, which leaves NuGet's target memberships out", () => {
  const extraction = {
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [named('net8.0', 'target-framework'), named('serilog', 'external-package')],
    relationships: [relate('resolved', 'net8.0', 'serilog')],
  }
  for (const renderer of ['graph', 'dag', 'architecture']) assert.equal(counted(renderer, extraction).at(-1), 'resolved (1)', renderer)
  assert.ok(!counted('dependencies', extraction).some(text => text.includes('resolved') || text.includes('membership')))
})

test("a custom includes or replaces kind is counted as written: only the dependency graph says a dependency manager's words", async () => {
  const template = id => ({id, kind: 'template', label: id})
  const edge = (kind, from, to) => ({id: `${kind}:${from}>${to}`, kind, from, to})
  const extraction = {
    protocolVersion: 0,
    schema: 'architecture/v0',
    entities: [template('owners'), template('vets'), template('layout')],
    relationships: [
      edge('includes', 'owners', 'layout'),
      edge('includes', 'vets', 'layout'),
      edge('renders', 'owners', 'vets'),
      edge('replaces', 'vets', 'owners'),
    ],
  }
  const items = summaryItems({mode: 'extraction', extraction}, declaredNouns)
  assert.deepEqual(
    items.map(item => summaryCountText(item.count, item.noun, undefined, item.kind)),
    ['template (3)', 'includes (2)', 'renders (1)', 'replaces (1)'],
  )
  // A Swift product's targets and a Composer project's replacements keep their words on the dependency graph.
  const nouns = dependencyNouns(await compare(fixture('composer-storefront-2024'), fixture('composer-storefront-2025')))
  assert.deepEqual(nouns.includes, {singular: 'product target', plural: 'product targets'})
  assert.deepEqual(nouns.replaces, {singular: 'replaced project', plural: 'replaced projects'})
})

test('the graph and DAG count the containment and memberships they draw as edges', () => {
  const extraction = {
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [
      {id: 'a', kind: 'module', label: 'a'},
      {id: 'b', kind: 'module', label: 'b'},
    ],
    relationships: [{id: 'a>b', kind: 'contains', from: 'a', to: 'b'}],
  }
  // Architecture and infrastructure draw containment as boundaries and leave it out in their \`nounsOf\`.
  const items = summaryItems({mode: 'extraction', extraction}, declaredNouns)
  assert.deepEqual(
    items.map(item => summaryCountText(item.count, item.noun)),
    ['2 modules', '1 containment link'],
  )
})

test("a package's card shows what changed beside its version, but not what only restates it", () => {
  const cobra = data => ({id: 'package:cobra', kind: 'package', label: 'github.com/spf13/cobra', data})
  const row = (before, after) => ({id: 'package:cobra', status: 'modified', before: cobra(before), after: cobra(after)})
  // A Go replace directive dropped in the same change as a version bump.
  assert.deepEqual(
    packageFields(row({version: 'v1.8.1', replace: 'github.com/example/cobra v1.8.1-ledger.1'}, {version: 'v1.9.1'})).map(
      ({key, before, after}) => ({key, before, after}),
    ),
    [{key: 'replace', before: 'github.com/example/cobra v1.8.1-ledger.1', after: undefined}],
  )
  // Where the new version resolved from, its hash and its Git pin only repeat the version.
  const pinned = version => ({
    version,
    resolved: `https://registry.example/cobra-${version}.tgz`,
    integrity: `sha-${version}`,
    revision: `${version}0`.padEnd(40, 'a'),
  })
  assert.deepEqual(packageFields(row(pinned('1.8.1'), pinned('1.9.1'))), [])
  // With the version unchanged, a Git revision is the change, shortened as Git shortens it.
  assert.deepEqual(
    packageFields(row({version: '4.9.4', revision: 'a'.repeat(40)}, {version: '4.9.4', revision: 'b'.repeat(40)})).map(
      ({key, before, after}) => ({key, before, after}),
    ),
    [{key: 'revision', before: 'a'.repeat(12), after: 'b'.repeat(12)}],
  )
})
