import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {createNativeEngine} from '@githubnext/projections-engine/native'
import {comparisonModel, extractionModel, stepEmphasis} from '@githubnext/projections-renderer-kit'
import {isMcpSurface, paneParameterChanges, parameterChanges} from '../node_modules/.cache/test/mcp.js'
import {detailChanges, fieldChanges} from '../node_modules/.cache/test/mcp-fields.js'
import {itemText} from '../node_modules/.cache/test/item-text.js'
import {dataChanges} from '../node_modules/.cache/test/data-changes.js'
import {DataChanges} from '../node_modules/.cache/test/data-changes-view.js'
import {apiFacts, apiNouns} from '../node_modules/.cache/test/summary.js'
import {ApiView} from '../node_modules/.cache/test/view.js'

const noop = () => undefined
const engine = createNativeEngine()
const fixture = name => JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), 'utf8'))
const before = fixture('mcp-before')
const after = fixture('mcp-after')
const byId = (extraction, id) => extraction.entities.find(entity => entity.id === id)

const props = (model, init, {diff = true} = {}) => ({
  init,
  model,
  comparing: model.mode === 'comparison',
  diff: diff && model.mode === 'comparison',
  comparisonMode: diff ? 'diff' : 'side-by-side',
  progress: 1,
  highlighting: 1,
  direction: 1,
  schedule: [],
  rendererName: 'api',
  selectedId: null,
  hoveredId: null,
  emphasis: stepEmphasis([], 1, 1),
  onSelect: noop,
  onOpen: noop,
  reportSteps: noop,
  controls: {},
  declareControls: noop,
  onAction: () => noop,
  options: {},
  viewport: undefined,
  reducedMotion: false,
  locale: 'en',
})

test('an MCP server is known by its metadata, or by declarations that are all what a server lists', () => {
  assert.equal(isMcpSurface({before, after}), true)
  const listed = {protocolVersion: 0, schema: 'api/v0', entities: [byId(after, 'tool:get_note')], relationships: []}
  assert.equal(isMcpSurface({before: listed, after: listed}), true)
  const library = {protocolVersion: 0, schema: 'api/v0', entities: [{id: 'f', kind: 'function', label: 'f', data: {}}], relationships: []}
  assert.equal(isMcpSurface({before: library, after: library}), false)
})

test('a changed declaration states each parameter and each other field it changed, old and new', () => {
  const get = parameterChanges(byId(before, 'tool:get_note'), byId(after, 'tool:get_note'))
  assert.deepEqual(get, [
    {key: 'format', label: 'format: "markdown" | "text"', change: 'added'},
    {key: 'id', label: 'id: string'},
  ])
  const search = parameterChanges(byId(before, 'tool:search_notes'), byId(after, 'tool:search_notes'))
  assert.deepEqual(
    search.filter(item => item.change),
    [{key: 'tag', label: 'tag?: string', change: 'added'}],
  )
  const removed = parameterChanges(
    {
      id: 'x',
      kind: 'tool',
      label: 'x',
      data: {
        contract: {
          signatures: [
            {
              parameters: [
                {name: 'a', type: {text: 'string'}, optional: false},
                {name: 'b', type: {text: 'integer'}, optional: true},
              ],
            },
          ],
        },
      },
    },
    {
      id: 'x',
      kind: 'tool',
      label: 'x',
      data: {contract: {signatures: [{parameters: [{name: 'b', type: {text: 'number'}, optional: true}]}]}},
    },
  )
  assert.deepEqual(removed, [
    {key: 'b', label: 'b?: number', was: 'b?: integer', change: 'modified'},
    {key: 'a', label: 'a: string', change: 'removed'},
  ])
  assert.deepEqual(fieldChanges(byId(before, 'resource:notes://index'), byId(after, 'resource:notes://index')), [
    {key: 'Title', label: 'Title: `Note index`', was: 'Title: none', change: 'modified'},
  ])
  const resource = (size, annotations) => ({id: 'r', kind: 'resource', label: 'r', data: {size, annotations}})
  assert.deepEqual(fieldChanges(resource(10, {priority: 0.5, audience: ['user']}), resource(12, {audience: ['user'], priority: 1})), [
    {key: 'Size', label: 'Size: 12 bytes', was: 'Size: 10 bytes', change: 'modified'},
    {
      key: 'Annotations',
      label: 'Annotations: `audience: ["user"]`, `priority: 1`',
      was: 'Annotations: `audience: ["user"]`, `priority: 0.5`',
      change: 'modified',
    },
  ])
})

