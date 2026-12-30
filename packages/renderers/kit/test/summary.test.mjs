import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {parseRendererMessage, rendererLimits} from '@githubnext/projections-renderer-sdk/protocol'
import {declaredKindNoun, refinedNouns, rendererSummary, summaryChange} from '../dist/index.js'

const valid = summary => parseRendererMessage({projections: 0, channel: 'c', type: 'summary', ...summary}, 'c')
const extraction = (entities, relationships = []) => ({protocolVersion: 0, schema: 'graph/v0', entities, relationships})
const base = {
  projection: {id: 'p', title: 'P', renderer: 'graph'},
  theme: {colorMode: 'light', tokens: {}},
  reducedMotion: false,
  locale: 'en',
}
const before = extraction(
  [
    {id: 'a', kind: 'service'},
    {id: 'b', kind: 'service'},
  ],
  [{id: 'ab', kind: 'calls', from: 'a', to: 'b'}],
)
const after = extraction(
  [
    {id: 'a', kind: 'service'},
    {id: 'c', kind: 'cache'},
  ],
  [{id: 'ac', kind: 'calls', from: 'a', to: 'c'}],
)
const comparison = {
  protocolVersion: 0,
  changes: [
    {id: 'x1', status: 'removed', collection: 'entities', correspondence: 'exact', before: ['b'], after: []},
    {id: 'x2', status: 'added', collection: 'entities', correspondence: 'exact', before: [], after: ['c']},
    {id: 'x3', status: 'removed', collection: 'relationships', correspondence: 'exact', before: ['ab'], after: []},
    {id: 'x4', status: 'added', collection: 'relationships', correspondence: 'exact', before: [], after: ['ac']},
  ],
  steps: [{changes: ['x1', 'x2', 'x3', 'x4']}],
}

test('a kit renderer summarizes every kind with the counts the host checks, without words where it names none', () => {
  const summary = rendererSummary({...base, mode: 'extraction', extraction: before})
  assert.deepEqual(summary, {
    items: [
      {type: 'count', collection: 'entities', kind: 'service', count: 2},
      {type: 'count', collection: 'relationships', kind: 'calls', count: 1},
    ],
  })
  assert.deepEqual(valid(summary), {type: 'summary', ...summary})
})

test('the renderer nouns word its kinds, in count order; a comparison adds its changes per kind', () => {
  const summary = rendererSummary(
    {...base, mode: 'comparison', before, after, comparison},
    {calls: {singular: 'call site', plural: 'call sites'}, cache: false},
  )
  assert.deepEqual(summary.items, [
    {type: 'count', collection: 'entities', kind: 'service', count: 1, removed: 1},
    {
      type: 'count',
      collection: 'relationships',
      kind: 'calls',
      count: 1,
      removed: 1,
      added: 1,
      noun: {singular: 'call site', plural: 'call sites'},
    },
  ])
  assert.ok(valid(summary))
})

test("a renderer's facts follow its kind counts, within the protocol's bounds", () => {
  const noun = {singular: 'breaking change', plural: 'breaking changes'}
  const fact = {type: 'fact', id: 'breaking', icon: 'breaking', count: 1, noun, ids: ['x1']}
  const summary = rendererSummary({...base, mode: 'comparison', before, after, comparison}, {cache: false}, [fact])
  assert.deepEqual(
    summary.items.map(item => (item.type === 'fact' ? `fact:${item.id}` : item.kind)),
    ['service', 'calls', 'fact:breaking'],
  )
  assert.ok(valid(summary))
  // Facts keep their place: the kind counts give way when together they would outnumber the protocol's figures.
  const many = Array.from({length: rendererLimits.summaryItems}, (_, index) => ({type: 'fact', id: `f${index}`, count: index, noun}))
  const full = rendererSummary({...base, mode: 'extraction', extraction: before}, undefined, many)
  assert.equal(full.items.length, rendererLimits.summaryItems)
  assert.ok(full.items.every(item => item.type === 'fact'))
  assert.ok(valid(full))
  // A fact naming more items than a filter takes, or more than a message holds, is still stated, without its filter.
  const wide = {...fact, ids: Array.from({length: rendererLimits.summaryFactIds + 1}, (_, index) => `item-${index}`)}
  assert.deepEqual(rendererSummary({...base, mode: 'extraction', extraction: before}, undefined, [wide]).items.at(-1), {
    type: 'fact',
    id: 'breaking',
    icon: 'breaking',
    count: 1,
    noun,
  })
  const long = id => ({type: 'fact', id, count: 1, noun, ids: Array.from({length: 900}, (_, index) => `${id}-${'x'.repeat(40)}-${index}`)})
  const bounded = rendererSummary({...base, mode: 'extraction', extraction: before}, undefined, [long('a'), long('b')])
  assert.ok(valid(bounded), 'the summary fits one message')
  assert.equal(bounded.items.filter(item => item.ids).length, 1, 'one fact gives up its filter, the other keeps it')
})

