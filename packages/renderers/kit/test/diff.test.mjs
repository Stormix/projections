import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {
  cardHeight,
  cardWidthRange,
  changedDetails,
  changeMark,
  comparisonModel,
  createGraphTransition,
  diffCardText,
  diffModel,
  extractionModel,
  fieldChanges,
  fieldLine,
  fieldLines,
  fieldLineWords,
  fieldStatus,
  formatChange,
  formatValue,
  listChange,
  listDiff,
  listMembers,
  nlcstSplitter,
  proseDiff,
  relationshipLines,
  textBreaks,
  textSegments,
  transitionOnOneLine,
  valueLiteral,
  wrapCut,
  wrapText,
  sameValue,
} from '../dist/index.js'
import {
  ChangePills,
  HeldPane,
  PassageDiff,
  ProseDiff,
  SentenceSplitterProvider,
  SvgValueChange,
  ValueChange,
  ValueList,
} from '../dist/react.js'
import {compare, entity, extraction, relationship} from './engine.mjs'
import {plain} from './markup.mjs'

const noop = () => undefined

const html = node => renderToStaticMarkup(node)

async function rewired() {
  const before = extraction(
    'graph/v0',
    [entity('a', 'service'), entity('b', 'service', {data: {port: 80, tags: ['x']}}), entity('c', 'service'), entity('old', 'cache')],
    [relationship('a->b', 'a', 'b', 'calls'), relationship('a->old', 'a', 'old', 'calls'), relationship('link', 'b', 'c', 'calls')],
  )
  const after = extraction(
    'graph/v0',
    [entity('a', 'service'), entity('b', 'service', {data: {port: 8080, tags: ['x']}}), entity('c', 'service'), entity('new', 'cache')],
    [relationship('a->b', 'a', 'b', 'calls'), relationship('a->new', 'a', 'new', 'calls'), relationship('link', 'c', 'b', 'calls')],
  )
  return comparisonModel(before, after, await compare(before, after))
}

test('the union holds every entity of both revisions, each with its change and what differs', async () => {
  const model = await rewired()
  const diff = diffModel(model)
  const byId = Object.fromEntries(diff.entities.map(item => [item.id, item]))
  assert.deepEqual(diff.entities.map(item => [item.id, item.change]).toSorted(), [
    ['a', 'unchanged'],
    ['b', 'modified'],
    ['c', 'unchanged'],
    ['new', 'added'],
    ['old', 'removed'],
  ])
  assert.equal(byId.old.entity, byId.old.before, 'a removed entity is drawn as it was')
  assert.equal(byId.b.entity, byId.b.after, 'a survivor is drawn as it is now')
  assert.deepEqual(
    byId.b.fields,
    [{key: 'port', before: 80, after: 8080, source: 'data', status: 'modified'}],
    'only fields that differ, structurally compared',
  )
  assert.deepEqual(diff.counts.entities, {added: 1, removed: 1, modified: 1, renamed: 0, unchanged: 2})
  assert.equal(diff.entity('b'), byId.b)
})

test('a rewired relationship is drawn twice: its old part removed, its new part added', async () => {
  const diff = diffModel(await rewired())
  const parts = diff.relationships.map(part => [part.key, part.change, part.side, `${part.from}->${part.to}`])
  assert.deepEqual(
    parts.filter(([key]) => key.startsWith('link')),
    [
      ['link:before', 'removed', 'before', 'b->c'],
      ['link:after', 'added', 'after', 'c->b'],
    ],
  )
  assert.deepEqual(
    parts.find(([key]) => key === 'a->b'),
    ['a->b', 'unchanged', 'both', 'a->b'],
  )
  assert.ok(parts.some(([key, change]) => key === 'a->old' && change === 'removed'))
  assert.ok(parts.some(([key, change]) => key === 'a->new' && change === 'added'))
})

test('an extraction is a union of one revision: everything unchanged', () => {
  const single = extraction('graph/v0', [entity('a'), entity('b')], [relationship('a->b', 'a', 'b')])
  const diff = diffModel(extractionModel(single))
  assert.ok(diff.entities.every(item => item.change === 'unchanged' && item.fields.length === 0))
  assert.deepEqual(
    diff.relationships.map(part => [part.key, part.side]),
    [['a->b', 'both']],
  )
})

test('a changed list of strings is drawn as the members it gained and lost, not as both lists whole', () => {
  const before = ['illuminate/http', 'league/flysystem', 'psr/http-client', 'symfony/mime']
  const after = ['illuminate/http', 'illuminate/image', 'league/flysystem', 'symfony/mime']
  assert.deepEqual(listMembers(before, after), {added: ['illuminate/image'], removed: ['psr/http-client']})
  assert.deepEqual(listMembers(['a', 'a'], ['a']), {added: [], removed: ['a']}, 'repeats count')
  assert.equal(listMembers(['a', 'b'], ['b', 'a']), undefined, 'only the order changed')
  assert.equal(listMembers(['a', 'b'], ['b', 'a', 'c']), undefined, 'the order changed besides a member added')
  assert.equal(listMembers(['1'], [1]), undefined, 'a member gained that reads as one lost')
  assert.equal(listMembers([{a: 1}], [{a: 2}]), undefined, 'a list of objects')
  const row = {
    id: 'u',
    status: 'modified',
    before: {id: 'u', kind: 'component', label: 'filesystem', data: {suggests: before}},
    after: {id: 'u', kind: 'component', label: 'filesystem', data: {suggests: after}},
  }
  const [line] = fieldLines(row)
  assert.deepEqual(line.members, {added: ['illuminate/image'], removed: ['psr/http-client']})
  const card = diffCardText({before: row.before, after: row.after, kind: {text: 'Component'}, fields: [line]})
  const values = card.lines.filter(item => item.className === 'node-field-value').map(item => item.spans)
  assert.deepEqual(values, [
    [
      {text: '\u00a0\u00a0', tone: 'sign', sign: 'removed'},
      {text: 'psr/http-client', tone: 'was'},
    ],
    [
      {text: '\u00a0\u00a0', tone: 'sign', sign: 'added'},
      {text: 'illuminate/image', tone: 'now'},
    ],
  ])
  // A long list keeps to the value's lines, and says how many members it leaves to the details.
  const many = Array.from({length: 12}, (_, index) => `package-${index}`)
  const long = diffCardText({
    after: row.after,
    kind: {text: 'Component'},
    fields: [{key: 'suggests', before: '[]', after: JSON.stringify(many), members: {added: many, removed: []}}],
  })
  const drawn = long.lines.filter(item => item.className === 'node-field-value')
  assert.equal(drawn.length, 6)
  assert.deepEqual(drawn.at(-1).spans, [{text: 'and 7 more', tone: 'note'}])
  // A member too long for the value's lines is left out without hiding the short ones after it.
  const huge = 'segment.'.repeat(50)
  const skipped = diffCardText({
    after: row.after,
    kind: {text: 'Component'},
    fields: [{key: 'suggests', before: JSON.stringify([huge]), after: '["short"]', members: {added: ['short'], removed: [huge]}}],
  })
  assert.deepEqual(
    skipped.lines.filter(item => item.className === 'node-field-value').map(item => item.spans.map(span => span.text).join('')),
    ['\u00a0\u00a0short', 'and 1 more'],
  )
})

test('field changes compare values structurally and show them verbatim', () => {
  assert.ok(sameValue({a: 1, b: [1, {c: 2}]}, {b: [1, {c: 2}], a: 1}))
  assert.ok(!sameValue([1, 2], [2, 1]))
  assert.ok(!sameValue(null, undefined))
  const before = {id: 'r', kind: 'resource', label: 'db', data: {action: 'update', values: {ttl: 60, name: 'x', tags: {a: 1}}}}
  const after = {id: 'r', kind: 'resource', label: 'database', data: {action: 'replace', values: {ttl: 60, name: 'y', extra: true}}}
  assert.deepEqual(
    fieldChanges(before, after).map(change => change.key),
    ['label', 'action', 'values'],
  )
  assert.deepEqual(fieldChanges(before, after, {fields: ['action']}), [
    {key: 'action', source: 'data', before: 'update', after: 'replace', status: 'modified'},
  ])
  assert.deepEqual(fieldLines({id: 'r', status: 'modified', before, after}, {object: 'values'}), [
    {key: 'extra', after: 'true', dataField: 'values'},
    {key: 'name', before: 'x', after: 'y', dataField: 'values'},
    {key: 'tags', before: '{ a: 1 }', dataField: 'values'},
  ])
  assert.deepEqual(fieldLines({id: 'r', status: 'modified', before, after}, {exclude: ['values']}), [
    {key: 'action', before: 'update', after: 'replace'},
  ])
  assert.deepEqual(fieldLines({id: 'r', status: 'added', after}), [], 'an added entity has no field changes')
  assert.equal(formatValue('(known after apply)'), '(known after apply)')
  assert.equal(formatValue(undefined), 'null')
})

