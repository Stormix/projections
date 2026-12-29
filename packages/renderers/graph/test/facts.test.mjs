import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createNativeEngine} from '@githubnext/projections-engine/native'
import {comparisonModel} from '@githubnext/projections-renderer-kit'
import {entityFieldLines} from '../../kit/dist/graph-canvas/presented-lines.js'
import {parseControls} from '@githubnext/projections-renderer-sdk/protocol'
import {languageColor, languageNamed} from '@githubnext/projections-renderer-sdk/languages'
import {
  badgeValues,
  cardFacts,
  colorValue,
  drawnKinds,
  factControls,
  factFields,
  fieldPointer,
  basisFields,
  cardChanges,
  metricFields,
  shownMetrics,
  eitherUnionForm,
  parallelKinds,
  pointerField,
  unknownIconFacts,
  withRelationships,
} from '../node_modules/.cache/test/facts.js'

const engine = createNativeEngine()
const entity = (id, kind, data) => ({id, kind, label: id, ...(data ? {data} : {})})
const link = (from, to, kind) => ({id: `${kind}:${from}:${to}`, kind, from, to})
const extraction = (entities, relationships) => ({protocolVersion: 0, schema: 'architecture/v0', entities, relationships})
const before = extraction(
  [
    entity('ns', 'module'),
    entity('open', 'method', {capabilities: ['network'], scope: 'public', secret: false, meta: {a: 1}}),
    entity('read', 'stream', {capabilities: ['network', 'jsonValue'], scope: 'internal', secret: true}),
    entity('auth', 'scope'),
  ],
  [link('ns', 'open', 'contains'), link('ns', 'read', 'contains'), link('open', 'auth', 'requires'), link('read', 'open', 'calls')],
)
const after = extraction(
  [
    ...before.entities.slice(0, 2),
    entity('read', 'stream', {capabilities: ['jsonValue'], scope: 'internal', secret: true, sessionScoped: true}),
    before.entities[3],
  ],
  before.relationships,
)
const model = comparisonModel(before, after, await engine.compare(before, after))

test('pointers name top-level data fields, escaped as RFC 6901 says', () => {
  assert.equal(fieldPointer('capabilities'), '/data/capabilities')
  assert.equal(fieldPointer('a/b~c'), '/data/a~1b~0c')
  assert.equal(pointerField('/data/a~1b~0c'), 'a/b~c')
  assert.equal(pointerField('/data/a/b'), undefined)
  assert.equal(pointerField('kind'), undefined)
})

test("a document's fields are offered as badges (scalars and lists) and colors (scalars only)", () => {
  assert.deepEqual(factFields(model), {
    badges: ['capabilities', 'scope', 'secret', 'sessionScoped'],
    colors: ['scope', 'secret', 'sessionScoped'],
    numbers: [],
    texts: ['scope'],
    icons: [],
  })
  const controls = factControls(factFields(model), drawnKinds(model, 'architecture'))
  // Hosts accept them as declared, so a definition's rendererOptions can preset them.
  assert.deepEqual(
    parseControls(controls)?.map(control => control.id),
    ['subtitle', 'icon', 'badges', 'labels', 'highlights', 'tags', 'colorBy', 'relationships', 'relationshipColors'],
  )
  assert.deepEqual(
    controls.find(control => control.id === 'colorBy').choices.map(choice => choice.value),
    ['none', 'kind', '/data/scope', '/data/secret', '/data/sessionScoped'],
  )
  // Architecture draws containment as boundaries; the graph draws it as arrows.
  assert.deepEqual(drawnKinds(model, 'architecture'), ['calls', 'requires'])
  assert.deepEqual(drawnKinds(model, 'graph'), ['calls', 'contains', 'requires'])
  assert.deepEqual(
    factControls({badges: [], colors: [], numbers: [], texts: [], icons: []}, ['calls']).map(control => control.id),
    ['icon', 'colorBy'],
    'one relationship kind needs no choice of kinds or colors',
  )
})

