import {test} from 'node:test'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {
  cutAtBreak,
  cutChange,
  cutKeepingEnd,
  declaredFieldPhrase,
  diffCardMetrics,
  diffCardText,
  fieldLines,
  relationshipFieldLines,
  relationshipLines,
} from '../dist/index.js'
import {Chip, EntityCard, SvgValueChange, ValueChange, ValueMark, valueChangeLimit} from '../dist/react.js'
import {plain} from './markup.mjs'
import {entityFieldLines} from '../dist/graph-canvas/presented-lines.js'

const html = node => renderToStaticMarkup(node)
const marked = /data-projections-changed-value=""/u

test('a long value is cut at a word or identifier boundary, never inside a word', () => {
  assert.equal(cutAtBreak('short', 10), 'short')
  assert.equal(cutAtBreak('orders.fulfillment.coordinator', 22), 'orders.fulfillment.…')
  assert.equal(cutAtBreak('OrderFulfillmentCoordinatorService', 20), 'OrderFulfillment…')
  assert.equal(cutAtBreak('supercalifragilistic', 8), 'superca…', 'a first word longer than the room is cut inside itself')
})

test('a name cut past its lines keeps its end, where names that share a start differ', () => {
  assert.equal(cutKeepingEnd('short', 10), 'short')
  // Both the start and the end are whole words, and the end takes up to two thirds of the room.
  assert.equal(cutKeepingEnd('Refresh upcoming and missing episodes', 26), 'Refresh…missing episodes')
  assert.equal(cutKeepingEnd('Refresh upcoming and missing series', 26), 'Refresh…missing series')
  assert.equal(cutKeepingEnd('Microsoft.Extensions.DependencyInjection.Abstractions', 24), 'Microsoft.…Abstractions')
  // An end longer than its share of the room: one long word is cut at its end, as `wrapText` cuts one.
  assert.equal(cutKeepingEnd('x'.repeat(30), 10), `${'x'.repeat(9)}…`)
  assert.ok(cutKeepingEnd('Refresh upcoming and missing episodes', 26).length <= 26)
})

test("a change's two long values start where they first differ when what they share would hide it", () => {
  const before = 'add-labels max 3, only bug, enhancement, question, documentation'
  const after = `${before}, priority`
  assert.deepEqual(cutChange(before, after, 30), ['…documentation', '…documentation, priority'])
  assert.deepEqual(cutChange('1.2.3', '1.2.4', 30), ['1.2.3', '1.2.4'], 'short values stay whole')
  const [was, now] = cutChange('a completely different sentence about cats', 'another sentence entirely, about dogs', 20)
  assert.ok(was.endsWith('…') && now.endsWith('…') && !was.startsWith('…'), 'values that differ from the start keep it')
})

test("a change's side that starts past what both share is an excerpt, which the wrap-before-cut check passes by", () => {
  const before = 'add-labels max 3, only bug, enhancement, question, documentation'
  const after = `${before}, priority`
  const excerpts = props =>
    html(createElement(ValueChange, {before, after, limit: 30, ...props})).match(/data-projections-excerpt=""/gu) ?? []
  for (const props of [{}, {variant: 'text'}, {variant: 'text', font: 'code'}]) {
    assert.equal(excerpts(props).length, 2, JSON.stringify(props))
  }
  // A value cut only at its end is no excerpt: its ellipsis hides text, not a start both share.
  assert.doesNotMatch(html(createElement(ValueChange, {before: `x ${before}`, after: 'y', limit: 30})), /data-projections-excerpt/u)
  // So is each member of a list's change cut against the other it would read alike with.
  const [was, now] = ['common.namespace.shared.component.old.Member', 'common.namespace.shared.component.new.Member']
  for (const variant of ['pills', 'text']) {
    const markup = html(createElement(ValueChange, {before: [was], after: [now], limit: 30, variant}))
    assert.equal(markup.match(/data-projections-excerpt=""/gu)?.length, 2, variant)
  }
})