test('an exact number is written as its number, told apart from its digits as a string, and never walked into', () => {
  const max = {exactNumber: '9223372036854775807'}
  assert.equal(formatValue(max), '9223372036854775807')
  assert.equal(formatValue({exactNumber: '1e+308'}), '1e+308')
  assert.equal(valueLiteral([1, max]), '[1, 9223372036854775807]')
  assert.equal(valueLiteral({maximum: max, minimum: 0}), '{ maximum: 9223372036854775807, minimum: 0 }')
  // A real object escaped because it looks like one reads as its document wrote it, never as a number.
  assert.equal(formatValue({'~exactNumber': '12'}), '{ exactNumber: "12" }')
  assert.equal(formatValue({'~~exactNumber': 5}), '{ "~exactNumber": 5 }')
  // A number that became its digits as a string still shows the change.
  assert.deepEqual(formatChange(max, '9223372036854775807'), {before: '9223372036854775807', after: '"9223372036854775807"'})
  assert.deepEqual(formatChange(max, {exactNumber: '9223372036854775806'}), {
    before: '9223372036854775807',
    after: '9223372036854775806',
  })
  assert.deepEqual(listMembers([max], [max, 1]), {added: ['1'], removed: []})
  assert.equal(listMembers([max], ['9223372036854775807']), undefined)
  // A changed exact number inside an object is the field's change, not its `exactNumber` key's.
  const bounds = value => ({schema: {maximum: value, title: 'Priority', nested: {deep: [1, 2, 3]}}})
  assert.deepEqual(
    fieldLines(
      {
        id: 'crd',
        status: 'modified',
        before: {id: 'crd', kind: 'crd', label: 'crd', data: {values: bounds(max)}},
        after: {id: 'crd', kind: 'crd', label: 'crd', data: {values: bounds({exactNumber: '1e+308'})}},
      },
      {object: 'values'},
    ),
    [{key: 'schema.maximum', before: '9223372036854775807', after: '1e+308', dataField: 'values'}],
  )
})

test('a changed value is a short literal, its shape or the paths that changed in it, never JSON', () => {
  // Scalars as themselves; short lists and flat objects as literals, as code writes them: strings quoted, keys in order.
  assert.equal(formatValue(3), '3')
  assert.equal(formatValue(['web', 'api']), '["web", "api"]')
  assert.equal(formatValue([1, '1', 'two words']), '[1, "1", "two words"]')
  assert.equal(formatValue({memory: '4Gi', cpu: 2, 'max age': null}), '{ cpu: 2, "max age": null, memory: "4Gi" }')
  assert.equal(formatValue({}), '{}')
  // Deeper or longer: its shape, never JSON.
  assert.equal(formatValue([{name: 'a'}]), 'list of 1 item')
  assert.equal(formatValue({a: {b: 1}, c: 2}), 'object with 2 fields')
  assert.equal(formatValue(Array.from({length: 40}, (_, index) => `package-${index}`)), 'list of 40 items')
  assert.equal(valueLiteral({a: [1]}), undefined)
  // Values that read alike are told apart by quoting the string, never by writing the list or object as JSON.
  assert.deepEqual(formatChange(['web'], '["web"]'), {before: '["web"]', after: '"[\\"web\\"]"'})
  // A contract change under the same signature text: the paths that changed, not the signatures as JSON.
  const signature = members => [{parameters: [{name: 'mode', type: {text: 'Mode', union: members}}], returns: {text: 'void'}}]
  const was = signature([{text: '"fast"'}, {text: '"safe"'}]),
    now = signature([{text: '"fast"'}, {text: '"safe"'}, {text: '"strict"'}])
  const line = fieldLine('signatures', was, now)
  assert.deepEqual(line, {
    key: 'signatures',
    before: '',
    after: '',
    summary: true,
    details: {paths: ['[0].parameters[0].type.union'], more: 0},
  })
  assert.equal(fieldLineWords(line), 'signatures details changed: [0].parameters[0].type.union')
  // A list of objects that changed in many places names the first few and counts the rest.
  const steps = run => Array.from({length: 6}, (_, index) => ({name: `step-${index}`, run}))
  assert.deepEqual(changedDetails(steps('a'), steps('b')), {paths: ['[0].run', '[1].run', '[2].run'], more: 3})
  // A list of objects that changed length says so by its shapes.
  assert.deepEqual(fieldLine('steps', steps('a'), steps('a').slice(1)), {key: 'steps', before: 'list of 6 items', after: 'list of 5 items'})
  // A list of strings too long for a literal, one item swapped for another, shows the members it lost and gained,
  // never the index of the item that changed (`platforms details changed: [3]`).
  const platforms = last => ['aarch64-linux', 'arm64-darwin', 'x86_64-darwin', last, 'x86_64-linux-musl']
  assert.deepEqual(fieldLine('platforms', platforms('x86_64-linux'), platforms('x86_64-linux-gnu')), {
    key: 'platforms',
    before: 'list of 5 items',
    after: 'list of 5 items',
    members: {added: ['x86_64-linux-gnu'], removed: ['x86_64-linux']},
  })
  // Its accessible name says them too, as the card draws them, never two shapes that read alike.
  assert.equal(
    fieldLineWords(fieldLine('platforms', platforms('x86_64-linux'), platforms('x86_64-linux-gnu'))),
    'platforms x86_64-linux removed and x86_64-linux-gnu added',
  )
  // Only reordered, it has no members to show: the paths that changed name it.
  assert.ok(fieldLine('platforms', platforms('x86_64-linux'), platforms('x86_64-linux').toReversed()).details)
  // A diff card draws the summary's words, wrapped, and never the values.
  const card = diffCardText({
    before: {id: 'f', kind: 'function', label: 'run'},
    after: {id: 'f', kind: 'function', label: 'run'},
    kind: {text: 'Function'},
    fields: [line],
  })
  const drawn = card.lines.map(item => item.spans.map(span => span.text).join('')).join(' ')
  assert.ok(drawn.includes('details changed:') && !drawn.includes('{'), drawn)
  // Its words are the change: marked as a changed value, which the changes-shown check reads.
  const named = card.lines.flatMap(item => item.spans).filter(span => span.text.includes('details changed'))
  assert.ok(named.length && named.every(span => span.changed), JSON.stringify(named))
  // A summary without paths stays a note on one line.
  const note = diffCardText({
    before: {id: 'p', kind: 'package', label: 'ms'},
    after: {id: 'p', kind: 'package', label: 'ms'},
    kind: {text: 'Package'},
    fields: [{key: 'Same version, different contents', summary: true}],
  })
  const said = note.lines.filter(item => item.spans.some(span => span.text.startsWith('Same version')))
  assert.equal(said.length, 1)
  assert.ok(said[0].spans.every(span => !span.changed))
})

test('a field only one revision has is added or removed, never a change from or to null', () => {
  assert.equal(fieldStatus(undefined, 'a'), 'added')
  assert.equal(fieldStatus('a', undefined), 'removed')
  assert.equal(fieldStatus('a', 'b'), 'modified')
  assert.equal(fieldStatus(null, 3), 'modified', 'an extracted null is a value')
  // A field a resource gains: its one value, no `null` before it; a list gained whole lists its members as added.
  const before = {id: 'r', kind: 'resource', label: 'r', data: {method: 'AddDeployment', indirect: true}}
  const after = {id: 'r', kind: 'resource', label: 'r', data: {method: 'AddDeployment', calls: ['WithProperties']}}
  assert.deepEqual(fieldChanges(before, after), [
    {key: 'calls', source: 'data', before: undefined, after: ['WithProperties'], status: 'added'},
    {key: 'indirect', source: 'data', before: true, after: undefined, status: 'removed'},
  ])
  assert.deepEqual(fieldLines({id: 'r', status: 'modified', before, after}), [
    {key: 'calls', after: '["WithProperties"]', members: {added: ['WithProperties'], removed: []}},
    {key: 'indirect', before: 'true'},
  ])
  assert.deepEqual(fieldLine('version', null, '2'), {key: 'version', before: 'null', after: '2'})
  assert.equal(fieldLineWords(fieldLine('calls', undefined, 'run')), 'calls run added')
  assert.equal(fieldLineWords(fieldLine('indirect', true, undefined)), 'indirect true removed')
  assert.equal(fieldLineWords(fieldLine('version', '1.6', '1.7')), 'version 1.6 to 1.7')
})