test("a field's exact numbers badge, color and size cards as numbers, and their changes are never hidden", async () => {
  const max = {exactNumber: '9223372036854775807'}
  const one = entity('db', 'store', {connections: max, ports: [5432, max], name: {'~exactNumber': 'x'}})
  assert.deepEqual(badgeValues(one, 'connections'), ['9223372036854775807'])
  assert.deepEqual(badgeValues(one, 'ports'), ['5432', '9223372036854775807'])
  assert.deepEqual(badgeValues(one, 'name'), [])
  assert.equal(colorValue(one, '/data/connections'), '9223372036854775807')
  const was = extraction([entity('db', 'store', {connections: 10})], [])
  const now = extraction([entity('db', 'store', {connections: max})], [])
  const sized = comparisonModel(was, now, await engine.compare(was, now))
  assert.deepEqual(factFields(sized).numbers, ['connections'])
  // A header can't tell two exact numbers apart, so their change keeps its own line.
  assert.deepEqual(shownMetrics(sized.entities[0], [{field: 'connections', unit: 'connections'}]), [])
  // The size field likewise, and the change line says both values exactly, never compacted or only named.
  assert.deepEqual(shownMetrics(sized.entities[0], [{field: 'connections'}]), [])
  assert.deepEqual(cardChanges(sized.entities[0], [], 'en'), [{key: 'connections', before: '10', after: '9223372036854775807'}])
  const next = extraction([entity('db', 'store', {connections: {exactNumber: '9223372036854775806'}})], [])
  const both = comparisonModel(now, next, await engine.compare(now, next))
  assert.deepEqual(cardChanges(both.entities[0], [], 'en'), [
    {key: 'connections', before: '9223372036854775807', after: '9223372036854775806'},
  ])
})

test('badges and colors read lists, strings, numbers and booleans', () => {
  const read = after.entities[2]
  assert.deepEqual(badgeValues(read, 'capabilities'), ['jsonValue'])
  assert.deepEqual(badgeValues(read, 'sessionScoped'), ['sessionScoped'])
  assert.deepEqual(badgeValues(after.entities[1], 'secret'), [])
  assert.deepEqual(badgeValues(read, 'missing'), [])
  assert.equal(colorValue(read, 'kind'), 'stream')
  assert.equal(colorValue(read, '/data/scope'), 'internal')
  assert.equal(colorValue(after.entities[1], '/data/secret'), 'not secret')
  assert.equal(colorValue(after.entities[3], '/data/scope'), undefined)
})

test('the legend lists card colors then relationship kinds, every one its own color', () => {
  const facts = cardFacts(model, {badges: '/data/capabilities', colorBy: '/data/scope', kinds: ['calls', 'requires'], colorMode: 'light'})
  assert.equal(facts.legend.title, 'scope')
  assert.deepEqual(
    facts.legend.items.map(item => [item.label, item.shape ?? 'square']),
    [
      ['internal', 'square'],
      ['public', 'square'],
      ['calls', 'line'],
      ['requires', 'line'],
    ],
  )
  const tokens = facts.legend.items.map(item => item.token ?? item.color)
  assert.equal(new Set(tokens).size, tokens.length)
  // Each badge names the field it shows, so the diff never marks a presentation field's (`CardBadge.field`).
  assert.deepEqual(facts.badges(after.entities[2]), [{text: 'jsonValue', field: 'capabilities'}])
  assert.equal(facts.accent(after.entities[2]).label, 'scope: internal')
  assert.equal(facts.accent(after.entities[3]), undefined, 'a card without the field has no accent')
  assert.match(facts.relationshipColor(before.relationships[2]), /^var\(--projections-chart-\d+\)$/u)
  // Nothing chosen: no badges, accents or legend.
  const none = cardFacts(model, {badges: 'none', colorBy: 'none', kinds: [], colorMode: 'light'})
  assert.deepEqual([none.badges, none.accent, none.relationshipColor, none.legend], [undefined, undefined, undefined, undefined])
  assert.equal(
    cardFacts(model, {badges: 'none', colorBy: 'none', kinds: ['calls', 'requires'], colorMode: 'light'}).legend.title,
    'Relationships',
  )
})

const sized = extraction(
  [
    entity('engine', 'crate', {code: 23000, language: 'Rust', description: 'The shared engine', traits: ['property tests'], runs: ['cli']}),
    entity('host', 'package', {code: 900, language: 'TypeScript', description: 'The browser host'}),
    entity('helper', 'package', {language: 'Go'}),
  ],
  [link('host', 'engine', 'depends-on'), link('host', 'engine', 'loads'), link('engine', 'helper', 'spawns')],
)
const one = comparisonModel(sized, sized, await engine.compare(sized, sized))

