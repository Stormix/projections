import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createNativeEngine} from '@githubnext/projections-engine/native'
import {
  changesScope,
  comparisonModel,
  createGraphTransition,
  followContext,
  extractionModel,
  fieldLines,
  isChanged,
  relationshipFieldLines,
  relationshipLines,
  sampleSpline,
  scheduleSteps,
  scopedModel,
  stepEnds,
} from '@githubnext/projections-renderer-kit'
import {compareVersions, shownVersionOf, versionStatus} from '../node_modules/.cache/test/dependencies/versions.js'
import {dependencyView} from '../node_modules/.cache/test/dependencies/model.js'
import {dependencyContext} from '../node_modules/.cache/test/dependencies/scope.js'
import {reachNote} from '../node_modules/.cache/test/dependencies/view.js'
import {packageFields} from '../node_modules/.cache/test/dependencies/package-fields.js'
import {dependencyFields, kindsText} from '../node_modules/.cache/test/dependencies/dependency-fields.js'
import {sourceChange, sourceHosts, sourceStatus, sourceText} from '../node_modules/.cache/test/dependencies/sources.js'
import {importNote} from '../node_modules/.cache/test/dependencies/import-names.js'
import {displayKind, isCompactSummary} from '../node_modules/.cache/test/dependencies/kinds.js'
import {dependencyFacts, dependencyNouns} from '../node_modules/.cache/test/dependencies/facts.js'
import {drawnNouns} from '../node_modules/.cache/test/dependencies/drawn-nouns.js'
import {foldLabel} from '@githubnext/projections-renderer-kit/policy'
import {namedGroups} from '../node_modules/.cache/test/dependencies/groups.js'
import {isNeighbourGroup} from '../../kit/dist/scope-neighbourhood.js'
import {subsetContext} from '../../kit/dist/scope-context.js'
import {transitionTiming} from '../../kit/dist/graph-transition/timing.js'

const engine = createNativeEngine()
const fixture = name => JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), 'utf8'))
const compare = async (before, after) => comparisonModel(before, after, await engine.compare(before, after))
const ids = view => view.model.entities.map(row => row.id)
const viewRow = (view, id) => view.model.entities.find(item => item.id === id)
const summaries = view => view.model.entities.filter(item => item.id.startsWith('transitive:'))
const ownerOf = summary => summary.id.slice('transitive:'.length)

test('one revision shows the roots and their direct dependencies, with transitive packages summarized', () => {
  const extraction = fixture('npm-workspace-v2')
  const view = dependencyView(extractionModel(extraction), [], new Set())
  assert.deepEqual([...view.roots].toSorted(), ['workspace:@shop/api', 'workspace:@shop/web', 'workspace:shop'])
  for (const id of ['package:express', 'package:zod', 'package:react', 'package:react-dom']) assert.ok(view.direct.has(id), id)
  assert.ok(!view.direct.has('workspace:@shop/web'), 'a workspace member stays a root')
  assert.ok(!ids(view).includes('package:body-parser'))
  const express = viewRow(view, 'transitive:package:express')
  // Counting no change, it is compact and says they are transitive in its label (`isCompactSummary`).
  assert.match(express.after.label, /^\d+ transitive packages$/u)
  assert.equal(express.status, 'unchanged')
  // Every installed package is either a card or counted in exactly one summary.
  const external = extraction.entities.filter(entity => entity.kind === 'external-package').length
  assert.equal(
    summaries(view).reduce((sum, item) => sum + item.after.data.count, 0),
    view.collapsed,
  )
  assert.equal(external, view.collapsed + ids(view).filter(id => id.startsWith('package:')).length)
  // Each summary hangs off the package that owns it.
  assert.ok(view.model.relationships.some(edge => edge.after?.from === 'package:express' && edge.after.to === 'transitive:package:express'))
  // Cards name workspaces and packages, not the extractor's kinds.
  assert.equal(viewRow(view, 'workspace:@shop/api').after.kind, 'workspace')
  assert.equal(viewRow(view, 'package:express').after.kind, 'package')
  // The same documents always present the same graph.
  assert.equal(
    JSON.stringify(dependencyView(extractionModel(extraction), [], new Set()).model.entities),
    JSON.stringify(view.model.entities),
  )
})

test('expanding a package shows what it pulls in; all shows every package and no summaries', () => {
  const model = extractionModel(fixture('npm-workspace-v2'))
  const closed = dependencyView(model, [], new Set())
  const expanded = dependencyView(model, [], new Set(['package:express']))
  for (const id of ['package:body-parser', 'package:router', 'package:send']) assert.ok(ids(expanded).includes(id), id)
  // The summary's card stays, with the same ID and edge, to collapse what it counted.
  const summary = viewRow(closed, 'transitive:package:express').after
  const collapse = viewRow(expanded, 'transitive:package:express').after
  // An unchanged one says the same, open or closed, so its compact card keeps its size; its expander says it folds.
  assert.equal(collapse.label, summary.label)
  assert.deepEqual(collapse.data, {count: summary.data.count, expanded: true})
  assert.ok(expanded.model.relationships.some(edge => edge.after?.from === 'package:express' && edge.after.to === collapse.id))
  assert.ok(!summaries(closed).some(item => item.after.data.expanded), 'no collapse card until expanded')
  const all = dependencyView(model, [], 'all')
  assert.equal(all.collapsed, 0)
  assert.equal(all.model.entities.length, model.entities.length)
  assert.equal(summaries(all).length, 0)
})

test('collapsing an expanded package hides what it showed, and expanding it again restores what was open inside', () => {
  const model = extractionModel(fixture('npm-workspace-v2'))
  const closed = dependencyView(model, [], new Set())
  const express = dependencyView(model, [], new Set(['package:express']))
  // body-parser, expanded inside express, shows packages express alone doesn't, whatever the order of their IDs.
  const nested = dependencyView(model, [], new Set(['package:express', 'package:body-parser']))
  const inner = ids(nested).find(id => id.startsWith('package:') && !ids(express).includes(id))
  assert.ok(inner, 'an expanded package inside an expanded one shows its packages')
  assert.deepEqual(viewRow(nested, 'transitive:package:body-parser').after.data.expanded, true)
  // Collapsing express hides body-parser and everything it showed, back to express's summary.
  const collapsed = dependencyView(model, [], new Set(['package:body-parser']))
  assert.deepEqual(ids(collapsed), ids(closed))
  assert.equal(viewRow(collapsed, 'transitive:package:express').after.label, viewRow(closed, 'transitive:package:express').after.label)
  // Re-expanding express brings body-parser back expanded.
  assert.deepEqual(ids(dependencyView(model, [], new Set(['package:body-parser', 'package:express']))), ids(nested))
})

test('every change is drawn or presented by the card of the package that brings it', async () => {
  for (const [from, to] of [
    ['npm-workspace-v2', 'npm-workspace-v3'],
    ['npm-workspace-v1', 'npm-workspace-v2'],
    ['python-workspace-2025', 'python-workspace-2026'],
  ]) {
    const model = await compare(fixture(from), fixture(to))
    const view = dependencyView(model, [], new Set())
    const shown = new Set(ids(view))
    for (const change of model.entities.filter(isChanged)) {
      assert.ok(shown.has(change.id) || shown.has(view.folded.get(change.id)), `${from}: ${change.id}`)
    }
    // Every direct dependency change is drawn.
    for (const change of model.entities.filter(isChanged)) {
      if (view.direct.has(change.id)) assert.ok(shown.has(change.id), `${from}: ${change.id}`)
    }
  }
  // React DOM moves to 19.2 and its scheduler with it: React DOM's card presents the scheduler.
  const small = dependencyView(await compare(fixture('npm-workspace-v2'), fixture('npm-workspace-v3')), [], new Set())
  for (const id of ['workspace:@shop/web', 'package:react-dom', 'package:clsx']) assert.ok(ids(small).includes(id), id)
  assert.ok(!ids(small).includes('package:scheduler'))
  assert.equal(small.folded.get('package:scheduler'), 'package:react-dom')
  assert.ok(ids(small).includes('transitive:package:express'), 'unchanged subgraphs stay collapsed')
  // Express 5's packages fold into its card: the graph is its direct dependencies.
  const express = dependencyView(await compare(fixture('npm-workspace-v1'), fixture('npm-workspace-v2')), [], new Set())
  assert.ok(
    ids(express)
      .filter(id => !id.startsWith('transitive:'))
      .every(id => express.roots.has(id) || express.direct.has(id)),
  )
})

test('packages that come and go only with a direct dependency that comes or goes fold into its summary card', async () => {
  // A bundler migration: webpack and its plugins leave the web app and Rspack arrives, with about 150 packages between them.
  const model = await compare(fixture('npm-bundler-webpack'), fixture('npm-bundler-rspack'))
  const view = dependencyView(model, scheduleSteps(model), new Set())
  const shown = new Set(ids(view))
  const direct = [
    '@rspack/cli',
    '@rspack/core',
    '@rspack/plugin-react-refresh',
    'babel-loader',
    'css-loader',
    'html-webpack-plugin',
    'webpack',
    'webpack-cli',
  ]
  for (const name of direct) assert.ok(shown.has(`package:${name}`), name)
  assert.equal(viewRow(view, 'workspace:@shop/web').status, 'modified')
  // What each brought or took is counted on its card, not drawn.
  for (const name of ['acorn', 'terser', 'enhanced-resolve', '@rspack/binding', 'yargs']) assert.ok(!shown.has(`package:${name}`), name)
  assert.equal(viewRow(view, 'transitive:package:webpack').status, 'removed')
  assert.equal(viewRow(view, 'transitive:package:@rspack/core').status, 'added')
  // The card of the package that brought it presents it, so the host finds it there.
  assert.equal(view.folded.get('package:enhanced-resolve'), 'package:webpack')
  assert.equal(view.folded.get('package:@rspack/binding'), 'package:@rspack/core')
  // browserslist leaves with webpack but stays for autoprefixer: unchanged, so it stays folded too.
  assert.ok(!shown.has('package:browserslist'))
  assert.ok(view.model.entities.length < 50, `${view.model.entities.length} cards`)
  const changed = model.entities.filter(isChanged).length
  assert.ok(changed > 140, `${changed} changed packages`)
  // Every step names only cards that are drawn: a folded package is its owner's card.
  for (const step of view.schedule) for (const id of step.entities) assert.ok(shown.has(id), `step names ${id}`)
  assert.ok(view.schedule.some(step => step.entities.includes('transitive:package:webpack')))

  // A workspace member leaving takes the packages only it used, which fold into the cards of its direct dependencies.
  const cleanup = dependencyView(await compare(fixture('npm-bundler-rspack'), fixture('npm-bundler-cleanup')), [], new Set())
  for (const id of ['workspace:@shop/admin', 'package:react-admin', 'package:chart.js', 'package:lodash']) {
    assert.equal(viewRow(cleanup, id)?.status, 'removed', id)
  }
  for (const id of ['package:@mui/material', 'package:ra-core', 'package:@kurkle/color']) assert.ok(!ids(cleanup).includes(id), id)
  assert.equal(viewRow(cleanup, 'transitive:package:react-admin').status, 'removed')
  // react stays for the web app: a shared package of a removed member is unchanged.
  assert.equal(viewRow(cleanup, 'package:react').status, 'unchanged')
})

