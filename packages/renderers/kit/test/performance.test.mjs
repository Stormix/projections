import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {comparisonModel, connectingContext, createGraphTransition, layerGap, layoutGraph, scheduleSteps} from '../dist/index.js'
import {layoutRuns} from '../dist/engine/node.js'
import {crossingWork} from '../dist/routes/crossing-work.js'
import {routingWork} from '../dist/layout/routing-work.js'
import {layOut} from '../dist/layout/lay-out.js'
import {layerGapAttempts, layerGapGrowth} from '../dist/layout/placement.js'
import {compare, entity, extraction, relationship, sizedNodes} from './engine.mjs'

/**
 * Layout cost is ELK runs: in a browser every run goes through one worker, and a graph opens only once all of them are
 * done. A layout without a reference orders its cards (one run) and places them (one more), and one with boundaries
 * keeps ELK's own placement (one run): which it is comes from the graph, as the kit's `placeCards` decides, not from the
 * renderer offering boundary kinds (the architecture renderer offers them for every graph, with boundaries or none). A
 * step of a transition, which takes its union's order, alignment and gap, places them in one; a gap that grows to fit
 * parallel runs costs one run per growth. These budgets keep that from creeping back up.
 */
const renderers = new URL('../../', import.meta.url)
const rendererOptions = {
  graph: {},
  'graph-horizontal': {orientation: 'horizontal'},
  dag: {},
  infrastructure: {compound: ['module', 'resource-group', 'resource']},
}
/**
 * The kinds the architecture renderer lets become boundaries (its `boundaryKindsOf`): modules, packages and AppHosts,
 * and the kind of every entity that contains another.
 */
function architectureBoundaryKinds(documents) {
  const kinds = new Set(['module', 'package', 'app-host'])
  for (const document of documents.filter(Boolean)) {
    const kindOf = new Map(document.entities.map(item => [item.id, item.kind]))
    for (const edge of document.relationships) {
      if (edge.kind === 'contains' && kindOf.has(edge.from)) kinds.add(kindOf.get(edge.from))
    }
  }
  return [...kinds]
}
/** Most times a layout grows its gap (see the kit's `layerGapAttempts`). */
const growths = 3
/** The ELK runs a layout without a reference takes before its gap grows: one with boundaries, two without. */
const placementRuns = layout => (layout.groups.size ? 1 : 2)

const runsOf = async work => {
  const before = layoutRuns()
  const result = await work()
  return {result, runs: layoutRuns() - before}
}

async function scenarios() {
  const directory = new URL('graph/', renderers)
  const {scenarios: listed} = JSON.parse(await readFile(new URL('scenarios.json', directory), 'utf8'))
  const load = async value => (typeof value === 'string' ? JSON.parse(await readFile(new URL(value, directory), 'utf8')) : value)
  const result = []
  for (const scenario of listed) {
    const renderer = scenario.renderer ?? 'graph'
    if (renderer === 'dependencies') continue
    const before = scenario.before && (await load(scenario.before)),
      after = scenario.after && (await load(scenario.after)),
      one = scenario.extraction && (await load(scenario.extraction))
    result.push({
      scenario,
      options: renderer === 'architecture' ? {compound: architectureBoundaryKinds([before, after, one])} : rendererOptions[renderer],
      before,
      after,
      extraction: one,
    })
  }
  return result
}

/** A layered graph as dense as a large dependency graph: about 70 cards and 120 relationships over six layers. */
function denseGraph(seed) {
  let state = seed
  const random = () => (state = (state * 16807) % 2147483647) / 2147483647
  const layers = [3, 9, 16, 20, 14, 8]
  const ids = layers.map((count, layer) => Array.from({length: count}, (_, index) => `l${layer}n${index}`))
  const relationships = []
  for (let layer = 1; layer < layers.length; layer++) {
    for (const id of ids[layer]) {
      const parents = new Set([ids[layer - 1][Math.floor(random() * ids[layer - 1].length)]])
      if (random() < 0.5) parents.add(ids[Math.floor(random() * layer)][0])
      for (const parent of parents) relationships.push(relationship(`${parent}->${id}`, parent, id))
    }
  }
  return extraction(
    'graph/v0',
    ids.flat().map(id => entity(id)),
    relationships,
  )
}

test('a layout without a reference takes two ELK runs, and one more for each time its gap grows', async () => {
  for (const {scenario, options, extraction: revision} of await scenarios()) {
    if (!revision) continue
    const {result: layout, runs} = await runsOf(async () =>
      layoutGraph(await sizedNodes(revision.entities), revision.relationships, options),
    )
    const budget = placementRuns(layout)
    assert.ok(runs <= budget + (layout.layerGap > layerGap ? growths : 0), `${scenario.id}: ${runs} ELK runs`)
  }
})