test('a numeric field sizes cards and a text field is their subtitle', () => {
  assert.deepEqual(factFields(one), {
    badges: ['code', 'description', 'language', 'runs', 'traits'],
    colors: ['code', 'description', 'language'],
    numbers: ['code'],
    texts: ['description', 'language'],
    icons: [],
  })
  const facts = cardFacts(one, {
    badges: 'none',
    colorBy: 'none',
    subtitle: '/data/description',
    sizeBy: '/data/code',
    kinds: [],
    colorMode: 'light',
    locale: 'en',
  })
  const [engineCard, host, helper] = sized.entities
  assert.equal(facts.subtitle(engineCard), 'The shared engine')
  assert.equal(facts.subtitle(helper), undefined)
  // The number reads compact at the right of the kind line, and the legend says what it is.
  assert.deepEqual([facts.detail(engineCard), facts.detail(host), facts.detail(helper)], ['23K', '900', undefined])
  // It names its field, so the diff never marks a presentation field's (`GraphCanvasProps.detailField`).
  assert.equal(facts.detailField, 'code')
  assert.deepEqual(facts.legend, {title: 'Cards', items: [{label: 'Number on each card: code'}]})
})

test('header metrics replace size by, keeping zero and precision and leaving nonnumeric changes to the diff', () => {
  const row = {
    before: entity('api', 'service', {lines: 1.8e12, 'test/count': 0, jobs: 'unknown'}),
    after: entity('api', 'service', {lines: 1.83e12, jobs: 'pending'}),
  }
  const metrics = metricFields([
    {field: '/data/lines', unit: 'lines', icon: 'unknown-icon'},
    {field: '/data/test~1count', unit: 'tests', icon: 'flask-conical'},
    {field: '/data/jobs', unit: 'jobs'},
    {field: 'invalid', unit: 'ignored'},
    null,
  ])
  const facts = cardFacts(
    {...model, entities: [row]},
    {
      badges: 'none',
      colorBy: 'none',
      kinds: [],
      colorMode: 'light',
      locale: 'en',
      sizeBy: '/data/lines',
      metrics,
    },
  )
  assert.equal(facts.detail, undefined)
  assert.equal(facts.detailField, undefined)
  assert.equal(facts.legend, undefined)
  assert.deepEqual(facts.metrics(row.before), [
    {path: '/data/lines', unit: 'lines', value: '1.8T'},
    {path: '/data/test~1count', unit: 'tests', value: '0', icon: 'flask-conical'},
  ])
  assert.deepEqual(facts.metrics(row.after), [{path: '/data/lines', unit: 'lines', value: '1.83T'}])
  assert.deepEqual(shownMetrics(row, metrics), ['lines', 'test/count'])
})

test('labels are worded badges, before the code badges', () => {
  const facts = cardFacts(one, {badges: '/data/runs', labels: '/data/traits', colorBy: 'none', kinds: [], colorMode: 'light'})
  assert.deepEqual(facts.badges(sized.entities[0]), [
    {text: 'property tests', prose: true, field: 'traits'},
    {text: 'cli', field: 'runs'},
  ])
  assert.deepEqual(facts.badges(sized.entities[1]), [])
})

test('a field naming programming languages colors cards in their GitHub colors', () => {
  const facts = cardFacts(one, {badges: 'none', colorBy: '/data/language', kinds: [], colorMode: 'light'})
  // Linguist's colors (made legible on the theme), not the categorical palette's tokens.
  const languages = ['Go', 'Rust', 'TypeScript']
  assert.deepEqual(
    facts.legend.items.map(item => [item.label, item.color]),
    languages.map(name => [name, languageColor(languageNamed(name), 'light')]),
  )
  assert.equal(facts.accent(sized.entities[0]).paint, languageColor(languageNamed('Rust'), 'light'))
  // Any other field keeps the palette.
  assert.match(
    cardFacts(model, {badges: 'none', colorBy: '/data/scope', kinds: [], colorMode: 'light'}).accent(after.entities[2]).paint,
    /chart/u,
  )
})

test('the Relationships control draws one kind, and containment always', () => {
  assert.deepEqual(drawnKinds(one, 'architecture'), ['depends-on', 'loads', 'spawns'])
  const ids = shown => withRelationships(one, shown).relationships.map(row => row.id)
  assert.deepEqual(ids('depends-on'), ['depends-on:host:engine'])
  assert.equal(withRelationships(one, 'all'), one)
  assert.deepEqual(
    withRelationships(model, 'calls')
      .relationships.map(row => (row.after ?? row.before).kind)
      .toSorted(),
    ['calls', 'contains', 'contains'],
  )
  const controls = factControls(factFields(one), drawnKinds(one, 'architecture'))
  assert.deepEqual(
    controls.find(control => control.id === 'relationships').choices.map(choice => choice.value),
    ['all', 'depends-on', 'loads', 'spawns'],
  )
})

