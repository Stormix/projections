import {test} from 'node:test'
import assert from 'node:assert/strict'
import {
  comparisonModel,
  createGraphTransition,
  changedEnds,
  drawnSize,
  drawsChange,
  extractionModel,
  foldMassChanges,
  foldMassSteps,
  graphCardsWidth,
  declaredKindNoun,
  massFoldLabel,
  massFoldMinimum,
  scheduleSteps,
  totalDrawn,
} from '../dist/index.js'
import {compare} from './engine.mjs'

// A schema in a database: `users` stays; `legacy` and its 14 tables (each with a column and a key to `users`) go.
const db = (entities, relationships) => ({protocolVersion: 0, schema: 'database/v0', entities, relationships})
const item = (id, kind) => ({id, kind, label: id})
const contains = (from, to) => ({id: `${from}>${to}`, kind: 'contains', from, to})
const legacy = Array.from({length: 14}, (_, index) => `legacy.t${String(index).padStart(2, '0')}`)
const before = db(
  [
    item('app', 'schema'),
    item('users', 'table'),
    item('legacy', 'schema'),
    ...legacy.flatMap(table => [item(table, 'table'), item(`${table}.id`, 'column')]),
  ],
  [
    contains('app', 'users'),
    ...legacy.flatMap(table => [
      contains('legacy', table),
      contains(table, `${table}.id`),
      {id: `${table}->users`, kind: 'foreign-key', from: table, to: 'users'},
    ]),
    // Two of the removed tables refer to each other.
    {id: 'pair', kind: 'foreign-key', from: legacy[0], to: legacy[1]},
  ],
)
const after = db([item('app', 'schema'), item('users', 'table'), item('legacy', 'schema')], [contains('app', 'users')])
const removed = (id, collection) => ({id, collection, before: [id], after: [], status: 'removed', correspondence: 'none'})
const removedRelationships = before.relationships.filter(row => row.id !== 'app>users')
const comparison = {
  protocolVersion: 0,
  changes: [
    ...before.entities.filter(row => row.id.startsWith('legacy.')).map(row => removed(row.id, 'entities')),
    ...removedRelationships.map(row => removed(row.id, 'relationships')),
  ],
  // The tables go in two steps; the fold goes with the first.
  steps: [
    {changes: [...legacy.slice(0, 7), ...legacy.slice(0, 7).map(table => `${table}.id`)]},
    {
      changes: [...legacy.slice(7), ...legacy.slice(7).map(table => `${table}.id`), ...removedRelationships.map(row => row.id)],
    },
  ],
}
const model = comparisonModel(before, after, comparison)
const fold = 'pk-mass:removed:table:legacy'

test('a dozen or more sibling items removed together fold into one card in their container, in the removed style', () => {
  assert.equal(massFoldMinimum, 12)
  const {model: folded, folds, folded: hidden} = foldMassChanges(model)
  assert.deepEqual([...folds.keys()], [fold])
  const card = folded.entities.find(row => row.id === fold)
  assert.equal(card.status, 'removed')
  assert.equal(card.after, undefined)
  assert.equal(card.before.kind, 'table')
  // No noun is declared for `table`: the kind as written, never a plural the kit derives.
  assert.equal(card.before.label, 'table (14) removed')
  // The tables and their columns are gone from the model; the schemas and `users` stay.
  assert.deepEqual(folded.entities.map(row => row.id).toSorted(), ['app', 'legacy', 'users', fold].toSorted())
  assert.equal(hidden.get('legacy.t03.id'), fold)
  // The card sits in the schema the tables were in.
  const holder = folded.relationships.find(row => row.id === `${fold}:contains`)
  assert.deepEqual([holder.before.from, holder.before.to], ['legacy', fold])
  // Its keys to `users` are drawn once, from the card; the key between two folded tables is the card's own.
  const links = folded.relationships.filter(row => row.id.startsWith('pk-mass:link:'))
  assert.equal(links.length, 1)
  assert.deepEqual([links[0].before.from, links[0].before.to, links[0].status], [fold, 'users', 'removed'])
  assert.equal(hidden.get('pair'), fold)
  assert.equal(folded.entityRow.before.get(fold), fold)
  assert.equal(folded.entityRow.before.has('legacy.t03'), false)
  assert.equal(
    folded.before.entities.some(entity => entity.id === 'legacy.t03'),
    false,
  )
})

test("the card presents every item it folds, so the host's selection and focus of one find it", () => {
  const {folds} = foldMassChanges(model)
  const presents = new Set(folds.get(fold).presents)
  for (const table of legacy) {
    assert.ok(presents.has(table), table)
    assert.ok(presents.has(`${table}.id`), `${table}.id`)
    assert.ok(presents.has(`${table}->users`), `${table}->users`)
  }
  assert.ok(presents.has('pair'))
  assert.deepEqual(folds.get(fold).items, legacy)
})