test('a folded package always has a card to count it in every revision it is in, and each card one step', async () => {
  const workspace = {id: 'workspace:w', kind: 'package', label: 'w', data: {workspaceMember: true}}
  const pkg = id => ({id: `package:${id}`, kind: 'external-package', label: id, data: {version: '1.0.0'}})
  const edge = (from, to) => ({id: `${from}>${to}`, kind: 'dependencies', from, to})
  // Before: w → a → shared. After: w → b → shared → fresh. a leaves, b arrives; shared stays.
  const before = {
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [workspace, pkg('a'), pkg('shared')],
    relationships: [edge('workspace:w', 'package:a'), edge('package:a', 'package:shared')],
  }
  const after = {
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [workspace, pkg('b'), pkg('shared'), pkg('fresh')],
    relationships: [edge('workspace:w', 'package:b'), edge('package:b', 'package:shared'), edge('package:shared', 'package:fresh')],
  }
  // Every hidden package is counted once in each revision it's in, on a card that revision has.
  const counted = (from, to) =>
    compare(from, to).then(model => {
      const view = dependencyView(model, scheduleSteps(model), new Set())
      const shown = new Set(ids(view))
      for (const side of ['before', 'after']) {
        const hidden = model.entities.filter(row => row[side] && !shown.has(row.id)).length
        const total = summaries(view).reduce((sum, card) => sum + (card[side]?.data?.count ?? 0), 0)
        assert.equal(total, hidden, `${side}: ${total} counted, ${hidden} hidden`)
      }
      return view
    })
  const view = await counted(before, after)
  // shared stays folded: in a's card Before and b's After, where fresh joins it.
  assert.ok(!ids(view).includes('package:shared'))
  assert.equal(viewRow(view, 'transitive:package:a').before.data.count, 1)
  assert.equal(viewRow(view, 'transitive:package:b').after.data.count, 2)
  assert.equal(view.folded.get('package:fresh'), 'package:b')
  // Expanding b shows shared and keeps a card to collapse it again.
  const open = dependencyView(await compare(before, after), [], new Set(['package:b']))
  assert.ok(ids(open).includes('package:shared'))
  assert.equal(viewRow(open, 'transitive:package:b')?.after?.data?.expanded, true)
  // a leaves, so the package it shared with b moves to b's card: that change is in a's step.
  const shared = {
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [workspace, pkg('a'), pkg('b'), pkg('shared'), pkg('base')],
    relationships: [
      edge('workspace:w', 'package:a'),
      edge('workspace:w', 'package:b'),
      edge('package:a', 'package:shared'),
      edge('package:b', 'package:shared'),
      edge('package:b', 'package:base'),
    ],
  }
  const left = {
    ...shared,
    entities: shared.entities.filter(row => row.id !== 'package:a'),
    relationships: shared.relationships.filter(row => !row.id.includes('package:a')),
  }
  const transfer = await compare(shared, left)
  const moved = dependencyView(transfer, scheduleSteps(transfer), new Set())
  assert.equal(viewRow(moved, 'transitive:package:b').status, 'modified')
  const holding = moved.schedule.filter(step => step.entities.includes('transitive:package:b'))
  assert.equal(holding.length, 1)
  assert.ok(holding[0].entities.includes('package:a'))
  // z gains packages from removed a and c: its card joins the same change, and draws its edge there, both ways round.
  const three = {
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [workspace, pkg('a'), pkg('c'), pkg('z'), pkg('p'), pkg('q'), pkg('base')],
    relationships: [
      edge('workspace:w', 'package:a'),
      edge('workspace:w', 'package:c'),
      edge('workspace:w', 'package:z'),
      edge('package:a', 'package:p'),
      edge('package:c', 'package:q'),
      edge('package:z', 'package:p'),
      edge('package:z', 'package:q'),
      edge('package:z', 'package:base'),
    ],
  }
  const one = {
    ...three,
    entities: three.entities.filter(row => !['package:a', 'package:c'].includes(row.id)),
    relationships: three.relationships.filter(row => !row.id.includes('package:a') && !row.id.includes('package:c')),
  }
  for (const [from, to] of [
    [three, one],
    [one, three],
  ]) {
    const comparison = await compare(from, to)
    const steps = dependencyView(comparison, scheduleSteps(comparison), new Set()).schedule
    const at = steps.filter(step => step.entities.includes('transitive:package:z'))
    assert.equal(at.length, 1)
    assert.ok(at[0].entities.includes('package:a'), 'with a, the first cause by ID')
    assert.ok(at[0].relationships.includes('transitive-edge:package:z'))
  }
  // Only a transitive package moves to another version: the card that presents it carries the change.
  const versioned = (id, version) => ({...pkg(id), data: {version}})
  const bumped = await compare(
    {
      ...before,
      entities: [workspace, pkg('a'), versioned('deep', '1.0.0')],
      relationships: [edge('workspace:w', 'package:a'), edge('package:a', 'package:deep')],
    },
    {
      ...before,
      entities: [workspace, pkg('a'), versioned('deep', '1.1.0')],
      relationships: [edge('workspace:w', 'package:a'), edge('package:a', 'package:deep')],
    },
  )
  const bump = dependencyView(bumped, scheduleSteps(bumped), new Set())
  assert.ok(!ids(bump).includes('package:deep'))
  assert.equal(bump.folded.get('package:deep'), 'package:a')
  assert.equal(viewRow(bump, 'package:a').status, 'modified')
  assert.equal(viewRow(bump, 'transitive:package:a').status, 'modified')
  const marking = bump.schedule.filter(step => step.entities.includes('package:a'))
  assert.equal(marking.length, 1)
  assert.ok(marking[0].entities.includes('transitive:package:a'))
  // An expanded card follows each revision's members: a stops pulling shared in, which b still does.
  const both = {
    ...before,
    entities: [workspace, pkg('a'), pkg('b'), pkg('shared')],
    relationships: [
      edge('workspace:w', 'package:a'),
      edge('workspace:w', 'package:b'),
      edge('package:a', 'package:shared'),
      edge('package:b', 'package:shared'),
    ],
  }
  const dropped = {
    ...both,
    entities: [workspace, versioned('a', '2.0.0'), pkg('b'), pkg('shared')],
    relationships: both.relationships.filter(row => row.id !== 'package:a>package:shared'),
  }
  const expanded = dependencyView(await compare(both, dropped), [], new Set(['package:a']))
  const card = viewRow(expanded, 'transitive:package:a')
  assert.equal(card?.before?.data?.expanded, true)
  assert.equal(card?.after, undefined, 'After, a counts nothing to collapse')
  await counted(fixture('npm-bundler-webpack'), fixture('npm-bundler-rspack'))
  await counted(fixture('npm-bundler-rspack'), fixture('npm-bundler-cleanup'))
  for (const summary of summaries(view)) {
    const steps = view.schedule.filter(step => step.entities.includes(summary.id))
    assert.ok(steps.length <= 1, `${summary.id} is in ${steps.length} steps`)
  }
  // The bundler migration's cards too.
  const migration = await compare(fixture('npm-bundler-webpack'), fixture('npm-bundler-rspack'))
  const big = dependencyView(migration, scheduleSteps(migration), new Set())
  for (const summary of summaries(big)) {
    assert.ok(big.schedule.filter(step => step.entities.includes(summary.id)).length <= 1, summary.id)
  }
})

test('summary cards arrive and leave in the step of the package that owns them', async () => {
  const model = await compare(fixture('npm-workspace-v1'), fixture('npm-workspace-v2'))
  const view = dependencyView(model, [], new Set())
  for (const summary of summaries(view).filter(item => item.status !== 'unchanged')) {
    const step = view.model.steps.find(item => item.entities.includes(ownerOf(summary)))
    assert.ok(step?.entities.includes(summary.id), summary.id)
  }
})

test("a NuGet project and its one target framework are one card, the framework's shown as its project; membership relationships are not dependencies", () => {
  const view = dependencyView(extractionModel(fixture('nuget-after')), [], 'all')
  assert.deepEqual([...view.roots].toSorted(), ['nuget-target:Api:net9.0', 'nuget-target:Worker:net9.0'])
  assert.ok(!ids(view).some(id => id.startsWith('nuget-project')), ids(view).join(','))
  // The framework's card names its project, with the framework beside it; the project's rows map to it.
  const card = viewRow(view, 'nuget-target:Api:net9.0').after
  assert.deepEqual([card.kind, card.label, card.data.targetFramework], ['project', 'Api', 'net9.0'])
  assert.equal(view.model.entityRow.after.get('nuget-project:Api'), 'nuget-target:Api:net9.0')
  assert.equal(view.folded.get('nuget-project:Api'), 'nuget-target:Api:net9.0')
  assert.ok(!view.model.relationships.some(edge => ['resolved', 'targets'].includes(edge.after.kind)))
  assert.ok(view.direct.size > 0)
  assert.ok(
    [...view.direct].every(id => id.startsWith('nuget-library')),
    [...view.direct].join(','),
  )
})

test('a fold keeps every change: steps leave out only the folded projects, and a project arrives with its framework', async () => {
  const model = await compare(fixture('nuget-library-before'), fixture('nuget-library-after'))
  const schedule = scheduleSteps(model)
  const view = dependencyView(model, schedule, new Set(), 'primary')
  const project = 'nuget-project:Orders.Storage'
  for (const steps of [view.model.steps, view.schedule]) {
    assert.ok(steps.every(step => !step.entities.includes(project)))
  }
  for (const id of [
    'nuget-library:Orders.Storage:net9.0:polly',
    'nuget-library:Orders.Storage:net9.0:polly.core',
    'nuget-library:Orders.Storage:net9.0:newtonsoft.json',
  ]) {
    assert.ok(
      view.model.steps.some(step => step.entities.includes(id)),
      id,
    )
  }
  // A project added with its framework folds too.
  const after = fixture('nuget-after')
  const before = {
    ...after,
    entities: after.entities.filter(entity => !entity.id.includes('Worker')),
    relationships: after.relationships.filter(edge => !edge.id.includes('Worker')),
  }
  const added = await compare(before, after)
  const grown = dependencyView(added, scheduleSteps(added), new Set())
  assert.ok(!ids(grown).some(id => id.startsWith('nuget-project')))
  assert.equal(viewRow(grown, 'nuget-target:Worker:net9.0').status, 'added')
  assert.ok(grown.model.steps.some(step => step.entities.includes('nuget-target:Worker:net9.0')))
})

test('a project with several target frameworks, or one retargeted or renamed, keeps every project and framework a card, in every project', async () => {
  const entity = (id, kind, label = id.split(':').at(-1)) => ({id, kind, label, data: kind === 'package' ? {version: '1.0.0'} : {}})
  const edge = (kind, from, to) => ({id: `${kind}:${from}:${to}`, kind, from, to})
  const graph = frameworks => ({
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [
      entity('nuget-project:Api', 'project'),
      entity('nuget-project:Cli', 'project'),
      entity('nuget-target:Cli:net9.0', 'target-framework'),
      entity('nuget-library:Cli:net9.0:serilog', 'package'),
      ...frameworks.flatMap(framework => [
        entity(`nuget-target:Api:${framework}`, 'target-framework'),
        entity(`nuget-library:Api:${framework}:polly`, 'package'),
      ]),
    ],
    relationships: [
      edge('targets', 'nuget-project:Cli', 'nuget-target:Cli:net9.0'),
      edge('direct-dependency', 'nuget-target:Cli:net9.0', 'nuget-library:Cli:net9.0:serilog'),
      ...frameworks.flatMap(framework => [
        edge('targets', 'nuget-project:Api', `nuget-target:Api:${framework}`),
        edge('direct-dependency', `nuget-target:Api:${framework}`, `nuget-library:Api:${framework}:polly`),
      ]),
    ],
  })
  const projects = view => ids(view).filter(id => id.startsWith('nuget-project'))
  // Two frameworks: each a card beside its project, and Cli's too, so every project's packages line up in one column.
  const several = dependencyView(extractionModel(graph(['net8.0', 'net9.0'])), [], new Set())
  assert.deepEqual(projects(several), ['nuget-project:Api', 'nuget-project:Cli'])
  assert.equal(viewRow(several, 'nuget-target:Cli:net9.0').after.kind, 'target-framework')
  // Retargeted from net8.0 to net9.0: projects and frameworks stay cards, so the change shows.
  const model = await compare(graph(['net8.0']), graph(['net9.0']))
  const retargeted = dependencyView(model, scheduleSteps(model), new Set())
  assert.deepEqual(projects(retargeted), ['nuget-project:Api', 'nuget-project:Cli'])
  for (const id of ['nuget-target:Api:net8.0', 'nuget-target:Api:net9.0']) assert.ok(ids(retargeted).includes(id), id)
  // One framework each: both fold.
  assert.deepEqual(projects(dependencyView(extractionModel(graph(['net9.0'])), [], new Set())), [])
  // A project that starts or stops targeting its framework while both stay keeps its card, so the change shows.
  const untargeted = graph(['net9.0'])
  untargeted.relationships = untargeted.relationships.filter(row => row.id !== 'targets:nuget-project:Api:nuget-target:Api:net9.0')
  const targeted = await compare(untargeted, graph(['net9.0']))
  assert.deepEqual(projects(dependencyView(targeted, scheduleSteps(targeted), new Set())), ['nuget-project:Api', 'nuget-project:Cli'])
  // A renamed project keeps its card, so its rename shows.
  const model9 = extractionModel(graph(['net9.0']))
  const renamed = {
    ...model9,
    entities: model9.entities.map(row => (row.id === 'nuget-project:Api' ? {...row, renamed: true} : row)),
  }
  assert.deepEqual(projects(dependencyView(renamed, [], new Set())), ['nuget-project:Api', 'nuget-project:Cli'])
})

test('Swift package targets and products are roots; the packages they use are direct dependencies', () => {
  const entity = (id, kind) => ({id, kind, label: id, data: {}})
  const edge = (kind, from, to) => ({id: `${kind}:${from}:${to}`, kind, from, to})
  const extraction = {
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [
      entity('product:Harbor', 'product'),
      entity('target:Harbor', 'target'),
      entity('target:HarborCore', 'target'),
      entity('package:swift-log', 'external-package'),
      entity('package:swift-atomics', 'external-package'),
    ],
    relationships: [
      edge('includes', 'product:Harbor', 'target:Harbor'),
      edge('depends-on', 'target:Harbor', 'target:HarborCore'),
      edge('depends-on', 'target:HarborCore', 'package:swift-log'),
    ],
  }
  const view = dependencyView(extractionModel(extraction), [], new Set())
  assert.deepEqual([...view.roots].toSorted(), ['product:Harbor', 'target:Harbor', 'target:HarborCore'])
  assert.ok(view.direct.has('package:swift-log'))
})