test('a diff card draws an added field as its new value and a removed one as its old value struck', () => {
  const before = {id: 'r', kind: 'resource', label: 'r', data: {indirect: true}}
  const after = {id: 'r', kind: 'resource', label: 'r', data: {owner: 'platform'}}
  const card = diffCardText({before, after, fields: fieldLines({id: 'r', status: 'modified', before, after})})
  const values = card.lines.filter(line => line.className === 'node-field-value').map(line => line.spans)
  assert.deepEqual(values, [[{text: 'true', tone: 'was'}], [{text: 'platform', tone: 'now'}]])
  assert.ok(!card.lines.some(line => line.spans.some(span => span.text === 'null' || span.tone === 'arrow')))
})

test('a summary line names its field as written, in the code font, before its words', () => {
  const row = {before: {id: 'r', kind: 'resource', label: 'r'}, after: {id: 'r', kind: 'resource', label: 'r'}}
  const named = {key: 'changed', field: 'summaryBasis', before: '', after: '', summary: true}
  const counted = {key: '2 more fields changed', before: '', after: '', summary: true}
  const card = diffCardText({...row, fields: [named, counted]})
  assert.deepEqual(
    card.lines.filter(line => line.className === 'node-field-key').map(line => [line.identifier, line.spans]),
    [
      [
        false,
        [
          {text: 'summaryBasis', font: 'code'},
          {text: ' changed', tone: 'note'},
        ],
      ],
      [false, [{text: '2 more fields changed', tone: 'note'}]],
    ],
  )
  assert.equal(fieldLineWords(named), 'summaryBasis changed')
  assert.equal(fieldLineWords(counted), '2 more fields changed')
})

test("a data field named like the entity's own is kept apart from it", () => {
  // A card whose title stays while its `data.label` changes, and one whose title changes while `data.label` stays.
  const card = (label, data) => ({id: 'e', kind: 'item', label, data})
  const field = {id: 'e', status: 'modified', before: card('Save', {label: 'Save file'}), after: card('Save', {label: 'Save as'})}
  assert.deepEqual(fieldChanges(field.before, field.after), [
    {key: 'label', source: 'data', before: 'Save file', after: 'Save as', status: 'modified'},
  ])
  // The line says it shows the `data` field, which its key alone doesn't.
  assert.deepEqual(fieldLines(field), [{key: 'label', before: 'Save file', after: 'Save as', dataField: 'label'}])
  const renamed = {id: 'e', status: 'modified', before: card('Save', {label: 'Save'}), after: card('Store', {label: 'Save'})}
  assert.deepEqual(fieldChanges(renamed.before, renamed.after), [
    {key: 'label', source: 'entity', before: 'Save', after: 'Store', status: 'modified'},
  ])
  assert.deepEqual(fieldLines(renamed), [], 'the entity was renamed; its data.label is the same')
  // The diff model says which is which.
  const model = comparisonModel(
    {protocolVersion: 0, schema: 'graph/v0', entities: [field.before], relationships: []},
    {protocolVersion: 0, schema: 'graph/v0', entities: [field.after], relationships: []},
    {
      protocolVersion: 0,
      changes: [{id: 'e', collection: 'entities', before: ['e'], after: ['e'], status: 'modified', correspondence: 'exact'}],
      steps: [{changes: ['e']}],
    },
  )
  assert.deepEqual(
    diffModel(model)
      .entity('e')
      .fields.map(change => `${change.source}.${change.key}`),
    ['data.label'],
  )
})

test('presentation fields are left out of field changes: a difference in one is never a change', () => {
  const card = data => ({id: 'e', kind: 'service', label: 'S', data})
  const row = {id: 'e', status: 'modified', before: card({port: 80, display: 'S :80'}), after: card({port: 81, display: 'S on 81'})}
  const presentation = new Set(['display'])
  assert.deepEqual(
    fieldLines(row, {presentation}).map(line => line.key),
    ['port'],
  )
  assert.deepEqual(
    fieldChanges(row.before, row.after, {presentation}).map(change => change.key),
    ['port'],
  )
  const nested = {...row, before: card({display: {text: 'a'}}), after: card({display: {text: 'b'}})}
  assert.deepEqual(fieldLines(nested, {object: 'display', presentation}), [])
  const link = data => ({id: 'l', kind: 'calls', from: 'a', to: 'b', label: '', data})
  assert.deepEqual(
    relationshipLines({before: link({rate: 1, display: '1/s'}), after: link({rate: 2, display: '2/s'})}, {presentation}).map(
      line => line.key,
    ),
    ['rate'],
  )
  assert.deepEqual(
    relationshipLines(
      {before: link({rate: 1, display: '1/s'}), after: link({rate: 2, display: '2/s'})},
      {fields: ['display', 'rate'], presentation},
    ).map(line => line.key),
    ['rate'],
    'named fields too',
  )
  // The diff model reads both extractions' declarations.
  const declaring = item => ({
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [item],
    relationships: [],
    presentation: [{field: 'display'}],
  })
  const model = comparisonModel(declaring(row.before), declaring(row.after), {
    protocolVersion: 0,
    changes: [{id: 'e', collection: 'entities', before: ['e'], after: ['e'], status: 'modified', correspondence: 'exact'}],
    steps: [{changes: ['e']}],
  })
  assert.deepEqual(
    diffModel(model)
      .entity('e')
      .fields.map(change => change.key),
    ['port'],
  )
})

test('a change mark is data-change with the change, and nothing for an unchanged item', () => {
  assert.deepEqual(changeMark('added'), {'data-change': 'added'})
  assert.deepEqual(changeMark({status: 'unchanged', renamed: true}), {'data-change': 'renamed'})
  assert.deepEqual(changeMark({status: 'modified', renamed: true}), {'data-change': 'modified'})
  assert.deepEqual(changeMark('unchanged'), {})
})

test('a value change is the old value struck through in a removed pill, then the new one in an added pill', () => {
  const markup = html(createElement(ValueChange, {before: 'enforce', after: 'monitor'}))
  assert.match(markup, /data-layout="stacked"/u)
  assert.match(
    markup,
    /<del class="pk-change-pill" data-change="removed"><span class="sr-only">was <\/span><span class="pk-label"><span class="pk-breakable">enforce<\/span><\/span><\/del>/u,
  )
  assert.match(
    markup,
    /<ins class="pk-change-pill" data-change="added"><span class="sr-only">, now <\/span><span class="pk-label"><span class="pk-breakable">monitor<\/span><\/span><\/ins>/u,
  )
  const inline = html(createElement(ValueChange, {before: 'a', after: 'b', layout: 'inline'}))
  // A replacement: the new value held with the kit's arrow (`ChangeArrow`), across until the page is measured.
  assert.match(
    inline,
    /<span class="pk-replacement-now"><span class="pk-change-arrow pk-value-arrow" data-layout="auto" aria-hidden="true"><span class="pk-change-arrow-stem"><\/span><svg class="pk-change-arrow-glyph"/u,
  )
  assert.doesNotMatch(inline, /data-pk-wrapped/u)
  assert.equal(plain(html(createElement(ValueChange, {after: 'only'}))), 'now only')
})

