import {test} from 'node:test'
import assert from 'node:assert/strict'
import {kindCountText, summaryCountText, summaryCounts, summaryItems, summarySentence} from '../dist/presentation.js'
import {parseSummaryItems, rendererLimits} from '../dist/protocol.js'

const entity = (id, kind) => ({id, kind, label: id})
const relationship = (id, kind, from, to) => ({id, kind, from, to})
const extraction = (entities, relationships = []) => ({protocolVersion: 0, schema: 'graph/v0', entities, relationships})
const change = (id, status, collection, before, after) => ({id, status, collection, correspondence: 'exact', before, after})

test('a kind without declared words is counted as written, never in a plural derived from its name', () => {
  assert.equal(kindCountText(3, 'service', undefined), 'service (3)')
  assert.equal(kindCountText(1, 'not-patchable', undefined), 'not-patchable (1)')
  assert.equal(kindCountText(3, 'service', {singular: 'service', plural: 'services'}), '3 services')
  assert.equal(summaryCountText(1200, undefined, 'en-US', 'HTTPRoute'), 'HTTPRoute (1,200)')
})

const before = extraction(
  [entity('a', 'workspace'), entity('b', 'workspace'), entity('old', 'workspace'), entity('lib', 'package')],
  [relationship('a-lib', 'depends-on', 'a', 'lib'), relationship('b-lib', 'depends-on', 'b', 'lib')],
)
const after = extraction(
  [entity('a', 'workspace'), entity('b', 'workspace'), entity('new', 'workspace'), entity('lib', 'package')],
  [
    relationship('a-lib', 'depends-on', 'a', 'lib'),
    relationship('b-lib', 'depends-on', 'b', 'lib'),
    relationship('new-lib', 'depends-on', 'new', 'lib'),
  ],
)
const comparison = {
  protocolVersion: 0,
  changes: [
    change('c1', 'removed', 'entities', ['old'], []),
    change('c2', 'added', 'entities', [], ['new']),
    change('c3', 'added', 'relationships', [], ['new-lib']),
    change('c4', 'modified', 'entities', ['lib'], ['lib']),
    change('c5', 'unchanged', 'entities', ['a'], ['a']),
  ],
  steps: [{changes: ['c1', 'c2', 'c3', 'c4']}],
}

test('one extraction counts its items per kind: entity kinds, then relationship kinds, largest first', () => {
  assert.deepEqual(summaryCounts({mode: 'extraction', extraction: before}), [
    {collection: 'entities', kind: 'workspace', count: 3},
    {collection: 'entities', kind: 'package', count: 1},
    {collection: 'relationships', kind: 'depends-on', count: 2},
  ])
})

test('a comparison counts the after revision and the changes per kind, by the item each change names', () => {
  assert.deepEqual(summaryCounts({mode: 'comparison', before, after, comparison}), [
    {collection: 'entities', kind: 'workspace', count: 3, removed: 1, added: 1},
    {collection: 'entities', kind: 'package', count: 1, modified: 1},
    {collection: 'relationships', kind: 'depends-on', count: 3, added: 1},
  ])
  // A kind only the before revision has is counted with a total of 0.
  const gone = {
    ...comparison,
    changes: [change('c1', 'removed', 'entities', ['old'], [])],
  }
  const without = extraction(after.entities.filter(item => item.id !== 'new'))
  assert.deepEqual(
    summaryCounts({mode: 'comparison', before: extraction([entity('old', 'legacy')]), after: without, comparison: gone}).find(
      item => item.kind === 'legacy',
    ),
    {collection: 'entities', kind: 'legacy', count: 0, removed: 1},
  )
})