test('a value change marks what it draws as a changed value, cut to its limit with the whole in its tooltip', () => {
  const long = 'postgres://reporting-replica.internal.example.com:5432/analytics'
  const markup = html(createElement(ValueChange, {before: 'postgres://primary.internal.example.com/app', after: long, limit: 32}))
  assert.match(markup, marked)
  assert.ok(markup.includes(`title="${long}"`), 'the tooltip has the whole value')
  assert.ok(!plain(markup).includes(long), 'the whole value is left to the tooltip')
  assert.match(html(createElement(ValueChange, {before: 'a', after: 'b', variant: 'text'})), marked)
  assert.equal(plain(html(createElement(ValueChange, {before: long, after: 'x', limit: false}))).includes(long), true)
})

test('a cut value long enough to be set whole keeps the whole value in every tooltip, never the cut', () => {
  const long = 'abcdefghijklmnopqrstuvwx'
  const titles = props =>
    [...html(createElement(ValueChange, {limit: 16, ...props})).matchAll(/title="([^"]*)"/gu)].map(([, title]) => title)
  for (const props of [
    {before: [long], after: []},
    {before: [long], after: [], variant: 'text'},
    {before: long, after: 'x'},
    {before: long, after: 'x', variant: 'text'},
  ]) {
    const found = titles(props)
    assert.ok(found.length > 1, 'the value and its long segment both have a tooltip')
    assert.deepEqual(new Set(found), new Set([long]), JSON.stringify(props))
  }
})

test("a list's change shows the members it gained and lost by name, not the two lists whole", () => {
  const markup = html(createElement(ValueChange, {before: ['checkout', 'upload-artifact'], after: ['checkout', 'cache'], variant: 'text'}))
  assert.match(markup, /data-members=""/u)
  assert.match(markup, /<del class="pk-value-mark" data-change="removed" data-projections-changed-value="">/u)
  assert.equal(plain(markup), 'removed \u2060upload-artifactadded \u2060cache')
  assert.match(markup, /data-icon="removed".*data-icon="added"/u)
  // Members worked out already (a field line's) are drawn the same way.
  const given = html(createElement(ValueChange, {before: '[…]', after: '[…]', members: {added: ['b'], removed: []}}))
  assert.equal(plain(given), 'added b')
  // A list whose members only moved shows whole.
  assert.equal(plain(html(createElement(ValueChange, {before: ['a', 'b'], after: ['b', 'a'], variant: 'text'}))), 'was a, b, now b, a')
})

test('a member a list gains or loses is marked as what changed; a changed member without its old value is not', () => {
  assert.match(html(createElement(ValueMark, {change: 'added', children: 'cache'})), marked)
  assert.doesNotMatch(html(createElement(ValueMark, {change: 'modified', children: 'cache'})), marked)
  assert.match(html(createElement(Chip, {label: 'cache', change: 'removed'})), marked)
  const svg = html(createElement('svg', null, createElement(SvgValueChange, {before: '~> 1.2', after: '~> 1.4', x: 0, y: 0})))
  assert.match(svg, marked)
})