test('change pills are chips carrying their sign, their change in words and, when selectable, their entity', () => {
  const markup = html(
    createElement(ChangePills, {
      label: 'Dependencies',
      items: [
        {key: 'a', label: 'ILogger', change: 'unchanged'},
        {key: 'b', label: 'IClock', change: 'added', entityId: 'service:IClock'},
        {key: 'c', label: 'ICache', change: 'removed'},
        {key: 'd', label: 'IStore', change: 'modified'},
      ],
      onSelect: noop,
      selectedId: 'service:IClock',
    }),
  )
  assert.match(markup, /^<ul class="pk-chips" aria-label="Dependencies"><li class="pk-chip-item">/u)
  assert.equal(plain(markup), 'ILoggerAdded: IClockRemoved: ICacheModified: IStore')
  assert.deepEqual(
    [...markup.matchAll(/class="pk-icon pk-chip-sign" data-icon="(\w+)"/gu)].map(([, icon]) => icon),
    ['added', 'removed', 'modified'],
  )
  assert.match(
    markup,
    /<button type="button" class="pk-chip pk-part selected" data-projections-surface="chip" data-change="added" data-chip-change="added" data-projections-changed-value="" data-entity-id="service:IClock" aria-pressed="true">/u,
  )
  assert.match(
    markup,
    /<span class="pk-chip" data-projections-surface="chip" data-change="removed" data-chip-change="removed" data-projections-changed-value=""><span class="pk-chip-body"><span class="pk-icon pk-chip-sign" data-icon="removed" data-icon-variant="bare" aria-hidden="true"><\/span>/u,
  )
  assert.match(
    markup,
    /data-change="modified" data-chip-change="modified"[^>]*><span class="pk-chip-body"><span class="pk-icon pk-chip-sign" data-icon="modified" data-icon-variant="bare" aria-hidden="true"><\/span>/u,
  )
  assert.match(
    markup,
    /<span class="pk-chip" data-projections-surface="chip"><span class="pk-chip-body"><span class="pk-chip-label pk-label"><span class="pk-breakable">ILogger<\/span><\/span><\/span><\/span>/u,
    'unchanged pills are plain',
  )
})

test('an SVG value change strikes the old value and arrows to the new one', () => {
  const markup = html(
    createElement('svg', null, createElement(SvgValueChange, {before: '4.21.2', after: '5.1.0', x: 84, y: 0, anchor: 'end'})),
  )
  assert.match(markup, /text-anchor="end"/u)
  assert.match(
    markup,
    /<tspan class="pk-svg-was">4.21.2<\/tspan><tspan class="pk-svg-arrow"> → <\/tspan><tspan class="pk-svg-now">5.1.0<\/tspan>/u,
  )
})

test('the graph diff frame is the union layout: every card at full presence, rewired routes twice, nothing overlapping', async () => {
  const model = await rewired()
  const transition = await createGraphTransition(model, [])
  const frame = transition.diff
  assert.deepEqual(frame.nodes.map(node => node.id).toSorted(), ['a', 'b', 'c', 'new', 'old'])
  assert.ok(frame.nodes.every(node => node.opacity === 1 && node.local === 1))
  const keys = frame.edges.map(edge => [edge.key, edge.part ?? 'both'])
  assert.deepEqual(
    keys.filter(([key]) => key.startsWith('link')),
    [
      ['link:before', 'before'],
      ['link:after', 'after'],
    ],
  )
  assert.ok(frame.edges.every(edge => edge.points.length > 1))
  const boxes = frame.nodes.map(node => ({
    id: node.id,
    left: node.x - node.width / 2,
    right: node.x + node.width / 2,
    top: node.y - node.height / 2,
    bottom: node.y + node.height / 2,
  }))
  for (const a of boxes) {
    for (const b of boxes) {
      if (a.id < b.id) {
        assert.ok(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top, `${a.id} overlaps ${b.id}`)
      }
    }
  }
  // Diff only: one layout, with cards grown for their field changes, and the same frame at any progress.
  const grown = await createGraphTransition(model, [], {diffOnly: {heights: new Map([['b', 124]])}})
  assert.equal(grown.layouts.length, 1)
  assert.equal(grown(0), grown.diff)
  const b = grown.diff.nodes.find(node => node.id === 'b')
  const a = grown.diff.nodes.find(node => node.id === 'a')
  assert.equal(b.height, 124)
  assert.equal(a.height, cardHeight('service'))
  // Deterministic: the same documents lay out the same union.
  const again = await createGraphTransition(model, [])
  assert.deepEqual(
    again.diff.nodes.map(node => [node.id, node.x, node.y]),
    frame.nodes.map(node => [node.id, node.x, node.y]),
  )
})

test('every graph scenario has a readable union: no two cards overlap in its diff frame', async () => {
  const directory = new URL('../../graph/', import.meta.url)
  const {scenarios} = JSON.parse(await readFile(new URL('scenarios.json', directory), 'utf8'))
  const load = async value => (typeof value === 'string' ? JSON.parse(await readFile(new URL(value, directory), 'utf8')) : value)
  const options = {architecture: {compound: true}, infrastructure: {compound: ['module', 'resource-group', 'resource']}}
  for (const scenario of scenarios) {
    if (!scenario.before || scenario.comparator || scenario.renderer === 'dependencies') continue
    const before = await load(scenario.before),
      after = await load(scenario.after)
    const model = comparisonModel(before, after, await compare(before, after))
    const {diff} = await createGraphTransition(model, [], {...options[scenario.renderer], diffOnly: {}})
    assert.equal(diff.nodes.length, model.entities.length, scenario.id)
    const cards = diff.nodes.filter(node => !node.group)
    for (const a of cards) {
      for (const b of cards) {
        if (a.id < b.id) {
          assert.ok(
            Math.abs(a.x - b.x) * 2 >= a.width + b.width - 0.5 || Math.abs(a.y - b.y) * 2 >= a.height + b.height - 0.5,
            `${scenario.id}: ${a.id} overlaps ${b.id}`,
          )
        }
      }
    }
  }
})

test('long data wraps only between words, and a word longer than a line is cut', () => {
  assert.deepEqual(wrapText('aws_cloudwatch_metric_alarm', 22), ['aws_cloudwatch_metric_', 'alarm'])
  assert.deepEqual(wrapText('(known after apply)', 22), ['(known after apply)'])
  assert.deepEqual(wrapText('["shop-prod.c9x1.us-east-1.rds.amazonaws.com"]', 22), [
    '["shop-prod.c9x1.us-',
    'east-1.rds.amazonaws.',
    'com"]',
  ])
  // Before a capital inside a camelCase name, and after the last capital of an acronym before a word.
  assert.deepEqual(wrapText('OrderFulfillmentCoordinatorService', 16), ['OrderFulfillment', 'Coordinator', 'Service'])
  assert.deepEqual(wrapText('HTTPServerFactory', 12), ['HTTPServer', 'Factory'])
  // `::` and `, ` stay whole at the end of their line.
  assert.deepEqual(wrapText('Payments::Ledger::Entry', 10), ['Payments::', 'Ledger::', 'Entry'])
  assert.deepEqual(wrapText('ILogger, IClock, IOptions', 10), ['ILogger, ', 'IClock, ', 'IOptions'])
  // A word longer than a whole line is cut at the line's end, and the text ends there.
  assert.deepEqual(wrapText('abcdefghijklmnop', 6), ['abcde…'])
  assert.deepEqual(wrapText('short supercalifragilistic', 8), ['short ', 'superca…'])
  assert.ok(wrapCut('abcdefghijklmnop', wrapText('abcdefghijklmnop', 6)))
  // Linear in the text's length: a long value of many short words wraps at once.
  const long = Array.from({length: 20000}, (_, index) => `w${index}`).join('.')
  assert.equal(wrapText(long, 40).join(''), long)
  // And of many short words between spaces, where each line ends at a break between tokens.
  const spaced = Array.from({length: 80000}, (_, index) => `w${index}`).join(' ')
  assert.equal(wrapText(spaced, 40).join(''), spaced)
  for (const text of ['a_b.c/d-e,f:g h', 'module.database.aws_db_instance.main', 'IOrderService']) {
    const lines = wrapText(text, 10)
    assert.equal(lines.join(''), text, 'joining the lines gives the text back')
    assert.ok(!wrapCut(text, lines))
  }
})