test('relationships of different kinds between two cards start in their colors, as the control says', async () => {
  const cards = [entity('api', 'service'), entity('queue', 'service'), entity('db', 'store')]
  const modelOf = async relationships => {
    const revision = extraction(cards, relationships)
    return comparisonModel(revision, revision, await engine.compare(revision, revision))
  }
  const colorsDefault = (graph, kinds) =>
    factControls(factFields(graph), kinds, parallelKinds(graph, kinds)).find(control => control.id === 'relationshipColors').default
  // `api` both calls `queue` and publishes to it: drawn alike, the two arrows look the same.
  const parallel = await modelOf([link('api', 'queue', 'calls'), link('api', 'queue', 'publishes'), link('api', 'db', 'calls')])
  assert.equal(colorsDefault(parallel, drawnKinds(parallel, 'graph')), true)
  // Only one of the kinds drawn: nothing to tell apart.
  assert.equal(parallelKinds(parallel, ['calls']), false)
  // Different kinds between different cards, or opposite ways, are told apart by their ends.
  const apart = await modelOf([link('api', 'queue', 'calls'), link('queue', 'api', 'publishes'), link('api', 'db', 'publishes')])
  assert.equal(colorsDefault(apart, drawnKinds(apart, 'graph')), false)
  // Kinds a declared vocabulary names are drawn as one labelled arrow instead, which tells them apart.
  const declared = {
    ...parallel,
    before: {...parallel.before, vocabularies: ['aspire/v0']},
    after: {...parallel.after, vocabularies: ['aspire/v0']},
  }
  assert.equal(parallelKinds(declared, ['calls', 'publishes']), true, 'calls and publishes have no declared label')
  const aspire = await modelOf([link('api', 'queue', 'references'), link('api', 'queue', 'waits-for')])
  const named = {...aspire, before: {...aspire.before, vocabularies: ['aspire/v0']}, after: {...aspire.after, vocabularies: ['aspire/v0']}}
  assert.equal(parallelKinds(aspire, ['references', 'waits-for']), true)
  assert.equal(parallelKinds(named, ['references', 'waits-for']), false)
})

test('highlights come first and tags last, each in its own tone', () => {
  const facts = cardFacts(one, {
    badges: 'none',
    highlights: '/data/traits',
    tags: '/data/runs',
    labels: '/data/language',
    colorBy: 'none',
    kinds: [],
    colorMode: 'light',
  })
  assert.deepEqual(facts.badges(sized.entities[0]), [
    {text: 'property tests', tone: 'highlight', field: 'traits'},
    {text: 'Rust', prose: true, field: 'language'},
    {text: 'cli', tone: 'quiet', field: 'runs'},
  ])
})

