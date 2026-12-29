import {test} from 'node:test'
import assert from 'node:assert/strict'
import {
  changesScope,
  comparisonModel,
  extractionModel,
  foldList,
  followContext,
  isFold,
  keptBeyondScope,
  layoutFilter,
  listedCount,
  partOwners,
  connectingContext,
  isNeighbourGroup,
  neighbourGroupMinimum,
  unconnectedCards,
  placingContext,
  scopedModel,
  showsNoChanges,
} from '../dist/index.js'
import {drawnBeyondScope, subsetContext} from '../dist/scope-context.js'

const ids = items => items.map(entry => (entry.type === 'fold' ? `[${entry.items.join(' ')}]` : entry.item))

test('a list folds every run of two or more items the scope leaves out, and keeps a lone one', () => {
  const shown = new Set(['c', 'f'])
  assert.deepEqual(ids(foldList(['a', 'b', 'c', 'd', 'e', 'f', 'g'], id => id, shown)), ['[a b]', 'c', '[d e]', 'f', 'g'])
})

test('an expanded fold lists its items, and without a scope nothing folds', () => {
  const items = ['a', 'b', 'c', 'd']
  // An expanded run keeps its fold, open, before its items: the way to fold them again.
  const opened = foldList(items, id => id, new Set(['c']), new Set(['a']))
  assert.deepEqual(ids(opened), ['[a b]', 'a', 'b', 'c', 'd'])
  assert.equal(opened[0].open, true)
  assert.deepEqual(ids(foldList(items, id => id, undefined)), items)
})

test('a folded list counts each item it lists once, folded or opened', () => {
  const items = ['a', 'b', 'c', 'd', 'e']
  // Closed, a fold stands for its items; opened, its items follow it and count there, never twice.
  assert.equal(listedCount(foldList(items, id => id, new Set(['c']))), 5)
  assert.equal(listedCount(foldList(items, id => id, new Set(['c']), new Set(['a', 'd']))), 5)
  // Rows cut from the list (past a limit) aren't listed.
  assert.equal(listedCount(foldList(items, id => id, undefined).slice(0, 3)), 3)
})

test('a folded list reports the lone items it keeps drawn beyond the scope, not an opened run', () => {
  const items = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
  const shown = new Set(['b', 'd', 'f'])
  // a, c, e and g are each a run of one, kept as rows: drawn, so not hidden.
  assert.deepEqual(
    keptBeyondScope(
      foldList(items, id => id, shown),
      id => id,
      shown,
    ),
    ['a', 'c', 'e', 'g'],
  )
  // A run of two folds; opened, its items are still the fold's, which the person opened.
  const wide = new Set(['c'])
  assert.deepEqual(
    keptBeyondScope(
      foldList(items, id => id, wide),
      id => id,
      wide,
    ),
    [],
  )
  assert.deepEqual(
    keptBeyondScope(
      foldList(items, id => id, wide, new Set(['a', 'd'])),
      id => id,
      wide,
    ),
    [],
  )
  assert.deepEqual(
    keptBeyondScope(
      foldList(['a', 'b', 'c'], id => id, new Set(['a', 'c'])),
      id => id,
      new Set(['a', 'c']),
    ),
    ['b'],
  )
})

const api = (entities, relationships = []) => ({protocolVersion: 0, schema: 'api/v0', entities, relationships})
const entity = id => ({id, kind: 'function', label: id})
const before = api([entity('tool'), entity('other')])
const after = api([entity('tool'), entity('tool/viewer'), entity('other')], [{id: 'c', kind: 'contains', from: 'tool', to: 'tool/viewer'}])
const comparison = {
  protocolVersion: 0,
  changes: [
    {id: 'tool/viewer', collection: 'entities', before: [], after: ['tool/viewer'], status: 'added', correspondence: 'none'},
    {id: 'c', collection: 'relationships', before: [], after: ['c'], status: 'added', correspondence: 'none'},
  ],
  steps: [{changes: ['tool/viewer', 'c']}],
}
const model = comparisonModel(before, after, comparison)

test("the Changes scope is the host's shown IDs, split into changes and context", () => {
  const scope = changesScope(model, {query: '', changesOnly: true, ids: ['tool', 'tool/viewer', 'c']})
  assert.deepEqual([...scope.changes].toSorted(), ['c', 'tool/viewer'])
  assert.deepEqual([...scope.context], ['tool'])
})

test("the summary filter and find narrow only what is at full strength: the host's `scope` is what is laid out", () => {
  const scope = changesScope(model, {query: '', changesOnly: true, ids: ['c'], scope: ['tool', 'tool/viewer', 'c']})
  assert.deepEqual([...scope.shown].toSorted(), ['c', 'tool', 'tool/viewer'])
  // Past the limit, the scope is derived again, whatever the matches.
  assert.deepEqual([...changesScope(model, {query: 'c', changesOnly: true, ids: ['c'], scope: null}).shown].toSorted(), [
    'c',
    'tool',
    'tool/viewer',
  ])
})