test('the card and its links take the first step that changes what they stand for, and no other', () => {
  const {model: folded} = foldMassChanges(model)
  const [first, second] = folded.steps
  assert.deepEqual(first.entities, [fold])
  assert.ok(first.relationships.includes(`${fold}:contains`))
  assert.deepEqual(second.entities, [])
  assert.ok(second.relationships.includes('pk-mass:link:foreign-key:pk-mass:removed:table:legacy->users'))
  // A reversed schedule places them in its own first step.
  const reversed = foldMassSteps(model.steps.toReversed(), foldMassChanges(model))
  assert.ok(reversed[0].entities.includes(fold))
  assert.deepEqual(reversed[1].entities, [])
})

test('an open fold draws its items, and its card stays as the way to fold them again', () => {
  const {model: folded, folds, folded: hidden} = foldMassChanges(model, {open: new Set([fold])})
  assert.equal(folds.get(fold).open, true)
  assert.equal(hidden.size, 0)
  assert.equal(folded.entities.find(row => row.id === fold).before.label, 'Hide removed table (14)')
  assert.ok(folded.entities.some(row => row.id === 'legacy.t03'))
  assert.ok(folded.relationships.some(row => row.id === 'legacy.t03->users'))
})

test("fewer than a dozen don't fold, nor does a single revision; additions fold as removals do", () => {
  assert.equal(foldMassChanges(model, {minimum: 15}).model, model)
  assert.equal(foldMassChanges(extractionModel(before)).folds.size, 0)
  const reversed = comparisonModel(after, before, {
    ...comparison,
    changes: comparison.changes.map(change => ({...change, before: change.after, after: change.before, status: 'added'})),
  })
  const {folds, model: folded} = foldMassChanges(reversed)
  const added = folded.entities.find(row => row.id === 'pk-mass:added:table:legacy')
  assert.equal(folds.size, 1)
  assert.equal(added.status, 'added')
  assert.equal(added.after.label, 'table (14) added')
})

test("a fold counts in the definition's noun, else the renderer's, else the kind as written", () => {
  const relations = kind => declaredKindNoun(kind, {table: {noun: {singular: 'relation', plural: 'relations'}}})
  const {model: folded} = foldMassChanges(model, {noun: relations})
  assert.equal(folded.entities.find(row => row.id === fold).before.label, '14 relations removed')
  const opened = foldMassChanges(model, {noun: relations, open: new Set([fold])}).model
  assert.equal(opened.entities.find(row => row.id === fold).before.label, 'Hide 14 removed relations')
  assert.deepEqual(declaredKindNoun('table', undefined, {table: {singular: 'model', plural: 'models'}}), {
    singular: 'model',
    plural: 'models',
  })
  assert.equal(declaredKindNoun('table'), undefined)
  assert.equal(massFoldLabel(1, 'added', 'table', undefined), 'table (1) added')
  // A definition's noun in the frame's language keeps its forms and locale, so a fold says its form for each count.
  const polish = {
    singular: 'relacja',
    plural: 'relacje',
    forms: {one: 'relacja', few: 'relacje', many: 'relacji', other: 'relacji'},
    locale: 'pl',
  }
  assert.equal(declaredKindNoun('table', {table: {noun: polish}}), polish)
})

// A graph: 14 removed packages, each depended on by a different app, and 14 removed reports one service ran.
const graph = (entities, relationships) => ({protocolVersion: 0, schema: 'graph/v0', entities, relationships})
const numbered = prefix => Array.from({length: 14}, (_, index) => `${prefix}${index}`)
const edge = (from, to, kind = 'uses') => ({id: `${from}->${to}`, kind, from, to})
const removedAll = (from, to) =>
  comparisonModel(from, to, {
    protocolVersion: 0,
    changes: [
      ...from.entities.filter(row => !to.entities.some(other => other.id === row.id)).map(row => removed(row.id, 'entities')),
      ...from.relationships
        .filter(row => !to.relationships.some(other => other.id === row.id))
        .map(row => removed(row.id, 'relationships')),
    ],
    steps: [],
  })

test("items with no container fold only when they share their neighbours, so scattered removals don't", () => {
  const apps = numbered('app').map(id => item(id, 'app'))
  const packages = numbered('pkg').map(id => item(id, 'package'))
  const scattered = graph(
    [...apps, ...packages],
    packages.map((pkg, index) => edge(apps[index].id, pkg.id)),
  )
  assert.equal(foldMassChanges(removedAll(scattered, graph(apps, []))).folds.size, 0)
  // Items of one namespace, such as a schema's tables, fold whatever they reach.
  assert.deepEqual(
    [...foldMassChanges(removedAll(scattered, graph(apps, [])), {byNeighbours: false}).folds.values()].map(each => each.label),
    ['package (14) removed'],
  )
  // The same packages, all used by one app, fold.
  const shared = graph(
    [...apps, ...packages],
    packages.map(pkg => edge('app0', pkg.id)),
  )
  const {folds} = foldMassChanges(removedAll(shared, graph(apps, [])))
  assert.deepEqual(
    [...folds.values()].map(each => each.label),
    ['package (14) removed'],
  )
})