test("a modified card names the data changes it doesn't mark itself by their keys as written, and counts bulky ones", async () => {
  const unit = data => ({id: 'u', kind: 'crate', label: 'u', data})
  // Objects that changed in more places than a card shows (three each).
  const three = value => ({a: value, b: value, c: value})
  const objects = {capabilityModules: three('src/a'), more: three(1), other: three(1)}
  const unitBefore = extraction([unit({tokens: 4000, runs: ['cli'], testTokens: 12000, ...objects})], [])
  const changed = {capabilityModules: three('src/b'), more: three(2), other: three(2)}
  const unitAfter = extraction([unit({tokens: 5000, runs: ['cli', 'wasm'], testTokens: 14000, ...changed})], [])
  const row = comparisonModel(unitBefore, unitAfter, await engine.compare(unitBefore, unitAfter)).entities[0]
  // The size and the tags are drawn on the card (`4K → 5K`, a gained tag); a number reads compactly; of three objects,
  // one is named and the others counted.
  assert.deepEqual(cardChanges(row, ['tokens', 'runs'], 'en'), [
    {key: 'testTokens', before: '12K', after: '14K'},
    {key: 'changed', field: 'capabilityModules', before: '', after: '', summary: true},
    {key: '2 more fields changed', before: '', after: '', summary: true},
  ])
  // One or two objects are named.
  const twoObjects = extraction([unit({tokens: 5000, runs: ['cli'], testTokens: 12000, ...objects, more: three(2), other: three(2)})], [])
  const named = comparisonModel(twoObjects, unitAfter, await engine.compare(twoObjects, unitAfter)).entities[0]
  assert.deepEqual(cardChanges(named, ['tokens', 'runs', 'testTokens'], 'en'), [
    {key: 'changed', field: 'capabilityModules', before: '', after: '', summary: true},
  ])
  // A list of objects that changed in one place shows that place; a list of strings shows the members it gained and
  // lost, wherever they are, rather than both lists whole.
  const params = type => [
    {name: 'path', type: 'string'},
    {name: 'mode', type},
  ]
  const suggests = ['illuminate/http', 'league/flysystem', 'symfony/mime']
  const listBefore = extraction([unit({payload: params('string'), args: ['a', 'b'], suggests})], [])
  const listAfter = extraction(
    [unit({payload: params('number'), args: ['c', 'd', 'e'], suggests: suggests.toSpliced(1, 0, 'illuminate/image')})],
    [],
  )
  const listed = comparisonModel(listBefore, listAfter, await engine.compare(listBefore, listAfter)).entities[0]
  assert.deepEqual(cardChanges(listed, [], 'en'), [
    {key: 'args', before: '["a", "b"]', after: '["c", "d", "e"]', members: {added: ['c', 'd', 'e'], removed: ['a', 'b']}},
    {key: 'payload[1].type', before: 'string', after: 'number', dataField: 'payload'},
    {
      key: 'suggests',
      before: '["illuminate/http", "league/flysystem", "symfony/mime"]',
      after: '["illuminate/http", "illuminate/image", "league/flysystem", "symfony/mime"]',
      members: {added: ['illuminate/image'], removed: []},
    },
  ])
  // A place whose values read alike, a string and a number, shows the whole list.
  const typedBefore = extraction([unit({payload: ['1']})], [])
  const typedAfter = extraction([unit({payload: [1]})], [])
  const typed = comparisonModel(typedBefore, typedAfter, await engine.compare(typedBefore, typedAfter)).entities[0]
  assert.deepEqual(cardChanges(typed, [], 'en'), [{key: 'payload', before: '["1"]', after: '[1]'}])
  // An object that changed in one or two places shows each place with its old and new values, as a list does.
  const eventBefore = extraction([unit({payload: {'Ordering.API': '', 'Payment.API': ''}, owner: {team: 'a', site: 'x'}})], [])
  const eventAfter = extraction([unit({payload: {'Ordering.API': '', 'Payment.API': 'int OrderId'}, owner: {team: 'b'}})], [])
  const event = comparisonModel(eventBefore, eventAfter, await engine.compare(eventBefore, eventAfter)).entities[0]
  assert.deepEqual(cardChanges(event, [], 'en'), [
    {key: 'owner.site', before: 'x', dataField: 'owner'},
    {key: 'owner.team', before: 'a', after: 'b', dataField: 'owner'},
    {key: 'payload.Payment.API', before: '', after: 'int OrderId', dataField: 'payload'},
  ])
  // A place says the field it lies in, so a presentation field named like its path (`config.port`) doesn't hide it.
  const presentation = [{field: 'config.port', collection: 'entities'}]
  const portBefore = {...extraction([unit({config: {port: 1}, 'config.port': 'a'})], []), presentation}
  const portAfter = {...extraction([unit({config: {port: 2}, 'config.port': 'b'})], []), presentation}
  const port = comparisonModel(portBefore, portAfter, await engine.compare(portBefore, portAfter))
  assert.deepEqual(
    entityFieldLines(port, (picked, context) => cardChanges(picked, [], 'en', [], [], context.presentation))
      .get('u')
      ?.map(line => [line.key, line.dataField]),
    [['config.port', 'config']],
  )
  // A generated value's basis, whose parts are hashes, is only named however few of its places changed.
  const basis = input => ({input: `sha256:${input}`, model: 'fake@1'})
  const summaryBefore = {
    ...extraction([unit({summary: 'a', summaryBasis: basis('1')})], []),
    volatile: [{kinds: ['crate'], path: '/data/summary', generated: true, basis: '/data/summaryBasis'}],
  }
  const summaryAfter = {...summaryBefore, entities: [unit({summary: 'b', summaryBasis: basis('2')})]}
  const summarized = comparisonModel(summaryBefore, summaryAfter, await engine.compare(summaryBefore, summaryAfter))
  assert.deepEqual(basisFields(summarized, summarized.entities[0]), ['summaryBasis'])
  assert.deepEqual(
    cardChanges(summarized.entities[0], [], 'en', [], basisFields(summarized, summarized.entities[0])).map(line => [line.key, line.field]),
    [
      ['summary', undefined],
      ['changed', 'summaryBasis'],
    ],
  )
  // A basis inside a field (a wildcard declaration's, bound per method) is one place, only named.
  const methods = (summary, input) => ({add: {summary, basis: basis(input)}, remove: {summary: 'r', basis: basis('9')}})
  const nestedBefore = {
    ...extraction([unit({methods: methods('a', '1')})], []),
    volatile: [{kinds: ['crate'], path: '/data/methods/*/summary', generated: true, basis: '/data/methods/*/basis'}],
  }
  const nestedAfter = {...nestedBefore, entities: [unit({methods: methods('b', '2')})]}
  const nested = comparisonModel(nestedBefore, nestedAfter, await engine.compare(nestedBefore, nestedAfter))
  assert.deepEqual(basisFields(nested, nested.entities[0]).toSorted(), ['methods.add.basis', 'methods.remove.basis'])
  assert.deepEqual(cardChanges(nested.entities[0], [], 'en', [], basisFields(nested, nested.entities[0])), [
    {key: 'methods.add.summary', before: 'a', after: 'b', dataField: 'methods'},
    {key: 'changed', field: 'methods.add.basis', before: '', after: '', summary: true, dataField: 'methods'},
  ])
  // A method added or removed whole holds its basis: it is named, never its hashes.
  const withMethods = declared => ({...nestedBefore, entities: [unit({methods: declared})]})
  const single = {add: {summary: 'a', basis: basis('1')}}
  const both = {...single, remove: {summary: 'r', basis: basis('9')}}
  for (const [from, to, words] of [
    [single, both, 'added'],
    [both, single, 'removed'],
  ]) {
    const [b, a] = [withMethods(from), withMethods(to)]
    const methodModel = comparisonModel(b, a, await engine.compare(b, a))
    const lines = cardChanges(methodModel.entities[0], [], 'en', [], basisFields(methodModel, methodModel.entities[0]))
    assert.deepEqual(lines, [{key: words, field: 'methods.remove', before: '', after: '', summary: true, dataField: 'methods'}])
  }
  // A list that holds bases and changed in more places than a card shows is only named, never drawn whole with its hashes.
  const listed3 = input => ['a', 'b', 'c'].map(name => ({name, summary: input, basis: basis(input)}))
  const manyBefore = {
    ...extraction([unit({methods: listed3('1')})], []),
    volatile: [{kinds: ['crate'], path: '/data/methods/*/summary', generated: true, basis: '/data/methods/*/basis'}],
  }
  const manyAfter = {...manyBefore, entities: [unit({methods: listed3('2')})]}
  const many = comparisonModel(manyBefore, manyAfter, await engine.compare(manyBefore, manyAfter))
  assert.deepEqual(cardChanges(many.entities[0], [], 'en', [], basisFields(many, many.entities[0])), [
    {key: 'changed', field: 'methods', before: '', after: '', summary: true},
  ])
  // A key is named as written, never lowercased or split into words, whatever its shape.
  const keyed = extraction([unit({provedFunctions: 1, 'max_retry-count': 1, HTTPStatus: 1, 'payload in Payment.API': 1})], [])
  const rekeyed = extraction([unit({provedFunctions: 2, 'max_retry-count': 2, HTTPStatus: 2, 'payload in Payment.API': 2})], [])
  const keyModel = comparisonModel(keyed, rekeyed, await engine.compare(keyed, rekeyed))
  assert.deepEqual(
    cardChanges(keyModel.entities[0], [], 'en').map(line => line.key),
    ['HTTPStatus', 'max_retry-count', 'payload in Payment.API', 'provedFunctions'],
  )
  // A leading field comes first, however many changes come before it otherwise.
  const resource = (n, condition) => extraction([unit({build: n, calls: n, command: n, condition})], [])
  const conditioned = comparisonModel(
    resource(1, 'A && B'),
    resource(2, 'B'),
    await engine.compare(resource(1, 'A && B'), resource(2, 'B')),
  )
  assert.deepEqual(
    cardChanges(conditioned.entities[0], [], 'en', ['condition']).map(line => line.key),
    ['condition', 'build', 'calls', 'command'],
  )
})

