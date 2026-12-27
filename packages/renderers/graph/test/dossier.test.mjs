import {test} from 'node:test'
import assert from 'node:assert/strict'
import {dossierBand, dossierFacts, flags, reaches, runsIn} from '../node_modules/.cache/test/architecture/dossier.js'
import {dossierGraph} from '../node_modules/.cache/test/architecture/dossier-graph.js'
import {pathCards} from '../node_modules/.cache/test/architecture/dossier-paths.js'
import {architectureStatus} from '../node_modules/.cache/test/architecture/reasons.js'
import {dossierControls, dossierOptions, sourceLine} from '../node_modules/.cache/test/architecture/dossier-controls.js'

const entity = (id, kind, data, evidence) => ({id, kind, label: id, ...(data ? {data} : {}), ...(evidence ? {evidence} : {})})
const relationship = (kind, from, to, data) => ({id: `${kind}:${from}->${to}`, kind, from, to, ...(data ? {data} : {})})

test('card reasons prefer published comparator interpretations and then the change sentence, by change ID', () => {
  const row = {id: 'revision', status: 'modified', before: entity('old', 'function'), after: entity('new', 'function')}
  const changes = [{...row, collection: 'entities', summary: 'Serving cached results'}]
  const status = metadata => architectureStatus(() => 'fallback', {changes, metadata})
  const annotated = status({custom: {interpretations: {revision: [{name: 'cache enabled'}]}}})
  assert.equal(annotated(row)[0].label, 'Modified · cache enabled')
  assert.equal(annotated({...row, status: 'unchanged'}), undefined)
  assert.equal(status({annotations: {revision: {verdict: 'cache enabled'}}})(row)[0].label, 'Modified · cache enabled')
  assert.equal(status({annotations: {revision: [null, ' '], new: 'wrong item'}})(row)[0].label, 'Modified · Serving cached results')
  const removed = {id: 'retired', status: 'removed', collection: 'entities', summary: 'unused endpoint'}
  assert.equal(architectureStatus(() => undefined, {changes: [removed]})(removed)[0].label, 'Removed · unused endpoint')
})

test('further split and merge parts inherit their own change reason despite row ID collisions', () => {
  const common = {status: 'modified', collection: 'entities'}
  const changes = [
    {...common, id: 'divide', correspondence: 'split', before: ['one'], after: ['left', 'part']},
    {...common, id: 'join', correspondence: 'merge', before: ['right', 'part'], after: ['two'], summary: 'combined'},
  ]
  const status = architectureStatus(() => undefined, {changes, metadata: {annotations: {divide: 'separated'}}})
  const part = entity('part', 'function')
  assert.equal(status({...common, id: 'part~1', correspondence: 'split', after: part})[0].label, 'Modified · separated')
  assert.equal(status({...common, id: 'part~2', correspondence: 'merge', before: part})[0].label, 'Modified · combined')
})

test('only the comparator can mark a card modified, with a specific reason before an implementation detail', () => {
  const before = entity('save', 'function', {implementationDigest: 'old', parameters: ['user']})
  const after = entity('save', 'function', {implementationDigest: 'new', parameters: ['user']})
  const row = {id: 'save', before, after, status: 'modified'}
  const status = architectureStatus(() => undefined)
  assert.equal(status(row)[0].label, 'Code changed')
  const declared = architectureStatus(() => 'query plan')
  assert.equal(declared(row)[0].label, 'Modified · query plan')
  after.data.parameters.push('account')
  assert.equal(status(row)[0].label, 'Parameters changed')
  assert.equal(status({...row, status: 'unchanged'}), undefined)
})