test('a measure of each revision changes by its net difference', () => {
  assert.deepEqual(summaryChange(37826, 39882), {added: 2056})
  assert.deepEqual(summaryChange(3, 2), {removed: 1})
  assert.deepEqual(summaryChange(2, 2), {})
  assert.deepEqual(summaryChange(undefined, 9), {})
})

test("the definition's nouns (presentation.kinds) word its kinds over the renderer's, keeping the renderer's kinds and order", () => {
  const kinds = {
    cache: {noun: {singular: 'cache tier', plural: 'cache tiers'}},
    service: {color: 'danger'},
    calls: {noun: {singular: 'request', plural: 'requests'}},
  }
  const subject = {...base, projection: {...base.projection, kinds}, mode: 'extraction', extraction: after}
  const nouns = (summary, kind) => summary.items.find(item => item.kind === kind)?.noun
  const plain = rendererSummary(subject, {calls: {singular: 'call site', plural: 'call sites'}})
  assert.deepEqual(nouns(plain, 'cache'), {singular: 'cache tier', plural: 'cache tiers'})
  assert.deepEqual(nouns(plain, 'calls'), {singular: 'request', plural: 'requests'})
  assert.equal(nouns(plain, 'service'), undefined, 'a kind with only a color has no words')
  assert.deepEqual(
    plain.items.map(item => item.kind),
    rendererSummary({...subject, projection: base.projection}, {calls: {singular: 'call site', plural: 'call sites'}}).items.map(
      item => item.kind,
    ),
    'the order is the renderer’s',
  )
  assert.equal(nouns(rendererSummary(subject, {cache: false}), 'cache'), undefined, 'a kind the renderer leaves out stays out')
  const worded = rendererSummary(subject, kind => (kind === 'service' ? {singular: 'app', plural: 'apps'} : undefined))
  assert.deepEqual(nouns(worded, 'calls'), {singular: 'request', plural: 'requests'})
  assert.deepEqual(nouns(worded, 'service'), {singular: 'app', plural: 'apps'})
})

test('modules drawn only as boundaries round others are no summary figure; a kind with a card among them still is', async () => {
  const {boundaryNouns, comparisonModel, extractionModel} = await import('../dist/index.js')
  const {compare} = await import('./engine.mjs')
  const model = async (from, to) => comparisonModel(from, to, await compare(from, to))
  const grouped = extraction(
    [
      {id: 'core', label: 'core', kind: 'module'},
      {id: 'a', label: 'a', kind: 'service'},
      {id: 'b', label: 'b', kind: 'service'},
    ],
    [
      {id: 'core-a', kind: 'contains', from: 'core', to: 'a'},
      {id: 'core-b', kind: 'contains', from: 'core', to: 'b'},
      {id: 'ab', kind: 'calls', from: 'a', to: 'b'},
    ],
  )
  assert.deepEqual(boundaryNouns(extractionModel(grouped), true), {module: false})
  assert.deepEqual(boundaryNouns(await model(grouped, grouped), true), {module: false})
  // A module something depends on is drawn as a card, so modules are counted whole.
  const linked = {...grouped, entities: [...grouped.entities, {id: 'shared', label: 'shared', kind: 'module'}]}
  linked.relationships = [...grouped.relationships, {id: 'a-shared', kind: 'imports', from: 'a', to: 'shared'}]
  assert.deepEqual(boundaryNouns(await model(grouped, linked), true), {})
  // Only the kinds the canvas may draw as boundaries.
  assert.deepEqual(boundaryNouns(extractionModel(grouped), ['resource-group']), {})
})