test('a changed large number reads as precisely as it takes to differ, never `1.8T → 1.8T`', async () => {
  const unit = data => ({id: 'u', kind: 'crate', label: 'u', data})
  const other = data => ({id: 'v', kind: 'crate', label: 'v', data})
  const sizedBefore = extraction([unit({bytes: 1.8e12, total: 1_234_567, near: 1.8e12}), other({bytes: 1.8e12})], [])
  const sizedAfter = extraction([unit({bytes: 1.83e12, total: 1_234_568, near: 1.8e12 + 1}), other({bytes: 1.8e12})], [])
  const sizedModel = comparisonModel(sizedBefore, sizedAfter, await engine.compare(sizedBefore, sizedAfter))
  // A field's two values take the fewest digits that tell them apart, else they are written out in full.
  assert.deepEqual(
    cardChanges(
      sizedModel.entities.find(row => row.id === 'u'),
      [],
      'en',
    ),
    [
      {key: 'bytes', before: '1.8T', after: '1.83T'},
      {key: 'near', before: '1,800,000,000,000', after: '1,800,000,000,001'},
      {key: 'total', before: '1,234,567', after: '1,234,568'},
    ],
  )
  // The size on the card does too, in both revisions, while an unchanged one stays as compact as ever.
  const facts = cardFacts(sizedModel, {badges: 'none', colorBy: 'none', sizeBy: '/data/bytes', kinds: [], colorMode: 'light', locale: 'en'})
  assert.deepEqual([facts.detail(sizedBefore.entities[0]), facts.detail(sizedAfter.entities[0])], ['1.8T', '1.83T'])
  assert.deepEqual([facts.detail(sizedBefore.entities[1]), facts.detail(sizedAfter.entities[1])], ['1.8T', '1.8T'])
  // A card the canvas draws for items that changed alike, under an ID of its own, writes their values as they do.
  const group = side => ({...side.entities[0], id: 'pk-same:u'})
  assert.deepEqual([facts.detail(group(sizedBefore)), facts.detail(group(sizedAfter))], ['1.8T', '1.83T'])
  // However other items changed from or to those values.
  const others = [
    {id: 'v', before: 1.8e12, after: 5e12},
    {id: 'w', before: 1.83e12, after: 6e12},
  ]
  const sizedAll = values =>
    extraction(
      ['u', ...others.map(changed => changed.id)].map(id => entity(id, 'service', {bytes: values[id]})),
      [],
    )
  const widerBefore = sizedAll({u: 1.8e12, v: 1.8e12, w: 1.83e12})
  const widerAfter = sizedAll({u: 1.83e12, v: 5e12, w: 6e12})
  const wider = cardFacts(comparisonModel(widerBefore, widerAfter, await engine.compare(widerBefore, widerAfter)), {
    badges: 'none',
    colorBy: 'none',
    sizeBy: '/data/bytes',
    kinds: [],
    colorMode: 'light',
    locale: 'en',
  })
  const card = side => ({...side.entities[0], id: 'pk-same:u'})
  const [was, now] = [wider.detail(card(widerBefore)), wider.detail(card(widerAfter))]
  assert.notEqual(was, now)
})