test('past the filter ID limit the kit derives the same scope, and there is none while every item shows', () => {
  const scope = changesScope(model, {query: '', changesOnly: true, ids: null})
  assert.deepEqual([...scope.shown].toSorted(), ['c', 'tool', 'tool/viewer'])
  assert.equal(changesScope(model, {query: '', changesOnly: false, ids: null}), undefined)
  assert.equal(changesScope(extractionModel(after), {query: '', changesOnly: true, ids: null}), undefined)
})

test("a split's further parts are in the scope with the change the host names", () => {
  const split = comparisonModel(api([entity('handler')]), api([entity('read'), entity('write')]), {
    protocolVersion: 0,
    changes: [
      {id: 'handler', collection: 'entities', before: ['handler'], after: ['read', 'write'], status: 'modified', correspondence: 'split'},
    ],
    steps: [{changes: ['handler']}],
  })
  assert.equal(split.entities.length, 2)
  const scope = changesScope(split, {query: '', changesOnly: true, ids: ['handler']})
  assert.deepEqual([...scope.shown].toSorted(), split.entities.map(row => row.id).toSorted())
  assert.deepEqual([...scope.changes].toSorted(), split.entities.map(row => row.id).toSorted())
})

// A schema: two tables with columns; `orders` gains a column and a key to `customers`; `audit` is unrelated.
const db = (entities, relationships) => ({protocolVersion: 0, schema: 'database/v0', entities, relationships})
const table = id => ({id, kind: 'table', label: id})
const column = id => ({id, kind: 'column', label: id.split('.')[1], data: {type: 'int'}})
const has = (from, to) => ({id: `${from}>${to}`, kind: 'contains', from, to})
const tables = ['orders', 'customers', 'audit'].map(table)
const columns = ['orders.id', 'orders.total', 'customers.id', 'customers.name', 'audit.id'].map(column)
const schemaBefore = db(
  [...tables, ...columns],
  columns.map(item => has(item.id.split('.')[0], item.id)),
)
const schemaAfter = db(
  [...tables, ...columns, column('orders.customer')],
  [
    ...columns.map(item => has(item.id.split('.')[0], item.id)),
    has('orders', 'orders.customer'),
    {id: 'fk', kind: 'relation', from: 'orders', to: 'customers'},
    {id: 'audit-link', kind: 'relation', from: 'audit', to: 'orders'},
  ],
)
const added = (id, collection) => ({id, collection, before: [], after: [id], status: 'added', correspondence: 'none'})
const schemaModel = comparisonModel(schemaBefore, schemaAfter, {
  protocolVersion: 0,
  changes: [
    added('orders.customer', 'entities'),
    added('orders>orders.customer', 'relationships'),
    added('fk', 'relationships'),
    added('audit-link', 'relationships'),
  ],
  steps: [{changes: ['orders.customer', 'orders>orders.customer', 'fk']}, {changes: ['audit-link']}],
})

test('a scoped model holds only what the scope shows, and never a relationship to an item it leaves out', () => {
  // The audit link is a change, but narrowed away (as a find would): its ends aren't shown, so it isn't kept.
  const shown = new Set(['orders.customer', 'orders>orders.customer', 'fk', 'orders', 'customers'])
  const {model: scoped} = scopedModel(schemaModel, shown)
  assert.deepEqual(scoped.entities.map(row => row.id).toSorted(), ['customers', 'orders', 'orders.customer'])
  const shownIds = new Set(scoped.entities.map(row => row.id))
  for (const row of scoped.relationships) {
    const item = row.after ?? row.before
    assert.ok(shownIds.has(item.from) && shownIds.has(item.to), `${row.id} has both ends shown`)
  }
  assert.deepEqual(scoped.relationships.map(row => row.id).toSorted(), ['fk', 'orders>orders.customer'])
  assert.deepEqual(scoped.after.entities.map(item => item.id).toSorted(), ['customers', 'orders', 'orders.customer'])
  // Steps keep their kept rows; one left with none is dropped.
  assert.deepEqual(
    scoped.steps.map(step => step.entities.length + step.relationships.length),
    [3],
  )
})