test("a modified relationship's changes show on the card it points to, a label repeating a field left to it", () => {
  const relationship = (version, label) => ({
    id: 'checkout->ledger',
    kind: 'requires',
    from: 'checkout',
    to: 'ledger',
    label,
    data: {version},
  })
  const row = {id: 'checkout->ledger', status: 'modified', before: relationship('2.3.1', '2.3.1'), after: relationship('2.4.0', '2.4.0')}
  assert.deepEqual(relationshipLines(row), [{key: 'version', before: '2.3.1', after: '2.4.0'}])
  const entity = (id, label) => ({id, kind: 'module', label})
  const model = {
    entities: [
      {id: 'checkout', status: 'unchanged', before: entity('checkout', 'checkout'), after: entity('checkout', 'checkout')},
      {id: 'ledger', status: 'unchanged', before: entity('ledger', 'ledger-client'), after: entity('ledger', 'ledger-client')},
    ],
    relationships: [row, {...row, id: 'moved', after: {...row.after, to: 'checkout'}}],
    entityRow: {
      before: new Map([
        ['checkout', 'checkout'],
        ['ledger', 'ledger'],
      ]),
      after: new Map([
        ['checkout', 'checkout'],
        ['ledger', 'ledger'],
      ]),
    },
  }
  const lines = relationshipFieldLines(model)
  assert.deepEqual([...lines.keys()], ['ledger'], 'a relationship whose ends changed is drawn as its routes instead')
  assert.deepEqual(lines.get('ledger'), [{key: '← checkout version', before: '2.3.1', after: '2.4.0', of: ['checkout->ledger']}])
  // An end renamed within its row (a declared rename) hasn't moved: the change is still a line.
  const renamed = {...row, id: 'renamed', before: {...row.before, to: 'ledger-old'}}
  const renaming = {
    ...model,
    relationships: [renamed],
    entityRow: {...model.entityRow, before: new Map([...model.entityRow.before, ['ledger-old', 'ledger']])},
  }
  assert.deepEqual(
    relationshipFieldLines(renaming)
      .get('ledger')
      ?.map(line => line.of),
    [['renamed']],
  )
  // A field both extractions declare presentation is never a line, whatever lines the renderer picks; a label that
  // repeated it is a change of its own.
  const declaring = {
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [],
    relationships: [],
    presentation: [{field: 'version', collection: 'relationships'}],
  }
  const presented = {...model, before: declaring, after: declaring}
  assert.deepEqual(relationshipFieldLines(presented).get('ledger'), [
    {key: '← checkout label', before: '2.3.1', after: '2.4.0', of: ['checkout->ledger']},
  ])
  assert.equal(relationshipFieldLines(presented, () => [{key: 'version', before: '2.3.1', after: '2.4.0'}]).size, 0)
  // A picker that doesn't pass them on to `relationshipLines` still shows the label change its presentation line repeated.
  assert.deepEqual(
    relationshipFieldLines(presented, picked => relationshipLines(picked))
      .get('ledger')
      ?.map(line => line.key),
    ['← checkout label'],
  )
  // A data key literally named `data.kind`, beside a presentation field named `kind`, is a change of its own.
  const kinded = {...declaring, presentation: [{field: 'kind', collection: 'relationships'}]}
  const literal = {
    ...row,
    before: {...row.before, label: undefined, data: {'data.kind': 1}},
    after: {...row.after, label: undefined, data: {'data.kind': 2}},
  }
  assert.deepEqual(
    relationshipFieldLines({...model, relationships: [literal], before: kinded, after: kinded})
      .get('ledger')
      ?.map(line => line.key),
    ['← checkout data.kind'],
  )
  // A picker is given the presentation fields, so the label that repeated one is still a change; a summary line is
  // filtered by the field it names; and a field `fields` names literally `data.kind` isn't the presentation `kind`.
  assert.deepEqual(
    relationshipFieldLines(presented, (picked, context) => relationshipLines(picked, context))
      .get('ledger')
      ?.map(line => line.key),
    ['← checkout label'],
  )
  assert.equal(relationshipFieldLines(presented, () => [{key: 'changed', field: 'version', summary: true}]).size, 0)
  assert.deepEqual(
    relationshipFieldLines({...model, relationships: [literal], before: kinded, after: kinded}, (picked, context) =>
      relationshipLines(picked, {...context, fields: ['data.kind']}),
    )
      .get('ledger')
      ?.map(line => line.key),
    ['← checkout data.kind'],
  )
  // Without `fields`, a literal `data.kind` key is still that field, not the presentation `kind`.
  assert.deepEqual(
    relationshipFieldLines({...model, relationships: [literal], before: kinded, after: kinded}, (picked, context) =>
      relationshipLines(picked, context),
    )
      .get('ledger')
      ?.map(line => line.key),
    ['← checkout data.kind'],
  )
})

test("a modified entity's picker is given its presentation fields, and a line showing one is never drawn", () => {
  const declaring = {
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [],
    relationships: [],
    presentation: [{field: 'display', collection: 'entities'}],
  }
  const side = (display, license) => ({id: 'a', kind: 'service', label: 'a', data: {display, license}})
  const row = {id: 'a', status: 'modified', before: side('x', 'MIT'), after: side('y', 'ISC')}
  const model = {entities: [row], before: declaring, after: declaring}
  const given = []
  const lines = entityFieldLines(model, (picked, context) => {
    given.push([...(context.presentation ?? [])])
    return fieldLines(picked)
  })
  assert.deepEqual(given, [['display']])
  assert.deepEqual(
    lines.get('a')?.map(line => line.key),
    ['license'],
  )
  // Each line by the data field it shows, not by a relationship's key: a presentation `data.label` is left out, a
  // `data['data.kind']` beside a presentation `kind` and the entity's own confidence beside a presentation
  // `data.confidence` are changes of their own.
  const presenting = fields => ({...declaring, presentation: fields.map(field => ({field, collection: 'entities'}))})
  const entity = (label, confidence, data) => ({
    id: 'a',
    kind: 'service',
    label: 'a',
    confidence,
    data: {label, 'data.kind': data, kind: data, confidence: data},
  })
  const changed = {id: 'a', status: 'modified', before: entity('x', 'inferred', 1), after: entity('y', 'authoritative', 2)}
  const keys = (presented, pick) =>
    entityFieldLines({entities: [changed], before: presenting(presented), after: presenting(presented)}, pick)
      .get('a')
      ?.map(line => line.key)
  assert.deepEqual(
    keys(['label', 'kind', 'confidence'], picked => fieldLines(picked)),
    ['data.kind'],
  )
  assert.deepEqual(
    keys(['confidence'], picked => fieldLines(picked, {fields: ['confidence']})),
    ['confidence'],
  )
})