test('summary items word each kind with the renderer nouns, in count order, and leave out kinds mapped to false or summary: false', () => {
  const subject = {mode: 'comparison', before, after, comparison}
  const items = summaryItems(subject, {
    'depends-on': {singular: 'dependency', plural: 'dependencies'},
    workspace: {singular: 'workspace', plural: 'workspaces'},
    package: false,
  })
  assert.deepEqual(items, [
    {
      type: 'count',
      collection: 'entities',
      kind: 'workspace',
      count: 3,
      removed: 1,
      added: 1,
      noun: {singular: 'workspace', plural: 'workspaces'},
    },
    {
      type: 'count',
      collection: 'relationships',
      kind: 'depends-on',
      count: 3,
      added: 1,
      noun: {singular: 'dependency', plural: 'dependencies'},
    },
  ])
  assert.deepEqual(parseSummaryItems(items), items)
  // A kind named but never counted (`summary: false`) is left out too; the nouns' order never orders the figures.
  assert.deepEqual(
    summaryItems(subject, {
      'depends-on': {singular: 'dependency', plural: 'dependencies'},
      workspace: {singular: 'member', plural: 'members', summary: false},
    }).map(item => item.kind),
    ['package', 'depends-on'],
  )
  // Without nouns, no words: the host writes each kind as written.
  assert.equal(summarySentence(summaryItems({mode: 'extraction', extraction: before})), 'workspace (3) · package (1) · depends-on (2)')
  assert.ok(summaryItems({mode: 'extraction', extraction: before}).every(item => item.noun === undefined))
  // A function leaves a kind it returns undefined for without words.
  assert.deepEqual(
    summaryItems({mode: 'extraction', extraction: before}, (kind, collection) =>
      kind === 'workspace' && collection === 'entities' ? {singular: 'member', plural: 'members'} : undefined,
    ).map(item => item.noun?.plural),
    ['members', undefined, undefined],
  )
  // A kind both collections use is two figures; a collection's own key wins over the bare kind.
  const both = extraction([entity('i', 'index')], [relationship('r', 'index', 'i', 'i')])
  assert.deepEqual(
    summaryItems({mode: 'extraction', extraction: both}, {index: {singular: 'index', plural: 'indexes'}, 'relationships:index': false}),
    [{type: 'count', collection: 'entities', kind: 'index', count: 1, noun: {singular: 'index', plural: 'indexes'}}],
  )
  assert.equal(summaryItems({mode: 'extraction', extraction: both}).length, 2)
  // Bounded to the protocol's limit.
  const many = extraction(Array.from({length: rendererLimits.summaryItems + 5}, (_, index) => entity(`e${index}`, `kind-${index}`)))
  assert.equal(summaryItems({mode: 'extraction', extraction: many}).length, rendererLimits.summaryItems)
})

test('the summary sentence: totals, then the changes that happened', () => {
  const workspaces = {singular: 'workspace', plural: 'workspaces'}
  const dependencies = {singular: 'dependency', plural: 'dependencies'}
  assert.equal(
    summarySentence([
      {noun: workspaces, count: 12},
      {noun: dependencies, count: 1},
    ]),
    '12 workspaces · 1 dependency',
  )
  assert.equal(
    summarySentence(
      [
        {noun: workspaces, count: 12, added: 1, removed: 1},
        {noun: dependencies, count: 18, added: 2, modified: 0},
      ],
      'en-US',
    ),
    '12 workspaces +1 \u22121 · 18 dependencies +2',
  )
  assert.equal(summarySentence([{noun: workspaces, count: 1200, modified: 3}], 'en-US'), '1,200 workspaces ~3')
})

test('a kind counts by key, so items sharing one count once, and false hides a kind', () => {
  const schema = (id, name) => ({id, kind: 'tool-schema', label: id, data: {name}})
  const was = extraction([schema('s1', 'bash'), schema('s2', 'bash'), schema('s3', 'grep'), schema('s4', 'push'), entity('x', 'note')])
  const now = extraction([schema('s1', 'bash'), schema('s5', 'bash'), schema('s3', 'grep'), schema('s6', 'ls'), entity('x', 'note')])
  const changes = {
    protocolVersion: 0,
    changes: [
      change('c2', 'removed', 'entities', ['s2'], []),
      change('c5', 'added', 'entities', [], ['s5']),
      change('c4', 'removed', 'entities', ['s4'], []),
      change('c6', 'added', 'entities', [], ['s6']),
    ],
  }
  const nouns = {'tool-schema': {noun: {singular: 'tool', plural: 'tools'}, distinct: item => item.data?.name}, note: false}
  // bash, grep and ls on After; ls arrived and push left; bash stayed but one of its schemas changed. The host counts
  // kinds itself, so a kind counted by key is a fact in its place, filtering to the schemas it counts.
  assert.deepEqual(summaryItems({mode: 'comparison', before: was, after: now, comparison: changes}, nouns), [
    {
      type: 'fact',
      id: 'kind:entities:tool-schema',
      count: 3,
      noun: {singular: 'tool', plural: 'tools'},
      ids: ['s1', 's5', 's3', 's6'],
      added: 1,
      removed: 1,
      modified: 1,
    },
  ])
  // One extraction counts distinct keys; a function may count by key too.
  const toolSchemas = {singular: 'tool schema', plural: 'tool schemas'}
  assert.deepEqual(
    summaryItems({mode: 'extraction', extraction: was}, kind =>
      kind === 'note' ? false : {distinct: item => item.data?.name, noun: toolSchemas},
    ),
    [
      {
        type: 'fact',
        id: 'kind:entities:tool-schema',
        count: 3,
        noun: {singular: 'tool schema', plural: 'tool schemas'},
        ids: ['s1', 's2', 's3', 's4'],
      },
    ],
  )
})