test('a module each revision draws as a boundary but the diff union draws as a card is counted', async () => {
  const {boundaryNouns, comparisonModel} = await import('../dist/index.js')
  const {compare} = await import('./engine.mjs')
  // graph/storage-module: db and blobs move from the app module into a new storage module. Each revision draws every
  // module as a boundary, but in the union db and blobs have two parents, so app and storage are cards there.
  const scenarios = JSON.parse(await readFile(new URL('../../graph/scenarios.json', import.meta.url), 'utf8')).scenarios
  const storage = scenarios.find(scenario => scenario.id === 'storage-module')
  const model = comparisonModel(storage.before, storage.after, await compare(storage.before, storage.after))
  assert.deepEqual(
    boundaryNouns({...model, mode: 'extraction', before: storage.before, after: storage.before}, true),
    {module: false},
    'one revision',
  )
  assert.deepEqual(boundaryNouns(model, true), {})
})

test("a renderer's nouns are a new value when a kind's key function is", async () => {
  const {nounsKey} = await import('../dist/react/summary.js')
  const name = item => item.data?.name
  const label = item => item.label
  const noun = {singular: 'tool', plural: 'tools'}
  assert.equal(nounsKey({tool: {noun, distinct: name}}), nounsKey({tool: {noun, distinct: name}}))
  assert.notEqual(nounsKey({tool: {noun, distinct: name}}), nounsKey({tool: {noun, distinct: label}}))
  assert.equal(nounsKey({tool: noun}), JSON.stringify({tool: noun}))
})

test("a document's nouns refine the renderer's static ones kind by kind, and keep what they don't name", () => {
  const declared = {
    package: {singular: 'package', plural: 'packages'},
    'entities:index': {singular: 'index', plural: 'indexes'},
    trigger: {singular: 'trigger', plural: 'triggers', summary: false},
    contains: {singular: 'containment link', plural: 'containment links'},
  }
  // A refinement as an object, and as a function that names only some kinds.
  for (const refinement of [
    {package: {singular: 'workspace', plural: 'workspaces'}, contains: false},
    (kind, collection) => {
      if (kind === 'package' && collection === 'entities') return {singular: 'workspace', plural: 'workspaces'}
      return kind === 'contains' ? false : undefined
    },
  ]) {
    const nouns = refinedNouns(declared, refinement)
    // The refinement wins where it names a kind, `false` included.
    assert.deepEqual(nouns('package', 'entities'), {singular: 'workspace', plural: 'workspaces'})
    assert.equal(nouns('contains', 'relationships'), false)
    // Every other kind keeps the static words, a collection's own key and \`summary: false\` included.
    assert.deepEqual(nouns('index', 'entities'), {singular: 'index', plural: 'indexes'})
    assert.equal(nouns('index', 'relationships'), undefined)
    assert.deepEqual(nouns('trigger', 'entities'), {singular: 'trigger', plural: 'triggers', summary: false})
    assert.equal(nouns('service', 'entities'), undefined)
    // The kit's cards count in the refined words, and a kind drawn but left out of the summary is still named.
    assert.deepEqual(declaredKindNoun('trigger', undefined, nouns), {singular: 'trigger', plural: 'triggers'})
    assert.deepEqual(declaredKindNoun('package', undefined, nouns), {singular: 'workspace', plural: 'workspaces'})
  }
  // Either alone is itself.
  assert.equal(refinedNouns(declared, undefined), declared)
  assert.equal(refinedNouns(undefined, declared), declared)
})

test('kinds a definition names alike stay together, so a subset follows the figure the host draws', () => {
  const entity = (id, kind) => ({id, kind})
  const pipeline = extraction([
    ...['p1', 'p2', 'p3', 'p4', 'p5', 'p6'].map(id => entity(id, 'public-job')),
    ...['s1', 's2', 's3', 's4'].map(id => entity(id, 'stage')),
    ...['j1', 'j2', 'j3'].map(id => entity(id, 'job')),
    entity('l', 'lane'),
  ])
  const jobs = {noun: {singular: 'job', plural: 'jobs'}}
  const nouns = {lane: {singular: 'lane', plural: 'lanes', parent: 'job'}}
  const init = {...base, projection: {...base.projection, kinds: {'public-job': jobs, job: jobs}}, mode: 'extraction', extraction: pipeline}
  // The renderer names neither job kind; the definition names both "jobs", which the host draws as one figure.
  assert.deepEqual(
    rendererSummary(init, nouns).items.map(item => [item.kind, item.noun?.plural]),
    [
      ['public-job', 'jobs'],
      ['job', 'jobs'],
      ['lane', 'lanes'],
      ['stage', undefined],
    ],
  )
})