/**
 * Routing tests routes for crossings hundreds of thousands of times while it settles a hub many routes converge on: a
 * hub-heavy module graph of 33 modules and 83 imports compares about 3 million pairs of segments whose bounds meet, and
 * tests a point against the ignored ones only where two segments properly cross. These budgets keep the segment index
 * and that order from slipping back (testing every point's proximity first took about 33 million tests and twice the
 * time), along with the first try's early stop and the corridor search testing the routes it crosses first (without
 * them, about 9 million pairs).
 */
test('crossing tests stay within their budget while a hub many routes converge on settles', async () => {
  const hub = JSON.parse(await readFile(new URL('graph/fixtures/module-graph-hub-heavy.json', renderers), 'utf8'))
  // Renamed, so the layout runs here rather than coming from the recent layouts other tests left (see `layoutGraph`).
  const renamed = id => `budget:${id}`
  const entities = hub.entities.map(node => ({...node, id: renamed(node.id)}))
  const relationships = hub.relationships.map(row => ({...row, id: renamed(row.id), from: renamed(row.from), to: renamed(row.to)}))
  const before = {...crossingWork}
  await layoutGraph(await sizedNodes(entities), relationships, {})
  const compared = crossingWork.compared - before.compared,
    proximity = crossingWork.proximity - before.proximity
  assert.ok(compared > 0 && compared <= 4_500_000, `${compared} segment pairs compared`)
  assert.ok(proximity <= 450_000, `${proximity} proximity tests`)
})

test('a graph with no relationships, or one with boundaries, is laid out in one ELK run', async () => {
  const loose = extraction(
    'graph/v0',
    ['a', 'b', 'c'].map(id => entity(id)),
  )
  assert.equal((await runsOf(async () => layoutGraph(await sizedNodes(loose.entities), [], {}))).runs, 1)
})

test("a transition's steps take their union's order, alignment and gap: one ELK run each", async () => {
  const subjects = (await scenarios()).filter(subject => subject.before && subject.after)
  const dense = [denseGraph(7), denseGraph(11)]
  subjects.push({scenario: {id: 'dense'}, options: {}, before: dense[0], after: dense[1]})
  for (const {scenario, options, before, after} of subjects) {
    const model = comparisonModel(before, after, await compare(before, after))
    const {result: transition, runs} = await runsOf(() => createGraphTransition(model, scheduleSteps(model), options))
    const union = transition.layouts.find(layout => [...model.entities].every(row => layout.points.has(row.id)))
    const unionRuns = (union ? placementRuns(union) : 2) + (union && union.layerGap > layerGap ? growths : 0)
    // The union, then Before and After (the layouts between are the union again).
    const budget = unionRuns + 2
    assert.ok(runs <= budget, `${scenario.id}: ${runs} ELK runs for ${transition.layouts.length} layouts (budget ${budget})`)
    // Without boundaries, every step places its cards as the union did.
    if (transition.layouts.every(layout => !layout.groups.size)) {
      for (const layout of transition.layouts) assert.equal(layout.alignment, transition.layouts[0].alignment, scenario.id)
    }
  }
})

/**
 * A first try whose runs are too crowded for even the widest gap is laid out again at that gap, so routing it further
 * is wasted: a hub-heavy graph's first try stops once its runs are separated, before untangling the routes that
 * converge on its hubs (most of its cost), and only the try at the widest gap routes everything. A graph whose runs fit
 * routes once, to the end.
 */
test('a first try that must grow to the widest gap stops routing, and the layout comes from the wider try', async () => {
  const hub = JSON.parse(await readFile(new URL('graph/fixtures/module-graph-hub-heavy.json', renderers), 'utf8'))
  const renamed = id => `widest:${id}`
  const entities = hub.entities.map(node => ({...node, id: renamed(node.id)}))
  const relationships = hub.relationships.map(row => ({...row, id: renamed(row.id), from: renamed(row.from), to: renamed(row.to)}))
  const before = {...routingWork}
  const layout = await layoutGraph(await sizedNodes(entities), relationships, {})
  assert.deepEqual({routed: routingWork.routed - before.routed, stopped: routingWork.stopped - before.stopped}, {routed: 1, stopped: 1})
  assert.equal(layout.layerGap, layerGap + layerGapGrowth)
  assert.equal(layout.routes.size, relationships.length)

  const chain = extraction(
    'graph/v0',
    ['a', 'b', 'c'].map(id => entity(`widest-chain:${id}`)),
    [
      relationship('widest-chain:ab', 'widest-chain:a', 'widest-chain:b'),
      relationship('widest-chain:bc', 'widest-chain:b', 'widest-chain:c'),
    ],
  )
  const quiet = {...routingWork}
  await layoutGraph(await sizedNodes(chain.entities), chain.relationships, {})
  assert.deepEqual({routed: routingWork.routed - quiet.routed, stopped: routingWork.stopped - quiet.stopped}, {routed: 1, stopped: 0})
})