test("a held pane lists only its own revision's parameters, and a change states its defaults, constraints and residue", () => {
  const [was, now] = [byId(before, 'tool:get_note'), byId(after, 'tool:get_note')]
  assert.deepEqual(
    paneParameterChanges(was, now, 'before').map(item => item.key),
    ['id'],
  )
  assert.deepEqual(
    paneParameterChanges(was, now, 'after').map(item => item.key),
    ['format', 'id'],
  )
  const search = parameterChanges(byId(before, 'tool:search_notes'), byId(after, 'tool:search_notes'))
  assert.equal(search.find(item => item.key === 'limit').label, 'limit?: integer = 10 (minimum: 1, maximum: 50)')
  const tool = (description, residue, maximum) => ({
    id: 't',
    kind: 'tool',
    label: 't',
    data: {
      inputSchema: {properties: {q: {description}}},
      contract: {
        signatures: [{parameters: [{name: 'q', type: {text: 'string'}, optional: false, attributes: [`maxLength: ${maximum}`]}]}],
        native: {inputResidue: {schema: residue, properties: {q: '{}'}}},
      },
    },
  })
  const changed = tool('Words', '{"additionalProperties":false}', 80)
  assert.deepEqual(
    parameterChanges(tool('Words', '{}', 50), changed).map(item => [item.was, item.label]),
    [['q: string (maxLength: 50)', 'q: string (maxLength: 80)']],
  )
  assert.deepEqual(detailChanges(tool('Text', '{}', 80), changed), [
    {key: 'description:q', label: '`q`: Words', was: '`q`: Text', change: 'modified'},
    {key: 'input-schema', label: 'Input schema: `{"additionalProperties":false}`', was: 'Input schema: none', change: 'modified'},
  ])
  const nested = description => ({
    ...changed,
    data: {
      ...changed.data,
      inputSchema: {properties: {q: {description: 'Words', properties: {tags: {items: {description}}}}}},
    },
  })
  assert.deepEqual(detailChanges(nested('A tag'), nested('A tag, lowercase')), [
    {key: 'description:q.tags[]', label: '`q.tags[]`: A tag, lowercase', was: '`q.tags[]`: A tag', change: 'modified'},
  ])
  const documented = (alternative, result) => ({
    ...changed,
    data: {
      ...changed.data,
      inputSchema: {properties: {q: {description: 'Words', anyOf: [{description: alternative}]}}},
      outputSchema: {properties: {result: {description: result}}},
    },
  })
  assert.deepEqual(detailChanges(documented('Text', 'Rows'), documented('Plain text', 'Matching rows')), [
    {key: 'description:q.anyOf[0]', label: '`q.anyOf[0]`: Plain text', was: '`q.anyOf[0]`: Text', change: 'modified'},
    {key: 'description:output.result', label: '`output.result`: Matching rows', was: '`output.result`: Rows', change: 'modified'},
  ])
})