test('a relationship rewired from a folded item to one that stays keeps its new end, drawn on its own', () => {
  const reports = numbered('report').map(id => item(id, 'report'))
  const ends = [item('web', 'service'), item('db', 'database')]
  const from = graph(
    [...ends, ...reports],
    [...reports.map(report => edge(report.id, 'db', 'reads')), {id: 'feed', kind: 'reads', from: 'report0', to: 'db'}],
  )
  const to = graph(ends, [{id: 'feed', kind: 'reads', from: 'web', to: 'db'}])
  const rewired = comparisonModel(from, to, {
    protocolVersion: 0,
    changes: [
      ...reports.map(report => removed(report.id, 'entities')),
      ...reports.map(report => removed(`${report.id}->db`, 'relationships')),
      {id: 'feed', collection: 'relationships', before: ['feed'], after: ['feed'], status: 'modified', correspondence: 'exact'},
    ],
    steps: [],
  })
  const {model: folded, folded: hidden} = foldMassChanges(rewired)
  const feed = folded.relationships.find(row => row.id === 'feed')
  assert.equal(feed.before, undefined)
  assert.deepEqual([feed.after.from, feed.after.to, feed.status], ['web', 'db', 'added'])
  assert.equal(hidden.has('feed'), false)
})

// Two parents, each with a dozen children reached by a relationship that isn't containment (#620): the children are
// top-level items, and each parent's are a fold of their own.
const family = spec => {
  const entities = [item('root', 'group')]
  const relationships = []
  for (const [parent, children] of Object.entries(spec)) {
    entities.push(item(parent, 'parent'))
    relationships.push(edge('root', parent, 'has'))
    for (let number = 1; number <= children; number++) {
      entities.push(item(`${parent}${number}`, 'item'))
      relationships.push(edge(parent, `${parent}${number}`, 'has'))
    }
  }
  return graph(entities, relationships)
}
const changed = (from, to) => {
  const ids = side => new Set([...side.entities, ...side.relationships].map(row => row.id))
  const [was, is] = [ids(from), ids(to)]
  const change = (id, collection) =>
    was.has(id) ? removed(id, collection) : {id, collection, before: [], after: [id], status: 'added', correspondence: 'none'}
  const rows = (side, collection) => side[collection].map(row => row.id).filter(id => was.has(id) !== is.has(id))
  return comparisonModel(from, to, {
    protocolVersion: 0,
    changes: ['entities', 'relationships'].flatMap(collection =>
      [...new Set([...rows(from, collection), ...rows(to, collection)])].map(id => change(id, collection)),
    ),
    steps: [],
  })
}

test('two folds of one status and kind in different neighbourhoods have IDs of their own', () => {
  const cases = [
    ['each parent gains a dozen', family({a: 0, b: 0}), family({a: 12, b: 12}), ['item (12) added', 'item (12) added']],
    ['both parents arrive with a dozen', family({}), family({a: 12, b: 12}), ['item (12) added', 'item (12) added']],
    ['one gains a dozen and another arrives with a dozen', family({a: 0}), family({a: 12, b: 12}), ['item (12) added', 'item (12) added']],
    ['each parent loses a dozen', family({a: 12, b: 12}), family({a: 0, b: 0}), ['item (12) removed', 'item (12) removed']],
    ['one gains a dozen and another arrives with 11', family({a: 0}), family({a: 12, b: 11}), ['item (12) added']],
  ]
  for (const [name, from, to, labels] of cases) {
    const {model: folded, folds} = foldMassChanges(changed(from, to))
    const ids = folded.entities.map(row => row.id)
    assert.equal(new Set(ids).size, ids.length, name)
    const links = folded.relationships.map(row => row.id)
    assert.equal(new Set(links).size, links.length, name)
    assert.deepEqual(
      [...folds.values()].map(card => card.label),
      labels,
      name,
    )
    for (const [id, card] of folds) {
      assert.ok(ids.includes(id), name)
      // Each card stands for its own parent's children, and links to that parent alone.
      const [parent] = card.items[0]
      assert.ok(
        card.items.every(child => child.startsWith(parent)),
        name,
      )
      assert.deepEqual(
        folded.relationships.filter(row => (row.before ?? row.after).to === id).map(row => (row.before ?? row.after).from),
        [parent],
        name,
      )
    }
  }
  assert.deepEqual(
    [...foldMassChanges(changed(family({a: 0, b: 0}), family({a: 12, b: 12}))).folds.keys()],
    ['pk-mass:added:item:a1', 'pk-mass:added:item:b1'],
  )
})