test("a root's indirect requirements aren't direct dependencies: they fold into its summary, which carries their upgrades", async () => {
  const state = sys => ({
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [
      {id: 'project-root', kind: 'project', label: 'example.com/tool', data: {}},
      {id: 'package:cobra', kind: 'package', label: 'github.com/spf13/cobra', data: {version: 'v1.9.1'}},
      {id: 'package:pflag', kind: 'package', label: 'github.com/spf13/pflag', data: {version: 'v1.0.6'}},
      {id: 'package:sys', kind: 'package', label: 'golang.org/x/sys', data: {version: sys}},
    ],
    relationships: ['cobra', 'pflag', 'sys'].map(name => ({
      id: `depends-on:project-root:package:${name}`,
      kind: 'depends-on',
      from: 'project-root',
      to: `package:${name}`,
      data: name === 'cobra' ? {} : {indirect: true},
    })),
  })
  const one = dependencyView(extractionModel(state('v0.31.0')), [], new Set())
  assert.deepEqual([...one.direct], ['package:cobra'])
  assert.deepEqual(ids(one).toSorted(), ['package:cobra', 'project-root', 'transitive:project-root'])
  assert.equal(viewRow(one, 'transitive:project-root').after.data.count, 2)
  // An upgraded indirect requirement is transitive churn: the root's summary card presents it and carries the change,
  // and it isn't counted among the changed direct dependencies.
  const upgraded = await compare(state('v0.31.0'), state('v0.33.0'))
  const view = dependencyView(upgraded, scheduleSteps(upgraded), new Set())
  assert.ok(!ids(view).includes('package:sys'))
  assert.ok(!view.direct.has('package:sys'))
  assert.equal(view.folded.get('package:sys'), 'project-root')
  assert.equal(viewRow(view, 'transitive:project-root').status, 'modified')
  assert.ok(!dependencyFacts(upgraded).some(fact => fact.id === 'direct'))
  // One the module starts to require shows on its own, still not as a direct dependency.
  const added = state('v0.31.0')
  added.entities.push({id: 'package:term', kind: 'package', label: 'golang.org/x/term', data: {version: 'v0.30.0'}})
  added.relationships.push({
    id: 'depends-on:project-root:package:term',
    kind: 'depends-on',
    from: 'project-root',
    to: 'package:term',
    data: {indirect: true},
  })
  const arrived = dependencyView(await compare(state('v0.31.0'), added), [], new Set())
  assert.ok(ids(arrived).includes('package:term'))
  assert.ok(!arrived.direct.has('package:term'))
})

test("a Go module's indirect-only bump changes its requirement: the Changes scope shows the module, as its card says", async () => {
  // As go-dependencies reads go.mod: each requirement carries the version it requires, indirect ones too.
  const before = fixture('go-cli-2024')
  const requirement = (extraction, id) => extraction.relationships.find(edge => edge.from === 'project-root' && edge.to === id)
  const indirect = before.relationships.filter(edge => edge.data?.indirect === true)
  assert.ok(indirect.length > 0)
  for (const edge of indirect) {
    assert.equal(edge.data.version, before.entities.find(entity => entity.id === edge.to).data.version, edge.id)
  }
  // Only one indirect requirement moves, as `go get -u` does for a module the main module doesn't import.
  const moved = indirect[0].to
  const after = structuredClone(before)
  after.entities.find(entity => entity.id === moved).data.version = 'v9.9.9'
  requirement(after, moved).data.version = 'v9.9.9'
  const model = await compare(before, after)
  const edge = requirement(before, moved).id
  assert.equal(model.relationships.find(row => row.id === edge)?.status, 'modified')
  // The host counts what this scope leaves out as hidden: the module is shown, as the context of its requirement.
  const scope = changesScope(model, {query: '', changesOnly: true, ids: null})
  assert.ok(scope.changes.has(edge))
  assert.ok(scope.shown.has('project-root'))
  // And its card holds the change: the package folds into it, and the module holds it rather than changing itself.
  const view = dependencyView(model, scheduleSteps(model), new Set())
  assert.equal(view.folded.get(moved), 'project-root')
  assert.equal(view.held.get('project-root'), 1)
})

test('an unchanged package whose folded transitive package moved holds that change rather than being modified', async () => {
  const scenario = JSON.parse(readFileSync(new URL('../scenarios.json', import.meta.url), 'utf8')).scenarios.find(
    item => item.id === 'mix-transitive-bump',
  )
  const model = await compare(scenario.before, scenario.after)
  const view = dependencyView(model, scheduleSteps(model), new Set())
  // plug folds into the first card that pulls it in, which holds its bump; nothing else holds a change.
  const card = view.folded.get('package:plug')
  assert.ok(['package:bandit', 'package:phoenix'].includes(card), card)
  assert.deepEqual([...view.held], [[card, 1]])
  // The card is itself unchanged in the comparison.
  assert.equal(model.entities.find(row => row.id === card).status, 'unchanged')
  // A renamed card is a change of its own: it keeps its status rather than holding the package's.
  const renamed = {...model, entities: model.entities.map(row => (row.id === card ? {...row, renamed: true} : row))}
  assert.deepEqual([...dependencyView(renamed, scheduleSteps(renamed), new Set()).held], [])
})

test('version changes read as upgrades and downgrades in icon and word', () => {
  assert.equal(compareVersions('19.1.0', '19.2.0'), 'upgraded')
  assert.equal(compareVersions('^18.3.0', '^17.0.2'), 'downgraded')
  assert.equal(compareVersions('1.0.0-rc.1', '1.0.0'), 'upgraded')
  assert.equal(compareVersions('github:acme/kit#abc', 'github:acme/kit#def'), 'changed')
  const change = (before, after, extra = {}) => ({
    id: 'p',
    status: 'modified',
    before: {id: 'p', kind: 'package', label: 'p', data: {version: before}},
    after: {id: 'p', kind: 'package', label: 'p', data: {version: after}},
    ...extra,
  })
  assert.deepEqual(versionStatus(change('1.0.0', '2.0.0')), [{status: 'modified', glyph: '↑', icon: 'upgraded', label: 'Major upgrade'}])
  assert.deepEqual(versionStatus(change('2.0.0', '1.0.0')), [
    {status: 'modified', glyph: '↓', icon: 'downgraded', label: 'Major downgrade'},
  ])
  assert.deepEqual(
    versionStatus(change('1.0.0-rc.1', '1.0.0'))?.map(part => part.label),
    ['Prerelease upgrade'],
  )
  assert.equal(versionStatus(change('1.0.0', '1.0.0')), undefined)
  assert.equal(versionStatus(change('1.0.0', '2.0.0', {renamed: true})), undefined)
})

test('PEP 440 versions are ordered, and their changes named, as PEP 440 orders them', () => {
  const {order, changes} = JSON.parse(readFileSync(new URL('../../../schemas/fixtures/pep440-versions.json', import.meta.url), 'utf8'))
  for (const [index, older] of order.entries()) {
    for (const newer of order.slice(index + 1)) {
      assert.equal(compareVersions(older, newer), 'upgraded', `${older} -> ${newer}`)
      assert.equal(compareVersions(newer, older), 'downgraded', `${newer} -> ${older}`)
    }
  }
  const words = {upgraded: 'upgrade', downgraded: 'downgrade'}
  for (const {id, before, after, direction, bump} of changes) {
    const status = versionStatus({
      id: 'p',
      status: 'modified',
      before: {id: 'p', kind: 'package', label: 'p', data: {version: before}},
      after: {id: 'p', kind: 'package', label: 'p', data: {version: after}},
    })
    const label = `${bump[0].toUpperCase()}${bump.slice(1)} ${words[direction]}`
    assert.deepEqual(
      status?.map(part => [part.icon, part.label]),
      [[direction, label]],
      id,
    )
  }
  // Spellings PEP 440 takes as the same version aren't a change.
  assert.equal(compareVersions('1.0.dev', '1.0.dev0'), 'changed')
  assert.equal(compareVersions('1.0.RC1', '1.0rc1'), 'changed')
  assert.equal(compareVersions('2.0beta', '2.0b0'), 'changed')
  // A SemVer-spelled pre-release reads as PEP 440 beside a PEP 440 version, so the two schemes never mix.
  assert.equal(compareVersions('1.0-rc1', '1.0rc1'), 'changed')
  assert.equal(compareVersions('1.0.0-rc.1', '1.0.0-beta.2'), 'downgraded')
})

test('without a lockfile, a package shows its declared range, and a range update modifies it', () => {
  const root = name => ({id: `workspace:${name}`, kind: 'package', label: name, data: {workspaceMember: true}})
  const pkg = (name, data) => ({id: `package:${name}`, kind: 'external-package', label: name, ...(data ? {data} : {})})
  const declare = (from, name, version) => ({
    id: `dependency:["${from}","dependencies","${name}"]`,
    kind: 'dependencies',
    from: `workspace:${from}`,
    to: `package:${name}`,
    label: version,
    data: {type: 'dependencies', version},
  })
  const same = item => ({id: item.id, before: item, after: item, status: 'unchanged', correspondence: 'exact'})
  const modified = (before, after) => ({id: before.id, before, after, status: 'modified', correspondence: 'exact'})
  const added = after => ({id: after.id, after, status: 'added', correspondence: 'exact'})
  const entities = [
    ...['app', 'web', 'api'].map(name => same(root(name))),
    ...['left-pad', 'zod', 'ms', 'debug'].map(name => same(pkg(name))),
    same(pkg('react', {version: '18.3.1'})),
  ]
  const relationships = [
    modified(declare('app', 'left-pad', '^1.2'), declare('app', 'left-pad', '^1.3')),
    same(declare('app', 'zod', '^3')),
    // Another workspace declares a second range.
    added(declare('web', 'zod', '^3.1')),
    // One declaration moves to a range another already has: the ranges shown stay `^1.2, ^1.3`, so only the edge changes.
    modified(declare('app', 'ms', '^1.2'), declare('app', 'ms', '^1.3')),
    same(declare('web', 'ms', '^1.2')),
    same(declare('api', 'ms', '^1.3')),
    // Two declarations of one package change in two steps.
    modified(declare('app', 'debug', '^4.1'), declare('app', 'debug', '^4.3')),
    modified(declare('web', 'debug', '^4.1'), declare('web', 'debug', '^4.3')),
    // A resolved package's card already shows its version change, if any.
    modified(declare('app', 'react', '^18.2.0'), declare('app', 'react', '^18.3.0')),
  ]
  const rowsOf = new Map(entities.map(row => [row.id, row.id]))
  const changes = relationships.filter(isChanged).map(row => row.id)
  const debugWeb = 'dependency:["web","dependencies","debug"]'
  const model = {
    mode: 'comparison',
    schema: 'graph/v0',
    before: {},
    after: {},
    entities,
    relationships,
    entityRow: {before: rowsOf, after: rowsOf},
    steps: [
      {index: 0, kind: 'restructure', entities: [], relationships: changes.filter(id => id !== debugWeb)},
      {index: 1, kind: 'restructure', entities: [], relationships: [debugWeb]},
    ],
    reverse: 'mirror',
  }
  const view = dependencyView(model, model.steps, new Set())
  const shownRanges = id => {
    const row = viewRow(view, id)
    return [row.status, shownVersionOf(row.before), shownVersionOf(row.after)]
  }
  const left = viewRow(view, 'package:left-pad')
  assert.deepEqual(shownRanges('package:left-pad'), ['modified', '^1.2', '^1.3'])
  assert.deepEqual(versionStatus(left), [{status: 'modified', glyph: '↑', icon: 'upgraded', label: 'Minor upgrade'}])
  assert.deepEqual(shownRanges('package:zod'), ['modified', '^3', '^3, ^3.1'])
  assert.deepEqual(shownRanges('package:ms'), ['unchanged', '^1.2, ^1.3', '^1.2, ^1.3'])
  assert.deepEqual(shownRanges('package:debug'), ['modified', '^4.1', '^4.3'])
  // A resolved package keeps its version and status.
  assert.deepEqual(shownRanges('package:react'), ['unchanged', '18.3.1', '18.3.1'])
  // Each changed package changes in one step: the first that changes one of its declarations.
  const changedIn = steps => steps.map(step => step.entities.toSorted())
  const once = [['package:debug', 'package:left-pad', 'package:zod'], []]
  assert.deepEqual(changedIn(view.schedule), once)
  assert.deepEqual(changedIn(view.model.steps), once)
  assert.deepEqual(
    dependencyFacts(model).map(fact => [fact.id, fact.ids.toSorted()]),
    [
      ['minor-upgraded', ['package:debug', 'package:left-pad']],
      ['changed', ['package:zod']],
      ['direct', ['package:debug', 'package:left-pad', 'package:zod']],
    ],
  )
  // A scope that leaves a dependent out shows the whole comparison's ranges.
  const scoped = {...model, relationships: relationships.filter(row => !row.id.includes('"api"'))}
  const scopedView = dependencyView(scoped, scoped.steps, new Set(), 'all', model)
  assert.equal(shownVersionOf(viewRow(scopedView, 'package:ms').after), '^1.2, ^1.3')
})