test("an int64 bound past JavaScript's range reads exactly, as its number, in annotations, list items and the table", async () => {
  const max = {exactNumber: '9223372036854775807'}
  const resource = annotations => ({id: 'r', kind: 'resource', label: 'r', data: {annotations}})
  assert.deepEqual(
    fieldChanges(resource({limit: 50, nested: {'~exactNumber': '1'}}), resource({limit: max, nested: {'~exactNumber': '1'}})),
    [
      {
        key: 'Annotations',
        label: 'Annotations: `limit: 9223372036854775807`, `nested: {"exactNumber":"1"}`',
        was: 'Annotations: `limit: 50`, `nested: {"exactNumber":"1"}`',
        change: 'modified',
      },
    ],
  )
  assert.equal(itemText(max), '9223372036854775807')
  assert.equal(itemText({bound: max, kind: 'maximum'}), '{ bound: 9223372036854775807, kind: "maximum" }')
  assert.equal(itemText({'~exactNumber': '9'}), '{ exactNumber: "9" }')
  // A constant's value is a value, never an object whose `exactNumber` field changed.
  const constant = (value, extra) => ({id: 'c', kind: 'constant', label: 'c', data: {signature: 'const c', contract: {value}, ...extra}})
  assert.deepEqual(dataChanges(constant(5000), constant(max)), [{path: 'contract.value', before: 5000, after: max}])
  // An exact number and its digits as a string read alike, so the string is quoted and the change still shows.
  const drawn = renderToStaticMarkup(
    createElement(DataChanges, {row: {status: 'modified', before: constant(max), after: constant(max.exactNumber)}, emphasis: 1}),
  )
  assert.match(drawn, /<del[^>]*>.*>9223372036854775807<.*<\/del>.*<ins[^>]*>.*>&quot;9223372036854775807&quot;<.*<\/ins>/su)
  // An empty string and a string of two quotes read alike too: both are quoted, the empty one still shown.
  const quotes = renderToStaticMarkup(
    createElement(DataChanges, {row: {status: 'modified', before: constant(''), after: constant('""')}, emphasis: 1}),
  )
  assert.match(quotes, /<del[^>]*>.*>&quot;&quot;<.*<\/del>.*<ins[^>]*>.*>&quot;\\&quot;\\&quot;&quot;<.*<\/ins>/su)
  assert.deepEqual(dataChanges(constant(1, {meta: {'~exactNumber': {a: 1}}}), constant(1, {meta: {'~exactNumber': {a: 2}}})), [
    {path: 'meta.exactNumber.a', before: 1, after: 2},
  ])
  const bounded = fixture('mcp-int64-after')
  const model = comparisonModel(after, bounded, await engine.compare(after, bounded))
  const markup = renderToStaticMarkup(
    createElement(ApiView, props(model, {mode: 'comparison', before: after, after: bounded, comparison: {}})),
  )
  assert.match(markup, /data-entity-id="tool:search_notes"[^>]*data-change="modified"/u)
  assert.match(markup, /maximum: 9223372036854775807/u)
  assert.doesNotMatch(markup, /exactNumber|9223372036854776000/u)
})

test('an MCP surface is a table per kind, each row its status in its heading and its estimated tokens', async () => {
  const model = comparisonModel(before, after, await engine.compare(before, after))
  const markup = renderToStaticMarkup(createElement(ApiView, props(model, {mode: 'comparison', before, after, comparison: {}})))
  for (const title of ['Tools', 'Prompts', 'Resources', 'Resource templates']) assert.ok(markup.includes(`title="${title}"`), title)
  assert.match(markup, />Estimated tokens</u)
  assert.doesNotMatch(markup, /likely range/iu)
  // No Change column: each row's status is its heading's.
  assert.doesNotMatch(markup, />Change</u)
  assert.match(markup, /data-entity-id="tool:get_note"[^>]*data-change="modified"[^>]*><div role="rowheader"[^>]*data-status="heading"/u)
  // Changes inline: an added input, and a word diff of the description.
  assert.match(markup, /<ins [^>]*data-change="added"[^>]*>(?:<[^>]+>|Added: |\u2060)*<span class="pk-breakable">format: /u)
  assert.match(markup, /newest first/u)
  // One revision lists without change marks.
  const one = renderToStaticMarkup(
    createElement(ApiView, props(extractionModel(after), {mode: 'extraction', extraction: after}, {diff: false})),
  )
  assert.match(one, /data-entity-id="tool:create_note"/u)
  assert.doesNotMatch(one, /data-entity-id="tool:list_tags"/u)
})

test('the summary bar counts each kind by its own noun and the estimated tokens of every definition', () => {
  assert.deepEqual(apiNouns('tool', 'entities'), {singular: 'tool', plural: 'tools'})
  assert.deepEqual(apiNouns('resource-template', 'entities'), {singular: 'resource template', plural: 'resource templates'})
  assert.deepEqual(apiNouns('function', 'entities'), {singular: 'declaration', plural: 'declarations'})
  const total = extraction => extraction.entities.reduce((sum, entity) => sum + entity.data.tokens.estimate, 0)
  const [tokens] = apiFacts({init: {mode: 'comparison', before, after, comparison: {}}})
  assert.equal(tokens.id, 'tokens')
  assert.equal(tokens.count, total(after))
  assert.match(tokens.description, /token estimator 1 \(typical\)/u)
  // The fixture's server grows: a new tool's definition outweighs the removed one's.
  assert.equal(tokens.added, total(after) - total(before))
})