test("each fold lays out as a card of its own, as the graph canvas draws two parents' children (#620)", async () => {
  const cases = [
    [family({a: 0, b: 0}), family({a: 12, b: 12}), 2],
    [family({}), family({a: 12, b: 12}), 2],
    [family({a: 0}), family({a: 12, b: 12}), 2],
    [family({a: 12, b: 12}), family({a: 0, b: 0}), 2],
    [family({a: 0, b: 0}), family({a: 11, b: 11}), 0],
    [family({a: 0}), family({a: 12, b: 11}), 1],
    [family({a: 0, b: 0}), family({a: 12, b: 0}), 1],
  ]
  for (const [from, to, count] of cases) {
    const compared = comparisonModel(from, to, await compare(from, to))
    const folding = foldMassChanges(compared)
    const width = graphCardsWidth(folding.model.entities, {comparing: true})
    const widths = new Map(folding.model.entities.map(row => [row.id, width]))
    const transition = await createGraphTransition(folding.model, foldMassSteps(scheduleSteps(compared), folding), {widths})
    const drawn = transition.diff.nodes.map(node => node.id)
    assert.equal(folding.folds.size, count)
    for (const id of folding.folds.keys()) assert.equal(drawn.filter(each => each === id).length, 1, id)
  }
})

test("a picture's drawn size counts the fold that stands for many items once, not what it folds", () => {
  // Unfolded, every removed table and column is a change of its own.
  assert.deepEqual(drawnSize(model.entities), {items: 31, changes: 28})
  // Folded, the fourteen tables and their columns are one card in the removed style.
  const {model: folded} = foldMassChanges(model)
  assert.deepEqual(drawnSize(folded.entities), {items: 4, changes: 1})
  // An unchanged card holding changes folded into it is drawn as one; each row counts once.
  const rows = [
    {id: 'web', status: 'unchanged'},
    {id: 'web', status: 'unchanged'},
    {id: 'react', status: 'modified'},
    {id: 'lodash', status: 'unchanged', renamed: true},
  ]
  assert.deepEqual(
    drawnSize(rows, id => id === 'web'),
    {items: 3, changes: 3},
  )
  assert.deepEqual(drawnSize(rows), {items: 3, changes: 2})
  assert.deepEqual(
    totalDrawn([
      {items: 3, changes: 2},
      {items: 4, changes: 1},
    ]),
    {items: 7, changes: 3},
  )
  assert.deepEqual(totalDrawn([]), {items: 0, changes: 0})
})

test('a kit primitive is drawn as a change when its change or its diff mark is one, or it holds changes', () => {
  assert.equal(drawsChange(undefined), false)
  assert.equal(drawsChange({status: 'unchanged'}), false)
  assert.equal(drawsChange({status: 'unchanged', renamed: true}), true)
  assert.equal(drawsChange({status: 'added'}), true)
  assert.equal(drawsChange(undefined, 'removed'), true)
  assert.equal(drawsChange(undefined, 'unchanged'), false)
  assert.equal(drawsChange({status: 'unchanged'}, undefined, true), true)
})

test('the items a changed relationship joins carry its change, so a picture that only rewires its items draws changes', () => {
  const links = [
    {id: 'a>b', status: 'added', fromId: 'a', toId: 'b'},
    {id: 'b>c', status: 'unchanged', fromId: 'b', toId: 'c'},
    {id: 'c>d', status: 'unchanged', renamed: true, fromId: 'c', toId: 'd'},
  ]
  assert.deepEqual([...changedEnds(links)].toSorted(), ['a', 'b', 'c', 'd'])
  const ends = changedEnds(links.slice(0, 2))
  const cards = ['a', 'b', 'c'].map(id => ({id, status: 'unchanged'}))
  assert.deepEqual(
    drawnSize(cards, id => ends.has(id)),
    {items: 3, changes: 2},
  )
})

test("a fold's label still takes a locale where it took one, saying the kit's English", () => {
  assert.equal(massFoldLabel(48, 'removed', 'table', {singular: 'table', plural: 'tables'}, false, 'en-US'), '48 tables removed')
})

test('a fold carries the locale its closed label was found in, for a message it is nested in', async () => {
  const {resolveKitMessages} = await import('../dist/messages.js')
  const arabic = resolveKitMessages(undefined, {
    locale: 'ar',
    catalogs: {ar: {'fold.changed-kind': '{$kind} ({$count :integer}) {$status}'}},
  })
  const [translated] = foldMassChanges(model, {messages: arabic}).folds.values()
  assert.equal(translated.labelLocale, 'ar')
  const [english] = foldMassChanges(model).folds.values()
  assert.equal(english.labelLocale, 'en')
})