test('relationships of different kinds between the same two cards name their kind', () => {
  const entity = id => ({id, kind: 'project', label: id})
  const relationship = (kind, data) => ({id: `${kind}:web->api`, kind, from: 'web', to: 'api', data})
  const modified = kind => ({
    id: `${kind}:web->api`,
    status: 'modified',
    before: relationship(kind, {}),
    after: relationship(kind, {conditional: true}),
  })
  const rows = new Map([
    ['web', 'web'],
    ['api', 'api'],
    ['db', 'db'],
  ])
  const model = {
    entities: ['web', 'api', 'db'].map(id => ({id, status: 'unchanged', before: entity(id), after: entity(id)})),
    relationships: [
      modified('references'),
      modified('waits-for'),
      {
        ...modified('references'),
        id: 'references:api->db',
        before: {...relationship('references', {}), from: 'api', to: 'db'},
        after: {...relationship('references', {conditional: true}), from: 'api', to: 'db'},
      },
    ],
    entityRow: {before: rows, after: rows},
  }
  const lines = relationshipFieldLines(model)
  assert.deepEqual(
    lines.get('api')?.map(line => line.key),
    ['← web (references) conditional', '← web (waits-for) conditional'],
  )
  // One kind between two cards needs none.
  assert.deepEqual(
    lines.get('db')?.map(line => line.key),
    ['← api conditional'],
  )
  // A vocabulary the extractions declare names each kind in its words.
  const declared = {vocabularies: ['aspire/v0']}
  assert.deepEqual(
    relationshipFieldLines({...model, before: declared, after: declared})
      .get('api')
      ?.map(line => line.key),
    ['← web (references) conditional', '← web (waits for) conditional'],
  )
})

/** A dependency from `from` to `@tanstack/react-query` whose declared range moved, as the model the canvas draws. */
function rangeUpdate(from, kind = 'dependencies') {
  const relationship = version => ({id: 'web->query', kind, from: 'web', to: 'query', data: {version}})
  const row = {id: 'web->query', status: 'modified', before: relationship('^5.107.2'), after: relationship('^5.108.5')}
  const entity = (id, label) => ({id, kind: 'package', label})
  const unchanged = (id, label) => ({id, status: 'unchanged', before: entity(id, label), after: entity(id, label)})
  const rows = new Map([
    ['web', 'web'],
    ['query', 'query'],
  ])
  return {
    entities: [unchanged('web', from), unchanged('query', '@tanstack/react-query')],
    relationships: [row],
    entityRow: {before: rows, after: rows},
  }
}

/** The definition's presentation of `dependencies`: its range reads `requires`. */
const kinds = {dependencies: {fields: {version: {phrase: 'requires'}}}}
const phrase = (kind, field) => declaredFieldPhrase(kind, field, kinds)

/** A card's field lines as text, each line's spans joined, with each span's tone where it has one. */
const fieldText = card =>
  card.lines
    .filter(line => line.className.startsWith('node-field'))
    .map(line => line.spans.map(span => (span.tone ? `[${span.tone}:${span.text}]` : span.text)).join(''))