const noun = (singular, plural) => ({singular, plural})
/** A workflow: a trigger and jobs, each job either needing others or started by the trigger. */
const workflow = needs => {
  const jobs = Object.keys(needs).map(name => entity(name, 'job'))
  const edges = Object.entries(needs).flatMap(([name, prerequisites]) =>
    prerequisites.length === 0
      ? [relationship(`on>${name}`, 'triggers', 'on', name)]
      : prerequisites.map(prerequisite => relationship(`${prerequisite}>${name}`, 'precedes', prerequisite, name)),
  )
  return extraction([entity('on', 'trigger'), ...jobs], edges)
}
const workflowNouns = {
  job: noun('job', 'jobs'),
  trigger: {...noun('trigger', 'triggers'), summary: false},
  'relationships:precedes': noun('need', 'needs'),
  'relationships:triggers': noun('triggered job', 'triggered jobs'),
}
const sentence = (subject, nouns) => summarySentence(summaryItems(subject, nouns))
const pipeline = workflow({lint: [], build: [], docs: [], test: ['build', 'lint'], ship: ['test', 'docs'], tag: ['ship']})

test('a count of the entities a relationship reaches comes directly after their kind, ahead of a larger count', () => {
  // Each arrow from the trigger (no figure of its own) reaches a different job, so it counts jobs: triggered jobs.
  assert.equal(sentence({mode: 'extraction', extraction: pipeline}, workflowNouns), '6 jobs · 3 triggered jobs · 5 needs')
  // Without words the trigger has a figure, so an arrow relates two counted kinds and keeps its place.
  assert.equal(sentence({mode: 'extraction', extraction: pipeline}), 'job (6) · trigger (1) · precedes (5) · triggers (3)')
})

test('a declared parent places a count, false keeps it in its own place, and the declaration beats the data', () => {
  const kept = {...workflowNouns, 'relationships:triggers': {...workflowNouns['relationships:triggers'], parent: false}}
  assert.equal(sentence({mode: 'extraction', extraction: pipeline}, kept), '6 jobs · 5 needs · 3 triggered jobs')
  // A parent may be any kind with a figure, an entity kind's or a relationship kind's, by kind or collection and kind.
  const files = extraction([
    entity('a', 'file'),
    entity('b', 'file'),
    entity('c', 'directory'),
    entity('d', 'directory'),
    entity('e', 'directory'),
    entity('l', 'symlink'),
  ])
  const fileNouns = {file: noun('file', 'files'), directory: noun('directory', 'directories'), symlink: noun('symlink', 'symlinks')}
  assert.equal(sentence({mode: 'extraction', extraction: files}, fileNouns), '3 directories · 2 files · 1 symlink')
  assert.equal(
    sentence({mode: 'extraction', extraction: files}, {...fileNouns, symlink: {...fileNouns.symlink, parent: 'file'}}),
    '3 directories · 2 files · 1 symlink',
  )
  assert.equal(
    sentence({mode: 'extraction', extraction: files}, {...fileNouns, file: {...fileNouns.file, parent: 'entities:symlink'}}),
    '3 directories · 1 symlink · 2 files',
  )
  const moved = {...workflowNouns, 'relationships:triggers': {...workflowNouns['relationships:triggers'], parent: 'relationships:precedes'}}
  assert.equal(sentence({mode: 'extraction', extraction: pipeline}, moved), '6 jobs · 5 needs · 3 triggered jobs')
  // A parent the summary has no figure of places nothing.
  const absent = {...workflowNouns, 'relationships:triggers': {...workflowNouns['relationships:triggers'], parent: 'stage'}}
  assert.equal(sentence({mode: 'extraction', extraction: pipeline}, absent), '6 jobs · 5 needs · 3 triggered jobs')
  // A function's entries may declare one too.
  assert.equal(
    sentence({mode: 'extraction', extraction: files}, kind =>
      kind === 'directory' ? {...fileNouns.directory, parent: 'symlink'} : fileNouns[kind],
    ),
    '2 files · 1 symlink · 3 directories',
  )
})