test('a line may break before a bracket that opens an argument list, index or generic, keeping names whole', () => {
  assert.deepEqual(textSegments('categorize(transactions)'), ['categorize', '(transactions)'])
  assert.deepEqual(textSegments('Dictionary<String, List<Order>>'), ['Dictionary', '<String, ', 'List', '<Order>>'])
  assert.deepEqual(textSegments('rows[0].total'), ['rows', '[0].', 'total'])
  // Not where a bracket starts the text or follows a space, and never before a closing bracket.
  assert.deepEqual(textSegments('(known after apply)'), ['(known ', 'after ', 'apply)'])
  assert.deepEqual(textSegments('f(a_)'), ['f', '(a_)'])
  // A line break before a closing bracket still ends its line.
  assert.deepEqual(textSegments('f(abcdefghijkl,\n)'), ['f', '(abcdefghijkl,\n', ')'])
  // A member longer than its line wraps at the bracket instead of losing its arguments to an ellipsis.
  assert.deepEqual(wrapText('categorize(transactions)', 16), ['categorize', '(transactions)'])
  assert.ok(!wrapCut('categorize(transactions)', wrapText('categorize(transactions)', 16)))
})

test('a new value whose first word fits a line but not beside the arrow starts under it, whole', () => {
  const row = {before: {id: 'a', kind: 'service', label: 'api'}, after: {id: 'a', kind: 'service', label: 'api'}}
  const after = `${'a'.repeat(23)}.Suffix`
  const card = diffCardText({...row, kind: {text: 'Service'}, fields: [{key: 'k', before: 'old.value', after}]})
  const values = card.lines.filter(line => line.className === 'node-field-value')
  assert.deepEqual(
    values.map(line => line.spans.map(span => span.text).join('')),
    ['old.value', '→ ', `${'a'.repeat(23)}.`, 'Suffix'],
  )
  assert.deepEqual(card.cut, [])
})

test('a field change shown as excerpts lists both whole values for the tooltip', () => {
  const row = {before: {id: 'a', kind: 'service', label: 'api'}, after: {id: 'a', kind: 'service', label: 'api'}}
  const before = `${'prefix.'.repeat(20)}${'a'.repeat(80)}`
  const after = `${'prefix.'.repeat(20)}${'b'.repeat(80)}`
  const card = diffCardText({...row, kind: {text: 'Service'}, fields: [{key: 'k', before, after}]})
  assert.deepEqual(card.cut, [before, after])
  // Its lines are marked as an excerpt, whose ellipsis the wrap-before-cut check passes by.
  const values = card.lines.filter(line => line.className === 'node-field-value')
  assert.ok(values.length > 0 && values.every(line => line.excerpt === true))
})

test('a long changed expression shows the part that differs whole, so a condition added at its end shows (terraform-aws-vpc #1306)', () => {
  const row = {
    before: {id: 'r', kind: 'aws_route', label: 'database_dns64_nat_gateway'},
    after: {id: 'r', kind: 'aws_route', label: 'database_dns64_nat_gateway'},
  }
  const before = 'var.create_database_subnet_route_table && var.enable_ipv6 && var.private_subnet_ipv6_native'
  const after =
    'var.create_database_subnet_route_table && var.enable_ipv6 && (length(var.private_subnet_ipv6_prefixes) > 0 || var.private_subnet_ipv6_native)'
  const card = diffCardText({...row, kind: {text: 'aws_route', identifier: true}, fields: [{key: 'count', before, after}]})
  const shown = card.lines
    .filter(line => line.className === 'node-field-value')
    .flatMap(line => line.spans.filter(span => span.tone === 'now').map(span => span.text))
    .join('')
  // Whole or from where it differs (what both sides share at their start left out), never cut short of its end.
  assert.ok(shown.includes('(length(var.private_subnet_ipv6_prefixes) > 0 || var.private_subnet_ipv6_native)'), shown)
  assert.ok(!shown.endsWith('…'), shown)
})

test('text breaks after separators and before camelCase capitals, never inside a word', () => {
  assert.deepEqual(textSegments('orderService.handleRequest'), ['order', 'Service.', 'handle', 'Request'])
  assert.deepEqual(textSegments('XMLHttpRequest'), ['XML', 'Http', 'Request'])
  assert.deepEqual(textSegments('a::b'), ['a::', 'b'])
  assert.deepEqual(textSegments('lowercase'), ['lowercase'])
  assert.deepEqual(textBreaks('v2Beta'), [2])
  assert.deepEqual(textSegments('Base64Encoder'), ['Base64', 'Encoder'])
  assert.deepEqual(textSegments('IClock'), ['IClock'])
  // A capital between digits is part of one code, not a word of its own: a union member stays whole.
  assert.deepEqual(textSegments('"4C8P trunk" | "1C4P:4C1P breakout"'), ['"4C8P ', 'trunk" ', '| ', '"1C4P:', '4C1P ', 'breakout"'])
  assert.deepEqual(textSegments('UTF8 X509'), ['UTF8 ', 'X509'])
  // A version's dots are part of it: `>= '3.11'` stays whole, though a dot between words still breaks.
  assert.deepEqual(textSegments("python_full_version >= '3.11'"), ['python_', 'full_', 'version ', '>= ', "'3.11'"])
  assert.deepEqual(textSegments('v1.2.3 rows[0].total'), ['v1.2.3 ', 'rows', '[0].', 'total'])
  assert.deepEqual(wrapText("python_full_version >= '3.11'", 24), ['python_full_version >= ', "'3.11'"])
  assert.deepEqual(textSegments(''), [])
})

test('a diff card lays out its text whole and grows to hold it', () => {
  const text = card => card.lines.map(line => line.spans.map(span => span.text).join('')).join('|')
  const short = diffCardText({after: {id: 'a', kind: 'service', label: 'api'}, kind: {text: 'Service'}})
  assert.equal(text(short), 'Service|api')
  assert.equal(short.height, cardHeight('service'), "a short card keeps its kind's own height")
  assert.equal(short.width, cardWidthRange.min, 'and the narrowest width')
  // A card is as wide as its longest line needs, its status footer included.
  const status = [{status: 'modified', glyph: '~', icon: 'modified', label: 'Update in place'}]
  const named = diffCardText({after: {id: 'a', kind: 'service', label: 'payments-gateway'}, kind: {text: 'Service'}, status})
  assert.equal(named.width, Math.ceil((32 + 16 * 7.5) / 4) * 4)
  assert.ok(diffCardText({after: {id: 'a', kind: 'service', label: 'a'}, kind: {text: 'Service'}, status}).width > cardWidthRange.min)
  const before = {id: 'r', kind: 'resource', label: 'db', data: {version: '1.0.0'}}
  const after = {id: 'r', kind: 'resource', label: 'database', data: {version: '2.0.0'}}
  const card = diffCardText({
    before,
    after,
    kind: {text: 'aws_cloudwatch_metric_alarm', identifier: true},
    detail: revision => revision.data.version,
    fields: [
      {key: 'records', before: '["shop-prod.c9x1.us-east-1.rds.amazonaws.com"]', after: '(known after apply)'},
      {key: 'ttl', before: '60', after: '300'},
      {key: 'a', before: '1', after: '2'},
      {key: 'b', before: '1', after: '2'},
    ],
  })
  const all = text(card)
  assert.ok(!all.includes('…'), all)
  for (const whole of [
    'aws_cloudwatch_metric_alarm',
    '["shop-prod.c9x1.us-east-1.rds.amazonaws.com"]',
    '(known after apply)',
    '1.0.0',
    '2.0.0',
  ]) {
    assert.ok(all.replaceAll('|', '').includes(whole), whole)
  }
  assert.ok(all.includes('db|database'), 'the old name, then the new one')
  assert.ok(all.endsWith('and 1 more change'))
  // Every line is below the one before, and the card holds the last one above its footer.
  const ys = card.lines.filter(line => line.anchor !== 'end').map(line => line.y)
  assert.deepEqual(
    ys,
    ys.toSorted((a, b) => a - b),
  )
  assert.ok(card.height >= Math.max(...ys) + 18)
  // Long text wraps at the widest card, never past it.
  assert.equal(card.width, cardWidthRange.max)
  const room = Math.floor((card.width - 32) / 7.5)
  assert.ok(card.lines.every(line => line.spans.map(span => span.text).join('').length <= room))
  assert.deepEqual(
    diffCardText({before, after, detail: revision => revision.data.version}),
    diffCardText({before, after, detail: revision => revision.data.version}),
  )
})