/**
 * The layout `layoutGraph` gave before tries stopped early: every try routed to the end, the last one kept. A graph of
 * more than 80 cards stops growing once a growth leaves its crowding as it was.
 */
async function routedToTheEnd(nodes, edges) {
  const widest = layerGap + layerGapGrowth
  let gap = layerGap
  let laid = await layOut(nodes, edges, {}, gap)
  let last
  for (let attempt = 0; attempt < layerGapAttempts && laid.crowding > 0.5 && gap < widest; attempt++) {
    if (last !== undefined && Math.abs(laid.crowding - last) <= 0.5) break
    if (nodes.length > 80) last = laid.crowding
    gap = Math.min(widest, gap + Math.ceil(laid.crowding / 2) * 2)
    laid = await layOut(nodes, edges, {}, gap, laid.plan)
  }
  return laid.layout
}

/**
 * A try a little too crowded is redone at a gap its final crowding sets, so it routes on until that is known, untangling
 * the routes that converge on its cards, and stops there, before swapping trunks and unhiding routes. Whichever way a
 * try stops, the layout is the one routing every try to the end gives.
 */
test('a try that is redone stops routing once its crowding is final, and the layout is the same', async () => {
  for (const [name, stops] of [
    // Its two wide layers wrap into rows, whose routes take three tries to grow the gap they need.
    ['mcp-tools-after', 3],
    ['terraform-before', 1],
    ['module-graph-hub-heavy', 1],
  ]) {
    const graph = JSON.parse(await readFile(new URL(`graph/fixtures/${name}.json`, renderers), 'utf8'))
    // Renamed, so the layout runs here rather than coming from the recent layouts other tests left.
    const renamed = id => `redone:${id}`
    const entities = graph.entities.map(node => ({...node, id: renamed(node.id)}))
    const relationships = graph.relationships.map(row => ({...row, id: renamed(row.id), from: renamed(row.from), to: renamed(row.to)}))
    const nodes = await sizedNodes(entities)
    const before = {...routingWork}
    const layout = await layoutGraph(nodes, relationships, {})
    assert.equal(routingWork.stopped - before.stopped, stops, `${name}: tries stopped early`)
    assert.equal(routingWork.routed - before.routed, 1, `${name}: tries routed to the end`)
    assert.deepEqual(layout, await routedToTheEnd(nodes, relationships), name)
  }
})

/**
 * A large graph whose crowding a grown gap doesn't relieve (a trunk with nowhere to move off) keeps that gap: each further
 * try would untangle its hubs again for the same crowding. A small graph grows on, since a second growth may relieve it.
 */
test('a large graph keeps the first grown gap that relieves none of its crowding; a small one grows on', async () => {
  const layOutRenamed = async (name, prefix) => {
    const graph = JSON.parse(await readFile(new URL(`graph/fixtures/${name}.json`, renderers), 'utf8'))
    const renamed = id => `${prefix}:${id}`
    const ids = new Set(graph.entities.map(node => node.id))
    const entities = graph.entities.map(node => ({...node, id: renamed(node.id)}))
    const relationships = graph.relationships
      .filter(row => ids.has(row.from) && ids.has(row.to))
      .map(row => ({...row, id: renamed(row.id), from: renamed(row.from), to: renamed(row.to)}))
    const before = {...routingWork}
    const layout = await layoutGraph(await sizedNodes(entities), relationships, {})
    return {layout, cards: entities.length, routed: routingWork.routed - before.routed, stopped: routingWork.stopped - before.stopped}
  }
  // 195 cards, crowded by a track at the first gap and at every wider one.
  const large = await layOutRenamed('npm-bundler-cleanup', 'unrelieved')
  assert.ok(large.cards > 80, `${large.cards} cards`)
  assert.equal(large.layout.layerGap, layerGap + 10)
  assert.deepEqual({routed: large.routed, stopped: large.stopped}, {routed: 1, stopped: 1})
  // 13 cards, crowded by a track at the first two gaps and not at the third.
  const small = await layOutRenamed('nuget-before', 'relieved')
  assert.equal(small.layout.layerGap, layerGap + 20)
})