test('a declaration moved to another group with the same range leaves its version-less package unchanged', () => {
  // A Python project's `test` extra becomes a `[dependency-groups]` group: each declaration's relationship is re-keyed,
  // removed and added, with the same dependent and range.
  const root = {id: 'project:app', kind: 'project', label: 'app', data: {workspaceMember: true}}
  const pkg = name => ({id: `package:${name}`, kind: 'package', label: name})
  const declare = (type, name, data) => ({
    id: `dependency:["app","${type}","test","${name}"]`,
    kind: type,
    from: root.id,
    to: `package:${name}`,
    data,
  })
  const same = item => ({id: item.id, before: item, after: item, status: 'unchanged', correspondence: 'exact'})
  const removed = before => ({id: before.id, before, status: 'removed', correspondence: 'exact'})
  const added = after => ({id: after.id, after, status: 'added', correspondence: 'exact'})
  const moved = (name, version) => {
    const range = version ? {version} : {}
    return [
      removed(declare('optionalDependencies', name, {extra: 'test', ...range})),
      added(declare('devDependencies', name, {group: 'test', ...range})),
    ]
  }
  const entities = [same(root), ...['pytest', 'pytest-cov', 'trustme'].map(name => same(pkg(name)))]
  const relationships = [
    ...moved('pytest', '>=3'),
    // Without a range, as before.
    ...moved('pytest-cov'),
    // A move that also changes the range still modifies the package.
    removed(declare('optionalDependencies', 'trustme', {extra: 'test', version: '>=1'})),
    added(declare('devDependencies', 'trustme', {group: 'test', version: '>=2'})),
  ]
  const rowsOf = new Map(entities.map(row => [row.id, row.id]))
  const model = {
    mode: 'comparison',
    schema: 'graph/v0',
    before: {},
    after: {},
    entities,
    relationships,
    entityRow: {before: rowsOf, after: rowsOf},
    steps: [{index: 0, kind: 'restructure', entities: [], relationships: relationships.map(row => row.id)}],
    reverse: 'mirror',
  }
  const view = dependencyView(model, model.steps, new Set())
  const shown = id => {
    const row = viewRow(view, id)
    return [row.status, shownVersionOf(row.before), shownVersionOf(row.after)]
  }
  assert.deepEqual(shown('package:pytest'), ['unchanged', '>=3', '>=3'])
  assert.deepEqual(shown('package:pytest-cov'), ['unchanged', undefined, undefined])
  assert.deepEqual(shown('package:trustme'), ['modified', '>=1', '>=2'])
  assert.deepEqual(
    view.schedule.map(step => step.entities),
    [['package:trustme']],
  )
  assert.deepEqual(
    dependencyFacts(model).map(fact => [fact.id, fact.ids]),
    [
      ['major-upgraded', ['package:trustme']],
      ['direct', ['package:trustme']],
    ],
  )
})

test('a declaration added or removed with a range its package already has leaves the package unchanged', () => {
  // opam packages that add `ocaml >= 4.14`, which another package already requires: ocaml's ranges stay the same.
  const pkg = name => ({id: `package:${name}`, kind: 'package', label: name})
  const declare = (from, to, version) => ({
    id: `dependency:["${from}","depends","${to}"]`,
    kind: 'depends',
    from: `package:${from}`,
    to: `package:${to}`,
    data: {version},
  })
  const same = item => ({id: item.id, before: item, after: item, status: 'unchanged', correspondence: 'exact'})
  const removed = before => ({id: before.id, before, status: 'removed', correspondence: 'exact'})
  const added = after => ({id: after.id, after, status: 'added', correspondence: 'exact'})
  const names = ['dune', 'dune-rpc', 'chrome-trace', 'xdg', 'ocaml', 'csexp', 'stdune', 'ordering']
  const entities = names.map(name => same(pkg(name)))
  const relationships = [
    same(declare('dune', 'ocaml', '>= 4.14')),
    same(declare('dune-rpc', 'ocaml', '>= 5.4')),
    // Added and removed with a range ocaml is already declared with.
    added(declare('chrome-trace', 'ocaml', '>= 4.14')),
    added(declare('xdg', 'ocaml', '>= 5.4')),
    same(declare('dune', 'csexp', '>= 1.5')),
    removed(declare('dune-rpc', 'csexp', '>= 1.5')),
    // A declaration added with a range stdune isn't declared with yet changes its ranges.
    same(declare('dune', 'stdune', '= 3.20')),
    added(declare('dune-rpc', 'stdune', '= 3.21')),
    // ordering's range moves with its declaration in the first step, and a new one arrives in the second: the card
    // changes with the declaration that brings the new range.
    removed(declare('dune', 'ordering', '>= 3')),
    added({...declare('dune', 'ordering', '>= 3'), id: 'dependency:["dune","depends-test","ordering"]'}),
    added(declare('xdg', 'ordering', '>= 4')),
  ]
  const later = 'dependency:["xdg","depends","ordering"]'
  const rowsOf = new Map(entities.map(row => [row.id, row.id]))
  const model = {
    mode: 'comparison',
    schema: 'graph/v0',
    before: {},
    after: {},
    entities,
    relationships,
    entityRow: {before: rowsOf, after: rowsOf},
    steps: [
      {
        index: 0,
        kind: 'restructure',
        entities: [],
        relationships: relationships.filter(row => isChanged(row) && row.id !== later).map(row => row.id),
      },
      {index: 1, kind: 'restructure', entities: [], relationships: [later]},
    ],
    reverse: 'mirror',
  }
  const view = dependencyView(model, model.steps, new Set())
  const shown = id => {
    const row = viewRow(view, id)
    return [row.status, shownVersionOf(row.before), shownVersionOf(row.after)]
  }
  assert.deepEqual(shown('package:ocaml'), ['unchanged', '>= 4.14, >= 5.4', '>= 4.14, >= 5.4'])
  assert.deepEqual(shown('package:csexp'), ['unchanged', '>= 1.5', '>= 1.5'])
  assert.deepEqual(shown('package:stdune'), ['modified', '= 3.20', '= 3.20, = 3.21'])
  assert.deepEqual(shown('package:ordering'), ['modified', '>= 3', '>= 3, >= 4'])
  assert.deepEqual(
    view.schedule.map(step => step.entities),
    [['package:stdune'], ['package:ordering']],
  )
  assert.deepEqual(
    dependencyFacts(model).map(fact => [fact.id, fact.ids.toSorted()]),
    [['changed', ['package:ordering', 'package:stdune']]],
  )
})

/** A version-less package graph whose declarations of each package name ranges, for the declared-range tests. */
function rangeModel(names, relationships, steps, reverseSteps) {
  const entities = names.map(name => {
    const item = {id: `package:${name}`, kind: 'package', label: name}
    return {id: item.id, before: item, after: item, status: 'unchanged', correspondence: 'exact'}
  })
  const rowsOf = new Map(entities.map(row => [row.id, row.id]))
  const step = (changed, index) => ({index, kind: 'restructure', entities: [], relationships: changed})
  return {
    mode: 'comparison',
    schema: 'graph/v0',
    before: {},
    after: {},
    entities,
    relationships,
    entityRow: {before: rowsOf, after: rowsOf},
    steps: steps.map(step),
    ...(reverseSteps ? {reverse: 'explicit', reverseSteps: reverseSteps.map(step)} : {reverse: 'mirror'}),
  }
}

const declaration = (from, to, version, id = `dependency:["${from}","depends","${to}"]`) => ({
  id,
  kind: 'depends',
  from: `package:${from}`,
  to: `package:${to}`,
  data: {version},
})

test('a declaration that keeps its range but declares another package moves the range between them', () => {
  // `app` declared `a >=1` and now declares `b >=1` under the same relationship ID: a loses the range, b gains it.
  const same = item => ({id: item.id, before: item, after: item, status: 'unchanged', correspondence: 'exact'})
  const id = 'dependency:["app","depends","dep"]'
  const relationships = [
    {
      id,
      before: declaration('app', 'a', '>=1', id),
      after: declaration('app', 'b', '>=1', id),
      status: 'modified',
      correspondence: 'exact',
    },
    same(declaration('web', 'a', '^3')),
    same(declaration('web', 'b', '^2')),
  ]
  const model = rangeModel(['app', 'web', 'a', 'b'], relationships, [[id]])
  const view = dependencyView(model, model.steps, new Set())
  const shown = name => {
    const row = viewRow(view, name)
    return [row.status, shownVersionOf(row.before), shownVersionOf(row.after)]
  }
  assert.deepEqual(shown('package:a'), ['modified', '>=1, ^3', '^3'])
  assert.deepEqual(shown('package:b'), ['modified', '^2', '>=1, ^2'])
  assert.deepEqual(
    view.schedule.map(step => step.entities.toSorted()),
    [['package:a', 'package:b']],
  )
  assert.deepEqual(
    dependencyFacts(model).map(fact => [fact.id, fact.ids.toSorted()]),
    [['changed', ['package:a', 'package:b']]],
  )
})

test('a range two dependents drop in separate steps leaves the package with the second', () => {
  // p and q both declare `x >=1` and drop it one step apart: x still has `>=1` from q between the two steps.
  const same = item => ({id: item.id, before: item, after: item, status: 'unchanged', correspondence: 'exact'})
  const removed = before => ({id: before.id, before, status: 'removed', correspondence: 'exact'})
  const first = declaration('p', 'x', '>=1'),
    second = declaration('q', 'x', '>=1')
  const relationships = [removed(first), removed(second), same(declaration('r', 'x', '^2'))]
  // Played backward, undoing the first removal brings `>=1` back at once.
  const model = rangeModel(['p', 'q', 'r', 'x'], relationships, [[first.id], [second.id]], [[first.id], [second.id]])
  const view = dependencyView(model, model.steps, new Set())
  const row = viewRow(view, 'package:x')
  assert.deepEqual([row.status, shownVersionOf(row.before), shownVersionOf(row.after)], ['modified', '>=1, ^2', '^2'])
  assert.deepEqual(
    view.schedule.map(step => step.entities),
    [[], ['package:x']],
  )
  assert.deepEqual(
    view.model.steps.map(step => step.entities),
    [[], ['package:x']],
  )
  assert.deepEqual(
    view.model.reverseSteps.map(step => step.entities),
    [['package:x'], []],
  )
})

test('a package changes in the step that brings a range it gains, not one that drops and restores a range it keeps', () => {
  // ordering's only `>= 3` leaves in the first step and comes back in the second, with a new `>= 4`.
  const removed = before => ({id: before.id, before, status: 'removed', correspondence: 'exact'})
  const added = after => ({id: after.id, after, status: 'added', correspondence: 'exact'})
  const dropped = declaration('dune', 'ordering', '>= 3'),
    restored = declaration('dune', 'ordering', '>= 3', 'dependency:["dune","depends-test","ordering"]'),
    brought = declaration('xdg', 'ordering', '>= 4')
  const relationships = [removed(dropped), added(restored), added(brought)]
  const model = rangeModel(['dune', 'xdg', 'ordering'], relationships, [[dropped.id], [restored.id, brought.id]])
  const view = dependencyView(model, model.steps, new Set())
  assert.equal(viewRow(view, 'package:ordering').status, 'modified')
  assert.deepEqual(
    view.schedule.map(step => step.entities),
    [[], ['package:ordering']],
  )
})

test('played backward, a package changes in the first step that undoes one of its range changes', () => {
  // x loses `>=1` from p and gains `^3` from q. Backward, undoing p's removal comes first and brings `>=1` back.
  const removed = before => ({id: before.id, before, status: 'removed', correspondence: 'exact'})
  const added = after => ({id: after.id, after, status: 'added', correspondence: 'exact'})
  const lost = declaration('p', 'x', '>=1'),
    gained = declaration('q', 'x', '^3')
  const relationships = [removed(lost), added(gained)]
  const model = rangeModel(['p', 'q', 'x'], relationships, [[lost.id], [gained.id]], [[lost.id], [gained.id]])
  // The live schedule lists the backward steps in progress order: the step undoing p's removal is the later one.
  const view = dependencyView(model, scheduleSteps(model, -1), new Set())
  assert.deepEqual(
    view.schedule.map(step => [step.travel, step.relationships, step.entities]),
    [
      [-1, [gained.id], []],
      [-1, [lost.id], ['package:x']],
    ],
  )
  assert.deepEqual(
    dependencyView(model, scheduleSteps(model), new Set()).schedule.map(step => step.entities),
    [['package:x'], []],
  )
})

test('a declaration that names no range in After, varied within tolerance, names none in Before either', () => {
  // A volatility rule without a bound tolerates p dropping its `^1.2` for x: x keeps only q's `^2`, on both sides.
  const before = declaration('p', 'x', '^1.2'),
    after = {...before, data: {}}
  const relationships = [
    {id: before.id, before, after, status: 'unchanged', correspondence: 'exact', varied: [{path: '/data/version', within: true}]},
    {
      id: 'q>x',
      before: declaration('q', 'x', '^2', 'q>x'),
      after: declaration('q', 'x', '^2', 'q>x'),
      status: 'unchanged',
      correspondence: 'exact',
    },
  ]
  const model = rangeModel(['p', 'q', 'x'], relationships, [])
  const row = viewRow(dependencyView(model, model.steps, new Set()), 'package:x')
  assert.deepEqual([row.status, shownVersionOf(row.before), shownVersionOf(row.after)], ['unchanged', '^2', '^2'])
})