test('folded parts stand as one unchanged part of their entity, and opening a fold lists the parts it holds', () => {
  const shown = new Set(['orders.customer', 'orders>orders.customer', 'fk', 'orders', 'customers'])
  const {model: folded, folds} = scopedModel(schemaModel, shown, 'fold')
  const fold = folded.entities.find(row => row.id === 'pk-fold:orders')
  assert.ok(fold && isFold(fold.id))
  // No noun is declared for `column`: the kind as written, never a plural the kit derives.
  assert.equal(fold.after.label, 'column (2) unchanged')
  assert.equal(fold.after.kind, 'column')
  const columnNoun = kind => (kind === 'column' ? {singular: 'column', plural: 'columns'} : undefined)
  const declared = scopedModel(schemaModel, shown, 'fold', new Set(), new Map(), columnNoun).model
  assert.equal(declared.entities.find(row => row.id === 'pk-fold:orders').after.label, '2 unchanged columns')
  assert.deepEqual([...folds.get('pk-fold:orders')].toSorted(), ['orders.id', 'orders.total'])
  assert.ok(folded.after.relationships.some(item => item.from === 'orders' && item.to === 'pk-fold:orders'))
  // An open fold shows its parts and stays, as the way to fold them again.
  const open = scopedModel(schemaModel, shown, 'fold', new Set(['pk-fold:orders'])).model
  const hide = open.entities.find(row => row.id === 'pk-fold:orders')
  assert.equal(hide.after.label, 'Hide unchanged column (2)')
  assert.deepEqual(hide.after.data, {open: true})
  assert.ok(open.entities.some(row => row.id === 'orders.total'))
  assert.ok(open.after.relationships.some(item => item.from === 'orders' && item.to === 'orders.total'))
  // Whole parts keep every column of a shown table instead.
  const whole = scopedModel(schemaModel, shown, 'whole').model
  assert.ok(whole.entities.some(row => row.id === 'customers.name'))
  assert.ok(!whole.entities.some(row => row.id === 'audit'))
})

test("a renderer's context follows the relationships it names: a changed package's path from the workspace", () => {
  const graph = (version, extra = []) => ({
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [
      {id: 'workspace', kind: 'workspace', label: 'workspace'},
      {id: 'a', kind: 'package', label: 'a'},
      {id: 'b', kind: 'package', label: 'b', data: {version}},
      {id: 'other', kind: 'package', label: 'other'},
      ...extra,
    ],
    relationships: [
      {id: 'workspace>a', kind: 'depends-on', from: 'workspace', to: 'a'},
      {id: 'a>b', kind: 'depends-on', from: 'a', to: 'b'},
      {id: 'workspace>other', kind: 'depends-on', from: 'workspace', to: 'other'},
    ],
  })
  const workspaceModel = comparisonModel(graph('1'), graph('2'), {
    protocolVersion: 0,
    changes: [{id: 'b', collection: 'entities', before: ['b'], after: ['b'], status: 'modified', correspondence: 'exact'}],
    steps: [{changes: ['b']}],
  })
  assert.deepEqual([...followContext(workspaceModel, new Set(['b']), {incoming: () => true})].toSorted(), [
    'a',
    'a>b',
    'workspace',
    'workspace>a',
  ])
  // Only the kinds named, and in the direction named.
  assert.deepEqual([...followContext(workspaceModel, new Set(['b']), {outgoing: () => true})], [])
  assert.deepEqual([...followContext(workspaceModel, new Set(['b']), {incoming: kind => kind === 'contains'})], [])
})

test('a summary figure or find lays nothing out again: the layout filter stays while the scope does', () => {
  const first = layoutFilter(undefined, {query: '', changesOnly: true, ids: null, scope: ['a', 'b']})
  assert.deepEqual(first, {query: '', changesOnly: true, ids: ['a', 'b'], scope: ['a', 'b']})
  assert.equal(layoutFilter(first, {query: 'a', changesOnly: true, ids: ['a'], scope: ['a', 'b']}), first)
  assert.notEqual(layoutFilter(first, {query: '', changesOnly: true, ids: null, scope: ['a']}), first)
  assert.notEqual(layoutFilter(first, {query: '', changesOnly: false, ids: null, scope: null}), first)
  // A host before `scope` sent the scope in `ids`: that is what is laid out.
  assert.deepEqual(layoutFilter(undefined, {query: '', changesOnly: true, ids: ['a']}).scope, ['a'])
})

test("a split's further parts are kept and receded with the change the host's filter names", () => {
  const split = comparisonModel(api([entity('handler')]), api([entity('read'), entity('write')]), {
    protocolVersion: 0,
    changes: [
      {id: 'handler', collection: 'entities', before: ['handler'], after: ['read', 'write'], status: 'modified', correspondence: 'split'},
    ],
    steps: [{changes: ['handler']}],
  })
  const owners = partOwners(split)
  const parts = split.changeRows.get('handler').filter(row => row !== 'handler')
  assert.ok(parts.length > 0)
  for (const part of parts) assert.equal(owners.get(part), 'handler')
  assert.equal(owners.has('handler'), false)
  assert.equal(partOwners(undefined).size, 0)
})