test("a relationship field's declared phrase reads it as a sentence on the card it points to, as declared", () => {
  assert.equal(declaredFieldPhrase('dependencies', 'version', kinds), 'requires')
  assert.equal(declaredFieldPhrase('dependencies', 'resolved', kinds), undefined)
  assert.equal(declaredFieldPhrase('depends-on', 'version', kinds), undefined)
  assert.equal(declaredFieldPhrase('toString', 'version', {}), undefined, 'only what the definition declares')
  const lines = relationshipFieldLines(rangeUpdate('@acme/web'), undefined, phrase)
  assert.deepEqual(lines.get('query'), [{key: '@acme/web', phrase: 'requires', before: '^5.107.2', after: '^5.108.5', of: ['web->query']}])
  const card = width =>
    diffCardText({
      before: {id: 'query', kind: 'package', label: '@tanstack/react-query'},
      after: {id: 'query', kind: 'package', label: '@tanstack/react-query'},
      kind: {text: 'Package'},
      fields: lines.get('query'),
      width,
    })
  // On one line where it fits: the source as an identifier, the phrase as words, then the change.
  const wide = card(400)
  assert.deepEqual(fieldText(wide), ['@acme/web[note: requires ][was:^5.107.2][arrow: → ][now:^5.108.5]'])
  assert.ok(wide.lines.filter(line => line.className.startsWith('node-field')).every(line => line.identifier))
  assert.deepEqual(wide.lines.find(line => line.className === 'node-field-key').of, ['web->query'])
  // Where it doesn't, the lead on its line and the change on the next, set apart as fields are: a descender in the
  // lead's words (`@typings/gql requires`) keeps clear of the values' tops.
  const narrow = card(216)
  assert.deepEqual(fieldText(narrow), ['@acme/web[note: requires]', '[was:^5.107.2][arrow: → ][now:^5.108.5]'])
  const [lead, change] = narrow.lines.filter(line => line.className.startsWith('node-field'))
  assert.equal(change.y - lead.y, diffCardMetrics.line + diffCardMetrics.fieldGap)
  assert.ok(diffCardMetrics.fieldGap > 0, 'more room than between the lines of one wrapped value')
  // A phrase is used exactly as declared, its casing and all.
  const shouted = relationshipFieldLines(rangeUpdate('@acme/web'), undefined, () => 'REQUIRES at least')
  assert.equal(shouted.get('query')?.[0]?.phrase, 'REQUIRES at least')
})

test('a relationship field without a declared phrase keeps its name after the card it comes from', () => {
  for (const pick of [() => undefined, phrase]) {
    // No phrase at all, and a phrase for another kind's field: neither reads this one.
    const model = pick === phrase ? rangeUpdate('@acme/web', 'peerDependencies') : rangeUpdate('@acme/web')
    assert.deepEqual(relationshipFieldLines(model, undefined, pick).get('query'), [
      {key: '← @acme/web version', before: '^5.107.2', after: '^5.108.5', of: ['web->query']},
    ])
  }
  assert.deepEqual(relationshipFieldLines(rangeUpdate('@acme/web')).get('query')?.[0]?.key, '← @acme/web version')
  // A data field named `data.version` is its own field, not `version`; `data.kind` is the data field `kind`.
  const asked = []
  const named = (_kind, field) => {
    asked.push(field)
    return undefined
  }
  const model = rangeUpdate('@acme/web')
  const withData = () => [
    {key: 'data.version', before: '1', after: '2'},
    {key: 'data.kind', before: 'a', after: 'b'},
    {key: 'kind', before: 'x', after: 'y'},
  ]
  relationshipFieldLines(model, withData, named)
  assert.deepEqual(asked, ['data.version', 'kind'])
})

test("a phrased field's long source wraps at its breaks, its phrase in words and its change whole after it", () => {
  const from = '@acme-enterprise/storefront-checkout-experience'
  const card = diffCardText({
    before: {id: 'query', kind: 'package', label: '@tanstack/react-query'},
    after: {id: 'query', kind: 'package', label: '@tanstack/react-query'},
    kind: {text: 'Package'},
    fields: relationshipFieldLines(rangeUpdate(from), undefined, phrase).get('query'),
  })
  const text = fieldText(card)
  assert.ok(text.length >= 3, text.join('\n'))
  assert.deepEqual(text.at(-1), '[was:^5.107.2][arrow: → ][now:^5.108.5]')
  const lead = card.lines.filter(line => line.className === 'node-field-key')
  // Every character of the source and the phrase, none cut, and the phrase alone in words.
  assert.equal(lead.flatMap(line => line.spans.map(span => span.text)).join(''), `${from} requires`)
  assert.deepEqual(
    lead.flatMap(line => line.spans.filter(span => span.tone === 'note').map(span => span.text.trim())),
    ['requires'],
  )
  assert.deepEqual(card.cut, [])
  assert.ok(new Set(lead.map(line => line.wrap)).size === 1 && lead[0].wrap, 'one wrapped value')
})