test("in the diff, a card's status leaves out a mechanical reason its body already lists", () => {
  const row = (before, after) => ({
    id: 'api',
    before: entity('api', 'service', before),
    after: entity('api', 'service', after),
    status: 'modified',
  })
  const language = row({language: 'Python'}, {language: 'Go'})
  const code = row({implementationDigest: 'old'}, {implementationDigest: 'new'})
  const diff = architectureStatus(() => undefined, undefined, {diff: true})
  // The body lists `language Python → Go`, so the status says only Modified; a changed implementation it never lists.
  assert.equal(diff(language), undefined)
  assert.equal(diff(code)[0].label, 'Code changed')
  // The body moves a changed object after its plain fields before its three-line limit: a reason naming it stays.
  const config = n => ({retries: n, timeout: n, size: n})
  const object = row({aConfig: config(1), b: 1, c: 1, d: 1}, {aConfig: config(2), b: 2, c: 2, d: 2})
  assert.equal(diff(object)[0].label, 'Field aConfig changed')
  // An object changed in one place lists that place (`aConfig.retries`), so its reason is left out too.
  assert.equal(diff(row({aConfig: {retries: 1}}, {aConfig: {retries: 2}})), undefined)
  // A boundary draws no field body, so its reason stays in the diff too.
  const boundary = architectureStatus(() => undefined, undefined, {diff: true, bodyless: () => true})
  assert.equal(boundary(language)[0].label, 'Field language changed')
  // Played or side by side, the body lists no fields, so the reason stays.
  assert.equal(architectureStatus(() => undefined)(language)[0].label, 'Field language changed')
  // A presentation field never explains a change: the reason names the field that changed.
  const shown = architectureStatus(() => undefined, undefined, {presentation: () => new Set(['display'])})
  assert.equal(shown(row({display: 'A', port: 1}, {display: 'B', port: 2}))[0].label, 'Field port changed')
  // The definition's and the comparator's own words stay in the diff too.
  assert.equal(architectureStatus(() => 'ported', undefined, {diff: true})(language)[0].label, 'Modified · ported')
  const changes = [{id: 'api', status: 'modified', collection: 'entities', summary: 'ported to Go'}]
  assert.equal(architectureStatus(() => undefined, {changes}, {diff: true})(language)[0].label, 'Modified · ported to Go')
})

/**
 * A route and a background loop in front of a package: the route's handler calls `orders.place`, which calls
 * `orders.charge` and `orders.save` (which folds in `orders.encode`); `orders.save` writes the database and its path
 * crosses into Payments; the handler checks a flag.
 */
function flows() {
  const functions = ['api.placeOrder', 'orders.place', 'orders.charge', 'orders.save', 'jobs.retry']
  return {
    protocolVersion: 0,
    schema: 'architecture/v0',
    entities: [
      entity('route:POST /orders', 'route'),
      entity('background:retry', 'background'),
      entity('package:orders', 'package'),
      ...functions.map(id =>
        entity(id, 'function', id === 'orders.save' ? {folds: ['orders.encode']} : {}, [
          {kind: 'source', source: `internal/${id.split('.')[0]}/${id.split('.')[1]}.go`, location: {line: 12}},
        ]),
      ),
      entity('sink:database:sql', 'database'),
      entity('flag:checkout_v2', 'flag'),
      entity('boundary:payments:call', 'boundary', {system: 'Payments', write: false}),
    ],
    relationships: [
      ...functions.map(id => relationship('contains', 'package:orders', id)),
      relationship('calls', 'route:POST /orders', 'api.placeOrder'),
      relationship('calls', 'background:retry', 'jobs.retry'),
      relationship('calls', 'api.placeOrder', 'orders.place'),
      relationship('calls', 'jobs.retry', 'orders.place'),
      relationship('calls', 'orders.place', 'orders.charge'),
      relationship('calls', 'orders.place', 'orders.save'),
      relationship('writes', 'orders.save', 'sink:database:sql'),
      relationship('gated-by', 'api.placeOrder', 'flag:checkout_v2'),
      relationship('reaches', 'route:POST /orders', 'boundary:payments:call', {
        via: 'orders.charge',
        path: ['api.placeOrder', 'orders.place', 'orders.charge'],
      }),
      relationship('reaches', 'background:retry', 'boundary:payments:call', {
        via: 'orders.charge',
        path: ['jobs.retry', 'orders.place', 'orders.encode', 'orders.charge'],
      }),
    ],
  }
}

test('a component runs in the entry points its callers lead up to, nearest first', () => {
  const graph = dossierGraph(flows())
  assert.deepEqual([...graph.entryKinds].toSorted(), ['background', 'route'])
  assert.deepEqual(runsIn(graph, 'orders.charge'), [
    {id: 'background:retry', steps: 3},
    {id: 'route:POST /orders', steps: 3},
  ])
  assert.deepEqual(runsIn(graph, 'api.placeOrder'), [{id: 'route:POST /orders', steps: 1}])
})