test("a subset's changes bring their owner, whatever the relationship's kind, but not every item pointing to them", () => {
  const cli = (flags, dependents = []) =>
    api(
      [
        entity('command:deploy'),
        entity('command:build'),
        ...flags.map(([id]) => ({id, kind: 'flag', label: id})),
        entity('lib'),
        entity('policy'),
        entity('param'),
        entity('db'),
        ...dependents.map(entity),
      ],
      [
        {id: 'deploy-force', kind: 'flag', from: 'command:deploy', to: 'flag:force'},
        {id: 'build-watch', kind: 'flag', from: 'command:build', to: 'flag:watch'},
        ...dependents.map(id => ({id: `${id}-lib`, kind: 'depends', from: id, to: 'lib'})),
        // A parameter a policy reads, which points to a database: when the database is shown it places the parameter.
        {id: 'reads', kind: 'reads', from: 'policy', to: 'param'},
        {id: 'uses', kind: 'uses', from: 'param', to: 'db'},
      ],
    )
  const flags = [['flag:force'], ['flag:watch']]
  const modified = id => ({id, collection: 'entities', before: [id], after: [id], status: 'modified', correspondence: 'exact'})
  const all = comparisonModel(cli(flags, ['app', 'tool']), cli(flags, ['app', 'tool']), {
    protocolVersion: 0,
    changes: [modified('flag:force'), modified('lib'), modified('param'), modified('db')],
    steps: [{changes: ['flag:force', 'lib', 'param', 'db']}],
  })
  const changes = new Set(['flag:force', 'lib', 'param', 'db'])
  // The flag's command, through an unchanged `flag` relationship; `lib` has two dependents, and `param` is related to the
  // changed `db`, so neither takes an owner.
  assert.deepEqual([...placingContext(all, changes, changes)], ['command:deploy'])
  const scoped = scopedModel(all, new Set([...changes, 'command:deploy'])).model
  assert.deepEqual(
    scoped.relationships.map(row => row.id),
    ['deploy-force', 'uses'],
  )
})

test('a changed entity that would float brings the one entity every relationship into it comes from, whatever leaves it', () => {
  // An event bus: a service publishes each event, and other services handle it.
  const bus = version =>
    api(
      [
        {id: 'service:ordering', kind: 'service', label: 'Ordering.API'},
        {id: 'service:payment', kind: 'service', label: 'Payment'},
        {id: 'service:webhooks', kind: 'service', label: 'Webhooks'},
        {id: 'service:catalog', kind: 'service', label: 'Catalog'},
        {id: 'event:paid', kind: 'event', label: 'OrderPaid', data: {version}},
        {id: 'event:shipped', kind: 'event', label: 'OrderShipped', data: {version}},
        {id: 'event:stock', kind: 'event', label: 'StockConfirmed', data: {version}},
      ],
      [
        {id: 'publishes-paid', kind: 'publishes', from: 'service:ordering', to: 'event:paid'},
        {id: 'publishes-shipped', kind: 'publishes', from: 'service:ordering', to: 'event:shipped'},
        {id: 'paid-payment', kind: 'handles', from: 'event:paid', to: 'service:payment'},
        {id: 'paid-webhooks', kind: 'handles', from: 'event:paid', to: 'service:webhooks'},
        {id: 'shipped-webhooks', kind: 'handles', from: 'event:shipped', to: 'service:webhooks'},
        // Published by two services: neither owns it.
        {id: 'publishes-stock', kind: 'publishes', from: 'service:ordering', to: 'event:stock'},
        {id: 'catalog-stock', kind: 'publishes', from: 'service:catalog', to: 'event:stock'},
      ],
    )
  const modified = id => ({id, collection: 'entities', before: [id], after: [id], status: 'modified', correspondence: 'exact'})
  const compare = changed =>
    comparisonModel(bus(1), bus(2), {protocolVersion: 0, changes: changed.map(modified), steps: [{changes: changed}]})
  const events = ['event:paid', 'event:shipped', 'event:stock']
  const all = compare(events)
  const scope = changesScope(all, {query: '', changesOnly: true, ids: null})
  assert.deepEqual([...placingContext(all, scope.changes, scope.shown)], ['service:ordering'])
  assert.deepEqual(subsetContext(all, scope, undefined, 'event-bus').ids, ['service:ordering'])
  // Drawn, it connects each event, the one it shares with the catalog too.
  const scoped = scopedModel(all, new Set([...scope.shown, 'service:ordering'])).model
  assert.deepEqual(
    scoped.relationships.map(row => row.id),
    ['publishes-paid', 'publishes-shipped', 'publishes-stock'],
  )
  // A changed handler places the event it handles, so its publisher isn't brought for it.
  const handled = compare(['event:paid', 'service:payment'])
  const placed = changesScope(handled, {query: '', changesOnly: true, ids: null})
  assert.deepEqual([...placingContext(handled, placed.changes, placed.shown)], [])
})