/**
 * A wide fan-out routes as one: the GitHub MCP Server's 150 tools under 23 toolsets, most requiring the `repo` scope,
 * routed one by one into that hub took over a minute and hundreds of millions of segment tests. Wrapped into blocks
 * (see `GraphLayout.blocks`), each toolset's tools send one route into it.
 */
test('a hub most cards route into lays out within its budget once their fan-outs wrap into blocks', async () => {
  const tools = JSON.parse(await readFile(new URL('graph/fixtures/mcp-tools-full-after.json', renderers), 'utf8'))
  const before = {...crossingWork}
  const layout = await layoutGraph(await sizedNodes(tools.entities), tools.relationships, {})
  const compared = crossingWork.compared - before.compared
  assert.ok(layout.blocks.size >= 5, `${layout.blocks.size} blocks`)
  assert.equal(layout.routes.size, tools.relationships.length)
  assert.ok(compared <= 4_000_000, `${compared} segment pairs compared`)
})

/** A few hundred cards: a monorepo's 320 modules and 592 imports, few of which share all their imports. */
test('a graph of a few hundred cards lays out within its budget', async () => {
  const large = JSON.parse(await readFile(new URL('graph/fixtures/module-graph-large-after.json', renderers), 'utf8'))
  const before = {...crossingWork}
  const layout = await layoutGraph(await sizedNodes(large.entities), large.relationships, {})
  const compared = crossingWork.compared - before.compared
  assert.equal(layout.routes.size, large.relationships.length)
  assert.ok(compared <= 14_000_000, `${compared} segment pairs compared`)
})

/**
 * Infrastructure as Terraform declares it: example modules, each calling one module (a hub) that a hundred locals feed
 * and eighty outputs read, every output also reading a local of its own, and a root module whose wrapper call reads
 * 250 variables. Polishing every route around those hubs walked over a billion samples; past the polish budget
 * (`passPolishSamples`) the rest take their plain courses, and every route is still drawn.
 */
function terraformShaped() {
  const entities = [],
    relationships = []
  const add = (id, kind, boundary) => {
    entities.push(entity(id, kind))
    if (boundary) relationships.push(relationship(`${boundary}/${id}`, boundary, id, 'contains'))
  }
  const reads = (from, to) => relationships.push(relationship(`${from}->${to}`, from, to, 'references'))
  add('module:.', 'module')
  add('module.wrapper', 'module', 'module:.')
  for (let index = 0; index < 250; index++) {
    add(`var.wrapped-${index}`, 'variable', 'module:.')
    reads('module.wrapper', `var.wrapped-${index}`)
  }
  for (let example = 0; example < 6; example++) {
    const boundary = `module:examples/${example}`
    const hub = `examples/${example}:module.vpc`
    add(boundary, 'module')
    add(hub, 'module', boundary)
    for (let index = 0; index < 100; index++) {
      add(`examples/${example}:local.${index}`, 'local', boundary)
      reads(hub, `examples/${example}:local.${index}`)
    }
    for (let index = 0; index < 80; index++) {
      const output = `examples/${example}:output.${index}`
      add(output, 'output', boundary)
      reads(output, hub)
      reads(output, `examples/${example}:local.${index}`)
    }
  }
  return {entities, relationships}
}

test('a graph whose hubs hundreds of routes share lays out within its polish budget', async () => {
  const {entities, relationships} = terraformShaped()
  const before = {...crossingWork}
  const layout = await layoutGraph(await sizedNodes(entities), relationships, {compound: ['module']})
  const compared = crossingWork.compared - before.compared
  const drawn = relationships.filter(row => row.kind !== 'contains')
  assert.equal(layout.routes.size, drawn.length)
  assert.ok([...layout.routes.values()].every(route => route.every(point => Number.isFinite(point.x) && Number.isFinite(point.y))))
  // Polished in full, about 200 million.
  assert.ok(compared <= 100_000_000, `${compared} segment pairs compared`)
})