test('a kind counted by the entities its items reach is a subset of their kind, even between two counted kinds', () => {
  // Counted by the job each need is on, needs say how many jobs wait for another: a subset of the jobs.
  const waiting = {...workflowNouns, 'relationships:precedes': {noun: noun('waiting job', 'waiting jobs'), distinct: item => item.to}}
  const items = summaryItems(
    {mode: 'extraction', extraction: pipeline},
    {...waiting, 'relationships:triggers': false, trigger: noun('trigger', 'triggers')},
  )
  assert.equal(summarySentence(items), '6 jobs · 3 waiting jobs · 1 trigger')
  // A key that isn't the entity at either end counts something else: no parent.
  const named = {...waiting, 'relationships:precedes': {noun: noun('need', 'needs'), distinct: item => item.id}}
  assert.equal(
    sentence({mode: 'extraction', extraction: pipeline}, {...named, 'relationships:triggers': false, trigger: noun('trigger', 'triggers')}),
    '6 jobs · 1 trigger · 5 needs',
  )
})

test('a relationship whose ends are of mixed kinds, or that reaches one entity twice, keeps its place', () => {
  const nouns = {...workflowNouns, workflow: {...noun('workflow', 'workflows'), summary: false}}
  // One arrow reaches a reusable workflow rather than a job: the arrows count no one kind.
  const mixed = {...pipeline, entities: [...pipeline.entities, entity('reusable', 'workflow')]}
  mixed.relationships = [...pipeline.relationships, relationship('on>reusable', 'triggers', 'on', 'reusable')]
  assert.equal(sentence({mode: 'extraction', extraction: mixed}, nouns), '6 jobs · 5 needs · 4 triggered jobs')
  // Two triggers start the same job: the arrows count more than the jobs they reach.
  const twice = {...pipeline, entities: [...pipeline.entities, entity('cron', 'trigger')]}
  twice.relationships = [...pipeline.relationships, relationship('cron>lint', 'triggers', 'cron', 'lint')]
  assert.equal(sentence({mode: 'extraction', extraction: twice}, nouns), '6 jobs · 5 needs · 4 triggered jobs')
  // A comparison judges both revisions: a parent in one and none in the other is no parent.
  const adding = {protocolVersion: 0, changes: [change('c', 'added', 'relationships', [], ['on>reusable'])]}
  assert.equal(
    summarySentence(summaryItems({mode: 'comparison', before: pipeline, after: mixed, comparison: adding}, nouns)),
    '6 jobs · 5 needs · 4 triggered jobs +1',
  )
  const same = {protocolVersion: 0, changes: []}
  assert.equal(
    summarySentence(summaryItems({mode: 'comparison', before: pipeline, after: pipeline, comparison: same}, nouns)),
    '6 jobs · 3 triggered jobs · 5 needs',
  )
})