test('a subset holds the containers of everything shown, though the scope it was given left them out', () => {
  const tree = api(
    [entity('package'), entity('package/module'), entity('package/module/fn')],
    [
      {id: 'p-m', kind: 'contains', from: 'package', to: 'package/module'},
      {id: 'm-f', kind: 'contains', from: 'package/module', to: 'package/module/fn'},
    ],
  )
  const all = comparisonModel(tree, tree, {
    protocolVersion: 0,
    changes: [
      {
        id: 'package/module/fn',
        collection: 'entities',
        before: ['package/module/fn'],
        after: ['package/module/fn'],
        status: 'modified',
        correspondence: 'exact',
      },
    ],
    steps: [{changes: ['package/module/fn']}],
  })
  const changes = new Set(['package/module/fn'])
  // The fn's only incoming relationship is its module's `contains`, so it is the owner too; the package comes as its container.
  assert.deepEqual([...placingContext(all, changes, changes)].toSorted(), ['package', 'package/module'])
  // Containers of shown context climb too, and nothing already shown is named again.
  assert.deepEqual([...placingContext(all, new Set(), new Set(['package/module']))], ['package'])
  assert.deepEqual([...placingContext(all, changes, new Set(['package', 'package/module', 'package/module/fn']))], [])
})

test('what a subset shows beyond the whole Changes scope: the items it names, their owners and containers, never the scope', () => {
  // A project whose package changed version, as a dependency graph draws it: the project is its root card.
  const graph = version => ({
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [
      {id: 'project', kind: 'project', label: 'pwsh'},
      {id: 'json', kind: 'package', label: 'json', data: {version}},
      {id: 'xml', kind: 'package', label: 'xml'},
    ],
    relationships: [
      {id: 'project>json', kind: 'depends-on', from: 'project', to: 'json'},
      {id: 'project>xml', kind: 'depends-on', from: 'project', to: 'xml'},
    ],
  })
  const upgraded = comparisonModel(graph('1'), graph('2'), {
    protocolVersion: 0,
    changes: [{id: 'json', collection: 'entities', before: ['json'], after: ['json'], status: 'modified', correspondence: 'exact'}],
    steps: [{changes: ['json']}],
  })
  const whole = changesScope(upgraded, {query: '', changesOnly: true, ids: null})
  // The project isn't the change's context in the comparison, so the host would count it as hidden.
  assert.deepEqual([...whole.shown], ['json'])
  const dependents = all => followContext(all, new Set(['json']), {incoming: () => true})
  assert.deepEqual(subsetContext(upgraded, whole, dependents, 'dependencies').ids.toSorted(), ['project', 'project>json'])
  // Without a renderer's own context, the package's owner is still shown, which connects it; what the scope shows is
  // never named again.
  assert.deepEqual(subsetContext(upgraded, whole, undefined, 'graph').ids, ['project'])
  const shown = {changes: whole.changes, shown: new Set([...whole.shown, 'project', 'project>json'])}
  assert.deepEqual(subsetContext(upgraded, shown, dependents, 'dependencies').ids, [])
  // What the host is told is drawn: the subset's rows beyond the scope, the relationship it keeps between them too.
  assert.deepEqual(drawnBeyondScope(upgraded, 'omit', undefined, 'graph').toSorted(), ['project', 'project>json'])
})

test("what a subset draws beyond the scope follows its parts: kept whole they are drawn, folded or left out they aren't", () => {
  // `orders` gains a column: the table is its owner, and its other columns are its parts.
  const drawn = parts => drawnBeyondScope(schemaModel, parts, undefined, 'database').toSorted()
  const scope = changesScope(schemaModel, {query: '', changesOnly: true, ids: null})
  for (const id of drawn('whole')) assert.equal(scope.shown.has(id), false, id)
  assert.ok(drawn('whole').includes('orders.id'))
  assert.equal(drawn('omit').includes('orders.id'), false)
  assert.equal(drawn('fold').includes('orders.id'), false)
  assert.equal(
    drawn('fold').some(id => id.startsWith('pk-fold:')),
    false,
  )
  assert.deepEqual(
    drawnBeyondScope(
      comparisonModel(schemaBefore, schemaBefore, {protocolVersion: 0, changes: [], steps: []}),
      'omit',
      undefined,
      'database',
    ),
    [],
  )
})