/**
 * The connection rule (`connectingContext`) indexes every card's lines and which unconnected cards reach each neighbour
 * once per scope: linear in the relationships, so a large fan-out stays cheap. Eight times the relationships may take
 * about eight times as long as a linear pass of the same allocations over the same model (`referencePass`); the bound
 * is four times that, well below the sixty-four times of copying a growing list or set for each addition.
 *
 * Timed against that pass, not alone: a larger model costs more for each relationship on a small machine (its caches
 * and garbage collection), and on a CI runner eight times the cards once took 33.6 times as long though the rule
 * stayed linear. The pass pays the same, so the rule's growth over the pass's is the rule's own.
 */
const linearGrowth = 4
const scaleFactor = 8
/** Timings of each workload, interleaved, so a pause of the machine's falls on one sample, not on one side. */
const timings = 7

/** How long `work` takes, ms. */
function timed(work) {
  const start = performance.now()
  work()
  return performance.now() - start
}

/**
 * A pass with the connection rule's allocations and nothing else: each relationship's ends keyed into a set, and a line
 * appended to each end's list, in either revision. Linear by construction.
 */
function referencePass(model) {
  const lines = new Map()
  const seen = new Set()
  for (const side of ['before', 'after']) {
    for (const row of model.relationships) {
      const item = row[side]
      if (!item) continue
      for (const [own, other] of [
        [item.from, item.to],
        [item.to, item.from],
      ]) {
        const key = `${own}\n${row.id}`
        if (seen.has(key)) continue
        seen.add(key)
        const line = {row: row.id, own, other}
        const known = lines.get(own)
        if (known) known.push(line)
        else lines.set(own, [line])
      }
    }
  }
  return lines
}

/** A comparison of `entities` and `relationships` in which `modified` changed and nothing else did. */
function modifiedModel(entities, relationships, modified) {
  const document = version =>
    extraction(
      'graph/v0',
      entities.map(id => entity(id, 'module', modified.includes(id) ? {data: {version}} : {})),
      relationships.map(([id, from, to]) => relationship(id, from, to)),
    )
  const changes = modified.map(id => ({id, collection: 'entities', before: [id], after: [id], status: 'modified', correspondence: 'exact'}))
  return comparisonModel(document(1), document(2), {protocolVersion: 0, changes, steps: [{changes: modified}]})
}

/**
 * How much longer `connectingContext` takes on a model `scaleFactor` times larger (`build(n)`: its model and scope), over
 * how much longer `referencePass` takes on the same two models: about one for a linear rule. Each is its least time of
 * `timings`, after a run of each to warm up.
 */
function growth(build, size) {
  const [small, large] = [build(size), build(size * scaleFactor)]
  const rule =
    ({model, shown}) =>
    () =>
      connectingContext(model, shown, 'omit', true)
  const pass =
    ({model}) =>
    () =>
      referencePass(model)
  const workloads = [rule(small), rule(large), pass(small), pass(large)]
  for (const work of workloads) work()
  const least = workloads.map(() => Number.POSITIVE_INFINITY)
  for (let run = 0; run < timings; run++) {
    for (const [index, work] of workloads.entries()) least[index] = Math.min(least[index], timed(work))
  }
  const [ruleSmall, ruleLarge, passSmall, passLarge] = least.map(ms => Math.max(ms, 0.01))
  const [ruleGrowth, passGrowth] = [ruleLarge / ruleSmall, passLarge / passSmall]
  return {growth: ruleGrowth / passGrowth, words: `${ruleGrowth.toFixed(1)} times as long, a linear pass ${passGrowth.toFixed(1)} times`}
}

test("the connection rule indexes a card's many lines in linear time", () => {
  // One changed hub and its unchanged dependencies: the hub's lines grow to one per dependency.
  const hub = size => {
    const leaves = Array.from({length: size}, (_, index) => `leaf-${index}`)
    const model = modifiedModel(
      ['hub', ...leaves],
      leaves.map(leaf => [`hub>${leaf}`, 'hub', leaf]),
      ['hub'],
    )
    return {model, shown: new Set(['hub'])}
  }
  const {growth: relative, words} = growth(hub, 4000)
  assert.ok(relative < linearGrowth, `${scaleFactor} times the lines took ${words}`)
})

test('the connection rule finds the cards that share one neighbour in linear time', () => {
  // Many changed cards, each connected only through one unchanged neighbour they all share.
  const shared = size => {
    const cards = Array.from({length: size}, (_, index) => `card-${index}`)
    const model = modifiedModel(
      [...cards, 'shared'],
      cards.map(card => [`${card}>shared`, card, 'shared']),
      cards,
    )
    return {model, shown: new Set(cards)}
  }
  const {growth: relative, words} = growth(shared, 2000)
  assert.ok(relative < linearGrowth, `${scaleFactor} times the cards took ${words}`)
})