test("a relationship's change that the card's detail already shows marks the detail rather than repeating it", () => {
  const package_ = version => ({id: 'react', kind: 'package', label: 'react', data: {version}})
  const card = diffCardText({
    before: package_('18.3.1'),
    after: package_('19.1.0'),
    kind: {text: 'Package'},
    detail: entity => entity.data.version,
    fields: [{key: '← web resolved', before: '18.3.1', after: '19.1.0', of: ['web->react']}],
  })
  assert.equal(card.lines.filter(line => line.className === 'node-field-key').length, 0)
  assert.deepEqual(
    card.lines.filter(line => line.className === 'node-detail').map(line => line.of),
    [['react', 'web->react']],
    'the detail shows the change of the card and of the relationship',
  )
})

test('two values differing inside one long word are excerpted where they differ', () => {
  const before = `https://packages.example.com/${'a'.repeat(60)}1`
  const after = `https://packages.example.com/${'a'.repeat(60)}2`
  const [was, now] = cutChange(before, after, 48)
  assert.notEqual(was, now)
  assert.ok(was.length <= 48 && now.length <= 48)
  assert.ok(was.endsWith('1') && now.endsWith('2'))
})

test('lists that read alike show as literals, and a relationship data field named like its kind is its own line', () => {
  assert.equal(plain(html(createElement(ValueChange, {before: [1], after: ['1'], variant: 'text'}))), 'was [1], now [&quot;1&quot;]')
  // Too long for a literal, the members still show their types, never only the lists' shapes.
  const long = 'x'.repeat(90)
  const typed = plain(html(createElement(ValueChange, {before: [long, 1], after: [long, '1'], variant: 'text', limit: false})))
  assert.match(typed, /, 1, now .*, &quot;1&quot;$/u, typed)
  assert.doesNotMatch(typed, /list of/u)
  const relationship = data => ({id: 'r', kind: 'calls', from: 'a', to: 'b', data})
  const row = {id: 'r', status: 'modified', before: relationship({kind: 'sync'}), after: relationship({kind: 'async'})}
  assert.deepEqual(relationshipLines(row), [{key: 'data.kind', before: 'sync', after: 'async', dataField: 'kind'}])
})

test('a cut keeps where two values differ in sight, and list members cut alike are cut apart', () => {
  const long = 'a'.repeat(48)
  const [was, now] = cutChange(long, `${long}b`, 48)
  assert.ok(now.includes('b'), `${was} / ${now}`)
  const [, appended] = cutChange('include, ', `include, ${'x'.repeat(60)}`, 48)
  assert.match(appended, /x/u)
  const name = 'a'.repeat(60)
  const markup = plain(html(createElement(ValueChange, {before: [`${name}1`], after: [`${name}2`], variant: 'text'})))
  assert.match(markup, /1/u)
  assert.match(markup, /2/u)
})

test('list members cut alike are told apart however many share their start', () => {
  const [p, tail] = ['a'.repeat(60), 'a'.repeat(60)]
  const markup = html(createElement(ValueChange, {before: [`${p}0${tail}`], after: [`${p}1${tail}`, `${p}1${tail}x`], variant: 'text'}))
  const shown = [...markup.matchAll(/<ins[^>]*>(.*?)<\/ins>/gu)].map(match => plain(match[1]))
  assert.equal(shown.length, 2)
  assert.notEqual(shown[0], shown[1], shown.join(' / '))
})

test('values that would read alike quote the string, so the line still shows the change', () => {
  const relationship = data => ({id: 'r', kind: 'uses', from: 'a', to: 'b', data})
  const row = {id: 'r', status: 'modified', before: relationship({optional: false}), after: relationship({optional: 'false'})}
  assert.deepEqual(relationshipLines(row), [{key: 'optional', before: 'false', after: '"false"'}])
})