test('the Changes scope of a comparison without changes draws the no-change state; All, or any change, draws the picture', () => {
  const same = comparisonModel(schemaBefore, schemaBefore, {protocolVersion: 0, changes: [], steps: []})
  const changes = {query: '', changesOnly: true, ids: null, scope: []}
  assert.equal(showsNoChanges(same, changes), true)
  assert.equal(showsNoChanges(same, {...changes, changesOnly: false, scope: null}), false)
  assert.equal(showsNoChanges(same, undefined), false)
  assert.equal(showsNoChanges(schemaModel, changes), false)
  assert.equal(showsNoChanges(extractionModel(schemaBefore), changes), false)
})

const modifiedRow = id => ({id, collection: 'entities', before: [id], after: [id], status: 'modified', correspondence: 'exact'})

test('the connection rule: a card the Changes scope draws keeps a line when All draws one, through its unchanged neighbours', () => {
  // Two endpoints reach one aggregate through a repository; one applies a specification. Both change style, and no link
  // changes, so the scope alone draws them connected to nothing.
  const access = style =>
    api(
      [
        ...['endpoint:list', 'endpoint:get'].map(id => ({id, kind: 'endpoint', label: id, data: {style}})),
        entity('aggregate:catalog'),
        entity('spec:by-id'),
        entity('aggregate:basket'),
        entity('service:orders'),
      ],
      [
        {id: 'list>catalog', kind: 'IRepository', from: 'endpoint:list', to: 'aggregate:catalog'},
        {id: 'get>catalog', kind: 'IRepository', from: 'endpoint:get', to: 'aggregate:catalog'},
        {id: 'get>spec', kind: 'applies', from: 'endpoint:get', to: 'spec:by-id'},
        // A neighbour's own links are not followed: one step out.
        {id: 'orders>basket', kind: 'IRepository', from: 'service:orders', to: 'aggregate:basket'},
        {id: 'spec>basket', kind: 'selects', from: 'spec:by-id', to: 'aggregate:basket'},
      ],
    )
  const all = comparisonModel(access('controller'), access('minimal'), {
    protocolVersion: 0,
    changes: [modifiedRow('endpoint:list'), modifiedRow('endpoint:get')],
    steps: [{changes: ['endpoint:list', 'endpoint:get']}],
  })
  const scope = changesScope(all, {query: '', changesOnly: true, ids: null})
  assert.deepEqual(unconnectedCards(all, scope.shown).toSorted(), ['endpoint:get', 'endpoint:list'])
  // The shared aggregate, and the lone specification (a group of one is its card), each drawn on its own, grouped or not.
  for (const group of [false, true]) {
    const {ids: extra, groups} = subsetContext(all, scope, undefined, 'graph', 'omit', group)
    assert.deepEqual(extra.toSorted(), ['aggregate:catalog', 'get>catalog', 'get>spec', 'list>catalog', 'spec:by-id'])
    assert.equal(groups.size, 0)
    assert.deepEqual(unconnectedCards(all, new Set([...scope.shown, ...extra])), [])
    // Every neighbour and link is unchanged, so drawn neutral: only the endpoints are changes.
    for (const id of extra) assert.equal(scope.changes.has(id), false, id)
  }
  // The host counts them as drawn, not hidden.
  const context = subsetContext(all, scope, undefined, 'graph').ids
  assert.deepEqual(drawnBeyondScope(all, 'omit', undefined, 'graph').toSorted(), context.toSorted())
  // An endpoint a changed link already connects brings nothing: its unchanged neighbours are not what changed.
  const linked = comparisonModel(access('controller'), access('minimal'), {
    protocolVersion: 0,
    changes: [modifiedRow('endpoint:get'), {...modifiedRow('get>spec'), collection: 'relationships'}],
    steps: [{changes: ['endpoint:get', 'get>spec']}],
  })
  const connected = changesScope(linked, {query: '', changesOnly: true, ids: null})
  assert.deepEqual(unconnectedCards(linked, connected.shown), [])
  assert.deepEqual(connectingContext(linked, connected.shown).ids, [])
})