test('a compound range replaced by its parts reads apart from them on the card', () => {
  // p's one Python specifier `<2, >=1` becomes q's `<2` and r's `>=1`: the same text joined, but other ranges.
  const removed = item => ({id: item.id, before: item, status: 'removed', correspondence: 'exact'})
  const added = item => ({id: item.id, after: item, status: 'added', correspondence: 'exact'})
  const relationships = [removed(declaration('p', 'x', '<2, >=1')), added(declaration('q', 'x', '<2')), added(declaration('r', 'x', '>=1'))]
  const model = rangeModel(['p', 'q', 'r', 'x'], relationships, [relationships.map(row => row.id)])
  const row = viewRow(dependencyView(model, model.steps, new Set()), 'package:x')
  assert.deepEqual([row.status, shownVersionOf(row.before), shownVersionOf(row.after)], ['modified', '(<2, >=1)', '<2, >=1'])
})

test('a declaration whose range varies only within tolerance leaves its package as it is', () => {
  // The comparison counts `^1.2` and `^1.2.0` as the same range: once on a declaration it leaves unchanged and in no
  // step, once on one it changed otherwise (made optional), which it marks varied within tolerance.
  const before = declaration('app', 'ms', '^1.2'),
    after = declaration('app', 'ms', '^1.2.0')
  const optional = {...declaration('app', 'debug', '^4.1.0'), data: {version: '^4.1.0', optional: true}}
  const relationships = [
    {id: before.id, before, after, status: 'unchanged', correspondence: 'exact'},
    {
      id: optional.id,
      before: declaration('app', 'debug', '^4.1'),
      after: optional,
      status: 'modified',
      correspondence: 'exact',
      varied: [{path: '/data/version', within: true}],
    },
  ]
  const model = rangeModel(['app', 'ms', 'debug'], relationships, [[optional.id]])
  const view = dependencyView(model, model.steps, new Set())
  const shown = name => {
    const row = viewRow(view, name)
    return [row.status, shownVersionOf(row.before), shownVersionOf(row.after)]
  }
  // Each card shows the range as the comparison reads it, the same on both sides.
  assert.deepEqual(shown('package:ms'), ['unchanged', '^1.2.0', '^1.2.0'])
  assert.deepEqual(shown('package:debug'), ['unchanged', '^4.1.0', '^4.1.0'])
  assert.deepEqual(
    view.schedule.map(step => step.entities),
    [[]],
  )
  assert.deepEqual(dependencyFacts(model), [])
})

test('a package installed under an npm alias says the name it is imported as under its own', async () => {
  // `"web-vitals": "^6.2.1"` beside `"web-vitals-soft-navs": "npm:web-vitals@6.2.1"`, as workspace-dependencies reads
  // it: two copies of web-vitals, the alias's key on its dependency.
  const pkg = (id, version) => ({
    id,
    kind: 'external-package',
    label: 'web-vitals',
    data: {name: 'web-vitals', version},
  })
  const declare = (key, range, to) => ({
    id: `dependency:[".","dependencies","${key}"]`,
    kind: 'dependencies',
    from: 'workspace-root',
    to,
    label: range,
    data: {type: 'dependencies', version: range, ...(key === 'web-vitals' ? {} : {alias: key})},
  })
  const extraction = (relationships, copies) => ({
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [
      {id: 'workspace-root', kind: 'package', label: 'alias-repro', data: {workspaceMember: true, name: 'alias-repro'}},
      ...copies,
    ],
    relationships,
  })
  const aliased = pkg('package:web-vitals', '6.2.1'),
    real = pkg('package:web-vitals@6.2.3', '6.2.3')
  const both = extraction(
    [declare('web-vitals', '^6.2.1', real.id), declare('web-vitals-soft-navs', 'npm:web-vitals@6.2.1', aliased.id)],
    [aliased, real],
  )
  const view = dependencyView(extractionModel(both), [], new Set())
  const note = id => importNote(viewRow(view, id).after)
  assert.equal(note('package:web-vitals'), 'imported as web-vitals-soft-navs')
  assert.equal(note('package:web-vitals@6.2.3'), undefined)
  assert.equal(note('workspace-root'), undefined)
  // One copy both imports share (pnpm's, or no lockfile's) is also imported under its own name.
  const shared = extraction(
    [declare('web-vitals', '^6.2.1', aliased.id), declare('web-vitals-soft-navs', 'npm:web-vitals@6.2.1', aliased.id)],
    [aliased],
  )
  assert.equal(
    importNote(viewRow(dependencyView(extractionModel(shared), [], new Set()), 'package:web-vitals').after),
    'also imported as web-vitals-soft-navs',
  )
  // Adding or removing the alias changes the dependency, not the package: its card stays unchanged and lists no field
  // for it, and its subtitle changes in the dependency's step, so it has changed by the end.
  const alone = extraction([declare('web-vitals', '^6.2.1', aliased.id)], [aliased])
  const alias = 'dependency:[".","dependencies","web-vitals-soft-navs"]'
  for (const [from, to, after] of [
    [alone, shared, 'also imported as web-vitals-soft-navs'],
    [shared, alone, undefined],
  ]) {
    const model = await compare(from, to)
    const changed = dependencyView(model, scheduleSteps(model), new Set())
    const row = viewRow(changed, 'package:web-vitals')
    assert.equal(row.status, 'unchanged')
    assert.equal(importNote(row.after), after)
    assert.deepEqual(packageFields({...row, status: 'modified'}), [])
    for (const steps of [changed.schedule, changed.model.steps, changed.model.reverseSteps ?? []]) {
      for (const step of steps.filter(candidate => candidate.relationships.includes(alias))) assert.ok(step.entities.includes(row.id))
    }
    const timing = transitionTiming(changed.model, changed.schedule, new Map(changed.model.entities.map(item => [item.id, item])))
    assert.equal(importNote(timing.displayed(row, 1)), after)
  }
  // A range update on the package in an earlier step leaves its subtitle to the alias's step.
  const range = 'dependency:[".","dependencies","web-vitals"]'
  const updated = extraction(
    [declare('web-vitals', '^6.2.2', aliased.id), declare('web-vitals-soft-navs', 'npm:web-vitals@6.2.1', aliased.id)],
    [aliased],
  )
  const model = await compare(alone, updated)
  const [first] = scheduleSteps(model)
  const separate = [range, alias].map((id, index) => ({...first, index, entities: [], relationships: [id]}))
  const stepped = dependencyView(model, separate, new Set())
  assert.deepEqual(
    stepped.schedule.map(step => step.entities.includes('package:web-vitals')),
    [false, true],
  )
})

/** Relationships drawn through a card other than their own endpoints, at each progress. */
function crossings(transition, progresses) {
  const failures = new Set()
  for (const progress of progresses) {
    const frame = transition(progress)
    const cards = frame.nodes.filter(node => !node.group && node.opacity > 0.5)
    for (const edge of frame.edges.filter(candidate => !candidate.containment && candidate.opacity > 0.5)) {
      const points = sampleSpline(edge.points, 3)
      for (const card of cards) {
        if (card.id === edge.fromId || card.id === edge.toId) continue
        const [left, right, top, bottom] = [
          card.x - card.width / 2 + 2,
          card.x + card.width / 2 - 2,
          card.y - card.height / 2 + 2,
          card.y + card.height / 2 - 2,
        ]
        if (points.some(point => point.x > left && point.x < right && point.y > top && point.y < bottom)) {
          failures.add(`${edge.key} through ${card.id} at ${progress}`)
        }
      }
    }
  }
  return [...failures]
}

async function dependencyTransition(from, to) {
  const model = await compare(fixture(from), fixture(to))
  const schedule = scheduleSteps(model)
  const view = dependencyView(model, schedule, new Set())
  return {schedule: view.schedule, transition: await createGraphTransition(view.model, view.schedule, {orientation: 'horizontal'})}
}

test('routes out of one card drawn differently keep their own ports when one is untangled around the cards', async () => {
  // The Composer monorepo's diff, its cards as tall as the diff draws them: billing's modified dependency on
  // moneyphp/money runs straight on, its unchanged one on support turns back, and untangling the routes into support
  // once sent that one along ELK's course, from the middle of billing's face, hiding the modified route's first leg.
  const model = await compare(fixture('composer-storefront-2024'), fixture('composer-storefront-2025'))
  const view = dependencyView(model, scheduleSteps(model), new Set(), 'primary', model)
  const tall = {'project:.': 136, 'package:monolog%2Fmonolog': 100, 'package:guzzlehttp%2Fguzzle': 88, 'package:phpunit%2Fphpunit': 100}
  const heights = new Map(view.model.entities.map(row => [row.id, tall[row.id] ?? 60]))
  const transition = await createGraphTransition(view.model, view.schedule, {orientation: 'horizontal', footer: true, diffOnly: {heights}})
  const leaving = transition.diff.edges.filter(edge => edge.fromId === 'project:packages%2Fbilling')
  const start = edge => `${edge.points[0].x},${edge.points[0].y}`
  assert.equal(leaving.length, 2)
  assert.notEqual(start(leaving[0]), start(leaving[1]), leaving.map(start).join(' and '))
})

test('while scrubbing a dependency graph, no visible relationship passes through a visible card', async () => {
  const frames = Array.from({length: 201}, (_, index) => index / 200)
  for (const [from, to] of [
    ['npm-workspace-v2', 'npm-workspace-v3'],
    ['npm-workspace-v3', 'npm-workspace-v2'],
    ['nuget-before', 'nuget-after'],
    ['nuget-library-before', 'nuget-library-after'],
  ]) {
    const {transition} = await dependencyTransition(from, to)
    assert.deepEqual(crossings(transition, frames).slice(0, 8), [], `${from} to ${to}`)
  }
  // A major upgrade, or a year of releases, rewires dozens of packages at once: routes may brush
  // a card while cards make room or close gaps, but never at rest, at either endpoint or a step's hold.
  for (const [from, to] of [
    ['npm-workspace-v1', 'npm-workspace-v2'],
    ['python-workspace-2025', 'python-workspace-2026'],
  ]) {
    const {schedule, transition} = await dependencyTransition(from, to)
    assert.deepEqual(crossings(transition, [0, 1, ...stepEnds(schedule, 1)]).slice(0, 8), [], `${from} to ${to}`)
  }
})

test('primary paths: each package keeps the edge that pulls it in and every added or removed dependency; a card counts the dependents not connected to it', async () => {
  for (const [beforeFixture, afterFixture] of [
    ['npm-workspace-v1', 'npm-workspace-v2'],
    ['npm-workspace-v2', 'npm-workspace-v3'],
    ['nuget-before', 'nuget-after'],
    ['nuget-library-before', 'nuget-library-after'],
    ['python-workspace-2025', 'python-workspace-2026'],
  ]) {
    const model = await compare(fixture(beforeFixture), fixture(afterFixture))
    const every = dependencyView(model, scheduleSteps(model), new Set(), 'all')
    const primary = dependencyView(model, scheduleSteps(model), new Set(), 'primary')
    // The same packages: only edges are left out.
    assert.deepEqual(ids(primary), ids(every))
    const kept = new Set(primary.model.relationships.map(row => row.id))
    const dropped = every.model.relationships.filter(row => !kept.has(row.id))
    // Never a structural change: what's left out is unchanged or a version-range update.
    for (const row of dropped) assert.ok(row.status === 'unchanged' || row.status === 'modified', `${row.id} is ${row.status}`)
    const pairs = row =>
      ['before', 'after']
        .filter(side => row[side])
        .map(side => ({from: model.entityRow[side].get(row[side].from), to: model.entityRow[side].get(row[side].to)}))
    // A card counts the dependents not connected to it: those it doesn't draw as cards, whichever edges are drawn, and
    // those whose edges primary paths leave out. Never one whose edge is drawn.
    const drawn = new Set(primary.model.relationships.flatMap(row => pairs(row).map(({from, to}) => `${from}>${to}`)))
    const expected = new Map([...every.hiddenDependents].map(([id, dependents]) => [id, new Set(dependents)]))
    for (const row of dropped) {
      for (const {from, to} of pairs(row)) {
        if (!drawn.has(`${from}>${to}`)) expected.set(to, new Set([...(expected.get(to) ?? []), from]))
      }
    }
    assert.deepEqual(new Map([...primary.hiddenDependents].map(([id, dependents]) => [id, new Set(dependents)])), expected)
    const cards = new Set(ids(primary))
    for (const [id, dependents] of every.hiddenDependents) {
      assert.ok(cards.has(id), id)
      for (const from of dependents) assert.ok(!cards.has(every.folded.get(from) ?? from), `${id} counts ${from}, a card`)
    }
    for (const [id, dependents] of primary.hiddenDependents) {
      for (const from of dependents) assert.ok(!drawn.has(`${from}>${id}`), `${id} counts ${from}, whose edge is drawn`)
    }
    // Every shown package but the roots still has a drawn edge into it.
    const into = new Set(primary.model.relationships.flatMap(row => pairs(row).map(({to}) => to)))
    for (const row of primary.model.entities) {
      if (!primary.roots.has(row.id) && every.model.relationships.some(edge => pairs(edge).some(({to}) => to === row.id))) {
        assert.ok(into.has(row.id), `${row.id} lost every edge into it`)
      }
    }
  }
  // With every package shown, Express 5 shares many: a third of the edges go, all of them range updates.
  const model = await compare(fixture('npm-workspace-v1'), fixture('npm-workspace-v2'))
  const every = dependencyView(model, scheduleSteps(model), 'all', 'all').model.relationships.length
  const primary = dependencyView(model, scheduleSteps(model), 'all', 'primary').model.relationships.length
  assert.ok(primary <= every * 0.75, `${primary} of ${every} edges drawn`)
})