test("a diff card is as wide as its long label's wrapped block, not the widest card", () => {
  const before = {
    id: 'p',
    kind: 'package',
    label: 'Microsoft.Extensions.Logging.Abstractions',
    data: {version: '8.0.2'},
  }
  const after = {...before, data: {version: '9.0.0'}}
  const input = {
    before,
    after,
    kind: {text: 'Package'},
    icon: true,
    detail: revision => revision.data.version,
  }
  const labels = card => card.lines.filter(line => line.className === 'node-label').map(line => line.spans[0].text)
  const named = label => ({
    before: {...before, label},
    after: {...after, label},
  })
  // Measured on one line, the name's whole length asks for the widest card, its icon's room past `cardWidthRange.max`
  // included.
  const widest = diffCardText({...input, labelLines: 1})
  assert.ok(widest.width > cardWidthRange.max, `${widest.width}`)
  // On at most three lines, `titleLines`, by default, it wraps onto the same two after its dots, and the card holds
  // only those and the kind line with its version change, which is then the widest line.
  const wrapped = diffCardText(input)
  assert.deepEqual(diffCardText({...input, labelLines: 3}), wrapped)
  assert.deepEqual(labels(wrapped), ['Microsoft.Extensions.', 'Logging.Abstractions'])
  assert.deepEqual(labels(wrapped), labels(widest))
  assert.equal(wrapped.width, diffCardText({...input, ...named('Polly')}).width)
  assert.ok(wrapped.width <= widest.width - 24, `${wrapped.width}`)
  // A name with nowhere to break keeps the widest card.
  const word = named('x'.repeat(60))
  assert.equal(diffCardText({...input, ...word}).width, diffCardText({...input, ...word, labelLines: 1}).width)
  // Where a label breaks depends on the label alone, not on the width the graph's cards share, so an unchanged card
  // reads the same in any graph.
  const name = named('@rspack/plugin-react-refresh')
  for (const width of [cardWidthRange.min + 40, cardWidthRange.max]) {
    assert.deepEqual(labels(diffCardText({...input, ...name, labelLines: 3, width})), ['@rspack/plugin-', 'react-refresh'], `${width}`)
  }
  // A prose label wraps by the room its own sans holds, as the card is sized for it: both words whole.
  const summary = {id: 't', kind: 'transitive', label: 'synchronization configuration'}
  const prose = diffCardText({after: summary, kind: {text: 'Transitive'}, prose: true, labelLines: 3})
  assert.ok(!labels(prose).join('').includes('…'), labels(prose).join('|'))
  assert.equal(labels(prose).join('').replaceAll(' ', ''), 'synchronizationconfiguration')
})

test('the value transition rule: old → new stays on one line, beside the kind or on a line of its own', () => {
  assert.equal(transitionOnOneLine('8.0.2', '9.0.0', 13), true)
  assert.equal(transitionOnOneLine('8.0.2', '9.0.0', 12), false)
  const details = card =>
    card.lines.filter(line => line.className === 'node-detail').map(line => line.spans.map(span => `${span.tone}:${span.text}`).join(''))
  const before = {id: 'p', kind: 'package', label: 'certifi', data: {version: '2025.1.31'}}
  const after = {...before, data: {version: '2026.10.23'}}
  const row = {before, after, icon: true, detail: revision => revision.data.version}
  // Beside the kind where the card holds both, and a note about the view takes a line of its own rather than push it off.
  const short = {before: {...before, data: {version: '8.0.2'}}, after: {...after, data: {version: '9.0.0'}}}
  const beside = diffCardText({...row, ...short, kind: {text: 'Package', note: '+1 dependent', context: true}})
  assert.deepEqual(details(beside), ['was:8.0.2arrow: → now:9.0.0'])
  assert.equal(beside.lines.find(line => line.className === 'node-detail').y, beside.lines[0].y)
  // Too long beside the kind on the widest card, it takes a line of its own, whole, rather than breaking at the arrow.
  for (const kind of [{text: 'Package'}, {text: 'Package', note: '+1 dependent', context: true}]) {
    const own = diffCardText({...row, kind})
    assert.deepEqual(details(own), ['was:2025.1.31arrow: → now:2026.10.23'], kind.text)
    assert.ok(own.lines.find(line => line.className === 'node-detail').y > own.lines[0].y)
  }
  // Only a transition longer than a whole line wraps: the old value's lines, then the new one's after the arrow.
  const long = {before: {...before, data: {version: '1.0.0-preview.3.24172.9'}}, after: {...after, data: {version: '1.0.0-rc.1.24452.1'}}}
  const wrapped = details(diffCardText({...row, ...long, kind: {text: 'Package'}}))
  assert.ok(wrapped.length > 1, wrapped.join('|'))
  assert.ok(wrapped.some(line => line.startsWith('arrow:')))
})

test('a field change too long for a card shows the part that differs', () => {
  const steps = count => Array.from({length: count}, (_, index) => ({name: `step-${index}`, run: `echo ${index}`}))
  const was = JSON.stringify(steps(40)),
    now = JSON.stringify([...steps(40).slice(0, 25), {name: 'step-25', run: 'echo changed'}, ...steps(40).slice(26)])
  const card = diffCardText({
    before: {id: 'h', kind: 'handler', label: 'h'},
    after: {id: 'h', kind: 'handler', label: 'h'},
    kind: {text: 'Handler'},
    fields: [{key: 'payload', before: was, after: now, prose: true}],
  })
  const all = card.lines.map(line => line.spans.map(span => span.text).join('')).join('')
  assert.ok(!all.includes('too long'), all)
  assert.ok(all.includes('"echo 25"') && all.includes('→ …"run":"echo changed"'), all)
  assert.ok(all.includes('…'), 'what is left out is marked')
  // A change takes up to 12 lines, its sides together (`changedValueLines`), before what differs is cut.
  const values = card.lines.filter(line => line.className === 'node-field-value')
  assert.ok(values.length <= 12, `${values.length} lines`)
  // A value replaced throughout keeps its start.
  const replaced = diffCardText({
    before: {id: 'h', kind: 'handler', label: 'h'},
    after: {id: 'h', kind: 'handler', label: 'h'},
    fields: [{key: 'payload', before: 'a'.repeat(900), after: 'b'.repeat(900)}],
  })
  const text = replaced.lines.map(line => line.spans.map(span => span.text).join('')).join('')
  assert.ok(text.includes('aaaa') && text.includes('bbbb') && !text.includes('too long'), text)
  // Text that wraps early at its separators still keeps to the card's value lines.
  const separated = diffCardText({
    before: {id: 'h', kind: 'handler', label: 'h'},
    after: {id: 'h', kind: 'handler', label: 'h'},
    fields: [{key: 'path', before: 'aaaaaaaaa/'.repeat(90), after: 'bbbbbbbbb/'.repeat(90)}],
  })
  assert.ok(separated.lines.filter(line => line.className === 'node-field-value').length <= 12)
})

test('a detail only one revision has reads as a change: struck where it went away, marked new where it appeared', () => {
  const version = revision => revision.data?.version
  const pin = data => ({id: 'package:swift-issue-reporting', kind: 'package', label: 'swift-issue-reporting', data})
  const detail = card => card.lines.filter(line => line.className === 'node-detail').map(line => line.spans)
  // Dropped from the lockfile, and pinned again.
  assert.deepEqual(detail(diffCardText({before: pin({version: '2.1.0'}), after: pin({}), detail: version})), [
    [{text: '2.1.0', tone: 'was'}],
  ])
  assert.deepEqual(detail(diffCardText({before: pin({}), after: pin({version: '2.1.2'}), detail: version})), [
    [{text: '2.1.2', tone: 'now'}],
  ])
  // Either way it is a change, as from one version to another is; the same detail, or none, is not.
  assert.deepEqual(detail(diffCardText({before: pin({version: '2.1.0'}), after: pin({version: '2.1.2'}), detail: version})), [
    [
      {text: '2.1.0', tone: 'was'},
      {text: ' → ', tone: 'arrow'},
      {text: '2.1.2', tone: 'now'},
    ],
  ])
  assert.deepEqual(detail(diffCardText({before: pin({version: '2.1.0'}), after: pin({version: '2.1.0'}), detail: version})), [
    [{text: '2.1.0'}],
  ])
  assert.deepEqual(detail(diffCardText({before: pin({}), after: pin({}), detail: version})), [])
  // An added item's detail is its own, not a change of it.
  assert.deepEqual(detail(diffCardText({after: pin({version: '2.1.2'}), detail: version})), [[{text: '2.1.2'}]])
})