test("a card's neighbours that nothing else needs are grouped by direction and kind; shared ones are drawn on their own", () => {
  // Two packages change version and no dependency changes: `app` depends on three unchanged packages, a build tool and
  // `json`, which `web` depends on too.
  const graph = version =>
    api(
      [
        ...['app', 'web'].map(id => ({id, kind: 'package', label: id, data: {version}})),
        ...['pg', 'debug', 'tzinfo', 'json', 'rake'].map(id => ({id, kind: 'package', label: id})),
      ],
      [
        ...['pg', 'debug', 'tzinfo', 'json'].map(id => ({id: `app>${id}`, kind: 'depends-on', from: 'app', to: id})),
        {id: 'app>rake', kind: 'builds-with', from: 'app', to: 'rake'},
        {id: 'web>json', kind: 'depends-on', from: 'web', to: 'json'},
      ],
    )
  const all = comparisonModel(graph(1), graph(2), {
    protocolVersion: 0,
    changes: [modifiedRow('app'), modifiedRow('web')],
    steps: [{changes: ['app', 'web']}],
  })
  const scope = changesScope(all, {query: '', changesOnly: true, ids: null})
  const {ids: extra, groups} = subsetContext(all, scope, undefined, 'graph', 'omit', true)
  // `json` is both packages' neighbour, and `rake` is alone of its kind: each drawn on its own.
  assert.deepEqual(extra.toSorted(), ['app>json', 'app>rake', 'json', 'rake', 'web>json'])
  assert.equal(neighbourGroupMinimum, 2)
  const [group] = [...groups.values()]
  assert.deepEqual(
    [groups.size, group.anchor, group.direction, group.kind, group.members],
    [1, 'app', 'out', 'depends-on', ['debug', 'pg', 'tzinfo']],
  )
  assert.deepEqual(group.links, ['app>debug', 'app>pg', 'app>tzinfo'])
  // The group is one card, linked to its anchor, counting its members; they are not drawn, nor counted as drawn.
  const shown = new Set([...scope.shown, ...extra])
  const scoped = scopedModel(all, shown, 'omit', new Set(), groups)
  const card = scoped.model.entities.find(row => row.id === group.id)
  assert.deepEqual(
    [card.status, card.after.kind, card.after.label, card.after.data],
    ['unchanged', 'package', 'package (3) unchanged', {count: 3, hide: 'Hide unchanged package (3)'}],
  )
  const packages = kind => (kind === 'package' ? {singular: 'package', plural: 'packages'} : undefined)
  const declared = scopedModel(all, shown, 'omit', new Set(), groups, packages).model.entities.find(row => row.id === group.id)
  assert.equal(declared.after.label, '3 unchanged packages')
  const link = scoped.model.relationships.find(row => row.id === `${group.id}:link`)
  // A canvas tells a group's card and link from every other row in any view, as one fades out of a view without it.
  assert.deepEqual(
    [...scoped.model.entities, ...scoped.model.relationships].filter(row => isNeighbourGroup(row.id)).map(row => row.id),
    [group.id, `${group.id}:link`],
  )
  assert.deepEqual([link.status, link.after.kind, link.after.from, link.after.to], ['unchanged', 'depends-on', 'app', group.id])
  assert.equal(
    scoped.model.entities.some(row => group.members.includes(row.id)),
    false,
  )
  assert.deepEqual(scoped.folds.get(group.id), ['debug', 'pg', 'tzinfo'])
  assert.deepEqual(
    unconnectedCards(scoped.model, new Set([...scoped.model.entities, ...scoped.model.relationships].map(row => row.id))),
    [],
  )
  assert.deepEqual(drawnBeyondScope(all, 'omit', undefined, 'graph', true).toSorted(), extra.toSorted())
  // Open, its members are drawn with their links, and the card stays as the way to fold them again.
  const open = scopedModel(all, shown, 'omit', new Set([group.id]), groups, packages).model
  const opened = open.entities.find(row => row.id === group.id).after
  assert.deepEqual([opened.label, opened.data.open], ['3 unchanged packages', true])
  for (const id of ['pg', 'debug', 'tzinfo', 'app>pg', 'app>debug', 'app>tzinfo']) {
    assert.ok(
      [...open.entities, ...open.relationships].some(row => row.id === id),
      id,
    )
  }
  // A canvas that draws no group cards draws every neighbour.
  assert.deepEqual(subsetContext(all, scope, undefined, 'graph').ids.toSorted(), [
    'app>debug',
    'app>json',
    'app>pg',
    'app>rake',
    'app>tzinfo',
    'debug',
    'json',
    'pg',
    'rake',
    'tzinfo',
    'web>json',
  ])
})

test('parts drawn in their card connect it by their lines, and keep their own structure', () => {
  // `orders.total` changes type: its key is another part of `orders`, but its key to `customers.id` reaches a neighbour.
  const shop = type =>
    db(
      [
        table('orders'),
        table('customers'),
        {...column('orders.total'), data: {type}},
        column('customers.id'),
        {id: 'ix', kind: 'index', label: 'ix'},
      ],
      [
        has('orders', 'orders.total'),
        has('customers', 'customers.id'),
        {id: 'orders>ix', kind: 'index', from: 'orders', to: 'ix'},
        {id: 'ix>total', kind: 'index-column', from: 'ix', to: 'orders.total'},
        {id: 'total>customer', kind: 'foreign-key', from: 'orders.total', to: 'customers.id'},
      ],
    )
  const typed = comparisonModel(shop('int'), shop('bigint'), {
    protocolVersion: 0,
    changes: [modifiedRow('orders.total')],
    steps: [{changes: ['orders.total']}],
  })
  const changes = new Set(['orders.total'])
  // Drawn in `orders`, the column's card is `orders`: its key is the card's own structure, its foreign key a line.
  assert.deepEqual(connectingContext(typed, new Set([...changes, 'orders']), 'fold').ids.toSorted(), ['customers.id', 'total>customer'])
  // A canvas that draws every entity as its own card links the index too.
  assert.deepEqual(connectingContext(typed, new Set([...changes, 'orders']), 'omit').ids.toSorted(), [
    'customers.id',
    'ix',
    'ix>total',
    'total>customer',
  ])
  // Placing the neighbour brings its table.
  assert.ok(subsetContext(typed, {changes, shown: changes}, undefined, 'database', 'fold').ids.includes('customers'))
  // `schemaModel`'s changes are all added: their own relationships connect them, and nothing more is added.
  const arrivals = changesScope(schemaModel, {query: '', changesOnly: true, ids: null})
  assert.deepEqual(connectingContext(schemaModel, arrivals.shown, 'fold').ids, [])
})