test("primary paths keep a package's edges when leaving them out would leave it with none", async () => {
  // Two workspace members use one package: the second's only edge isn't on the package's primary path.
  const workspace = id => ({id, kind: 'workspace', label: id, data: {workspaceMember: true}})
  const uses = (from, to) => ({id: `${from}>${to}`, kind: 'depends-on', from, to})
  const entities = [...['workspace:a', 'workspace:b'].map(workspace), {id: 'package:shared', kind: 'external-package', label: 'shared'}]
  const relationships = [uses('workspace:a', 'package:shared'), uses('workspace:b', 'package:shared')]
  const view = dependencyView(extractionModel({protocolVersion: 0, schema: 'graph/v0', entities, relationships}), [], new Set(), 'primary')
  assert.deepEqual(
    view.model.relationships.map(row => row.id).toSorted(),
    relationships.map(row => row.id),
  )
  assert.equal(view.hiddenDependents.size, 0, 'no package counts a dependent whose edge is drawn')
  // Each revision on its own: an edge the second member gains (or loses) in one revision never stands in for the edge
  // it needs in the other.
  const graph = edges => ({
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [...entities, {id: 'package:new', kind: 'external-package', label: 'new'}],
    relationships: edges,
  })
  const gained = [...relationships, uses('workspace:b', 'package:new')]
  for (const [from, to] of [
    [relationships, gained],
    [gained, relationships],
  ]) {
    const model = await compare(graph(from), graph(to))
    const compared = dependencyView(model, scheduleSteps(model), new Set(), 'primary')
    assert.ok(
      compared.model.relationships.some(row => row.id === 'workspace:b>package:shared'),
      'the edge the second member needs where it has no other is kept',
    )
    assert.equal(compared.hiddenDependents.size, 0)
  }
})

test("the Changes scope of an added dependency draws the path to the package that declares it, not the target's other dependents", () => {
  // A monorepo: the workspace has a renderer and an integration, which both use linkedom; fixtures use the integration.
  const workspace = id => ({id, kind: 'workspace', label: id, data: {workspaceMember: true}})
  const external = id => ({id, kind: 'external-package', label: id})
  const uses = (from, to) => ({id: `${from}>${to}`, kind: 'depends-on', from, to})
  const fixtures = Array.from({length: 40}, (_, index) => `workspace:fixture-${index}`)
  const entities = [...['workspace:root', 'workspace:renderer', 'workspace:mdx', ...fixtures].map(workspace), external('package:linkedom')]
  const relationships = [
    uses('workspace:root', 'workspace:renderer'),
    uses('workspace:root', 'workspace:mdx'),
    uses('workspace:mdx', 'package:linkedom'),
    ...fixtures.map(id => uses(id, 'workspace:mdx')),
  ]
  const added = uses('workspace:renderer', 'package:linkedom')
  const graph = edges => ({protocolVersion: 0, schema: 'graph/v0', entities, relationships: edges})
  const model = comparisonModel(graph(relationships), graph([...relationships, added]), {
    protocolVersion: 0,
    changes: [{id: added.id, collection: 'relationships', before: [], after: [added.id], status: 'added', correspondence: 'none'}],
    steps: [{changes: [added.id]}],
  })
  // What the canvas lays out under the Changes scope with a renderer's context (as the kit's shell adds it).
  const laidOut = context => {
    const scope = changesScope(model, {query: '', changesOnly: true, ids: null})
    const shown = new Set([...scope.shown, ...context(model, scope.changes)])
    return scopedModel(model, shown)
      .model.entities.map(row => row.id)
      .toSorted()
  }
  assert.deepEqual(laidOut(dependencyContext), ['package:linkedom', 'workspace:renderer', 'workspace:root'])
  // Following every dependent of both ends drew the integration and every fixture besides.
  const both = laidOut((all, changes) => followContext(all, changes, {incoming: () => true}))
  assert.equal(both.length, entities.length)
  // A changed package keeps only the path that pulls it in first, from the workspace member that declares it, not the
  // fixtures that use that member.
  const bumped = comparisonModel(graph(relationships), graph(relationships), {
    protocolVersion: 0,
    changes: [],
    steps: [],
  })
  assert.deepEqual([...dependencyContext(bumped, new Set(['package:linkedom']))].toSorted(), [
    'workspace:mdx',
    'workspace:mdx>package:linkedom',
  ])
})

test('the Changes scope of a large Cargo workspace lays out one changed crate with only the crates that use it', () => {
  // cargo-dependencies: every crate is a `package`, its workspace's flagged `workspaceMember`; 90 workspace crates and
  // 600 crates from crates.io, nearly every workspace crate using one errors crate.
  const crate = (name, member) => ({
    id: `cargo:${name}:${member ? 'local' : '1.0.0'}`,
    kind: 'package',
    label: name,
    data: {version: member ? '0.0.1' : '1.0.0', workspaceMember: member},
  })
  const uses = (from, to) => ({id: `depends-on:${from.id}:${to.id}`, kind: 'depends-on', from: from.id, to: to.id})
  const [root, dispatch, requirements, errors] = ['uv', 'uv-dispatch', 'uv-requirements', 'uv-errors'].map(name => crate(name, true))
  const members = Array.from({length: 86}, (_, index) => crate(`uv-crate-${index}`, true))
  const external = Array.from({length: 600}, (_, index) => crate(`crate-${index}`, false))
  const relationships = [
    uses(root, dispatch),
    uses(dispatch, requirements),
    ...members.flatMap(member => [uses(root, member), uses(member, errors)]),
    ...[requirements, errors, ...members].flatMap((member, index) =>
      [0, 1, 2].map(step => uses(member, external[(index * 7 + step) % 600])),
    ),
  ]
  const entities = [root, dispatch, requirements, errors, ...members, ...external]
  const graph = (edges, items = entities) => ({protocolVersion: 0, schema: 'graph/v0', entities: items, relationships: edges})
  const laidOut = (model, context) => {
    const scope = changesScope(model, {query: '', changesOnly: true, ids: null})
    const shown = new Set([...scope.shown, ...context(model, scope.changes)])
    return scopedModel(model, shown)
      .model.entities.map(row => row.id)
      .toSorted()
  }
  const every = (all, changes) => followContext(all, changes, {incoming: () => true})
  // uv-requirements starts using uv-errors.
  const added = uses(requirements, errors)
  const edge = comparisonModel(graph(relationships), graph([...relationships, added]), {
    protocolVersion: 0,
    changes: [{id: added.id, collection: 'relationships', before: [], after: [added.id], status: 'added', correspondence: 'none'}],
    steps: [{changes: [added.id]}],
  })
  assert.deepEqual(laidOut(edge, dependencyContext), [dispatch.id, errors.id, requirements.id, root.id].toSorted())
  assert.ok(laidOut(edge, every).length > members.length, 'every crate using uv-errors, before')
  // One crate from crates.io changes version: the crates using it, and what uses them, up to the workspace.
  const bumped = {...external[22], data: {...external[22].data, version: '1.1.0'}}
  const version = comparisonModel(
    graph(relationships),
    graph(
      relationships,
      entities.map(item => (item.id === bumped.id ? bumped : item)),
    ),
    {
      protocolVersion: 0,
      changes: [
        {id: bumped.id, collection: 'entities', before: [bumped.id], after: [bumped.id], status: 'modified', correspondence: 'exact'},
      ],
      steps: [{changes: [bumped.id]}],
    },
  )
  // Only uv-crate-1, a workspace member, uses it: its path ends there.
  assert.deepEqual(laidOut(version, dependencyContext), [bumped.id, members[1].id].toSorted())
})

test('the Changes scope of a shared package bump draws the path to the fold that counts it, and counts the other direct dependencies', () => {
  // A Gemfile whose 16 direct gems all use stringio, as in a Dependabot bump of a shared transitive gem.
  const gem = (name, version) => ({id: `gem:${name}`, kind: 'external-package', label: name, data: {version}})
  const project = {id: 'project:Gemfile', kind: 'project', label: 'Gemfile'}
  const direct = Array.from({length: 16}, (_, index) => gem(`gem-${String(index).padStart(2, '0')}`, '1.0.0'))
  const uses = (from, to) => ({id: `${from.id}>${to.id}`, kind: 'depends-on', from: from.id, to: to.id})
  const relationships = [...direct.flatMap(item => [uses(project, item), uses(item, gem('stringio', ''))])]
  const graph = stringio => ({protocolVersion: 0, schema: 'graph/v0', entities: [project, ...direct, stringio], relationships})
  const model = comparisonModel(graph(gem('stringio', '3.1.1')), graph(gem('stringio', '3.1.2')), {
    protocolVersion: 0,
    changes: [
      {
        id: 'gem:stringio',
        collection: 'entities',
        before: ['gem:stringio'],
        after: ['gem:stringio'],
        status: 'modified',
        correspondence: 'exact',
      },
    ],
    steps: [{changes: ['gem:stringio']}],
  })
  const scope = changesScope(model, {query: '', changesOnly: true, ids: null})
  const shown = new Set([...scope.shown, ...dependencyContext(model, scope.changes)])
  const scoped = scopedModel(model, shown).model
  // One direct gem, the first that pulls stringio in, instead of all sixteen.
  assert.deepEqual(scoped.entities.map(row => row.id).toSorted(), ['gem:gem-00', 'gem:stringio', 'project:Gemfile'])
  // Its fold holds the change and says the other fifteen reach it too; a view of everything draws them, so says nothing.
  const view = dependencyView(scoped, scheduleSteps(scoped), new Set(), 'primary', model)
  assert.deepEqual(view.held.get('gem:gem-00'), 1)
  const reach = view.reach.get('transitive:gem:gem-00')
  assert.deepEqual([reach.labels, reach.dependents.size], [['stringio'], 15])
  assert.equal(dependencyView(model, scheduleSteps(model), new Set(), 'primary').reach.size, 0)
})

/**
 * A comparison of two synthetic dependency graphs, with each changed row its own step, and the dependency view of its
 * Changes scope (as the kit's shell narrows it, with the renderer's context) and of All.
 */
function sharedChildViews(before, after) {
  const changed = (id, collection) => {
    const [a, b] = [before, after].map(graph => JSON.stringify(graph[collection].find(row => row.id === id)))
    return a !== b
  }
  const changes = ['entities', 'relationships'].flatMap(collection =>
    after[collection]
      .filter(row => changed(row.id, collection))
      .map(row => ({id: row.id, collection, before: [row.id], after: [row.id], status: 'modified', correspondence: 'exact'})),
  )
  const model = comparisonModel(before, after, {protocolVersion: 0, changes, steps: changes.map(change => ({changes: [change.id]}))})
  const scope = changesScope(model, {query: '', changesOnly: true, ids: null})
  const scoped = scopedModel(model, new Set([...scope.shown, ...dependencyContext(model, scope.changes)])).model
  const pairs = view => view.model.relationships.map(row => `${(row.after ?? row.before).from}>${(row.after ?? row.before).to}`).toSorted()
  return {
    changes: dependencyView(scoped, scheduleSteps(scoped), new Set(), 'primary', model),
    all: dependencyView(model, scheduleSteps(model), new Set(), 'primary'),
    pairs,
  }
}

test('an added fold counts the packages that came with it, and names the ones already installed apart', async () => {
  // As koel adding laravel/reverb: its new ratchet/rfc6455 requires symfony/polyfill-php80, which symfony/console already
  // pulled in. The Changes scope leaves console out, so only reverb's fold reaches the polyfill, and that Added fold
  // once counted it with the packages that came with reverb.
  const project = {id: 'project:app', kind: 'project', label: 'app'}
  const pkg = id => ({id: `pkg:${id}`, kind: 'external-package', label: id, data: {version: '1.0.0'}})
  const requires = (from, to) => ({id: `${from}>${to}`, kind: 'depends-on', from, to})
  const graph = (entities, relationships) => ({protocolVersion: 0, schema: 'graph/v0', entities, relationships})
  const names = ['laravel/framework', 'symfony/console', 'symfony/polyfill-php80', 'laravel/reverb', 'ratchet/rfc6455', 'clue/redis-react']
  const [framework, symfonyConsole, polyfill, reverb, ratchet, redis] = names.map(pkg)
  const before = graph(
    [project, framework, symfonyConsole, polyfill],
    [requires(project.id, framework.id), requires(framework.id, symfonyConsole.id), requires(symfonyConsole.id, polyfill.id)],
  )
  const withReverb = (...relationships) =>
    graph(
      [...before.entities, reverb, ratchet, redis],
      [...before.relationships, requires(project.id, reverb.id), requires(reverb.id, ratchet.id), ...relationships],
    )
  // The Changes scope, as the renderer draws it.
  const changesView = async (from, to) => {
    const all = await compare(from, to)
    const scope = changesScope(all, {query: '', changesOnly: true, ids: null})
    const {ids: context, groups} = subsetContext(all, scope, dependencyContext, 'dependencies', 'omit', true)
    const scoped = scopedModel(all, new Set([...scope.shown, ...context]), 'omit', new Set(), groups).model
    return viewRow(dependencyView(scoped, scheduleSteps(scoped), new Set(), 'primary', all), 'transitive:pkg:laravel/reverb')
  }
  const after = withReverb(requires(reverb.id, redis.id), requires(ratchet.id, polyfill.id))
  const added = await changesView(before, after)
  assert.equal(added.status, 'added')
  assert.equal(added.after.label, '2 more packages, 1 already installed')
  // It still counts everything it holds, which is what expanding it opens.
  assert.equal(added.after.data.count, 3)
  // Removed, it counts what left with it, and names what is still installed.
  const removed = await changesView(after, before)
  assert.equal(removed.status, 'removed')
  assert.equal(removed.before.label, '2 more packages, 1 still installed')
  // Holding nothing new, it says so.
  const ratchetOnly = graph(
    [...before.entities, reverb],
    [...before.relationships, requires(project.id, reverb.id), requires(reverb.id, polyfill.id)],
  )
  assert.equal((await changesView(before, ratchetOnly)).after.label, '1 more package, already installed')
  // With only new packages, it reads as it always has.
  assert.equal((await changesView(before, withReverb(requires(reverb.id, redis.id)))).after.label, '2 more packages')
})