test("a card named by a change in code keeps its name's lines whole, so its pills sit inside it, wrapped or not", () => {
  const card = html(
    createElement(EntityCard, {
      id: 'route',
      titleFont: 'code',
      label: createElement(ValueChange, {layout: 'inline', before: 'PUT /items/{id}', after: 'PATCH /items/{id}'}),
      selected: false,
      onSelect: () => undefined,
      mark: 'modified',
    }),
  )
  // The change is inside the name label, which the stylesheet's exemption from trimming matches.
  assert.match(
    card,
    /<span class="pk-entity-card-label pk-type-title pk-label pk-diff-text" data-projections-identifier="" data-projections-font="code"><span class="pk-replacement pk-value-change"/u,
  )
  // Trimmed to its capitals, a label holding a change would end at its first pill's first baseline (status.css).
  const css = readFileSync(new URL('../styles/status.css', import.meta.url), 'utf8')
  // Wherever the change is inside the name: a renderer may hold it in an element of its own.
  assert.match(css, /^\.pk \.pk-entity-card-label\.pk-label:has\(\.pk-value-change\) \{\n {2}text-box: none;/mu)
})

test('a value change shows its values whole by default, and cuts them only to a limit it is given', () => {
  const before = 'function preloadCode(pathname: string): Promise<void>'
  const after = 'function preloadCode(pathname: string, options?: {signal?: AbortSignal}): Promise<void>'
  // Markup escapes the brackets: read the text as drawn.
  const whole = plain(html(createElement(ValueChange, {font: 'code', before, after})))
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
  assert.ok(whole.includes(before) && whole.includes(after), 'both values whole')
  assert.doesNotMatch(whole, /…/u)
  // As text too, where the two values differ from their first word and the change is at their end (a Helm guard).
  const guard = {before: '.Values.serviceMonitor.enabled', after: 'and .Values.serviceMonitor.enabled (not .Values.serviceMonitor.targets)'}
  assert.ok(plain(html(createElement(ValueChange, {variant: 'text', code: true, ...guard}))).includes(guard.after), 'the guard whole')
  // A dense row passes the kit's limit, and is cut there, whole in its tooltip.
  const dense = html(createElement(ValueChange, {font: 'code', before, after, limit: valueChangeLimit}))
  assert.match(plain(dense), /…/u)
  assert.ok(dense.includes(`title="${after.replaceAll('<', '&lt;').replaceAll('>', '&gt;')}"`), 'the whole value in its tooltip')
})

test('two values differing at the end of one long word are excerpted where they differ, not shown whole', () => {
  const word = 'q'.repeat(60)
  const markup = html(createElement(ValueChange, {font: 'code', before: `${word}1`, after: `${word}2`}))
  // Each side an excerpt that reaches its own end, the whole value in its tooltip.
  assert.equal(markup.match(/data-projections-excerpt=""/gu)?.length, 2)
  assert.match(plain(markup), /^was …q+1, now …q+2$/u)
  // As a list's members gained and lost too.
  const members = html(createElement(ValueChange, {font: 'code', before: [`${word}1`], after: [`${word}2`]}))
  assert.equal(members.match(/data-projections-excerpt=""/gu)?.length, 2)
  assert.match(plain(members), /…q+1/u)
  assert.match(plain(members), /…q+2/u)
  // Members whose ends read alike keep the start that tells them apart, up to where they differ, kept short.
  const lists = (start, other) => ({
    font: 'code',
    before: [`${start}${word}1`, `${other}${word}1`],
    after: [`${start}${word}2`, `${other}${word}2`],
  })
  const shown = (start, other) => plain(html(createElement(ValueChange, lists(start, other))))
  for (const end of ['1', '2']) {
    for (const start of ['a', 'b']) assert.match(shown('a', 'b'), new RegExp(`${start}…q{4}${end}`, 'u'))
    for (const start of ['namea', 'nameb']) assert.match(shown('namea', 'nameb'), new RegExp(`${start}…q{4}${end}`, 'u'))
    const prefix = 'x'.repeat(50)
    for (const start of ['a', 'b']) assert.match(shown(`${prefix}a`, `${prefix}b`), new RegExp(`xxxx…xxxx${start}…q{4}${end}`, 'u'))
  }
  // A repeated member is compared with another text, not with itself.
  const repeated = plain(
    html(createElement(ValueChange, {font: 'code', members: {removed: [`${word}1`, `${word}1`], added: [`${word}2`]}})),
  )
  assert.match(repeated, /…q{4}1.*…q{4}1.*…q{4}2/u)
  // A member that also differs in a later word from its nearest is still excerpted where its long word changes.
  const later = plain(
    html(createElement(ValueChange, {font: 'code', before: [`${word}1 one`, `${word}1 two`], after: [`${word}2 one`, `${word}2 two`]})),
  )
  for (const end of ['1 one', '1 two', '2 one', '2 two']) assert.match(later, new RegExp(`…q{4}${end}`, 'u'))
  // A word appended after a long one is no change inside it: shown whole, as a scalar and as a member.
  const extra = plain(html(createElement(ValueChange, {font: 'code', before: word, after: `${word} extra`})))
  assert.ok(extra.includes(`${word} extra`) && !extra.includes('…'), extra)
  const appendedMember = plain(html(createElement(ValueChange, {font: 'code', before: [word, 'a'], after: [`${word} extra`, 'a']})))
  assert.ok(appendedMember.includes(`${word} extra`) && !appendedMember.includes('…'), appendedMember)
  // Excerpts a line would start drawing alike keep the start that tells them apart.
  const tail = 'r'.repeat(60)
  const suffix = plain(
    html(
      createElement(ValueChange, {
        font: 'code',
        members: {removed: [`namea${word}1${tail}x`, `nameb${word}1${tail}y`], added: [`namea${word}2${tail}x`, `nameb${word}2${tail}y`]},
      }),
    ),
  )
  for (const start of ['namea', 'nameb']) for (const end of ['1', '2']) assert.match(suffix, new RegExp(`${start}…q{4}${end}`, 'u'))
  // Three members whose excerpts still read alike keep them: each shows its changed end.
  const three = plain(
    html(
      createElement(ValueChange, {
        font: 'code',
        before: [60, 61, 62].map(n => `${'q'.repeat(n)}1`),
        after: [60, 61, 62].map(n => `${'q'.repeat(n)}2`),
      }),
    ),
  )
  assert.doesNotMatch(three, /q{20}/u)
  assert.equal(three.match(/…q{4}1(?=removed|added|$)/gu)?.length, 3)
  assert.equal(three.match(/…q{4}2(?=added|$)/gu)?.length, 3)
  // A list with no word longer than the limit is shown whole, member by member.
  assert.match(plain(html(createElement(ValueChange, {before: ['alpha', 'beta'], after: ['alpha', 'gamma']}))), /beta.*gamma/u)
  // A word only appended to, or one no longer than the old default's cut, shows whole: a line holds it.
  const labels = 'add-labels max 3, only bug, enhancement, question, documentation'
  const appended = plain(html(createElement(ValueChange, {variant: 'text', before: labels, after: `${labels}, priority`})))
  assert.ok(appended.includes(`${labels}, priority`) && !appended.includes('…'), appended)
  // Words that wrap between them are shown whole, though they differ at their end.
  const words = 'the first of many words, all of them shared by both values until the very'
  assert.equal(plain(html(createElement(ValueChange, {before: `${words} end`, after: `${words} start`}))).includes(`${words} start`), true)
})

test('two kinds that share a phrase between the same cards say their kind with it', () => {
  const relationship = (kind, version) => ({id: `${kind}:web->query`, kind, from: 'web', to: 'query', data: {version}})
  const row = kind => ({
    id: `${kind}:web->query`,
    status: 'modified',
    before: relationship(kind, '^1.0.0'),
    after: relationship(kind, '^2.0.0'),
  })
  const entity = id => ({id, status: 'unchanged', before: {id, kind: 'package', label: id}, after: {id, kind: 'package', label: id}})
  const rows = new Map([
    ['web', 'web'],
    ['query', 'query'],
  ])
  const model = {
    entities: [entity('web'), entity('query')],
    relationships: [row('dependencies'), row('peerDependencies')],
    entityRow: {before: rows, after: rows},
  }
  const shared = {dependencies: {fields: {version: {phrase: 'requires'}}}, peerDependencies: {fields: {version: {phrase: 'requires'}}}}
  const lines = relationshipFieldLines(model, undefined, (kind, field) => declaredFieldPhrase(kind, field, shared)).get('query')
  assert.deepEqual(
    lines?.map(line => `${line.key} ${line.phrase}`),
    ['web requires (dependencies)', 'web requires (peerDependencies)'],
  )
})