test('a neighbour linked to its card two ways is drawn on its own, never also counted in a group', () => {
  // `app` changes version; it uses `b` and `c`, and also calls `b`.
  const graph = version =>
    api(
      [{id: 'app', kind: 'package', label: 'app', data: {version}}, ...['b', 'c', 'd'].map(id => ({id, kind: 'package', label: id}))],
      [
        ...['b', 'c', 'd'].map(id => ({id: `app>${id}`, kind: 'uses', from: 'app', to: id})),
        {id: 'app~b', kind: 'calls', from: 'app', to: 'b'},
      ],
    )
  const all = comparisonModel(graph(1), graph(2), {protocolVersion: 0, changes: [modifiedRow('app')], steps: [{changes: ['app']}]})
  const scope = changesScope(all, {query: '', changesOnly: true, ids: null})
  const {ids: extra, groups} = subsetContext(all, scope, undefined, 'graph', 'omit', true)
  assert.deepEqual(extra.toSorted(), ['app>b', 'app~b', 'b'])
  assert.deepEqual(
    [...groups.values()].map(group => [group.kind, group.members]),
    [['uses', ['c', 'd']]],
  )
})

test('a container placed to hold a neighbour is connected through it, and an opened group draws its members in their containers', () => {
  // `a` changes with no changed link; its neighbour `b` sits in module `c`, which links to `d`; `a` also uses `x` and `y`
  // in module `m`, whose `x` holds a part `x.p`.
  const graph = version =>
    api(
      [
        {id: 'a', kind: 'service', label: 'a', data: {version}},
        ...['b', 'c', 'd', 'x', 'y', 'm', 'x.p'].map(id => ({
          id,
          kind: id.length === 1 && 'cdm'.includes(id) ? 'module' : 'service',
          label: id,
        })),
      ],
      [
        {id: 'a>b', kind: 'calls', from: 'a', to: 'b'},
        {id: 'c:b', kind: 'contains', from: 'c', to: 'b'},
        {id: 'c>d', kind: 'calls', from: 'c', to: 'd'},
        {id: 'a>x', kind: 'uses', from: 'a', to: 'x'},
        {id: 'a>y', kind: 'uses', from: 'a', to: 'y'},
        {id: 'm:x', kind: 'contains', from: 'm', to: 'x'},
        {id: 'm:y', kind: 'contains', from: 'm', to: 'y'},
        {id: 'x:p', kind: 'contains', from: 'x', to: 'x.p'},
      ],
    )
  const all = comparisonModel(graph(1), graph(2), {protocolVersion: 0, changes: [modifiedRow('a')], steps: [{changes: ['a']}]})
  const scope = changesScope(all, {query: '', changesOnly: true, ids: null})
  const {ids: extra, groups} = subsetContext(all, scope, undefined, 'graph', 'omit', true)
  // `b` and its module are drawn; the module holds `b`, so it needs no line of its own, and `d` stays out: one step.
  assert.ok(extra.includes('b') && extra.includes('c'))
  assert.equal(extra.includes('d'), false)
  const shown = new Set([...scope.shown, ...extra])
  assert.deepEqual(unconnectedCards(all, shown), [])
  // `x` and `y` are one group; opened, they are drawn in `m`, and with `parts: 'whole'`, `x` keeps its part.
  const [group] = [...groups.values()]
  assert.deepEqual(group.members, ['x', 'y'])
  const opened = new Set(scopedModel(all, shown, 'whole', new Set([group.id]), groups).model.entities.map(row => row.id))
  for (const id of ['x', 'y', 'm', 'x.p']) assert.ok(opened.has(id), id)
  const closed = new Set(scopedModel(all, shown, 'whole', new Set(), groups).model.entities.map(row => row.id))
  for (const id of ['x', 'y', 'm', 'x.p']) assert.equal(closed.has(id), false, id)
})