test('the Changes scope draws the edge from each drawn dependent of a shared package, and counts only those it leaves out', async () => {
  // As a Composer bump of brick/math that the framework, its database and its validation components each widen their
  // constraint for: each is drawn for its own change, and once drew no edge to math, which said `+2 dependents`.
  const project = {id: 'project:app', kind: 'project', label: 'app'}
  const pkg = id => ({id: `pkg:${id}`, kind: 'external-package', label: id, data: {version: '1.0.0'}})
  const requires = (from, to, constraint) => ({id: `${from}>${to}`, kind: 'depends-on', from, to, data: {constraint}})
  const [database, validation, other, math] = ['database', 'validation', 'other', 'math'].map(pkg)
  const graph = constraint => ({
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [project, database, validation, other, math],
    relationships: [
      ...[database, validation, other].map(item => requires(project.id, item.id, '^1')),
      ...[project, database, validation].map(item => requires(item.id, math.id, constraint)),
      // A dependent of math with no change of its own, which the Changes scope leaves out.
      requires(other.id, math.id, '^0.20'),
    ],
  })
  const {changes, all, pairs} = sharedChildViews(graph('^0.20'), graph('^0.20 || ^1.0'))
  assert.deepEqual(changes.model.entities.map(row => row.id).toSorted(), ['pkg:database', 'pkg:math', 'pkg:validation', 'project:app'])
  // Both ends drawn, so the edge is: every changed constraint, from each component that widens it.
  assert.deepEqual(pairs(changes), [
    'pkg:database>pkg:math',
    'pkg:validation>pkg:math',
    'project:app>pkg:database',
    'project:app>pkg:math',
    'project:app>pkg:validation',
  ])
  // The card counts only the dependent it leaves out.
  assert.deepEqual([...changes.hiddenDependents], [['pkg:math', ['pkg:other']]])
  // All keeps primary paths (the Every dependency toggle draws the rest): math counts the drawn dependents whose edges
  // it leaves out, so none reads as unrelated to it.
  for (const from of ['database', 'other', 'validation']) assert.ok(!pairs(all).includes(`pkg:${from}>pkg:math`), from)
  assert.deepEqual([...all.hiddenDependents], [['pkg:math', ['pkg:database', 'pkg:other', 'pkg:validation']]])
  // The edges it now draws route around the cards while the comparison plays, not only at its ends.
  const transition = await createGraphTransition(changes.model, changes.schedule, {orientation: 'horizontal'})
  assert.deepEqual(
    crossings(
      transition,
      Array.from({length: 101}, (_, index) => index / 100),
    ),
    [],
  )
})

test("a shared package's unchanged second parent keeps its edge in the Changes scope, and All counts it with the dependents it folds", () => {
  // As a Python bump of virtualenv that pre-commit uses: pre-commit is drawn for its own bump, but its unchanged
  // dependency on virtualenv isn't on virtualenv's primary path.
  const project = {id: 'project:app', kind: 'project', label: 'app'}
  const pkg = (id, version) => ({id: `pkg:${id}`, kind: 'external-package', label: id, data: {version}})
  const uses = (from, to) => ({id: `${from}>${to}`, kind: 'depends-on', from, to})
  const graph = version => ({
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [project, pkg('build', '1.0.0'), pkg('pre-commit', version), pkg('tool', '1.0.0'), pkg('virtualenv', version)],
    relationships: [
      ...['build', 'pre-commit', 'virtualenv'].map(id => uses(project.id, `pkg:${id}`)),
      uses('pkg:build', 'pkg:virtualenv'),
      uses('pkg:pre-commit', 'pkg:virtualenv'),
      // A transitive package, folded into build's summary card, that uses virtualenv too.
      uses('pkg:build', 'pkg:tool'),
      uses('pkg:tool', 'pkg:virtualenv'),
    ],
  })
  const {changes, all, pairs} = sharedChildViews(graph('20.0.0'), graph('21.0.0'))
  assert.deepEqual(changes.model.entities.map(row => row.id).toSorted(), ['pkg:pre-commit', 'pkg:virtualenv', 'project:app'])
  assert.ok(pairs(changes).includes('pkg:pre-commit>pkg:virtualenv'), pairs(changes).join(', '))
  assert.deepEqual([...changes.hiddenDependents], [['pkg:virtualenv', ['pkg:build', 'pkg:tool']]])
  // All draws build and pre-commit without their edges to virtualenv, and folds tool into build's summary: all three
  // are counted.
  assert.ok(!pairs(all).includes('pkg:pre-commit>pkg:virtualenv'))
  assert.deepEqual([...all.hiddenDependents], [['pkg:virtualenv', ['pkg:build', 'pkg:pre-commit', 'pkg:tool']]])
})

test("a changed package's path keeps its NuGet framework's project, and one no root reaches keeps its dependents", () => {
  const entity = (id, kind, label = id) => ({id, kind, label, data: {version: '1.0.0'}})
  const relate = (kind, from, to) => ({id: `${kind}:${from}>${to}`, kind, from, to})
  const graph = version => ({
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [
      {id: 'project:App', kind: 'project', label: 'App'},
      {id: 'target:net9.0', kind: 'target-framework', label: 'net9.0'},
      entity('pkg:Json', 'package'),
      {...entity('pkg:Native', 'package'), data: {version}},
      // Project references the lock file lists but no root declares: no root reaches them.
      entity('ref:Host', 'project-reference'),
      entity('ref:Core', 'project-reference'),
      {...entity('ref:Native', 'package'), data: {version}},
    ],
    relationships: [
      relate('targets', 'project:App', 'target:net9.0'),
      relate('direct-dependency', 'target:net9.0', 'pkg:Json'),
      relate('depends-on', 'pkg:Json', 'pkg:Native'),
      relate('depends-on', 'ref:Host', 'ref:Core'),
      relate('depends-on', 'ref:Core', 'ref:Native'),
    ],
  })
  const model = comparisonModel(graph('1.0.0'), graph('1.0.1'), {protocolVersion: 0, changes: [], steps: []})
  // The framework is drawn on its project's card, so the path keeps the project and what joins them.
  assert.deepEqual([...dependencyContext(model, new Set(['pkg:Native']))].toSorted(), [
    'depends-on:pkg:Json>pkg:Native',
    'direct-dependency:target:net9.0>pkg:Json',
    'pkg:Json',
    'project:App',
    'target:net9.0',
    'targets:project:App>target:net9.0',
  ])
  // No root reaches it, so it never folds: it keeps everything that depends on it.
  const unreached = [...dependencyContext(model, new Set(['ref:Native']))].filter(id => !id.includes('>')).toSorted()
  assert.deepEqual(unreached, ['ref:Core', 'ref:Host'])
  // The project folded onto its framework's card is connected to it: the card counts no dependent.
  const {changes} = sharedChildViews(graph('1.0.0'), graph('1.0.1'))
  assert.equal(changes.folded.get('project:App'), 'target:net9.0')
  assert.deepEqual([...changes.hiddenDependents], [])
})

test("a fold's note names its changed package when the name fits, and counts alone when it doesn't", () => {
  const dependents = new Set(['a', 'b'])
  assert.equal(reachNote({labels: ['stringio'], dependents}, 'en'), 'stringio: +2 dependents')
  assert.equal(reachNote({labels: ['@opentelemetry/instrumentation-http'], dependents}, 'en'), '+2 dependents')
  assert.equal(reachNote({labels: ['stringio', 'msgpack'], dependents}, 'en'), '+2 dependents')
})