test('a component reaches the boundaries reach paths cross and the stores its callees write, within so many calls', () => {
  const graph = dossierGraph(flows())
  // The path through a function folded into a card still names its cards; one with a label nothing leads to names none.
  assert.deepEqual(reaches(graph, 'orders.place', 5), [
    {system: 'Payments', calls: 2},
    {system: 'sink:database:sql', calls: 2},
  ])
  assert.deepEqual(reaches(graph, 'api.placeOrder', 2), [])
  assert.deepEqual(reaches(graph, 'api.placeOrder', 3), [
    {system: 'Payments', calls: 3},
    {system: 'sink:database:sql', calls: 3},
  ])
})

test('a later step disambiguates two callees with the same receiver label', () => {
  const entities = new Map(['a', 'b'].map(id => [id, {...entity(id, 'function'), label: 'Client.Send'}]))
  const edges = new Map([
    ['route', ['a', 'b']],
    ['b', ['deliver']],
  ])
  const follow = last => pathCards('route', ['Client.Send', last], entities, edges, () => undefined)
  assert.equal(
    pathCards('route', ['Client.Send'], entities, edges, () => undefined),
    undefined,
  )
  assert.deepEqual(follow('deliver'), ['route', 'b', 'deliver'])
  assert.equal(follow('missing'), undefined)
  edges.set('a', ['deliver'])
  assert.equal(follow('deliver'), undefined)
})

test('a reach path follows successive same-named methods in different packages', () => {
  const methods = ['api', 'store'].map(id => ({...entity(id, 'handler'), label: 'Handler.Handle'}))
  const entities = new Map(methods.map(item => [item.id, item]))
  const edges = new Map([
    ['route', ['api']],
    ['api', ['store']],
  ])
  assert.deepEqual(
    pathCards('route', ['route', 'Handler.Handle', 'Handler.Handle'], entities, edges, () => undefined),
    ['route', 'api', 'store'],
  )
})

test('a reach path names a function outside any type after its package, as go-request-flows writes it', () => {
  // `place` and `charge` are package-level functions of `orders`, labelled bare; `encode` is folded into `place`. The
  // path names them `orders.place`, `orders.encode` and `orders.charge`, as BoundaryReach does; a same-named function of
  // another package is never taken for them.
  const graph = dossierGraph({
    protocolVersion: 0,
    schema: 'architecture/v0',
    entities: [
      entity('route:POST /orders', 'route'),
      entity('package:orders', 'package', {importPath: 'example.com/shop/internal/orders'}),
      entity('package:billing', 'package', {importPath: 'example.com/shop/internal/billing'}),
      entity('func:api.Handler.placeOrder', 'handler'),
      {...entity('func:orders.place', 'function', {folds: ['encode']}), label: 'place'},
      {...entity('func:orders.charge', 'function'), label: 'charge'},
      {...entity('func:billing.charge', 'function'), label: 'charge'},
      entity('boundary:payments:call', 'boundary', {system: 'Payments', write: false}),
    ],
    relationships: [
      relationship('contains', 'package:orders', 'func:api.Handler.placeOrder'),
      relationship('contains', 'package:orders', 'func:orders.place'),
      relationship('contains', 'package:orders', 'func:orders.charge'),
      relationship('contains', 'package:billing', 'func:billing.charge'),
      relationship('calls', 'route:POST /orders', 'func:api.Handler.placeOrder'),
      relationship('calls', 'func:api.Handler.placeOrder', 'func:orders.place'),
      relationship('calls', 'func:orders.place', 'func:billing.charge'),
      relationship('calls', 'func:orders.place', 'func:orders.charge'),
      relationship('reaches', 'route:POST /orders', 'boundary:payments:call', {
        via: 'orders.charge',
        path: ['func:api.Handler.placeOrder', 'orders.place', 'orders.encode', 'orders.charge'],
      }),
    ],
  })
  assert.deepEqual(reaches(graph, 'func:orders.charge', 1), [{system: 'Payments', calls: 1}])
  assert.deepEqual(reaches(graph, 'func:orders.place', 2), [{system: 'Payments', calls: 2}])
  assert.deepEqual(reaches(graph, 'func:billing.charge', 5), [])
})