test("a list's change reads as the list: both whole, only what one side alone has marked", () => {
  assert.deepEqual(listChange(['sort_path'], ['sort_path', 'id']), {
    before: [{text: 'sort_path'}],
    after: [{text: 'sort_path'}, {text: 'id', change: 'added'}],
  })
  assert.deepEqual(listChange(['a', 'b'], ['b']), {before: [{text: 'a', change: 'removed'}, {text: 'b'}], after: [{text: 'b'}]})
  // Repeats count; items that only moved are unmarked, their order shown by the lists.
  assert.deepEqual(listChange(['a', 'a'], ['a']).before, [{text: 'a'}, {text: 'a', change: 'removed'}])
  assert.deepEqual(listChange(['a', 'b'], ['b', 'a']), {before: [{text: 'a'}, {text: 'b'}], after: [{text: 'b'}, {text: 'a'}]})
  assert.equal(listChange('a', ['a']), undefined)
  // Items that read alike though they differ are written as literals' items, so a swap between them still shows.
  assert.deepEqual(listChange([1, '1'], ['1', 1]), {
    before: [{text: '1'}, {text: '"1"'}],
    after: [{text: '"1"'}, {text: '1'}],
  })
  // An exact number among them is still its bare text, beside its digits as a quoted string.
  assert.deepEqual(listChange([{exactNumber: '9223372036854775807'}], ['9223372036854775807']), {
    before: [{text: '9223372036854775807', change: 'removed'}],
    after: [{text: '"9223372036854775807"', change: 'added'}],
  })
  // All of them, so a string that is itself quoted JSON never reads as another item's JSON.
  assert.deepEqual(listChange([1, '1', '"1"'], [1, '"1"', '1']), {
    before: [{text: '1'}, {text: '"1"'}, {text: String.raw`"\"1\""`}],
    after: [{text: '1'}, {text: String.raw`"\"1\""`}, {text: '"1"'}],
  })
})

test('a prose diff keeps code whole on each side and spaces a replacement from what it replaces', () => {
  const was = 'Describe what changed that the reviewer asked for, then run `gh pr edit --body-file` once.'
  const now = 'Describe what changed and a correction of a claim its fix made untrue, then run `gh pr edit --body` once.'
  const diff = proseDiff(was, now)
  assert.equal(diff.kind, 'runs')
  const text = run => run.parts.map(part => part.text).join('')
  // Replaced words gather into one removed run then one added run, and the added run is spaced from the removed one.
  const replaced = diff.runs.findIndex(run => run.op === 'removed' && text(run).includes('that'))
  assert.ok(replaced >= 0, JSON.stringify(diff.runs))
  const replacing = diff.runs[replaced + 1]
  assert.equal(replacing.op, 'added')
  assert.equal(replacing.spaced, !text(diff.runs[replaced]).endsWith(' ') && !text(replacing).startsWith(' '))
  // The flag's dropped part is code, as on its side.
  assert.ok(diff.runs.some(run => run.op === 'removed' && run.parts.some(part => part.code && part.text === '-file')))
  // The two sides spell the passages as `Prose` reads them.
  const side = op =>
    diff.runs
      .filter(run => run.op === 'same' || run.op === op)
      .map(text)
      .join('')
  assert.equal(side('removed'), was.replaceAll('\x60', ''))
  assert.equal(side('added'), now.replaceAll('\x60', ''))
  assert.equal(new Set(diff.runs.map(run => run.key)).size, diff.runs.length, 'keys are unique')
})

test('a prose diff reads backticks as Prose does: escaped or unclosed ones are words, and a change of font is a change', () => {
  const words = diff => diff.runs.flatMap(run => run.parts.map(part => `${run.op}:${part.code ? 'code' : 'text'}:${part.text}`))
  // An escaped backtick is a literal one: a word changed after it changes no font.
  const escaped = proseDiff('Wrap it in \\` and say when.', 'Wrap it in \\` and say why.')
  assert.ok(
    words(escaped).every(word => word.includes(':text:')),
    JSON.stringify(words(escaped)),
  )
  // An unclosed backtick is literal too.
  const unclosed = proseDiff('Type ` to open code here', 'Type ` to open code there')
  assert.ok(
    words(unclosed).every(word => word.includes(':text:')),
    JSON.stringify(words(unclosed)),
  )
  // Code that became words is a change on both sides, though the letters match.
  const unformatted = proseDiff('Run `foo` today.', 'Run foo today.')
  assert.deepEqual(
    words(unformatted).filter(word => !word.startsWith('same:')),
    ['removed:code:foo', 'added:text:foo'],
  )
})

test('a passage mostly rewritten is a rewrite, not interleaved fragments', () => {
  assert.deepEqual(proseDiff('Grants read access to the checkout.', 'Lets the judge approve pushes to a fork.'), {
    kind: 'rewrite',
    before: 'Grants read access to the checkout.',
    after: 'Lets the judge approve pushes to a fork.',
  })
  assert.equal(proseDiff('Grants read access to the checkout.', 'Grants read access to the workspace.').kind, 'runs')
  // A passage that only grew keeps its old wording whole: its new words are runs, not a rewrite.
  assert.equal(proseDiff('Opening a pull request', 'Opening a draft pull request with `create_pull_request`').kind, 'runs')
})

test('a list diff keeps order and pairs a reworded item with the one it replaces', () => {
  const was = [
    'The workspace facts show the branch is pushed, keeping every other part exactly as shown',
    'Running the formatter',
    'Opening a pull request',
  ]
  const now = ['The host context shows the branch is pushed', 'Running the formatter', 'Opening a draft pull request', 'Adding a label']
  assert.deepEqual(
    listDiff(was, now).map(({op, text, was: old}) => ({op, text, ...(old === undefined ? {} : {was: old})})),
    [
      {op: 'modified', text: now[0], was: was[0]},
      {op: 'same', text: 'Running the formatter'},
      {op: 'modified', text: 'Opening a draft pull request', was: 'Opening a pull request'},
      {op: 'added', text: 'Adding a label'},
    ],
  )
  // Rewording is compared within a budget: two long unrelated lists draw at once, their items removed and added.
  const long = count => Array.from({length: count}, (_, index) => `Item number ${index} of a long list of clauses`)
  const started = performance.now()
  const unrelated = listDiff(
    long(1100),
    long(1100).map(item => `${item}, reworded`),
  )
  assert.ok(performance.now() - started < 5000, 'the budget bounds the work')
  assert.equal(unrelated.length > 0, true)
  // An item nothing rewords stays removed, before what follows it in Before.
  assert.deepEqual(
    listDiff(['a b c', 'Removing caches', 'x y z'], ['a b c', 'Adding a label', 'x y z']).map(item => item.op),
    ['same', 'removed', 'added', 'same'],
  )
  const keys = listDiff(['same', 'same'], ['same', 'same', 'same']).map(item => item.key)
  assert.equal(new Set(keys).size, keys.length, 'repeated items get keys of their own')
})

test('ValueList lines draw a reworded item as a word diff with its sign, its line neutral', () => {
  const lines = renderToStaticMarkup(
    createElement(ValueList, {
      label: 'Covers',
      layout: 'lines',
      items: [
        {key: 'a', label: 'Opening a draft pull request', was: 'Opening a pull request', change: 'modified'},
        {key: 'b', label: 'Adding a `label`', change: 'added'},
      ],
    }),
  )
  assert.match(lines, /data-layout="lines"/u)
  // The sign alone takes the modified hue; the words changed in it are marked inside a neutral line.
  assert.match(
    lines,
    /class="pk-icon pk-value-sign" data-icon="modified" data-icon-variant="bare" aria-hidden="true" data-change-hue="modified"><\/span>/u,
  )
  assert.match(lines, /<ins class="pk-value-mark" data-change="added"[^>]*><span class="sr-only">Added: <\/span>draft /u)
  assert.doesNotMatch(lines, /data-change="modified"/u)
  // Prose items set their backtick spans as code, with no separators between lines.
  assert.match(lines, /<code class="pk-code" data-projections-identifier="">/u)
  assert.doesNotMatch(lines, /pk-value-separator/u)
  assert.equal(renderToStaticMarkup(createElement(ProseDiff, {after: 'Same `code`'})), plainProse('Same `code`'))
})