test("to a host that reads extended nouns, a figure in the definition's noun names it; to any other, only its words", () => {
  const projection = {...base.projection, kinds: {service: {noun: {singular: 'service', plural: 'services'}}}}
  const init = {...base, projection, mode: 'extraction', extraction: before}
  const nouns = {calls: {singular: 'call', plural: 'calls'}}
  const extended = rendererSummary({...init, extendedNouns: true}, nouns)
  assert.deepEqual(extended.items[0].noun, {singular: 'service', plural: 'services', definition: '/presentation/kinds/service/noun'})
  // The renderer's own noun is its words alone.
  assert.deepEqual(extended.items[1].noun, {singular: 'call', plural: 'calls'})
  assert.deepEqual(valid(extended), {type: 'summary', ...extended})
  // A host before extended nouns gets the summary it always did, whole.
  const legacy = rendererSummary(init, nouns)
  assert.deepEqual(legacy.items[0].noun, {singular: 'service', plural: 'services'})
  // A kind whose pointer would be longer than the protocol takes keeps its words alone.
  const long = '/'.repeat(rendererLimits.summaryKind)
  const longKinds = {[long]: {noun: {singular: 'slash', plural: 'slashes'}}}
  const slashes = extraction([{id: 'a', kind: long}])
  const summary = rendererSummary({
    ...base,
    projection: {...base.projection, kinds: longKinds},
    mode: 'extraction',
    extraction: slashes,
    extendedNouns: true,
  })
  assert.deepEqual(summary.items[0].noun, {singular: 'slash', plural: 'slashes'})
  assert.ok(valid(summary))
})

test('noun references stay while the summary fits, and go first, before any figure or fact filter, when it would not', async () => {
  const {summaryEnvelopeBytes} = await import('../dist/constants.js')
  const budget = rendererLimits.messageBytes - summaryEnvelopeBytes
  const projection = {...base.projection, kinds: {service: {noun: {singular: 'service', plural: 'services'}}}}
  const init = {...base, projection, mode: 'extraction', extraction: before, extendedNouns: true}
  const size = items => JSON.stringify(items).length
  const referenced = rendererSummary(init).items
  // Few enough ids that the fact keeps them all (`rendererLimits.summaryFactIds`).
  const idLength = 100
  const fact = ids => ({type: 'fact', id: 'f', count: 1, noun: {singular: 'finding', plural: 'findings'}, ids})
  // A fact whose filter takes exactly `stated` characters of the summary.
  const factOf = stated => {
    const many = Array.from({length: Math.floor(stated / (idLength + 3)) - 4}, (_, index) => `${index}`.padEnd(idLength, 'x'))
    const short = fact([...many, 'x'])
    return fact([...many, 'x'.repeat(1 + stated - size([short]))])
  }
  const fits = factOf(budget - size(referenced))
  const fitting = rendererSummary(init, undefined, [fits])
  assert.equal(fitting.items[0].noun.definition, '/presentation/kinds/service/noun')
  assert.equal(fitting.items.at(-1).ids.length, fits.ids.length)
  const over = factOf(budget - size(referenced) + 1)
  const crowded = rendererSummary(init, undefined, [over])
  assert.equal(crowded.items[0].noun.definition, undefined)
  assert.equal(crowded.items.length, fitting.items.length)
  assert.equal(crowded.items.at(-1).ids.length, over.ids.length)
})

test("a count in the renderer's own noun never names the definition's, even where the words are alike", () => {
  // A kind too long to count by key falls back to a count in the renderer's words, which match the definition's here.
  const kind = 'k'.repeat(rendererLimits.summaryKind - 1)
  const words = {singular: 'service', plural: 'services'}
  const projection = {...base.projection, kinds: {[kind]: {noun: words}}}
  const init = {...base, projection, mode: 'extraction', extraction: extraction([{id: 'a', kind}]), extendedNouns: true}
  const summary = rendererSummary(init, {[kind]: {noun: words, distinct: () => 'x'}})
  const counted = summary.items.find(item => item.kind === kind)
  assert.equal(counted?.type, 'count')
  assert.equal(counted.noun.definition, undefined)
})