test('a reach path follows a package named apart from its directory where only one callee can be meant', () => {
  // `internal/api` declares `package handlers`: the path names `handlers.place` and `handlers.save`, both bare-labelled.
  const graph = dossierGraph({
    protocolVersion: 0,
    schema: 'architecture/v0',
    entities: [
      entity('route:POST /orders', 'route'),
      entity('package:api', 'package', {importPath: 'example.com/shop/internal/api'}),
      {...entity('func:api.place', 'handler', {folds: ['encode']}), label: 'place'},
      {...entity('func:api.save', 'function'), label: 'save'},
      entity('boundary:sql:write', 'boundary', {system: 'SQL', write: true}),
    ],
    relationships: [
      relationship('contains', 'package:api', 'func:api.place'),
      relationship('contains', 'package:api', 'func:api.save'),
      relationship('calls', 'route:POST /orders', 'func:api.place'),
      relationship('calls', 'func:api.place', 'func:api.save'),
      relationship('reaches', 'route:POST /orders', 'boundary:sql:write', {
        via: 'handlers.save',
        path: ['handlers.place', 'handlers.encode', 'handlers.save'],
      }),
    ],
    // A reach view's metadata counts only without `reaches` relationships: its background entry never stops a walk.
    metadata: {reaches: {'func:api.place': ['SQL']}},
  })
  assert.deepEqual([...graph.entryKinds], ['route'])
  assert.deepEqual(reaches(graph, 'func:api.place', 2), [{system: 'SQL', calls: 2}])
})

test("a component's flags are those it and its callers within so many calls check", () => {
  const graph = dossierGraph(flows())
  assert.deepEqual(flags(graph, 'orders.charge', 1), [])
  assert.deepEqual(flags(graph, 'orders.charge', 2), ['flag:checkout_v2'])
  assert.deepEqual(flags(graph, 'api.placeOrder', 0), ['flag:checkout_v2'])
})

test("a component's band preserves all entries, overrides their icons and describes an empty reach", () => {
  const graph = dossierGraph(flows())
  const options = {runsIn: true, reaches: true, reachCalls: 5, flags: true, flagCalls: 3}
  const noun = kind => (kind === 'background' ? {singular: 'background loop', plural: 'background loops'} : undefined)
  const charge = graph.entities.get('orders.charge')
  const [entry, systems, gates] = dossierBand(graph, charge, options, noun, 'en', new Map([['background', 'workflow']]))
  assert.deepEqual(entry.items, [
    {name: 'background:retry', note: 'background loop', icon: 'workflow'},
    {name: 'route:POST /orders', note: 'route', icon: 'route'},
  ])
  assert.deepEqual(systems.discs, [{name: 'Payments', group: 'Service', icon: 'server'}])
  assert.deepEqual(gates.items, [{name: 'flag:checkout_v2'}])
  const empty = dossierBand(graph, graph.entities.get('orders.save'), {...options, reachCalls: 0}, noun)[1]
  assert.deepEqual(empty.discs, [])
  assert.equal(empty.empty, 'nothing outside within 0 calls')
  assert.deepEqual(dossierBand(graph, graph.entities.get('route:POST /orders'), options, noun), [])
  assert.deepEqual(dossierBand(graph, charge, dossierOptions({}), noun), [])
})

test('a route a component runs in names its request method, which the band draws as a pill', () => {
  const document = flows()
  document.entities = document.entities.map(item => (item.kind === 'route' ? {...item, label: 'POST /orders'} : item))
  const graph = dossierGraph(document)
  const options = {runsIn: true, reaches: false, reachCalls: 5, flags: false, flagCalls: 3}
  const [entry] = dossierBand(graph, graph.entities.get('orders.charge'), options, () => undefined)
  assert.deepEqual(entry.items, [
    {name: 'POST /orders', note: 'route', icon: 'route', method: 'POST'},
    {name: 'background:retry', note: 'background', icon: 'refresh-cw'},
  ])
})

test('the facts are offered when a revision can say them, off until asked for, and a card can name its source line', () => {
  const graph = dossierGraph(flows())
  const facts = dossierFacts([graph])
  assert.deepEqual(facts, {runsIn: true, reaches: true, flags: true})
  const controls = dossierControls(facts, true)
  assert.deepEqual(
    controls.map(control => control.id),
    ['source', 'runsIn', 'reaches', 'reachCalls', 'flags', 'flagCalls'],
  )
  assert.ok(controls.every(control => control.type === 'range' || control.default === false))
  assert.deepEqual(dossierControls(dossierFacts([dossierGraph({...flows(), relationships: []})]), false), [])
  assert.deepEqual(dossierOptions({runsIn: true, reachCalls: 40, flagCalls: 'x'}), {
    runsIn: true,
    reaches: false,
    reachCalls: 10,
    flags: false,
    flagCalls: 3,
  })
  assert.equal(sourceLine(graph.entities.get('orders.save')), 'save.go:12')
  assert.equal(sourceLine(graph.entities.get('flag:checkout_v2')), undefined)
})