test('subsets of one parent keep their default order, a subset may have its own, and a loop of parents loses nothing', () => {
  const nouns = {
    ...workflowNouns,
    'relationships:precedes': {...workflowNouns['relationships:precedes'], parent: 'job'},
    trigger: {...noun('trigger', 'triggers'), parent: 'relationships:triggers'},
  }
  // Needs (5) and triggered jobs (3) both follow jobs, largest first as by default; the trigger follows its arrows.
  assert.equal(sentence({mode: 'extraction', extraction: pipeline}, nouns), '6 jobs · 5 needs · 3 triggered jobs · 1 trigger')
  // Jobs after needs after jobs: the figure that would close the loop keeps its own place.
  const loop = {...nouns, job: {...noun('job', 'jobs'), parent: 'precedes'}}
  assert.equal(sentence({mode: 'extraction', extraction: pipeline}, loop), '6 jobs · 5 needs · 3 triggered jobs · 1 trigger')
  // A loop with a figure between its kinds: broken at the kind it comes back to, which the rest of the loop follows.
  const abc = extraction([...['a1', 'a2', 'a3'].map(id => entity(id, 'a')), entity('b1', 'b'), entity('b2', 'b'), entity('c1', 'c')])
  const loopAround = {a: {...noun('a', 'as'), parent: 'c'}, b: noun('b', 'bs'), c: {...noun('c', 'cs'), parent: 'a'}}
  assert.equal(sentence({mode: 'extraction', extraction: abc}, loopAround), '3 as · 1 c · 2 bs')
  // The limit applies after placing: a subset beside its parent, the rest cut from the end.
  const many = extraction(
    Array.from({length: rendererLimits.summaryItems + 2}, (_, index) => entity(`e${index}`, `kind-${String(index).padStart(2, '0')}`)),
  )
  const last = `kind-${String(rendererLimits.summaryItems + 1).padStart(2, '0')}`
  const placed = summaryItems({mode: 'extraction', extraction: many}, kind =>
    kind === last ? {...noun('last', 'lasts'), parent: 'kind-00'} : undefined,
  )
  assert.equal(placed.length, rendererLimits.summaryItems)
  assert.deepEqual(
    placed.slice(0, 2).map(item => item.kind),
    ['kind-00', last],
  )
})

test('a long chain of parents is placed without overflowing the stack', () => {
  const length = 20_000
  const kind = index => `k${String(index).padStart(5, '0')}`
  const chain = extraction(Array.from({length}, (_, index) => entity(`e${index}`, kind(index))))
  // Each kind follows the next one, so the last kind leads and the rest follow it in reverse.
  const placed = summaryItems({mode: 'extraction', extraction: chain}, name => {
    const index = Number(name.slice(1))
    return index < length - 1 ? {...noun(name, name), parent: kind(index + 1)} : undefined
  })
  assert.deepEqual(
    placed.map(item => item.kind),
    Array.from({length: rendererLimits.summaryItems}, (_, at) => kind(length - 1 - at)),
  )
})

test('only the kinds the summary keeps are counted by key', () => {
  const kinds = rendererLimits.summaryItems + 5
  const kind = index => `kind-${String(index).padStart(2, '0')}`
  const keyed = extraction(Array.from({length: kinds}, (_, index) => entity(`e${index}`, kind(index))))
  const read = new Set()
  const items = summaryItems({mode: 'extraction', extraction: keyed}, name => ({
    noun: noun(name, name),
    distinct: item => {
      read.add(item.kind)
      return item.id
    },
  }))
  assert.equal(items.length, rendererLimits.summaryItems)
  assert.deepEqual(
    [...read].toSorted(),
    Array.from({length: rendererLimits.summaryItems}, (_, index) => kind(index)),
  )
  assert.ok(items.every(item => item.type === 'fact' && item.count === 1))
})

test('counts the host draws as one figure stay together, and a subset of either follows them', () => {
  const kinds = [
    ...['p1', 'p2', 'p3', 'p4', 'p5', 'p6'].map(id => entity(id, 'public-job')),
    ...['s1', 's2', 's3', 's4'].map(id => entity(id, 'stage')),
    ...['j1', 'j2', 'j3'].map(id => entity(id, 'job')),
  ]
  const jobs = noun('job', 'jobs')
  const nouns = {
    'public-job': jobs,
    job: jobs,
    stage: noun('stage', 'stages'),
    triggers: {...noun('triggered job', 'triggered jobs'), parent: 'job'},
    trigger: {...noun('trigger', 'triggers'), summary: false},
  }
  const subject = {
    mode: 'extraction',
    extraction: extraction([...kinds, entity('on', 'trigger')], [relationship('t', 'triggers', 'on', 'j1')]),
  }
  // Public jobs and jobs are one figure, `9 jobs`: the stages don't come between them, and the triggered job follows both.
  assert.deepEqual(
    summaryItems(subject, nouns).map(item => item.kind),
    ['public-job', 'job', 'triggers', 'stage'],
  )
})