test('a summary card whose count changes says so in its label, in words, never as a raw count field', async () => {
  const {scenarios} = JSON.parse(readFileSync(new URL('../scenarios.json', import.meta.url), 'utf8'))
  const name = path => path.replace(/^fixtures\//u, '').replace(/\.json$/u, '')
  let seen = 0
  for (const scenario of scenarios.filter(
    item => item.renderer === 'dependencies' && typeof item.before === 'string' && typeof item.after === 'string',
  )) {
    const model = await compare(fixture(name(scenario.before)), fixture(name(scenario.after)))
    const view = dependencyView(model, scheduleSteps(model), new Set())
    for (const summary of summaries(view)) {
      if (!summary.before || !summary.after || summary.before.data.count === summary.after.data.count) continue
      seen++
      assert.match(summary.after.label, /^\d+ more packages?$/u, summary.id)
      // Its data differs only in the count, which the kit would list as a field (`count 8 → 10`) but the card doesn't.
      assert.deepEqual(
        fieldLines(summary).map(line => line.key),
        ['count'],
      )
      assert.equal(packageFields(summary), undefined, `${scenario.id}: ${summary.id} lists no fields`)
    }
  }
  assert.ok(seen > 0, 'a scenario has a summary card whose count changes')
})

test('a summary card counting no change is compact and says so in words; a changed one keeps its full card', async () => {
  const model = await compare(fixture('npm-workspace-v2'), fixture('npm-workspace-v3'))
  const statuses = new Set()
  for (const expansion of [new Set(), new Set(['package:express'])]) {
    for (const summary of summaries(dependencyView(model, scheduleSteps(model), expansion))) {
      statuses.add(summary.status)
      const open = summary.after?.data?.expanded === true
      const compact = summary.status === 'unchanged'
      assert.equal(isCompactSummary(summary), compact, summary.id)
      for (const side of [summary.before, summary.after].filter(Boolean)) {
        if (compact) assert.match(side.label, /^\d+ transitive packages?$/u, summary.id)
        else assert.match(side.label, open ? /^Collapse \d+ packages?$/u : /^\d+ more packages?$/u, summary.id)
      }
    }
  }
  // The scenario has both kinds: unchanged summaries, and react-dom's, which counts the scheduler's bump.
  assert.ok(statuses.has('unchanged') && statuses.has('modified'), [...statuses].join(', '))
  assert.equal(isCompactSummary({id: 'package:react', status: 'unchanged'}), false, 'only summary cards are compact')
})

/** The frame's declared words, as the dependency renderer declares them for a document (`dependencyNouns`). */
const declared = model => kind => {
  const noun = dependencyNouns(model)[kind]
  return typeof noun === 'object' ? noun : undefined
}

test('an npm neighbour group counts its members as the graph names them, packages, not external packages', () => {
  for (const count of [1, 3]) {
    const members = Array.from({length: count}, (_, index) => ({
      after: {kind: 'external-package', id: `package:p${index}`, label: `p${index}`},
    }))
    // The graph names each member by the kind it draws it as (`displayKind`), in its words (`drawnNouns`), with the
    // kit's `foldLabel`.
    const model = {entities: members}
    const nouns = drawnNouns(model, declared(model))
    assert.equal(foldLabel(members, displayKind, nouns), `${count} unchanged ${count === 1 ? 'package' : 'packages'}`)
    // With no words declared, the kind as written: never a plural derived from it.
    assert.equal(foldLabel(members, displayKind), `package (${count}) unchanged`)
    assert.equal(foldLabel(members), `external-package (${count}) unchanged`, 'by default, as extracted')
  }
})

test('a workspace member whose own version changes groups its unchanged dependencies as packages and a workspace', async () => {
  const {scenarios} = JSON.parse(readFileSync(new URL('../scenarios.json', import.meta.url), 'utf8'))
  const scenario = scenarios.find(item => item.id === 'npm-workspace-member-version')
  const name = path => path.replace(/^fixtures\//u, '').replace(/\.json$/u, '')
  const all = await compare(fixture(name(scenario.before)), fixture(name(scenario.after)))
  const scope = changesScope(all, {query: '', changesOnly: true, ids: null})
  const {ids: context, groups} = subsetContext(all, scope, dependencyContext, 'dependencies', 'omit', true)
  // The kit labels the group with the kinds as extracted; the graph relabels it with its own (`namedGroups`).
  const scoped = namedGroups(
    scopedModel(all, new Set([...scope.shown, ...context]), 'omit', new Set(), groups).model,
    {all, groups},
    drawnNouns(all, declared(all)),
  )
  const view = dependencyView(scoped, scheduleSteps(scoped), new Set(), 'primary', all)
  const cards = view.model.entities.filter(row => isNeighbourGroup(row.id)).map(row => [row.after.kind, row.after.label])
  // express and zod are packages; @shop/web, a workspace member, is a workspace.
  assert.deepEqual(cards, [['package', 'Unchanged: 2 packages and 1 workspace']])
  // Its link is named from the revisions, in the same words.
  const group = view.model.entities.find(row => isNeighbourGroup(row.id))
  assert.equal(scoped.after.entities.find(entity => entity.id === group.id)?.label, 'Unchanged: 2 packages and 1 workspace')
})

test('an opened summary that counts a changed package stays a full modified card, its link modified too', async () => {
  const model = await compare(fixture('npm-workspace-v2'), fixture('npm-workspace-v3'))
  const id = 'transitive:package:react-dom'
  const closed = viewRow(dependencyView(model, scheduleSteps(model), new Set()), id)
  const view = dependencyView(model, scheduleSteps(model), new Set(['package:react-dom']))
  const opened = viewRow(view, id)
  // It counts the scheduler, which React DOM's bump moves; opening it reveals the scheduler but changes nothing it counts.
  assert.ok(ids(view).includes('package:scheduler'))
  assert.equal(closed.status, 'modified')
  assert.equal(opened.status, 'modified')
  assert.equal(isCompactSummary(opened), false)
  assert.deepEqual(
    [opened.before.data, opened.after.data],
    [
      {count: 1, expanded: true},
      {count: 1, expanded: true},
    ],
  )
  assert.equal(view.model.relationships.find(row => row.id === 'transitive-edge:package:react-dom')?.status, 'modified')
})

test('the graph counts the kinds it draws in their own words, never in those of the kind the summary bar renames', () => {
  const rows = entities => ({entities: entities.map(entity => ({id: entity.id, before: entity, after: entity}))})
  const frameOf =
    (model, definition = {}) =>
    kind =>
      definition[kind] ?? (typeof dependencyNouns(model)[kind] === 'object' ? dependencyNouns(model)[kind] : undefined)
  // workspace-dependencies: one member, a `package` the summary bar calls a workspace, and installed `external-package`s.
  const npm = rows([
    {id: 'workspace-root', kind: 'package', label: 'app', data: {workspaceMember: true}},
    {id: 'package:vite', kind: 'external-package', label: 'vite'},
  ])
  assert.deepEqual(dependencyNouns(npm).package, {singular: 'workspace', plural: 'workspaces'})
  const npmNouns = drawnNouns(npm, frameOf(npm))
  assert.deepEqual(npmNouns('package'), {singular: 'package', plural: 'packages'})
  assert.deepEqual(npmNouns('workspace'), {singular: 'workspace', plural: 'workspaces'})
  // A definition's noun for the extracted kind is the drawn kind's.
  const named = drawnNouns(npm, frameOf(npm, {'external-package': {singular: 'npm package', plural: 'npm packages'}}))
  assert.deepEqual(named('package'), {singular: 'npm package', plural: 'npm packages'})
  // cargo-dependencies: one `package` kind drawn as both, so each takes the graph's own words.
  const cargo = rows([
    {id: 'cargo:app', kind: 'package', label: 'app', data: {workspaceMember: true}},
    {id: 'cargo:serde', kind: 'package', label: 'serde', data: {workspaceMember: false}},
  ])
  const cargoNouns = drawnNouns(cargo, frameOf(cargo, {package: {singular: 'crate', plural: 'crates'}}))
  assert.deepEqual(cargoNouns('workspace'), {singular: 'workspace', plural: 'workspaces'})
  assert.deepEqual(cargoNouns('package'), {singular: 'package', plural: 'packages'})
  // A kind drawn as extracted keeps the frame's words: none, where nothing declares them.
  assert.equal(cargoNouns('project'), undefined)
})

test('a package now from another host or kind of source, or with other contents at the same version, says so first', async () => {
  // npm-sources: @acme/ui-kit and clsx move to npm.example.net (clsx with a bump), debug to Git, and ms, which debug
  // pulls in, keeps its version and registry with another integrity hash.
  const model = await compare(fixture('npm-sources-before'), fixture('npm-sources-after'))
  const base = sourceHosts(model, 'before')
  assert.deepEqual([...base], ['https://registry.npmjs.org'])
  const row = id => model.entities.find(item => item.id === id)
  const change = id => sourceChange(row(id), base)
  assert.deepEqual(
    ['@acme/ui-kit', 'clsx', 'debug', 'ms', 'react'].map(name => [
      name,
      change(`package:${name}`)?.change,
      change(`package:${name}`)?.newHost,
    ]),
    [
      ['@acme/ui-kit', 'host', 'https://npm.example.net'],
      ['clsx', 'host', 'https://npm.example.net'],
      ['debug', 'kind', 'ssh://github.com'],
      ['ms', 'contents', undefined],
      ['react', undefined, undefined],
    ],
  )
  // Its card says it in words, first, never as the extraction's raw source or integrity fingerprint.
  assert.deepEqual(packageFields(row('package:@acme/ui-kit'), base), [
    {key: 'Source changed', prose: true, before: 'registry.npmjs.org', after: 'npm.example.net'},
    {key: 'Host new to this workspace', summary: true},
  ])
  assert.deepEqual(packageFields(row('package:debug'), base)[0], {
    key: 'Source changed',
    prose: true,
    before: 'registry.npmjs.org',
    after: 'Git · ssh://github.com',
  })
  const fingerprint = (side, id) => `sha512 ${model.entities.find(item => item.id === id)[side].data.integrity.fingerprint.slice(0, 8)}`
  assert.deepEqual(packageFields(row('package:ms'), base), [
    {key: 'Same version, different contents', summary: true},
    {key: 'integrity', before: fingerprint('before', 'package:ms'), after: fingerprint('after', 'package:ms')},
  ])
  // A host the base revision used isn't new.
  assert.equal(sourceChange(row('package:clsx'), new Set(['https://npm.example.net']))?.newHost, undefined)
  assert.deepEqual(sourceStatus(change('package:ms')), {status: 'modified', glyph: '!', icon: 'warning', label: 'Contents changed'})
  assert.equal(sourceStatus(change('package:@acme/ui-kit')).label, 'New source host')
  assert.equal(sourceStatus({...change('package:clsx'), newHost: undefined}).label, 'Source changed')
  assert.equal(sourceText({kind: 'file'}), 'file')
  assert.equal(sourceText({kind: 'tarball', host: 'http://cdn.example.com'}), 'tarball · http://cdn.example.com')

  // The summary bar counts them first, filtering to their packages; clsx's bump is counted as one too.
  assert.deepEqual(
    dependencyFacts(model).map(fact => [fact.id, fact.icon, fact.ids.toSorted()]),
    [
      ['new-host', 'warning', ['package:@acme/ui-kit', 'package:clsx', 'package:debug']],
      ['source', 'warning', ['package:@acme/ui-kit', 'package:clsx', 'package:debug']],
      ['contents', 'warning', ['package:ms']],
      ['patch-upgraded', 'upgraded', ['package:clsx']],
      ['direct', undefined, ['package:@acme/ui-kit', 'package:clsx', 'package:debug']],
    ],
  )
  assert.deepEqual(dependencyFacts(model)[1].noun, {singular: 'source changed', plural: 'sources changed'})

  // ms changes only under debug, which changed, yet it is never folded into debug's card as churn.
  const view = dependencyView(model, scheduleSteps(model), new Set())
  assert.ok(ids(view).includes('package:ms'))
  assert.equal(view.folded.get('package:ms'), undefined)
})

test('a comparison with an extraction from before sources were recorded shows no source change', async () => {
  const after = fixture('npm-sources-after')
  const before = structuredClone(after)
  for (const entity of before.entities) {
    delete entity.data.source
    delete entity.data.integrity
  }
  const model = await compare(before, after)
  const base = sourceHosts(model, 'before')
  assert.equal(base.size, 0)
  const ui = model.entities.find(row => row.id === 'package:@acme/ui-kit')
  assert.equal(sourceChange(ui, base), undefined)
  assert.deepEqual(packageFields(ui, base), [])
  assert.ok(!dependencyFacts(model).some(fact => ['new-host', 'source', 'contents'].includes(fact.id)))
})

test("a source change to one of a package's installed copies shows, and only the source that changed is named", async () => {
  const before = fixture('npm-sources-before')
  const after = structuredClone(before)
  const ms = after.entities.find(entity => entity.id === 'package:ms')
  // npm installed a second copy of ms 2.1.2, nested, from another registry.
  ms.data.sources = [ms.data.source, {kind: 'registry', host: 'https://npm.example.net'}]
  const model = await compare(before, after)
  const row = model.entities.find(item => item.id === 'package:ms')
  const change = sourceChange(row, sourceHosts(model, 'before'))
  assert.equal(change.change, 'host')
  assert.equal(change.newHost, 'https://npm.example.net')
  assert.deepEqual(packageFields(row, sourceHosts(model, 'before'))[0], {
    key: 'Source changed',
    prose: true,
    before: undefined,
    after: 'npm.example.net',
  })
  // A source whose host isn't known is no change from one of the same kind.
  const unknown = structuredClone(before)
  delete unknown.entities.find(entity => entity.id === 'package:ms').data.source.host
  assert.equal(sourceChange((await compare(before, unknown)).entities.find(item => item.id === 'package:ms')), undefined)
})

test('an integrity hash gained or lost at the same version shows on the card, is never churn, and is no contents change', async () => {
  const before = fixture('npm-sources-before')
  const after = structuredClone(before)
  // ms, which only debug pulls in, loses its integrity hash; nothing else changes.
  delete after.entities.find(entity => entity.id === 'package:ms').data.integrity
  const model = await compare(before, after)
  const row = model.entities.find(item => item.id === 'package:ms')
  const kept = `sha512 ${row.before.data.integrity.fingerprint.slice(0, 8)}`
  assert.equal(sourceChange(row, sourceHosts(model, 'before')), undefined)
  assert.deepEqual(packageFields(row, sourceHosts(model, 'before')), [{key: 'integrity', before: kept}])
  assert.ok(!dependencyFacts(model).some(fact => fact.id === 'contents'))
  const view = dependencyView(model, scheduleSteps(model), new Set())
  assert.equal(view.folded.get('package:ms'), undefined)
  // And gained.
  const gained = (await compare(after, before)).entities.find(item => item.id === 'package:ms')
  assert.deepEqual(packageFields(gained, new Set()), [{key: 'integrity', after: kept}])
})

test("a dependency's changed kinds read in words on the card it points to, never as the list's paths", async () => {
  // cargo-dependencies: helix-term moves same-file from [dev-dependencies] to [dependencies].
  const crate = (name, member) => ({
    id: `cargo:${name}:${member ? 'local' : 'registry'}`,
    kind: 'package',
    label: name,
    data: {name, version: '1.0.1', workspaceMember: member},
  })
  const [term, sameFile] = [crate('helix-term', true), crate('same-file', false)]
  const graph = kinds => ({
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [term, sameFile],
    relationships: [
      {
        id: `depends-on:${term.id}:${sameFile.id}:same-file`,
        kind: 'depends-on',
        from: term.id,
        to: sameFile.id,
        data: {name: 'same-file', kinds},
      },
    ],
  })
  const model = await compare(graph([{kind: 'dev', target: null}]), graph([{kind: 'normal', target: null}]))
  const [edge] = model.relationships
  assert.equal(edge.status, 'modified')
  assert.deepEqual(dependencyFields(edge), [{key: 'kinds', before: 'dev', after: 'normal'}])
  assert.deepEqual(relationshipFieldLines(model, dependencyFields).get(sameFile.id), [
    {key: '← helix-term kinds', before: 'dev', after: 'normal', of: [edge.id]},
  ])
  // Several kinds, and a target condition, in the order Cargo lists them.
  assert.equal(
    kindsText([
      {kind: 'normal', target: null},
      {kind: 'build', target: 'cfg(unix)'},
    ]),
    'normal, build for cfg(unix)',
  )
  // Kinds of another shape stay as extracted.
  assert.equal(kindsText(['dev']), undefined)
  assert.equal(kindsText([]), undefined)
  // An item with another field too stays as extracted, so a change to that field still shows.
  assert.equal(kindsText([{kind: 'dev', target: null, optional: false}]), undefined)
  const optional = await compare(
    graph([{kind: 'dev', target: null, optional: false}]),
    graph([{kind: 'dev', target: null, optional: true}]),
  )
  assert.deepEqual(dependencyFields(optional.relationships[0]), relationshipLines(optional.relationships[0]))
  assert.equal(dependencyFields(optional.relationships[0]).length, 1)
})

test("a package's or workspace member's presentation field is never one of its changes", () => {
  const side = (version, workspaceMember) => ({
    id: 'package:left-pad',
    kind: 'package',
    label: 'left-pad',
    data: {
      version: '1.0.0',
      license: version === 1 ? 'MIT' : 'ISC',
      display: `left-pad ${version}`,
      ...(workspaceMember ? {workspaceMember} : {}),
    },
  })
  const presentation = new Set(['display'])
  for (const member of [false, true]) {
    const row = {id: 'package:left-pad', status: 'modified', before: side(1, member), after: side(2, member)}
    assert.deepEqual(
      packageFields(row, undefined, presentation)?.map(line => line.key),
      ['license'],
    )
    assert.deepEqual(
      packageFields(row)?.map(line => line.key),
      ['display', 'license'],
    )
  }
})