test('an unchanged card stays compact when it shares a changed metric', async () => {
  const neighbor = entity('docs', 'path', {files: 2893})
  const metricsBefore = extraction([entity('fixtures', 'path', {files: 2893}), neighbor], [])
  const metricsAfter = extraction([entity('fixtures', 'path', {files: 2890}), neighbor], [])
  const metricsModel = comparisonModel(metricsBefore, metricsAfter, await engine.compare(metricsBefore, metricsAfter))
  const options = {badges: 'none', colorBy: 'none', kinds: [], colorMode: 'light', locale: 'en'}
  const facts = cardFacts(metricsModel, {...options, sizeBy: '/data/files'})
  assert.deepEqual([facts.detail(metricsBefore.entities[0]), facts.detail(metricsAfter.entities[0])], ['2.893K', '2.89K'])
  assert.equal(facts.detail(neighbor), '2.9K')

  const named = cardFacts(metricsModel, {...options, metrics: [{field: 'files', unit: 'files'}]})
  assert.deepEqual(named.metrics(neighbor), [{path: '/data/files', unit: 'files', value: '2.9K'}])

  // The changed card keeps those digits at every frame, its endpoints included: its form is taken over both revisions,
  // which it says, so the endpoint check reports it as exempt. The unchanged card, at its own precision, doesn't.
  const row = id => metricsModel.entities.find(entry => entry.id === id)
  const [changed, unchanged] = [row('fixtures'), row('docs')]
  for (const marked of [facts, named]) {
    assert.match(marked.unionForm(changed), /as precisely as it takes to tell its two values apart/u)
    assert.equal(marked.unionForm(unchanged), undefined)
  }
  // A presentation's own union form still applies, row by row, to the cards a header number doesn't mark.
  const shared = shown => (shown.after?.id === 'docs' ? 'listed in both' : undefined)
  const either = eitherUnionForm(facts.unionForm, shared)
  assert.match(either(changed), /tell its two values apart/u)
  assert.equal(either(unchanged), 'listed in both')
})