test('PassageDiff draws a long passage where it changed as one paragraph, counting the unchanged sentences in it', () => {
  const sentences = edits => Array.from({length: 8}, (_, index) => edits[index] ?? `Step ${index} runs as planned.`).join(' ')
  const light = renderToStaticMarkup(createElement(PassageDiff, {before: sentences({}), after: sentences({4: 'Step 4 runs as written.'})}))
  // One sentence of context on each side, in one word diff with the change; the rest counted by muted markers in the
  // same paragraph, one space apart, with no block or line break the passage doesn't have.
  assert.match(
    light,
    /^<span class="pk-passage"><span class="pk-passage-unchanged" data-projections-context="">… 3 sentences unchanged …<\/span> <span class="pk-prose-diff"/u,
  )
  assert.match(light, /<\/span> <span class="pk-passage-unchanged" data-projections-context="">… 2 sentences unchanged …<\/span><\/span>$/u)
  assert.match(light, /Step 3 runs as planned\. Step 4 runs as <del class="pk-value-mark"/u)
  assert.doesNotMatch(light, /Step 2 runs/u)
  assert.doesNotMatch(light, /<div|<br|<p[ >]/u)
  assert.match(
    renderToStaticMarkup(createElement(PassageDiff, {before: 'One. Two. Three.', after: 'One. Two. Four.'})),
    />… 1 sentence unchanged …</u,
  )
  // A sentence removed after an unchanged one keeps the space between them in Before.
  const removed = plain(renderToStaticMarkup(createElement(PassageDiff, {before: 'One. Two.', after: 'One.'})))
  assert.equal(removed.replace('Removed: ', ''), 'One. Two.')
  // A rewrite: the old sentence struck through whole, then the new one inline after it, with the context around them as
  // it is, all in the paragraph's flow.
  const rewrite = renderToStaticMarkup(
    createElement(PassageDiff, {before: sentences({}), after: sentences({4: 'Every region scales its own workers.'})}),
  )
  assert.match(
    rewrite,
    /Step 3 runs as planned\.<\/span> <span class="pk-passage-rewrite" data-projections-changed-value=""><del class="pk-value-mark"[^>]*><span class="sr-only">Removed: <\/span>Step 4 runs as planned\.<\/del> <ins class="pk-value-mark"[^>]*><span class="sr-only">Added: <\/span>Every region scales its own workers\.<\/ins><\/span> <span class="pk-prose-diff"[^>]*>Step 5 runs/u,
  )
  assert.equal(
    plain(rewrite),
    '… 3 sentences unchanged … Step 3 runs as planned. Removed: Step 4 runs as planned. Added: Every region scales its own workers. Step 5 runs as planned. … 2 sentences unchanged …',
  )
  // In a held pane the light edit is in the same paragraph, its marked words inline in it.
  const editPane = renderToStaticMarkup(
    createElement(
      HeldPane.Provider,
      {value: 'after'},
      createElement(PassageDiff, {before: sentences({}), after: sentences({4: 'Step 4 runs as written.'})}),
    ),
  )
  assert.match(editPane, /<\/span> Step 3 runs as planned\. Step 4 runs as <span class="pk-value-mark"/u)
  // A held pane draws only its own side of a rewrite.
  const pane = renderToStaticMarkup(
    createElement(
      HeldPane.Provider,
      {value: 'before'},
      createElement(PassageDiff, {before: sentences({}), after: sentences({4: 'Every region scales its own workers.'})}),
    ),
  )
  assert.equal(
    plain(pane),
    '… 3 sentences unchanged … Step 3 runs as planned. Removed: Step 4 runs as planned. Step 5 runs as planned. … 2 sentences unchanged …',
  )
  // Unchanged, it is the passage.
  assert.equal(renderToStaticMarkup(createElement(PassageDiff, {after: 'Same `code`'})), plainProse('Same `code`'))
  // Only the edit is compared: an edit its word diff would rewrite is struck through and replaced on its own, inline,
  // and the unchanged sentences around it are never marked.
  const identifier = renderToStaticMarkup(
    createElement(PassageDiff, {
      before: 'Start. Use old_very_very_long_identifier. End.',
      after: 'Start. Use new_very_very_long_identifier. End.',
    }),
  )
  assert.match(identifier, /^<span class="pk-passage"><span class="pk-prose-diff"[^>]*>Start\. <del/u)
  assert.match(identifier, /<\/ins> End\.<\/span><\/span>$/u)
  assert.doesNotMatch(identifier, /<del[^>]*>(?:(?!<\/del>).)*Start/u)
  // Long context around a small edit stays words, not a rewrite of the whole row.
  const long = Array.from({length: 400}, (_, index) => `word${String(index)}`).join(' ')
  const around = plain(
    renderToStaticMarkup(
      createElement(PassageDiff, {before: `${long}. Step one runs. ${long}.`, after: `${long}. Step two runs. ${long}.`, context: 1}),
    ),
  )
  assert.match(around, /Removed: one/u)
  assert.doesNotMatch(around, /Removed: word0/u)
  // However long the unchanged sentences around an edit, they are drawn.
  const huge = Array.from({length: 200_000}, (_, index) => `w${String(index)}`).join(' ')
  const vast = renderToStaticMarkup(createElement(PassageDiff, {before: `Step one runs. ${huge}.`, after: `Step two runs. ${huge}.`}))
  assert.match(vast, /w199999\./u)
})

test('PassageDiff splits its passages with the sentenceSplitter given', () => {
  const before = 'One stays. Two goes. Three stays. Four stays.'
  const after = 'One stays. Two went. Three stays. Four stays.'
  assert.match(plain(renderToStaticMarkup(createElement(PassageDiff, {before, after}))), /… 1 sentence unchanged …$/u)
  // One boundary, after "Two goes.": the first two sentences are one, and only "Three stays. Four stays." is counted.
  const atTwo = text => [text.indexOf('Three')]
  assert.equal(
    plain(renderToStaticMarkup(createElement(PassageDiff, {before, after, sentenceSplitter: atTwo, context: 0}))),
    'One stays. Two Removed: goes Added: went. … 1 sentence unchanged …',
  )
})

/** An nlcst parser's class, as `parse-english`'s `ParseEnglish` is, whose only sentence boundary is before "Three". */
class ParseAtThree {
  boundary = 'Three'

  parse(text) {
    const end = text.indexOf(this.boundary)
    const sentence = offset => ({type: 'SentenceNode', children: [], position: {end: {offset}}})
    return {type: 'RootNode', children: [{type: 'ParagraphNode', children: [sentence(end), sentence(text.length)]}]}
  }
}

test("PassageDiff takes an nlcst parser's class through nlcstSplitter, its own or its provider's", () => {
  const before = 'One stays. Two goes. Three stays. Four stays.'
  const after = 'One stays. Two went. Three stays. Four stays.'
  const atThree = 'One stays. Two Removed: goes Added: went. … 1 sentence unchanged …'
  const drawn = element => plain(renderToStaticMarkup(element))
  const diff = props => createElement(PassageDiff, {before, after, context: 0, ...props})
  assert.equal(drawn(diff({sentenceSplitter: nlcstSplitter(ParseAtThree)})), atThree)
  // A provider splits every passage inside it; one without a splitter leaves the one around it.
  const provided = (splitter, child) => createElement(SentenceSplitterProvider, {splitter}, child)
  assert.equal(drawn(provided(nlcstSplitter(ParseAtThree), diff({}))), atThree)
  assert.equal(drawn(provided(nlcstSplitter(ParseAtThree), provided(undefined, diff({})))), atThree)
  // A component's own splitter wins over its provider's.
  const everyPeriod = text => Array.from(text.matchAll(/\. /gu), match => match.index + 1)
  assert.equal(drawn(provided(everyPeriod, diff({sentenceSplitter: nlcstSplitter(ParseAtThree)}))), atThree)
  assert.notEqual(drawn(provided(everyPeriod, diff({}))), atThree)
})

/** What `Prose` draws for text with one code span at its end. */
function plainProse(text) {
  const [words, code] = text.split('\x60')
  return `${words}<code class="pk-code" data-projections-identifier=""><span class="pk-breakable">${code}</span></code>`
}