test("a field naming icons picks each card's icon; an unknown name draws none and the summary warns of it", async () => {
  const named = extraction(
    [
      entity('cli', 'module', {icon: 'terminal', description: 'The command line'}),
      entity('engine', 'module', {icon: 'not-an-icon'}),
      entity('host', 'module', {icon: '<svg onload=alert(1)>'}),
      entity('docs', 'module'),
    ],
    [],
  )
  const icons = comparisonModel(named, named, await engine.compare(named, named))
  // Only a text field with a known icon name is offered for icons.
  assert.deepEqual(factFields(icons).icons, ['icon'])
  const control = factControls(factFields(icons), []).find(item => item.id === 'icon')
  assert.deepEqual(
    control.choices.map(choice => choice.value),
    ['none', '/data/icon'],
  )
  // Revisions that predate their icons still offer the conventional field, so a definition's preset of it stands.
  const predating = factControls(factFields(model), []).find(item => item.id === 'icon')
  assert.deepEqual(
    predating.choices.map(choice => choice.value),
    ['none', '/data/icon'],
  )
  const facts = cardFacts(icons, {badges: 'none', colorBy: 'none', icon: '/data/icon', kinds: [], colorMode: 'light'})
  assert.deepEqual(
    named.entities.map(item => facts.icon(item)),
    ['terminal', undefined, undefined, undefined],
  )
  assert.equal(cardFacts(icons, {badges: 'none', colorBy: 'none', kinds: [], colorMode: 'light'}).icon, undefined)
  const [warning, ...rest] = unknownIconFacts(icons, '/data/icon')
  assert.equal(rest.length, 0)
  assert.deepEqual(
    {...warning, description: undefined},
    {
      type: 'fact',
      id: 'unknown-icons',
      icon: 'warning',
      count: 2,
      noun: {singular: 'unknown icon', plural: 'unknown icons'},
      ids: ['engine', 'host'],
      description: undefined,
    },
  )
  assert.match(warning.description, /"<svg onload=alert\(1\)>", "not-an-icon"/u)
  assert.deepEqual(unknownIconFacts(icons, 'none'), [])
  assert.deepEqual(unknownIconFacts(model, '/data/scope'), [
    {
      type: 'fact',
      id: 'unknown-icons',
      icon: 'warning',
      count: 2,
      noun: {singular: 'unknown icon', plural: 'unknown icons'},
      ids: ['open', 'read'],
      description: 'No icon is drawn for "internal", "public": scope must name one of the graph renderer\'s card icons.',
    },
  ])
})

test('a relationship kind never takes a change hue, whatever slot its name hashes to', async () => {
  // `references` and `parent` hash to change-hued slots (13 and 11); `waits-for` to a calm one.
  const kinds = ['references', 'waits-for', 'parent']
  const graph = extraction(
    [entity('api', 'project'), entity('db', 'database'), entity('server', 'database-server')],
    [link('api', 'db', 'references'), link('api', 'db', 'waits-for'), link('db', 'server', 'parent')],
  )
  const facts = cardFacts(comparisonModel(graph, graph, await engine.compare(graph, graph)), {
    badges: 'none',
    colorBy: 'none',
    kinds,
    colorMode: 'light',
  })
  const slots = graph.relationships.map(relationship => Number(/chart-(\d+)/u.exec(facts.relationshipColor(relationship))?.[1]))
  assert.ok(
    slots.every(slot => slot >= 1 && slot <= 8),
    `${slots}`,
  )
  assert.equal(new Set(slots).size, kinds.length)
  assert.deepEqual(
    facts.legend.items.map(item => item.token),
    slots.map(slot => `chart-${slot}`),
  )
})
