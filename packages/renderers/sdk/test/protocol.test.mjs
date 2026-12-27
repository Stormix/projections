import {test} from 'node:test'
import assert from 'node:assert/strict'
import {
  acceptsExtraction,
  annotationTones,
  describeAccepts,
  defaultComparisonModes,
  isComparisonReview,
  parseComparisonModes,
  parseHostMessage,
  parseDeclaredNouns,
  parseRendererManifest,
  supportedComparisonModes,
  parseRendererMessage,
  parseSummaryItems,
  readRendererFragment,
  rendererFragment,
  rendererLimits,
} from '../dist/protocol.js'
import {RendererConnectionError, afterPaint, connectRenderer} from '../dist/client.js'
import {dispatch} from '../dist/client/host-messages.js'
import {refusal} from '../dist/react.js'
import {reviewSentence} from '../dist/presentation.js'

const noop = () => undefined

const channel = 'abcdefghijklmnop0123'
const hostOrigin = 'https://host.example'
const envelope = (message, overrides = {}) => ({projections: 0, channel, ...message, ...overrides})
const environment = {theme: {colorMode: 'dark', tokens: {'color-fg': '#fff'}}, reducedMotion: true, locale: 'en-US'}
const extraction = {protocolVersion: 0, schema: 'graph/v0', entities: [], relationships: []}

test('parseRendererMessage accepts every valid renderer message', () => {
  const valid = [
    {type: 'ready', capabilities: {changeHighlighting: 'supported'}},
    {type: 'ready', capabilities: {changeHighlighting: 'none', toggleableRelationships: true, ownTimeline: false}},
    {type: 'rendered', progress: 0},
    {type: 'rendered', progress: 1},
    {type: 'select', id: 'entity:a'},
    {type: 'select', id: null},
    {type: 'height', px: 0},
    {type: 'height', px: 640},
    {type: 'aspect', ratio: 4.5},
    {type: 'aspect', ratio: 0.25},
    {type: 'width', px: 640},
    {type: 'width', px: rendererLimits.maxWidth},
    {type: 'steps', ends: []},
    {type: 'steps', ends: [0.25, 0.5, 1]},
    {type: 'steps', ends: [0.25, 0.5], slots: 3.5},
    {type: 'open', path: 'src/index.ts'},
    {type: 'open', path: 'src/index.ts', line: 12},
    {type: 'error', message: 'Broken'},
  ]
  for (const message of valid) assert.deepEqual(parseRendererMessage(envelope(message), channel), message, JSON.stringify(message))
})

test('parseRendererMessage rejects foreign envelopes and malformed messages', () => {
  const rendered = {type: 'rendered', progress: 0.5}
  assert.ok(parseRendererMessage(envelope(rendered), channel))
  assert.equal(parseRendererMessage(envelope(rendered), 'zyxwvutsrqponmlk9876'), undefined, 'wrong channel')
  assert.equal(parseRendererMessage(envelope(rendered, {projections: 2}), channel), undefined, 'wrong protocol tag')
  assert.equal(parseRendererMessage({channel, ...rendered}, channel), undefined, 'missing protocol tag')
  for (const value of [null, undefined, 'ready', 1, [], {}]) assert.equal(parseRendererMessage(value, channel), undefined)
  const invalid = [
    {type: 'unknown'},
    {type: 'rendered', progress: 0.5, extra: true},
    {type: 'rendered', progress: -0.01},
    {type: 'rendered', progress: 1.01},
    {type: 'rendered', progress: Number.NaN},
    {type: 'rendered', progress: '0.5'},
    {type: 'select', id: ''},
    {type: 'select', id: 'x'.repeat(rendererLimits.textLength + 1)},
    {type: 'select', id: 3},
    {type: 'select'},
    {type: 'height', px: -1},
    {type: 'aspect', ratio: 0},
    {type: 'aspect', ratio: 1000},
    {type: 'aspect', ratio: '2'},
    {type: 'width', px: 0},
    {type: 'width', px: rendererLimits.maxWidth + 1},
    {type: 'width', px: '640'},
    {type: 'height', px: Number.POSITIVE_INFINITY},
    {type: 'steps', ends: [0.5, 0.5]},
    {type: 'steps', ends: [0.6, 0.4]},
    {type: 'steps', ends: [0.5, 1.5]},
    {type: 'steps', ends: Array.from({length: rendererLimits.steps + 1}, (_, index) => (index + 1) / (rendererLimits.steps + 1))},
    {type: 'steps', ends: 'all'},
    {type: 'steps', ends: [0.5], slots: -1},
    {type: 'steps', ends: [0.5], slots: '2'},
    {type: 'open', path: ''},
    {type: 'open', path: 'x'.repeat(rendererLimits.textLength + 1)},
    {type: 'open', path: 'a.ts', line: 0},
    {type: 'open', path: 'a.ts', line: 1.5},
    {type: 'error', message: 7},
    {type: 'ready'},
    {type: 'ready', capabilities: {}},
    {type: 'ready', capabilities: {changeHighlighting: 'partial'}},
    {type: 'ready', capabilities: {changeHighlighting: 'none', ownTimeline: 'yes'}},
    {type: 'ready', capabilities: {changeHighlighting: 'none', network: true}},
    {type: 'ready', capabilities: {changeHighlighting: 'none'}, extra: 1},
  ]
  for (const message of invalid) {
    assert.equal(parseRendererMessage(envelope(message), channel), undefined, JSON.stringify(message).slice(0, 120))
  }
})

test('parseRendererMessage truncates oversized error text instead of forwarding it', () => {
  const parsed = parseRendererMessage(envelope({type: 'error', message: 'e'.repeat(rendererLimits.textLength * 2)}), channel)
  assert.equal(parsed.message.length, rendererLimits.textLength)
})

test('parseRendererMessage validates hover, anchor and viewport strictly', () => {
  const max = rendererLimits.maxCoordinate
  const valid = [
    {type: 'ready', capabilities: {changeHighlighting: 'supported', hover: true, anchors: true, scrollSync: true}},
    {type: 'ready', capabilities: {changeHighlighting: 'none', hover: false, anchors: false, scrollSync: false}},
    {type: 'hover', id: 'entity:a'},
    {type: 'hover', id: null},
    {type: 'anchor', id: 'entity:a', rect: {x: 10.5, y: -20, width: 120, height: 40}},
    {type: 'anchor', id: 'entity:a', rect: {x: -max, y: max, width: 0, height: 0}},
    {type: 'anchor', id: 'entity:a', rect: null},
    {type: 'viewport', x: 0, y: 0},
    {type: 'viewport', x: 120, y: 48.5, key: 'graph'},
    {type: 'viewport', x: max, y: 0, key: 'div:0>section:2'},
  ]
  for (const message of valid) assert.deepEqual(parseRendererMessage(envelope(message), channel), message, JSON.stringify(message))
  const rect = {x: 0, y: 0, width: 10, height: 10}
  const invalid = [
    {type: 'ready', capabilities: {changeHighlighting: 'none', hover: 'yes'}},
    {type: 'ready', capabilities: {changeHighlighting: 'none', anchors: 1}},
    {type: 'ready', capabilities: {changeHighlighting: 'none', scrollSync: null}},
    {type: 'hover', id: ''},
    {type: 'hover', id: 7},
    {type: 'hover'},
    {type: 'hover', id: 'x'.repeat(rendererLimits.textLength + 1)},
    {type: 'hover', id: 'a', extra: true},
    {type: 'anchor', id: '', rect},
    {type: 'anchor', id: null, rect},
    {type: 'anchor', id: 'x'.repeat(rendererLimits.textLength + 1), rect},
    {type: 'anchor', id: 'a'},
    {type: 'anchor', id: 'a', rect, extra: true},
    {type: 'anchor', id: 'a', rect: {...rect, width: -1}},
    {type: 'anchor', id: 'a', rect: {...rect, height: -0.5}},
    {type: 'anchor', id: 'a', rect: {...rect, depth: 1}},
    {type: 'anchor', id: 'a', rect: {x: 0, y: 0, width: 10}},
    {type: 'anchor', id: 'a', rect: {...rect, x: Number.NaN}},
    {type: 'anchor', id: 'a', rect: {...rect, y: Number.POSITIVE_INFINITY}},
    {type: 'anchor', id: 'a', rect: {...rect, x: max + 1}},
    {type: 'anchor', id: 'a', rect: {...rect, y: -max - 1}},
    {type: 'anchor', id: 'a', rect: {...rect, width: max * 2}},
    {type: 'anchor', id: 'a', rect: {...rect, x: '1'}},
    {type: 'anchor', id: 'a', rect: [0, 0, 10, 10]},
    {type: 'anchor', id: 'a', rect: 'top'},
    {type: 'viewport', x: -1, y: 0},
    {type: 'viewport', x: 0, y: -0.5},
    {type: 'viewport', x: max + 1, y: 0},
    {type: 'viewport', x: Number.NaN, y: 0},
    {type: 'viewport', x: 0},
    {type: 'viewport', x: 0, y: 0, key: ''},
    {type: 'viewport', x: 0, y: 0, key: 3},
    {type: 'viewport', x: 0, y: 0, key: 'a"]'},
    {type: 'viewport', x: 0, y: 0, key: 'x'.repeat(257)},
    {type: 'viewport', x: 0, y: 0, key: null},
    {type: 'viewport', x: 0, y: 0, width: 10},
  ]
  for (const message of invalid) {
    assert.equal(parseRendererMessage(envelope(message), channel), undefined, JSON.stringify(message).slice(0, 120))
  }
})

test("parseHostMessage keeps the filter's Changes scope apart from its matches, and older hosts' filters without it", () => {
  const filter = {type: 'filter', query: '', changesOnly: true, ids: ['a']}
  assert.deepEqual(parseHostMessage(envelope(filter), channel), filter)
  assert.deepEqual(parseHostMessage(envelope({...filter, scope: ['a', 'b']}), channel), {...filter, scope: ['a', 'b']})
  assert.deepEqual(parseHostMessage(envelope({...filter, scope: null}), channel), {...filter, scope: null})
  for (const scope of [4, ['a', 4], Array.from({length: rendererLimits.filterIds + 1}, (_, index) => `${index}`)]) {
    assert.equal(parseHostMessage(envelope({...filter, scope}), channel), undefined, String(scope).slice(0, 20))
  }
})

test('parseHostMessage validates hover and scroll', () => {
  assert.deepEqual(parseHostMessage(envelope({type: 'hover', id: 'entity:a'}), channel), {type: 'hover', id: 'entity:a'})
  assert.deepEqual(parseHostMessage(envelope({type: 'hover', id: null}), channel), {type: 'hover', id: null})
  for (const id of [undefined, 4, {}, ['a']]) assert.equal(parseHostMessage(envelope({type: 'hover', id}), channel), undefined, String(id))
  assert.deepEqual(parseHostMessage(envelope({type: 'scroll', x: 0, y: 12.5}), channel), {type: 'scroll', x: 0, y: 12.5})
  assert.deepEqual(parseHostMessage(envelope({type: 'scroll', x: 40, y: 0, key: 'graph'}), channel), {
    type: 'scroll',
    x: 40,
    y: 0,
    key: 'graph',
  })
  for (const invalid of [
    {x: -1, y: 0},
    {x: 0, y: -1},
    {x: rendererLimits.maxCoordinate + 1, y: 0},
    {x: Number.POSITIVE_INFINITY, y: 0},
    {x: 0},
    {x: 0, y: 0, key: ''},
    {x: 0, y: 0, key: 'a"]'},
    {x: 0, y: 0, key: 7},
    {x: 0, y: 0, behavior: 'smooth'},
  ]) {
    assert.equal(parseHostMessage(envelope({type: 'scroll', ...invalid}), channel), undefined, JSON.stringify(invalid))
  }
  assert.equal(parseHostMessage(envelope({type: 'hover', id: 'a'}), 'zyxwvutsrqponmlk9876'), undefined)
})

test('parseHostMessage validates structure and envelope', () => {
  const init = {type: 'init', mode: 'extraction', extraction, projection: {id: 'p', title: 'P', renderer: 'graph'}, ...environment}
  assert.deepEqual(parseHostMessage(envelope(init), channel), init, 'init drops the envelope fields')
  const comparison = {
    type: 'init',
    mode: 'comparison',
    before: extraction,
    after: extraction,
    comparison: {protocolVersion: 0, changes: [], steps: []},
    projection: {id: 'p', title: 'P', renderer: 'graph'},
    ...environment,
  }
  assert.equal(parseHostMessage(envelope(comparison), channel).mode, 'comparison')
  assert.equal(parseHostMessage(envelope({...init, mode: 'comparison'}), channel), undefined)
  assert.equal(parseHostMessage(envelope({...init, theme: {colorMode: 'sepia', tokens: {}}}), channel), undefined)
  assert.equal(parseHostMessage(envelope({...init, projection: {id: 'p'}}), channel), undefined)
  // The definition's kind presentation: well-formed entries pass, malformed ones are dropped, never the document.
  const kinds = {
    secret: {color: 'danger', noun: {singular: 'secret key', plural: 'secret keys'}},
    hidden: {color: 'teal'},
    route: {icon: 'square-terminal'},
    badIcon: {icon: 'https://example.org'},
    odd: {color: '#ff0000'},
    blank: {noun: {singular: ' ', plural: 'x'}},
    // A field's phrase passes as declared; a blank or overlong one, or a field without one, is dropped.
    dependencies: {fields: {version: {phrase: 'requires'}, resolved: {}, range: {phrase: ' '}, pin: {phrase: '𝑥'.repeat(65)}}},
    'depends-on': {fields: {version: {phrase: '𝑥'.repeat(64)}}},
    // Parsed from JSON, as a host's message is: a field named `__proto__` is an own field like any other.
    proto: JSON.parse('{"fields": {"__proto__": {"phrase": "requires"}}}'),
  }
  assert.deepEqual(parseHostMessage(envelope({...init, projection: {...init.projection, kinds}}), channel).projection, {
    ...init.projection,
    kinds: {
      secret: kinds.secret,
      hidden: kinds.hidden,
      route: kinds.route,
      dependencies: {fields: {version: {phrase: 'requires'}}},
      'depends-on': kinds['depends-on'],
      proto: {fields: JSON.parse('{"__proto__": {"phrase": "requires"}}')},
    },
  })
  const proto = parseHostMessage(envelope({...init, projection: {...init.projection, kinds}}), channel).projection.kinds.proto.fields
  assert.ok(Object.hasOwn(proto, '__proto__'))
  assert.deepEqual(
    parseHostMessage(envelope({...init, projection: {...init.projection, kinds: 'red'}}), channel).projection,
    init.projection,
  )
  // The definition's noun (`presentation.noun`) passes when both its words do, and is dropped otherwise.
  const noun = {singular: 'workflow', plural: 'workflows'}
  assert.deepEqual(parseHostMessage(envelope({...init, projection: {...init.projection, noun}}), channel).projection, {
    ...init.projection,
    noun,
  })
  // Its limit is in characters, as the definition schema's: 64 astral characters are 128 UTF-16 units.
  const astral = {singular: '𝒲'.repeat(64), plural: '𝒲'.repeat(64)}
  assert.deepEqual(parseHostMessage(envelope({...init, projection: {...init.projection, noun: astral}}), channel).projection.noun, astral)
  for (const malformed of [
    {singular: 'workflow'},
    {singular: ' ', plural: 'workflows'},
    'workflow',
    {singular: 'w'.repeat(65), plural: 'w'},
  ]) {
    assert.deepEqual(
      parseHostMessage(envelope({...init, projection: {...init.projection, noun: malformed}}), channel).projection,
      init.projection,
    )
  }

  // A focus for the opening view: changes or everything, one item, fitted whatever its text size.
  const focused = {...init, focus: {on: 'changes', id: 'service:api', fit: true}}
  assert.deepEqual(parseHostMessage(envelope(focused), channel), focused)
  for (const focus of [{on: 'middle'}, {id: 7}, {fit: 'yes'}, {on: 'all', zoom: 2}, 'changes']) {
    assert.equal(parseHostMessage(envelope({...init, focus}), channel), undefined, JSON.stringify(focus))
  }
  assert.deepEqual(parseHostMessage(envelope({type: 'progress', progress: 0.5, highlighting: 1, direction: -1}), channel), {
    type: 'progress',
    progress: 0.5,
    highlighting: 1,
    direction: -1,
  })
  assert.equal(parseHostMessage(envelope({type: 'progress', progress: 0.5, highlighting: 1, direction: 0}), channel), undefined)
  assert.deepEqual(parseHostMessage(envelope({type: 'select', id: null}), channel), {type: 'select', id: null})
  assert.equal(parseHostMessage(envelope({type: 'select', id: 4}), channel), undefined)
  const metrics = [{field: '/data/lines', unit: 'lines'}]
  assert.deepEqual(parseHostMessage(envelope({type: 'options', options: {showRelationships: false, metrics}}), channel), {
    type: 'options',
    options: {showRelationships: false, metrics},
  })
  assert.deepEqual(parseHostMessage(envelope({type: 'viewport', width: 800, height: 600}), channel), {
    type: 'viewport',
    width: 800,
    height: 600,
  })
  assert.deepEqual(parseHostMessage(envelope({type: 'environment', ...environment}), channel), {type: 'environment', ...environment})
  // A held pane of side by side or swipe says which; anything else is refused.
  for (const pane of ['before', 'after']) {
    assert.deepEqual(parseHostMessage(envelope({type: 'environment', ...environment, pane}), channel), {
      type: 'environment',
      ...environment,
      pane,
    })
  }
  assert.equal(parseHostMessage(envelope({type: 'environment', ...environment, pane: 'main'}), channel), undefined)
  // How the host sizes the frame, when it says; anything else is refused, in an environment update and in init.
  for (const sizing of ['content', 'fill']) {
    assert.deepEqual(parseHostMessage(envelope({type: 'environment', ...environment, sizing}), channel), {
      type: 'environment',
      ...environment,
      sizing,
    })
  }
  assert.equal(parseHostMessage(envelope({type: 'environment', ...environment, sizing: 'auto'}), channel), undefined)
  // The renderer's handler receives it too, so a content-sized frame stays one after a later environment.
  let handled
  dispatch({environment: message => (handled = message)}, {type: 'environment', ...environment, sizing: 'content'})
  assert.equal(handled.sizing, 'content')
  const sized = {
    type: 'init',
    mode: 'extraction',
    extraction: {protocolVersion: 0, entities: [], relationships: []},
    projection: {id: 'p', title: 'P', renderer: 'graph'},
    ...environment,
  }
  assert.equal(parseHostMessage(envelope({...sized, sizing: 'content'}), channel)?.sizing, 'content')
  assert.equal(parseHostMessage(envelope({...sized, sizing: 'auto'}), channel), undefined)
  // A view where nothing can be selected says so, in an environment update and in init; anything but a boolean is refused.
  assert.deepEqual(parseHostMessage(envelope({type: 'environment', ...environment, selectable: false}), channel), {
    type: 'environment',
    ...environment,
    selectable: false,
  })
  assert.equal(parseHostMessage(envelope({type: 'environment', ...environment, selectable: 'no'}), channel), undefined)
  dispatch({environment: message => (handled = message)}, {type: 'environment', ...environment, selectable: false})
  assert.equal(handled.selectable, false)
  assert.equal(parseHostMessage(envelope({...sized, selectable: false}), channel)?.selectable, false)
  assert.equal(parseHostMessage(envelope({...sized, selectable: 0}), channel), undefined)
  // So does a frame drawn as a static image or recording; a medium the protocol doesn't name is refused.
  assert.equal(parseHostMessage(envelope({type: 'environment', ...environment, medium: 'static'}), channel)?.medium, 'static')
  assert.equal(parseHostMessage(envelope({...sized, medium: 'static'}), channel)?.medium, 'static')
  assert.equal(parseHostMessage(envelope({...sized, medium: 'interactive'}), channel)?.medium, 'interactive')
  assert.equal(parseHostMessage(envelope({...sized, medium: 'print'}), channel), undefined)
  assert.equal(parseHostMessage(envelope({type: 'environment', ...environment, medium: true}), channel), undefined)
  dispatch({environment: message => (handled = message)}, {type: 'environment', ...environment, medium: 'static'})
  assert.equal(handled.medium, 'static')
  assert.equal(
    parseHostMessage(envelope({type: 'progress', progress: 1, highlighting: 0, direction: 1}), 'zyxwvutsrqponmlk9876'),
    undefined,
  )
  assert.equal(parseHostMessage(envelope({type: 'reload'}), channel), undefined)
})

test('renderer fragments round-trip and reject short or missing channels', () => {
  const fragment = rendererFragment(channel, hostOrigin)
  assert.ok(fragment.startsWith('#'))
  assert.deepEqual(readRendererFragment(fragment), {channel, hostOrigin})
  assert.deepEqual(readRendererFragment(fragment.slice(1)), {channel, hostOrigin})
  assert.equal(readRendererFragment(rendererFragment('short', hostOrigin)), undefined)
  // The host's color mode lets the document match the host before init; unknown values are ignored.
  assert.deepEqual(readRendererFragment(rendererFragment(channel, hostOrigin, 'dark')), {channel, hostOrigin, colorMode: 'dark'})
  assert.deepEqual(readRendererFragment(`${fragment}&color=sepia`), {channel, hostOrigin})
  assert.equal(readRendererFragment(rendererFragment('has spaces in the channel', hostOrigin)), undefined)
  assert.equal(readRendererFragment(rendererFragment('x'.repeat(129), hostOrigin)), undefined)
  assert.equal(readRendererFragment(`#channel=${channel}`), undefined)
  assert.equal(readRendererFragment(''), undefined)
})

test('a manifest declares nouns by kind or by collection and kind, each a noun or false', () => {
  const nouns = {
    service: {singular: 'service', plural: 'services'},
    'entities:index': {singular: 'index', plural: 'indexes', summary: false},
    'relationships:contains': false,
    triggers: {singular: 'triggered job', plural: 'triggered jobs', parent: 'job'},
    'relationships:precedes': {singular: 'need', plural: 'needs', parent: false},
  }
  const manifest = {format: 'projections.renderer', version: 0, name: 'basic', title: 'Basic', handles: [], nouns}
  assert.deepEqual(parseRendererManifest(manifest).nouns, nouns)
  assert.deepEqual(parseDeclaredNouns(nouns), nouns)
  assert.equal(parseDeclaredNouns([]), undefined)
  // Words are at most 64 characters counted as code points, as the manifest schema counts them.
  assert.ok(parseDeclaredNouns({star: {singular: '🧭'.repeat(64), plural: '🧭'.repeat(64)}}))
  assert.equal(parseDeclaredNouns({star: {singular: '🧭'.repeat(65), plural: 'stars'}}), undefined)
  // A parent is a kind as a key names one, or false.
  for (const parent of [true, '', 'x'.repeat(257), 3]) {
    assert.equal(parseDeclaredNouns({job: {singular: 'job', plural: 'jobs', parent}}), undefined)
  }
  // A kind named `__proto__` is an entry like any other, never the result's prototype.
  const proto = parseRendererManifest(
    JSON.parse('{"format": "projections.renderer", "version": 0, "name": "p", "title": "P", "handles": [], "nouns": {"__proto__": false}}'),
  ).nouns
  assert.deepEqual(Object.entries(proto), [['__proto__', false]])
})

test('parseRendererManifest validates bundle manifests', () => {
  const manifest = {format: 'projections.renderer', version: 0, name: 'basic', title: 'Basic', handles: ['graph', 'dag']}
  assert.deepEqual(parseRendererManifest(manifest), manifest)
  assert.notEqual(parseRendererManifest(manifest).handles, manifest.handles)
  // 200 characters, though 400 UTF-16 code units: the limit counts code points, as JSON Schema's maxLength does.
  assert.equal(parseRendererManifest({...manifest, title: '🧭'.repeat(200)}).title.length, 400)
  // The built-in renderers it nests, by name or a name one handles.
  assert.deepEqual(parseRendererManifest({...manifest, nests: ['graph', 'dag']}).nests, ['graph', 'dag'])
  for (const invalid of [
    {...manifest, nests: []},
    {...manifest, nests: ['graph', 'graph']},
    {...manifest, nests: ['Graph']},
    {...manifest, nests: ['a/b']},
    {...manifest, nests: Array.from({length: 33}, (_, i) => `r${i}`)},
    {...manifest, title: '🧭'.repeat(201)},
    null,
    [],
    {...manifest, format: 'other'},
    {...manifest, version: 1},
    {...manifest, extra: true},
    {...manifest, name: 'Basic'},
    {...manifest, name: '../basic'},
    {...manifest, name: ''},
    {...manifest, title: ' '},
    {...manifest, title: 'x'.repeat(201)},
    {...manifest, handles: 'graph'},
    {...manifest, handles: ['Graph']},
    {...manifest, handles: Array.from({length: 101}, (_, i) => `h${i}`)},
    {...manifest, nouns: {service: {singular: 'service'}}},
    {...manifest, nouns: {service: {singular: 'service', plural: ' '}}},
    {...manifest, nouns: {service: {singular: 'service', plural: 'services', summary: true}}},
    {...manifest, nouns: {service: {singular: 'service', plural: 'services', article: 'a'}}},
    {...manifest, nouns: {service: true}},
    {...manifest, nouns: {'': false}},
    {...manifest, nouns: Object.fromEntries(Array.from({length: 257}, (_, i) => [`k${i}`, false]))},
  ]) {
    assert.throws(() => parseRendererManifest(invalid), Error, JSON.stringify(invalid)?.slice(0, 80))
  }
})

test('manifests declare the extractions they accept: domain schemas, each with an optional vocabulary', () => {
  const manifest = {
    format: 'projections.renderer',
    version: 0,
    name: 'di',
    title: 'DI',
    handles: ['di'],
    accepts: [{schema: 'architecture/v0', vocabulary: 'dependency-injection/v0'}, {schema: 'graph/v0'}],
  }
  assert.deepEqual(parseRendererManifest(manifest), manifest)
  for (const accepts of [
    [],
    'graph/v0',
    [{schema: 'nodes/v0'}],
    [{schema: 'graph/v0', vocabulary: 'unknown/v0'}],
    [{schema: 'graph/v0'}, {schema: 'graph/v0'}],
    [{schema: 'graph/v0', extra: true}],
  ]) {
    assert.throws(() => parseRendererManifest({...manifest, accepts}), /accepts/u, JSON.stringify(accepts))
  }
  const di = manifest.accepts
  assert.equal(acceptsExtraction(undefined, {schema: 'metrics/v0'}), true)
  assert.equal(acceptsExtraction(di, {schema: 'graph/v0', vocabularies: ['infrastructure/v0']}), true)
  assert.equal(acceptsExtraction(di, {schema: 'architecture/v0', vocabularies: ['dependency-injection/v0']}), true)
  assert.equal(acceptsExtraction(di, {schema: 'architecture/v0'}), false)
  assert.equal(acceptsExtraction(di, {schema: 'architecture/v0', vocabularies: ['runtime-policy/v0']}), false)
  assert.equal(describeAccepts(di), '`architecture/v0` with `dependency-injection/v0` or `graph/v0`')
  assert.equal(describeAccepts([{schema: 'database/v0'}]), '`database/v0`')
})

test('init fills missing data, as the engine normalizes it; a renderer refuses an extraction it does not accept', () => {
  const raw = {
    ...extraction,
    entities: [{id: 'a', kind: 'k', label: 'a'}],
    relationships: [{id: 'r', kind: 'k', from: 'a', to: 'a', data: {x: 1}}],
  }
  const init = {type: 'init', mode: 'extraction', extraction: raw, projection: {id: 'p', title: 'P', renderer: 'graph'}, ...environment}
  const parsed = parseHostMessage(envelope(init), channel)
  assert.deepEqual(parsed.extraction.entities[0].data, {})
  assert.deepEqual(parsed.extraction.relationships[0].data, {x: 1})
  assert.equal(raw.entities[0].data, undefined, 'the message is not mutated')
  const compared = parseHostMessage(
    envelope({...init, mode: 'comparison', before: raw, after: raw, comparison: {protocolVersion: 0, changes: [], steps: []}}),
    channel,
  )
  assert.deepEqual([compared.before.entities[0].data, compared.after.entities[0].data], [{}, {}])
  assert.equal(refusal(undefined, parsed), undefined)
  assert.equal(refusal([{schema: 'graph/v0'}], parsed), undefined)
  assert.equal(refusal([{schema: 'database/v0'}], parsed), 'This renderer presents `database/v0`; this extraction is `graph/v0`.')
  const vocabulary = {...compared, after: {...compared.after, schema: 'architecture/v0', vocabularies: ['infrastructure/v0']}}
  assert.equal(
    refusal([{schema: 'graph/v0'}], vocabulary),
    'This renderer presents `graph/v0`; this extraction is `architecture/v0` with `infrastructure/v0`.',
  )
})

test('comparison modes: declarations, manifests and diff-mode init', () => {
  assert.deepEqual(parseComparisonModes(['diff', 'side-by-side']), ['diff', 'side-by-side'])
  for (const invalid of [[], ['diff', 'diff'], ['morph'], 'diff', null, ['animated', 'side-by-side', 'swipe', 'diff', 'animated']]) {
    assert.equal(parseComparisonModes(invalid), undefined, JSON.stringify(invalid))
  }
  assert.deepEqual(supportedComparisonModes(undefined), defaultComparisonModes)
  assert.deepEqual(supportedComparisonModes({comparisonModes: ['diff']}), ['diff'])
  const ready = capabilities => parseRendererMessage(envelope({type: 'ready', capabilities}), channel)
  assert.deepEqual(ready({changeHighlighting: 'supported', comparisonModes: ['diff', 'side-by-side']}), {
    type: 'ready',
    capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff', 'side-by-side']},
  })
  for (const comparisonModes of [[], ['diff', 'diff'], ['morph'], 'diff']) {
    assert.equal(ready({changeHighlighting: 'supported', comparisonModes}), undefined)
  }
  assert.deepEqual(ready({changeHighlighting: 'supported', pace: {stepMs: 1800}}), {
    type: 'ready',
    capabilities: {changeHighlighting: 'supported', pace: {stepMs: 1800}},
  })
  for (const pace of [
    {stepMs: 299},
    {stepMs: 5001},
    {stepMs: 1800.5},
    {stepMs: '1800'},
    {stepMs: 1800, easing: 'slow'},
    {},
    [1800],
    1800,
    null,
  ]) {
    assert.equal(ready({changeHighlighting: 'supported', pace}), undefined, JSON.stringify(pace))
  }
  const manifest = {format: 'projections.renderer', version: 0, name: 'plan', title: 'Plan', handles: [], comparisonModes: ['diff']}
  assert.deepEqual(parseRendererManifest(manifest), manifest)
  assert.throws(() => parseRendererManifest({...manifest, comparisonModes: ['diff', 'diff']}))
  const init = {
    type: 'init',
    ...environment,
    projection: {id: 'p', title: 'P', renderer: 'plan'},
    mode: 'comparison',
    before: extraction,
    after: extraction,
    comparison: {protocolVersion: 0, changes: [], steps: []},
  }
  assert.equal(parseHostMessage(envelope({...init, comparisonMode: 'diff'}), channel)?.comparisonMode, 'diff')
  assert.equal(parseHostMessage(envelope(init), channel)?.comparisonMode, undefined)
  assert.equal(parseHostMessage(envelope({...init, comparisonMode: 'morph'}), channel), undefined)
})

test("a comparison init carries the engine's review, which reviewSentence words; a malformed one refuses the init", () => {
  const init = {
    type: 'init',
    ...environment,
    projection: {id: 'p', title: 'P', renderer: 'plan'},
    mode: 'comparison',
    before: extraction,
    after: extraction,
    comparison: {protocolVersion: 0, changes: [], steps: []},
  }
  const review = {status: 'changed', reviewable: 1, content: 0, identity: 1, variation: 2}
  assert.deepEqual(parseHostMessage(envelope({...init, review}), channel)?.review, review)
  assert.equal(parseHostMessage(envelope(init), channel)?.review, undefined)
  for (const malformed of [
    {...review, status: 'unchanged'},
    {status: 'unchanged', reviewable: 0, content: 0, identity: 0, variation: -1},
    {...review, reviewable: 1.5},
    {status: 'changed', reviewable: 1},
    'changed',
  ]) {
    assert.equal(isComparisonReview(malformed), false, JSON.stringify(malformed))
    assert.equal(parseHostMessage(envelope({...init, review: malformed}), channel), undefined, JSON.stringify(malformed))
  }
  // Expected variation alone is no change; an identity change is one.
  assert.equal(reviewSentence({status: 'unchanged', reviewable: 0, content: 0, identity: 0, variation: 2}), 'No changes')
  assert.equal(reviewSentence(review), '1 change')
  assert.equal(reviewSentence({status: 'changed', reviewable: 1234, content: 1234, identity: 0, variation: 0}), '1,234 changes')
})

function fakeWindow(hash = rendererFragment(channel, hostOrigin)) {
  const posted = []
  const listeners = new Set()
  const parent = {postMessage: (data, target) => posted.push({data, target})}
  const timers = new Map()
  let nextTimer = 1
  const view = {
    location: {hash},
    parent,
    setTimeout: callback => {
      const id = nextTimer++
      timers.set(id, callback)
      return id
    },
    clearTimeout: id => timers.delete(id),
    addEventListener: (type, listener) => {
      if (type === 'message') listeners.add(listener)
    },
    removeEventListener: (type, listener) => {
      if (type === 'message') listeners.delete(listener)
    },
  }
  const deliver = (data, {source = parent, origin = hostOrigin} = {}) => {
    for (const listener of listeners) listener({data, source, origin})
  }
  const expire = () => {
    for (const [id, callback] of Array.from(timers)) {
      timers.delete(id)
      callback()
    }
  }
  return {view, parent, posted, listeners, deliver, expire}
}

test('connectRenderer posts ready once the bundled fonts the document declares have loaded', async () => {
  const fake = fakeWindow()
  let loaded
  const face = (family, status) => ({
    family,
    status,
    load: () =>
      status === 'unloaded'
        ? new Promise(resolve => {
            loaded = resolve
          })
        : Promise.resolve(),
  })
  const faces = [face('"Projector Sans"', 'unloaded'), face('Projector Mono', 'loaded'), face('Inter', 'unloaded')]
  fake.view.document = {fonts: {forEach: callback => faces.forEach(callback)}}
  const capabilities = {changeHighlighting: 'supported'}
  const client = connectRenderer({}, {capabilities, window: fake.view})
  await Promise.resolve()
  assert.deepEqual(fake.posted, [], 'no ready while Projector Sans loads')
  loaded()
  await new Promise(resolve => {
    setImmediate(resolve)
  })
  assert.deepEqual(
    fake.posted.map(({data}) => parseRendererMessage(data, channel)),
    [{type: 'ready', capabilities}],
  )
  client.dispose()
})

test('connectRenderer posts ready without the bundled fonts once they take too long', async () => {
  const fake = fakeWindow()
  fake.view.document = {
    fonts: {
      forEach: callback =>
        callback({
          family: 'Projector Mono',
          status: 'loading',
          load: () =>
            new Promise(() => {
              // Never settles.
            }),
        }),
    },
  }
  const client = connectRenderer({}, {capabilities: {}, window: fake.view})
  await Promise.resolve()
  assert.deepEqual(fake.posted, [])
  fake.expire()
  await new Promise(resolve => {
    setImmediate(resolve)
  })
  assert.equal(fake.posted[0]?.data.type, 'ready')
  client.dispose()
})

test('connectRenderer posts ready to the host origin with the channel envelope', () => {
  const fake = fakeWindow()
  const capabilities = {changeHighlighting: 'supported', ownTimeline: false}
  const client = connectRenderer({}, {capabilities, window: fake.view})
  assert.equal(client.channel, channel)
  assert.deepEqual(fake.posted, [{data: {projections: 0, channel, type: 'ready', capabilities}, target: hostOrigin}])
  assert.deepEqual(parseRendererMessage(fake.posted[0].data, channel), {type: 'ready', capabilities})
  client.rendered(1.5)
  client.select('a')
  client.height(rendererLimits.maxHeight + 100)
  client.steps([0.5, 1])
  client.open('src/a.ts', 3)
  client.error('Broken')
  assert.deepEqual(
    fake.posted.slice(1).map(({data}) => parseRendererMessage(data, channel)),
    [
      {type: 'rendered', progress: 1},
      {type: 'select', id: 'a'},
      {type: 'height', px: rendererLimits.maxHeight},
      {type: 'steps', ends: [0.5, 1]},
      {type: 'open', path: 'src/a.ts', line: 3},
      {type: 'error', message: 'Broken'},
    ],
  )
  assert.ok(fake.posted.every(({target}) => target === hostOrigin))
  client.dispose()
  assert.equal(fake.listeners.size, 0)
  client.select('b')
  assert.equal(fake.posted.length, 7, 'nothing is posted after dispose')
})

test('observeHeight requests the height at once, before any resize is observed, then each new one', () => {
  const fake = fakeWindow()
  const observers = []
  const Observer = globalThis.ResizeObserver
  globalThis.ResizeObserver = function (callback) {
    const observer = {callback, observe: noop, disconnect: noop}
    observers.push(observer)
    return observer
  }
  try {
    const client = connectRenderer({}, {capabilities: {changeHighlighting: 'none'}, window: fake.view})
    let height = 320.4
    client.observeHeight({getBoundingClientRect: () => ({height})})
    const heights = () => fake.posted.map(({data}) => parseRendererMessage(data, channel)).filter(message => message.type === 'height')
    assert.deepEqual(heights(), [{type: 'height', px: 321}])
    observers[0].callback([])
    assert.equal(heights().length, 1, 'the same height is not requested again')
    height = 500
    observers[0].callback([])
    assert.deepEqual(heights(), [
      {type: 'height', px: 321},
      {type: 'height', px: 500},
    ])
  } finally {
    globalThis.ResizeObserver = Observer
  }
})

test('connectRenderer dispatches valid host messages and ignores foreign ones', () => {
  const fake = fakeWindow()
  const received = []
  const record = type => payload => received.push([type, payload])
  connectRenderer(
    {
      init: record('init'),
      progress: record('progress'),
      select: record('select'),
      options: record('options'),
      viewport: record('viewport'),
      environment: record('environment'),
    },
    {capabilities: {changeHighlighting: 'none'}, window: fake.view},
  )
  const init = {type: 'init', mode: 'extraction', extraction, projection: {id: 'p', title: 'P', renderer: 'graph'}, ...environment}
  fake.deliver(envelope(init), {source: {}})
  fake.deliver(envelope(init), {origin: 'https://evil.example'})
  fake.deliver({...envelope(init), channel: 'zyxwvutsrqponmlk9876'})
  fake.deliver(envelope({type: 'progress', progress: 'half', highlighting: 0, direction: 1}))
  assert.deepEqual(received, [])
  fake.deliver(envelope(init))
  fake.deliver(envelope({type: 'progress', progress: 0.25, highlighting: 0.5, direction: -1}))
  fake.deliver(envelope({type: 'select', id: 'a'}))
  fake.deliver(envelope({type: 'options', options: {showRelationships: true}}))
  fake.deliver(envelope({type: 'viewport', width: 300, height: 200}))
  fake.deliver(envelope({type: 'environment', ...environment}))
  const {type: _type, ...initPayload} = init
  assert.deepEqual(received, [
    ['init', initPayload],
    ['progress', {progress: 0.25, highlighting: 0.5, direction: -1}],
    ['select', {id: 'a'}],
    ['options', {showRelationships: true}],
    ['viewport', {width: 300, height: 200}],
    ['environment', environment],
  ])
})

test('a client that connects again in the same document is replayed the host state', async () => {
  const fake = fakeWindow()
  const record = received => ({
    init: payload => received.push(['init', payload.projection.id]),
    progress: payload => received.push(['progress', payload.progress]),
    select: payload => received.push(['select', payload.id]),
    options: payload => received.push(['options', payload]),
  })
  const first = []
  const client = connectRenderer(record(first), {capabilities: {changeHighlighting: 'none'}, window: fake.view})
  const init = id =>
    envelope({type: 'init', mode: 'extraction', extraction, projection: {id, title: 'P', renderer: 'graph'}, ...environment})
  fake.deliver(init('old'))
  fake.deliver(envelope({type: 'progress', progress: 0.25, highlighting: 0.5, direction: 1}))
  fake.deliver(init('p'))
  fake.deliver(envelope({type: 'options', options: {dense: true}}))
  fake.deliver(envelope({type: 'progress', progress: 0.5, highlighting: 0.5, direction: 1}))
  fake.deliver(envelope({type: 'select', id: 'a'}))
  fake.deliver(envelope({type: 'action', id: 'zoom-in'}))
  client.dispose()

  // A hot update remounts the renderer: it gets the latest state, in protocol order.
  const second = []
  connectRenderer(record(second), {capabilities: {changeHighlighting: 'none'}, window: fake.view})
  assert.deepEqual(second, [], 'replayed after connecting')
  await Promise.resolve()
  assert.deepEqual(second, [
    ['init', 'p'],
    ['options', {dense: true}],
    ['select', 'a'],
    ['progress', 0.5],
  ])
  assert.equal(fake.posted.filter(({data}) => data.type === 'ready').length, 2)

  // Another channel (a new frame) starts fresh.
  const other = fakeWindow(rendererFragment('zyxwvutsrqponmlk9876', hostOrigin))
  const third = []
  connectRenderer(record(third), {capabilities: {changeHighlighting: 'none'}, window: other.view})
  await Promise.resolve()
  assert.deepEqual(third, [])
})

test('connectRenderer dispatches hover and scroll to handlers and subscribers', () => {
  const fake = fakeWindow()
  const received = []
  const seen = []
  const client = connectRenderer(
    {
      hover: payload => received.push(['hover', payload]),
      scroll: payload => received.push(['scroll', payload]),
    },
    {capabilities: {changeHighlighting: 'none', hover: true, anchors: true, scrollSync: true}, window: fake.view},
  )
  const stop = client.subscribe(message => seen.push(message))
  fake.deliver(envelope({type: 'hover', id: 'a'}), {source: {}})
  fake.deliver(envelope({type: 'scroll', x: -5, y: 0}))
  fake.deliver(envelope({type: 'hover', id: 'a'}))
  fake.deliver(envelope({type: 'scroll', x: 10, y: 20}))
  fake.deliver(envelope({type: 'scroll', x: 0, y: 3, key: 'graph'}))
  fake.deliver(envelope({type: 'hover', id: null}))
  assert.deepEqual(received, [
    ['hover', {id: 'a'}],
    ['scroll', {x: 10, y: 20}],
    ['scroll', {x: 0, y: 3, key: 'graph'}],
    ['hover', {id: null}],
  ])
  assert.deepEqual(seen, [
    {type: 'hover', id: 'a'},
    {type: 'scroll', x: 10, y: 20},
    {type: 'scroll', x: 0, y: 3, key: 'graph'},
    {type: 'hover', id: null},
  ])
  stop()
  fake.deliver(envelope({type: 'hover', id: 'b'}))
  assert.equal(seen.length, 4, 'an unsubscribed listener sees nothing more')
  assert.equal(received.length, 5)
})

test('connectRenderer posts valid hover, anchor and viewport messages', () => {
  const fake = fakeWindow()
  const capabilities = {changeHighlighting: 'none', hover: true, anchors: true, scrollSync: true}
  const client = connectRenderer({}, {capabilities, window: fake.view})
  client.hover('a')
  client.hover(null)
  client.anchor('a', {x: 10.123, y: -4.567, width: 50.001, height: -3})
  client.anchor('a', null)
  client.viewport({x: 12.345, y: -2})
  client.viewport({x: 0, y: 8, key: 'graph'})
  assert.deepEqual(
    fake.posted.map(({data}) => parseRendererMessage(data, channel)),
    [
      {type: 'ready', capabilities},
      {type: 'hover', id: 'a'},
      {type: 'hover', id: null},
      {type: 'anchor', id: 'a', rect: {x: 10.12, y: -4.57, width: 50, height: 0}},
      {type: 'anchor', id: 'a', rect: null},
      {type: 'viewport', x: 12.35, y: 0},
      {type: 'viewport', x: 0, y: 8, key: 'graph'},
    ],
  )
})

test('a scope report names the context a renderer draws beyond the host scope, and the client fits it to one message', () => {
  assert.deepEqual(parseRendererMessage(envelope({type: 'scope', context: []}), channel), {type: 'scope', context: []})
  assert.deepEqual(parseRendererMessage(envelope({type: 'scope', context: ['a', 'b']}), channel), {type: 'scope', context: ['a', 'b']})
  for (const context of [undefined, 'a', [''], [3], ['x'.repeat(rendererLimits.textLength + 1)]]) {
    assert.equal(parseRendererMessage(envelope({type: 'scope', context}), channel), undefined, JSON.stringify(context)?.slice(0, 40))
  }
  assert.equal(parseRendererMessage(envelope({type: 'scope', context: ['a'], ids: ['b']}), channel), undefined)

  const fake = fakeWindow()
  const client = connectRenderer({}, {capabilities: {changeHighlighting: 'none'}, window: fake.view})
  client.scope(['a', '', 'b'])
  // More IDs than one message holds: as many as fit, in order, so the host still accepts it.
  const many = Array.from({length: 20_000}, (_, index) => `entity:${'x'.repeat(40)}:${index}`)
  client.scope(many)
  const [, small, large] = fake.posted.map(({data}) => parseRendererMessage(data, channel))
  assert.deepEqual(small, {type: 'scope', context: ['a', 'b']})
  assert.ok(large.context.length > 0 && large.context.length < many.length)
  assert.deepEqual(large.context, many.slice(0, large.context.length))
  assert.ok(JSON.stringify(fake.posted[2].data).length <= rendererLimits.messageBytes)
})

test('a drawn report says how much a picture draws, never more changes than items, and the client makes it one', () => {
  assert.deepEqual(parseRendererMessage(envelope({type: 'drawn', items: 12, changes: 3}), channel), {type: 'drawn', items: 12, changes: 3})
  assert.deepEqual(parseRendererMessage(envelope({type: 'drawn', items: 0, changes: 0}), channel), {type: 'drawn', items: 0, changes: 0})
  for (const size of [
    {items: 2, changes: 3},
    {items: -1, changes: 0},
    {items: 1.5, changes: 1},
    {items: '4', changes: 1},
    {items: 4},
    {changes: 1},
    {items: Number.MAX_SAFE_INTEGER + 1, changes: 0},
  ]) {
    assert.equal(parseRendererMessage(envelope({type: 'drawn', ...size}), channel), undefined, JSON.stringify(size))
  }
  assert.equal(parseRendererMessage(envelope({type: 'drawn', items: 4, changes: 1, ids: []}), channel), undefined)
  // Opened on an item, whether it draws it.
  assert.deepEqual(parseRendererMessage(envelope({type: 'drawn', items: 4, changes: 1, focused: false}), channel), {
    type: 'drawn',
    items: 4,
    changes: 1,
    focused: false,
  })
  assert.equal(parseRendererMessage(envelope({type: 'drawn', items: 4, changes: 1, focused: 'yes'}), channel), undefined)

  const fake = fakeWindow()
  const client = connectRenderer({}, {capabilities: {changeHighlighting: 'none'}, window: fake.view})
  client.drawn({items: 40.4, changes: 7})
  client.drawn({items: 3, changes: 9})
  client.drawn({items: -2, changes: Number.NaN})
  client.drawn({items: 5, changes: 1, focused: true})
  const [, rounded, capped, floored, focused] = fake.posted.map(({data}) => parseRendererMessage(data, channel))
  assert.deepEqual(rounded, {type: 'drawn', items: 40, changes: 7})
  assert.deepEqual(capped, {type: 'drawn', items: 3, changes: 3})
  assert.deepEqual(floored, {type: 'drawn', items: 0, changes: 0})
  assert.deepEqual(focused, {type: 'drawn', items: 5, changes: 1, focused: true})
})

test("a renderer's details of a selection are validated strictly, skip unknown item types, and the client fits them", () => {
  const sections = [
    {title: 'Covers', items: [{type: 'line', text: 'Asks before `git push`', change: 'modified', before: 'Asks first'}]},
    {
      items: [
        {type: 'passage', text: 'Judges the reply', before: 'Judged the reply'},
        {type: 'field', label: 'Model', value: 'gpt-5', font: 'code', change: 'modified', before: 'gpt-4'},
        {type: 'chart', points: [1, 2]},
      ],
    },
  ]
  assert.deepEqual(parseRendererMessage(envelope({type: 'details', id: 'rule:a', sections}), channel), {
    type: 'details',
    id: 'rule:a',
    sections: [sections[0], {items: sections[1].items.slice(0, 2)}],
  })
  assert.deepEqual(parseRendererMessage(envelope({type: 'details', id: 'rule:a', sections: []}), channel), {
    type: 'details',
    id: 'rule:a',
    sections: [],
  })
  const item = extra => ({type: 'details', id: 'rule:a', sections: [{items: [{type: 'line', text: 'x', ...extra}]}]})
  for (const message of [
    {type: 'details', id: '', sections: []},
    {type: 'details', sections: []},
    {type: 'details', id: 'a', sections: [], extra: 1},
    {type: 'details', id: 'a', sections: [{title: '  ', items: []}]},
    {type: 'details', id: 'a', sections: Array.from({length: 17}, () => ({items: []}))},
    {type: 'details', id: 'a', sections: [{items: [{type: 'field', label: '', value: 'x'}]}]},
    {type: 'details', id: 'a', sections: [{items: [{type: 'field', label: 'L', value: 'x', font: 'serif'}]}]},
    {type: 'details', id: 'a', sections: [{items: [{type: 7}]}]},
    item({change: 'moved'}),
    // A line's old wording comes only with a rewording.
    item({before: 'y'}),
    item({change: 'added', before: 'y'}),
    item({note: 'n'}),
    item({text: 'x'.repeat(4097)}),
  ]) {
    assert.equal(parseRendererMessage(envelope(message), channel), undefined, JSON.stringify(message).slice(0, 120))
  }

  const fake = fakeWindow()
  const client = connectRenderer({}, {capabilities: {changeHighlighting: 'none'}, window: fake.view})
  const long = 'word '.repeat(2000)
  client.details({
    id: 'rule:a',
    sections: Array.from({length: 20}, (_, index) => ({
      title: `Section ${index} ${'x'.repeat(100)}`,
      items: Array.from({length: 250}, () => ({type: 'passage', text: long})),
    })),
  })
  const [, fitted] = fake.posted.map(({data}) => data)
  assert.ok(JSON.stringify(fitted).length <= 64 * 1024, 'it fits one message')
  const parsed = parseRendererMessage(fitted, channel)
  assert.equal(parsed?.type, 'details')
  assert.ok(parsed.sections.length >= 1 && parsed.sections.length <= 16)
  assert.ok(parsed.sections[0].title.endsWith('…') && parsed.sections[0].title.length === 80)
  assert.ok(parsed.sections[0].items[0].text.endsWith('…') && parsed.sections[0].items[0].text.length === 4096)
})

test('connectRenderer targets any origin only when the host origin is opaque', () => {
  const fake = fakeWindow(rendererFragment(channel, 'null'))
  const received = []
  connectRenderer({select: payload => received.push(payload)}, {capabilities: {changeHighlighting: 'none'}, window: fake.view})
  assert.equal(fake.posted[0].target, '*')
  fake.deliver(envelope({type: 'select', id: null}), {origin: 'null'})
  fake.deliver(envelope({type: 'select', id: 'x'}), {source: {}, origin: 'null'})
  assert.deepEqual(received, [{id: null}])
})

test('connectRenderer requires a host frame and a channel fragment', () => {
  assert.throws(
    () => connectRenderer({}, {capabilities: {changeHighlighting: 'none'}, window: fakeWindow('').view}),
    RendererConnectionError,
  )
  assert.throws(
    () => connectRenderer({}, {capabilities: {changeHighlighting: 'none'}, window: fakeWindow('#channel=short&origin=x').view}),
    RendererConnectionError,
  )
  const top = fakeWindow()
  top.view.parent = top.view
  assert.throws(() => connectRenderer({}, {capabilities: {changeHighlighting: 'none'}, window: top.view}), RendererConnectionError)
  assert.equal(top.posted.length, 0)
})

test('select carries an optional RFC 6901 property path in both directions', () => {
  for (const path of ['', '/data', '/data/owner', '/a~0b/c~1d', '/items/0', '/ unicode é']) {
    assert.deepEqual(parseRendererMessage(envelope({type: 'select', id: 'a', path}), channel), {type: 'select', id: 'a', path}, path)
    assert.deepEqual(parseHostMessage(envelope({type: 'select', id: 'a', path}), channel), {type: 'select', id: 'a', path}, path)
  }
  for (const path of ['data', '/a~2', '/a~', '~1', 3, null, `/${'x'.repeat(rendererLimits.textLength)}`]) {
    assert.equal(parseRendererMessage(envelope({type: 'select', id: 'a', path}), channel), undefined, String(path))
    assert.equal(parseHostMessage(envelope({type: 'select', id: 'a', path}), channel), undefined, String(path))
  }
  assert.equal(parseRendererMessage(envelope({type: 'select', id: null, path: '/a'}), channel), undefined, 'a path needs an item')
  assert.equal(parseHostMessage(envelope({type: 'select', id: null, path: '/a'}), channel), undefined, 'a path needs an item')
  assert.equal(parseRendererMessage(envelope({type: 'select', id: 'a', path: '/a', property: 'a'}), channel), undefined)
})

test('annotation reports and annotations marks validate strictly', () => {
  assert.deepEqual(parseRendererMessage(envelope({type: 'annotation', id: 'entity:a'}), channel), {type: 'annotation', id: 'entity:a'})
  for (const invalid of [
    {type: 'annotation'},
    {type: 'annotation', id: ''},
    {type: 'annotation', id: null},
    {type: 'annotation', id: 4},
    {type: 'annotation', id: 'x'.repeat(rendererLimits.textLength + 1)},
    {type: 'annotation', id: 'a', count: 2},
  ]) {
    assert.equal(parseRendererMessage(envelope(invalid), channel), undefined, JSON.stringify(invalid).slice(0, 80))
  }
  const valid = [
    [],
    [{id: 'a'}],
    [
      {id: 'a', count: 0},
      {id: 'b', count: rendererLimits.annotationCount, label: '2 comments', tone: 'attention'},
      {id: 'c', tone: 'done'},
      {id: 'd', tone: 'neutral'},
      {id: 'e', tone: 'subtle'},
      {id: 'f', tone: 'attention', shape: 'diamond'},
      {id: 'g', shape: 'round'},
    ],
    [{id: 'a', label: 'x'.repeat(rendererLimits.annotationLabel)}],
    Array.from({length: rendererLimits.annotations}, (_, index) => ({id: `i${index}`})),
  ]
  for (const items of valid) {
    assert.deepEqual(parseHostMessage(envelope({type: 'annotations', items}), channel), {type: 'annotations', items})
  }
  const invalid = [
    undefined,
    null,
    {},
    'a',
    [null],
    ['a'],
    [{}],
    [{id: ''}],
    [{id: 3}],
    [{id: 'x'.repeat(rendererLimits.textLength + 1)}],
    [{id: 'a', count: -1}],
    [{id: 'a', count: 1.5}],
    [{id: 'a', count: rendererLimits.annotationCount + 1}],
    [{id: 'a', count: '2'}],
    [{id: 'a', count: Number.NaN}],
    [{id: 'a', label: 'x'.repeat(rendererLimits.annotationLabel + 1)}],
    [{id: 'a', label: 2}],
    [{id: 'a', tone: 'danger'}],
    [{id: 'a', tone: null}],
    [{id: 'a', shape: 'star'}],
    [{id: 'a', author: 'mona'}],
    [{id: 'a', body: 'Looks wrong'}],
    Array.from({length: rendererLimits.annotations + 1}, (_, index) => ({id: `i${index}`})),
  ]
  for (const items of invalid) {
    assert.equal(parseHostMessage(envelope({type: 'annotations', items}), channel), undefined, JSON.stringify(items)?.slice(0, 80))
  }
  const parsed = parseHostMessage(envelope({type: 'annotations', items: [{id: 'a', count: 1}]}), channel)
  assert.deepEqual(Object.keys(parsed.items[0]), ['id', 'count'], 'absent optional fields stay absent')
})

test('ready accepts the annotations and properties capabilities as booleans', () => {
  const capabilities = {changeHighlighting: 'none', annotations: true, properties: false}
  assert.deepEqual(parseRendererMessage(envelope({type: 'ready', capabilities}), channel), {type: 'ready', capabilities})
  for (const flags of [{annotations: 'yes'}, {properties: 1}, {comments: true}]) {
    assert.equal(parseRendererMessage(envelope({type: 'ready', capabilities: {changeHighlighting: 'none', ...flags}}), channel), undefined)
  }
})

test('connectRenderer dispatches annotations and selection paths, and posts select paths and annotation', () => {
  const fake = fakeWindow()
  const received = []
  const seen = []
  const client = connectRenderer(
    {
      select: payload => received.push(['select', payload]),
      annotations: items => received.push(['annotations', items]),
    },
    {capabilities: {changeHighlighting: 'none', annotations: true, properties: true}, window: fake.view},
  )
  client.subscribe(message => seen.push(message.type))
  fake.deliver(envelope({type: 'select', id: 'a', path: '/data/owner'}))
  fake.deliver(envelope({type: 'select', id: 'a'}))
  fake.deliver(envelope({type: 'select', id: 'a', path: 'owner'}))
  fake.deliver(envelope({type: 'annotations', items: [{id: 'a', count: 2, tone: 'attention'}, {id: 'b'}]}))
  fake.deliver(envelope({type: 'annotations', items: [{id: 'a', tone: 'urgent'}]}))
  fake.deliver(envelope({type: 'annotations', items: []}))
  assert.deepEqual(received, [
    ['select', {id: 'a', path: '/data/owner'}],
    ['select', {id: 'a'}],
    ['annotations', [{id: 'a', count: 2, tone: 'attention'}, {id: 'b'}]],
    ['annotations', []],
  ])
  assert.equal('path' in received[1][1], false, 'a select without a path has no path key')
  assert.deepEqual(seen, ['select', 'select', 'annotations', 'annotations'])

  client.select('a', '/data/owner')
  client.select('a', '')
  client.select('a')
  client.select(null, '/ignored')
  client.annotation('a')
  client.annotation('')
  assert.throws(() => client.select('a', 'owner'), RendererConnectionError)
  assert.throws(() => client.select('a', '/a~2'), RendererConnectionError)
  const messages = fake.posted.slice(1).map(({data}) => parseRendererMessage(data, channel))
  assert.deepEqual(messages, [
    {type: 'select', id: 'a', path: '/data/owner'},
    {type: 'select', id: 'a', path: ''},
    {type: 'select', id: 'a'},
    {type: 'select', id: null},
    {type: 'annotation', id: 'a'},
  ])
  assert.equal('path' in fake.posted[3].data, false, 'select without a path posts no path key')
})

test('annotation badge tones never use change colors, and every tone is styled', async () => {
  const {readFile} = await import('node:fs/promises')
  const source = await readFile(new URL('../dist/interactions/badge-style.js', import.meta.url), 'utf8')
  const style = source.slice(
    source.indexOf('const badgeStyle'),
    source.indexOf('`', source.indexOf('`', source.indexOf('const badgeStyle')) + 1),
  )
  assert.ok(style.includes('--projections-color-accent-emphasis'))
  assert.doesNotMatch(style, /--projections-color-(added|removed|modified|moved)/u)
  for (const tone of annotationTones.filter(candidate => candidate !== 'neutral')) assert.match(style, new RegExp(`data-tone="${tone}"`))
})

test('legends are validated strictly: theme tokens or plain CSS colors, bounded labels and counts', () => {
  const legend = items => envelope({type: 'legend', items})
  const valid = [
    [],
    [
      {label: 'Added', token: 'color-added', shape: 'square'},
      {label: 'Calls', color: '#0969da', shape: 'line'},
      {label: 'Inferred', token: 'color-fg-muted', shape: 'dashed'},
      {label: 'Alias', token: 'color-fg-muted', shape: 'dotted'},
    ],
    [
      {label: 'Rgb', color: 'rgb(9 105 218 / 50%)'},
      {label: 'Hsl', color: 'hsl(212, 92%, 45%)'},
      {label: 'x'.repeat(rendererLimits.legendLabel), token: 'chart-1', shape: 'circle'},
    ],
    Array.from({length: rendererLimits.legendItems}, (_, index) => ({label: `Item ${index}`, token: 'chart-2'})),
    [{label: 'Service'}, {label: 'Queue'}],
  ]
  for (const items of valid) assert.deepEqual(parseRendererMessage(legend(items), channel), {type: 'legend', items})
  assert.deepEqual(parseRendererMessage(envelope({type: 'legend', title: 'Changes', items: []}), channel), {
    type: 'legend',
    title: 'Changes',
    items: [],
  })
  for (const items of [
    [{label: 'Both', token: 'color-added', color: '#fff'}],
    [{label: 'Shape without a swatch', shape: 'circle'}],
    [{label: '', token: 'color-added'}],
    [{label: 'x'.repeat(rendererLimits.legendLabel + 1), token: 'color-added'}],
    [{label: 'Unknown token', token: 'color-nope'}],
    [{label: 'Url', color: 'url(https://example.com/x.png)'}],
    [{label: 'Var', color: 'var(--x)'}],
    [{label: 'Named', color: 'red; background: url(x)'}],
    [{label: 'Shape', token: 'color-added', shape: 'star'}],
    [{label: 'Extra', token: 'color-added', extra: true}],
    Array.from({length: rendererLimits.legendItems + 1}, (_, index) => ({label: `Item ${index}`, token: 'chart-2'})),
  ]) {
    assert.equal(parseRendererMessage(legend(items), channel), undefined, JSON.stringify(items).slice(0, 80))
  }
  assert.equal(parseRendererMessage(envelope({type: 'legend', title: '', items: []}), channel), undefined)
  assert.equal(parseRendererMessage(envelope({type: 'legend', items: [], extra: 1}), channel), undefined)
})

test('summaries are validated strictly: distinct kinds, bounded nouns and non-negative integer counts', () => {
  const summary = items => envelope({type: 'summary', items})
  const noun = {singular: 'workspace', plural: 'workspaces'}
  const valid = [
    [],
    [{kind: 'package', noun, count: 12}],
    [
      {kind: 'package', noun, count: 12, added: 1, removed: 1},
      {kind: 'dependencies', noun: {singular: 'dependency', plural: 'dependencies'}, count: 0, added: 0, modified: 2},
    ],
    [{kind: 'k'.repeat(rendererLimits.summaryKind), noun: {singular: 'x'.repeat(rendererLimits.summaryNoun), plural: 'y'}, count: 1}],
    Array.from({length: rendererLimits.summaryItems}, (_, index) => ({kind: `kind-${index}`, noun, count: index})),
    [
      {collection: 'entities', kind: 'index', noun, count: 1},
      {collection: 'relationships', kind: 'index', noun, count: 2},
    ],
  ]
  for (const items of valid) assert.deepEqual(parseRendererMessage(summary(items), channel), {type: 'summary', items})
  for (const items of [
    undefined,
    {},
    [{kind: '', noun, count: 1}],
    [
      {kind: 'package', noun, count: 1},
      {kind: 'package', noun, count: 2},
    ],
    [{kind: 'package', noun: {singular: 'workspace'}, count: 1}],
    [{kind: 'package', noun: {singular: 'workspace', plural: ''}, count: 1}],
    [{kind: 'package', noun: {singular: ' ', plural: 'workspaces'}, count: 1}],
    [{kind: 'package', noun: {...noun, extra: 'x'}, count: 1}],
    [{kind: 'package', noun: {singular: 'x'.repeat(rendererLimits.summaryNoun + 1), plural: 'y'}, count: 1}],
    [{kind: 'k'.repeat(rendererLimits.summaryKind + 1), noun, count: 1}],
    [{kind: 'package', noun, count: -1}],
    [{kind: 'package', noun, count: 1.5}],
    [{kind: 'package', noun, count: '1'}],
    [{kind: 'package', noun}],
    [{kind: 'package', noun, count: 1, added: -1}],
    [{kind: 'package', noun, count: 1, renamed: 1}],
    [{collection: 'items', kind: 'package', noun, count: 1}],
    [
      {kind: 'index', noun, count: 1},
      {collection: 'relationships', kind: 'index', noun, count: 1},
    ],
    [
      {collection: 'entities', kind: 'index', noun, count: 1},
      {collection: 'entities', kind: 'index', noun, count: 1},
    ],
    Array.from({length: rendererLimits.summaryItems + 1}, (_, index) => ({kind: `kind-${index}`, noun, count: index})),
  ]) {
    assert.equal(parseRendererMessage(summary(items), channel), undefined, JSON.stringify(items)?.slice(0, 80))
  }
  assert.equal(parseRendererMessage(envelope({type: 'summary', items: [], extra: 1}), channel), undefined)
  assert.deepEqual(parseSummaryItems([{kind: 'package', noun, count: 3, removed: 0}]), [{kind: 'package', noun, count: 3, removed: 0}])
})

test('summary items are counts or facts; an item of an unknown type is dropped, the rest kept', () => {
  const summary = items => parseRendererMessage(envelope({type: 'summary', items}), channel)
  const noun = {singular: 'breaking change', plural: 'breaking changes'}
  const count = {type: 'count', kind: 'route', noun: {singular: 'route', plural: 'routes'}, count: 4, added: 1}
  const fact = {type: 'fact', id: 'breaking', icon: 'breaking', count: 2, noun, tone: 'removed', ids: ['route:a', 'route:b']}
  assert.deepEqual(summary([count, fact, {type: 'fact', id: 'plain', count: 0, noun}]), {
    type: 'summary',
    items: [count, fact, {type: 'fact', id: 'plain', count: 0, noun}],
  })
  // Later types are additive: an unknown one is dropped, not the message.
  assert.deepEqual(summary([{type: 'chart', id: 'x', values: [1, 2]}, count]), {type: 'summary', items: [count]})
  for (const items of [
    [{...fact, id: ''}],
    [fact, {...fact}],
    [{...fact, icon: 'Shield'}],
    [{...fact, icon: 'x'.repeat(65)}],
    [{...fact, tone: 'loud'}],
    [{...fact, count: -1}],
    [{...fact, noun: {singular: 'x'}}],
    [{...fact, ids: ['']}],
    [{...fact, ids: 'route:a'}],
    [{...fact, ids: Array.from({length: rendererLimits.summaryFactIds + 1}, (_, index) => `id-${index}`)}],
    [{...fact, kind: 'route'}],
    [{...count, id: 'x'}],
    [{...count, type: 7}],
  ]) {
    assert.equal(summary(items), undefined, JSON.stringify(items).slice(0, 80))
  }
  assert.ok(summary([{...fact, ids: Array.from({length: rendererLimits.summaryFactIds}, (_, index) => `id-${index}`)}]))
})

test('a summary fact may carry its changes and a description', () => {
  const summary = items => parseRendererMessage(envelope({type: 'summary', items}), channel)
  const noun = {singular: 'line of code', plural: 'lines of code'}
  const measure = {type: 'fact', id: 'total', count: 39882, noun, added: 2056, description: 'Code lines, every file'}
  const subset = {
    type: 'fact',
    id: 'values',
    count: 6,
    noun: {singular: 'enum value', plural: 'enum values'},
    added: 2,
    removed: 1,
    modified: 0,
  }
  assert.deepEqual(summary([measure, subset]), {type: 'summary', items: [measure, subset]})
  for (const items of [
    [{...measure, added: -1}],
    [{...measure, removed: 1.5}],
    [{...measure, modified: '1'}],
    [{...measure, description: ''}],
    [{...measure, description: ' '}],
    [{...measure, description: 'x'.repeat(rendererLimits.summaryDescription + 1)}],
    [{...measure, description: 7}],
    [{...measure, was: 37826}],
  ]) {
    assert.equal(summary(items), undefined, JSON.stringify(items).slice(0, 80))
  }
  assert.ok(summary([{...measure, description: 'x'.repeat(rendererLimits.summaryDescription)}]))
  // A count item has no description.
  assert.equal(summary([{kind: 'route', noun, count: 1, description: 'Routes'}]), undefined)
})

test('a control value from the renderer validates strictly', () => {
  for (const value of ['lines:descending', true, 0.5]) {
    assert.deepEqual(parseRendererMessage(envelope({type: 'control', id: 'sort', value}), channel), {type: 'control', id: 'sort', value})
  }
  for (const message of [
    {id: 'sort', value: ''},
    {id: 'sort', value: 'x'.repeat(65)},
    {id: 'sort', value: Number.NaN},
    {id: 'sort', value: null},
    {id: 'has space', value: true},
    {id: 'sort'},
    {id: 'sort', value: true, extra: 1},
  ]) {
    assert.equal(parseRendererMessage(envelope({type: 'control', ...message}), channel), undefined, JSON.stringify(message))
  }
})

test('document-request and document validate strictly', () => {
  assert.deepEqual(parseRendererMessage(envelope({type: 'document-request', renderer: 'graph'}), channel), {
    type: 'document-request',
    renderer: 'graph',
  })
  for (const renderer of ['', 'Graph', '../graph', 'https://example.com/index.html', 'a'.repeat(65), 7]) {
    assert.equal(parseRendererMessage(envelope({type: 'document-request', renderer}), channel), undefined, String(renderer))
  }
  assert.equal(parseRendererMessage(envelope({type: 'document-request', renderer: 'graph', url: 'x'}), channel), undefined)
  assert.deepEqual(parseHostMessage(envelope({type: 'document', renderer: 'graph', html: '<p>'}), channel), {
    type: 'document',
    renderer: 'graph',
    html: '<p>',
  })
  assert.deepEqual(parseHostMessage(envelope({type: 'document', renderer: 'graph', error: 'No'}), channel), {
    type: 'document',
    renderer: 'graph',
    error: 'No',
  })
  for (const message of [
    {type: 'document', renderer: 'graph'},
    {type: 'document', renderer: 'graph', html: '<p>', error: 'No'},
    {type: 'document', renderer: 'Graph', html: '<p>'},
    {type: 'document', renderer: 'graph', html: 1},
    {type: 'document', renderer: 'graph', html: '<p>', url: 'x'},
  ]) {
    assert.equal(parseHostMessage(envelope(message), channel), undefined, JSON.stringify(message))
  }
})

test('requestDocument asks the host once per name and settles with its answer', async () => {
  const fake = fakeWindow()
  const client = connectRenderer({}, {capabilities: {changeHighlighting: 'none'}, window: fake.view})
  const graph = client.requestDocument('graph')
  assert.equal(client.requestDocument('graph'), graph, 'one request per name')
  const custom = client.requestDocument('minimal')
  const requests = fake.posted.slice(1).map(({data}) => parseRendererMessage(data, channel))
  assert.deepEqual(requests, [
    {type: 'document-request', renderer: 'graph'},
    {type: 'document-request', renderer: 'minimal'},
  ])
  fake.deliver(envelope({type: 'document', renderer: 'graph', html: '<!doctype html>'}), {source: {}})
  fake.deliver(envelope({type: 'document', renderer: 'graph', html: '<!doctype html>'}))
  fake.deliver(envelope({type: 'document', renderer: 'minimal', error: 'minimal is not a built-in renderer'}))
  assert.equal(await graph, '<!doctype html>')
  await assert.rejects(custom, {name: 'RendererConnectionError', message: 'minimal is not a built-in renderer'})
  await assert.rejects(client.requestDocument('../graph'), /Invalid renderer name/u)
  // A refused name may be asked again; one the host never answers times out.
  const again = client.requestDocument('minimal')
  assert.equal(fake.posted.length, 4)
  fake.expire()
  await assert.rejects(again, /did not supply the minimal renderer/u)
  client.dispose()
})

test("a renderer's rendered echoes the latest init's generation, which its init handler never sees", () => {
  const generation = 3
  assert.deepEqual(parseRendererMessage(envelope({type: 'rendered', progress: 1, generation}), channel), {
    type: 'rendered',
    progress: 1,
    generation,
  })
  for (const invalid of [-1, 1.5, '1', Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(parseRendererMessage(envelope({type: 'rendered', progress: 1, generation: invalid}), channel), undefined)
  }
  const init = {type: 'init', mode: 'extraction', extraction, projection: {id: 'p', title: 'P', renderer: 'graph'}, ...environment}
  assert.equal(parseHostMessage(envelope({...init, generation: -1}), channel), undefined)
  assert.equal(parseHostMessage(envelope({...init, generation}), channel)?.generation, generation)

  const fake = fakeWindow()
  const received = []
  const client = connectRenderer({init: payload => received.push(payload)}, {capabilities: {changeHighlighting: 'none'}, window: fake.view})
  const rendered = () => parseRendererMessage(fake.posted.at(-1).data, channel)
  // A host that numbers no init gets none back.
  fake.deliver(envelope(init))
  client.rendered(1)
  assert.deepEqual(rendered(), {type: 'rendered', progress: 1})
  fake.deliver(envelope({...init, generation}))
  client.rendered(0.5)
  assert.deepEqual(rendered(), {type: 'rendered', progress: 0.5, generation})
  assert.equal('generation' in received.at(-1), false)
  client.dispose()
})

test('a paint finished after the host sent a new init echoes the generation of the init it painted', () => {
  const fake = fakeWindow()
  const frames = []
  const view = {...fake.view, requestAnimationFrame: callback => frames.push(callback), cancelAnimationFrame: noop}
  const received = []
  const client = connectRenderer({init: payload => received.push(payload)}, {capabilities: {changeHighlighting: 'none'}, window: fake.view})
  const init = {type: 'init', mode: 'extraction', extraction, projection: {id: 'p', title: 'P', renderer: 'graph'}, ...environment}
  fake.deliver(envelope({...init, generation: 0}))
  const painted = received.at(-1)
  afterPaint(() => client.rendered(1, painted), view)
  // The host replaces the document before the paint of the first one is acknowledged.
  fake.deliver(envelope({...init, generation: 1}))
  while (frames.length) frames.shift()()
  assert.deepEqual(parseRendererMessage(fake.posted.at(-1).data, channel), {type: 'rendered', progress: 1, generation: 0})
  client.rendered(1, received.at(-1))
  assert.deepEqual(parseRendererMessage(fake.posted.at(-1).data, channel), {type: 'rendered', progress: 1, generation: 1})
  client.dispose()
})

test("a renderer's rendered carries its frame's size only to a host that reads it, and again once a resize is painted", () => {
  const size = {width: 1280, height: 4000}
  assert.deepEqual(parseRendererMessage(envelope({type: 'rendered', progress: 1, size}), channel), {type: 'rendered', progress: 1, size})
  for (const invalid of [{width: -1, height: 1}, {width: 1}, {width: 1, height: 1, depth: 1}, '1280x4000']) {
    assert.equal(parseRendererMessage(envelope({type: 'rendered', progress: 1, size: invalid}), channel), undefined)
  }
  const init = {type: 'init', mode: 'extraction', extraction, projection: {id: 'p', title: 'P', renderer: 'graph'}, ...environment}
  assert.equal(parseHostMessage(envelope({...init, paintSize: 1}), channel), undefined)

  const fake = fakeWindow()
  const resizes = new Set()
  const frames = new Map()
  let nextFrame = 1
  const view = {
    ...fake.view,
    innerWidth: 1280,
    innerHeight: 480,
    requestAnimationFrame: callback => {
      frames.set(nextFrame, callback)
      return nextFrame++
    },
    cancelAnimationFrame: id => frames.delete(id),
    addEventListener: (type, listener) => (type === 'resize' ? resizes.add(listener) : fake.view.addEventListener(type, listener)),
    removeEventListener: (type, listener) => (type === 'resize' ? resizes.delete(listener) : fake.view.removeEventListener(type, listener)),
  }
  const received = []
  const client = connectRenderer({init: payload => received.push(payload)}, {capabilities: {changeHighlighting: 'none'}, window: view})
  const rendered = () => parseRendererMessage(fake.posted.at(-1).data, channel)
  // Runs the animation frames the frame asked for, and those they ask for in turn.
  const paint = () => {
    for (const [id, callback] of frames) {
      frames.delete(id)
      callback()
    }
  }
  // A host before `paintSize` would refuse the size.
  fake.deliver(envelope(init))
  client.rendered(1)
  assert.deepEqual(rendered(), {type: 'rendered', progress: 1})
  fake.deliver(envelope({...init, paintSize: true}))
  assert.equal('paintSize' in received.at(-1), false)
  client.rendered(1)
  assert.deepEqual(rendered(), {type: 'rendered', progress: 1, size: {width: 1280, height: 480}})
  // The host grows the frame: until the frame has painted since, a paint acknowledged is of the size before.
  view.innerHeight = 4000
  for (const listener of resizes) listener()
  client.rendered(1)
  assert.deepEqual(rendered(), {type: 'rendered', progress: 1, size: {width: 1280, height: 480}})
  const posted = fake.posted.length
  paint()
  assert.equal(fake.posted.length, posted + 1)
  assert.deepEqual(rendered(), {type: 'rendered', progress: 1, size: {width: 1280, height: 4000}})
  client.dispose()
  assert.equal(resizes.size, 0)

  // A renderer that acknowledges its own paints after a resize isn't acknowledged for.
  const manual = connectRenderer({}, {capabilities: {changeHighlighting: 'none'}, window: view, acknowledgeResizes: false})
  fake.deliver(envelope({...init, paintSize: true}))
  manual.rendered(1)
  const before = fake.posted.length
  view.innerHeight = 4096
  for (const listener of resizes) listener()
  paint()
  assert.equal(fake.posted.length, before)
  manual.rendered(1)
  assert.deepEqual(rendered(), {type: 'rendered', progress: 1, size: {width: 1280, height: 4096}})
  // Its own acknowledgement made before the resize is painted reports the size before, and is sent again once it is.
  view.innerHeight = 4200
  for (const listener of resizes) listener()
  manual.rendered(1)
  assert.deepEqual(rendered(), {type: 'rendered', progress: 1, size: {width: 1280, height: 4096}})
  paint()
  assert.deepEqual(rendered(), {type: 'rendered', progress: 1, size: {width: 1280, height: 4200}})
  // An acknowledgement made before one resize is painted isn't sent again for a later resize that superseded it.
  view.innerHeight = 4300
  for (const listener of resizes) listener()
  manual.rendered(1)
  view.innerHeight = 4350
  for (const listener of resizes) listener()
  const superseded = fake.posted.length
  paint()
  assert.equal(fake.posted.length, superseded)
  manual.rendered(1)
  assert.deepEqual(rendered(), {type: 'rendered', progress: 1, size: {width: 1280, height: 4350}})
  // A paint is of the size the frame had at its resize, not one it took after without the renderer hearing of it yet.
  view.innerHeight = 320
  for (const listener of resizes) listener()
  view.innerHeight = 4400
  paint()
  manual.rendered(1)
  assert.deepEqual(rendered(), {type: 'rendered', progress: 1, size: {width: 1280, height: 320}})
  manual.dispose()
})

test("a frame that runs no animation frames still acknowledges its renderer's paint at its new size", () => {
  const fake = fakeWindow()
  const resizes = new Set()
  const view = {
    ...fake.view,
    innerWidth: 1280,
    innerHeight: 480,
    // The browser throttles the frame (hidden, offscreen or occluded): its animation frames never run.
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: noop,
    addEventListener: (type, listener) => (type === 'resize' ? resizes.add(listener) : fake.view.addEventListener(type, listener)),
    removeEventListener: (type, listener) => (type === 'resize' ? resizes.delete(listener) : fake.view.removeEventListener(type, listener)),
  }
  const init = {type: 'init', mode: 'extraction', extraction, projection: {id: 'p', title: 'P', renderer: 'graph'}, ...environment}
  const client = connectRenderer({}, {capabilities: {changeHighlighting: 'none'}, window: view})
  const rendered = () => parseRendererMessage(fake.posted.at(-1).data, channel)
  fake.deliver(envelope({...init, paintSize: true}))
  client.rendered(1)
  assert.deepEqual(rendered(), {type: 'rendered', progress: 1, size: {width: 1280, height: 480}})
  // The host grows the frame; the renderer's paint is acknowledged before the resize counts as painted.
  view.innerWidth = 1276
  view.innerHeight = 767
  for (const listener of resizes) listener()
  client.rendered(1)
  assert.deepEqual(rendered(), {type: 'rendered', progress: 1, size: {width: 1280, height: 480}})
  // The paint fallback acknowledges it again at the size the frame was resized to, as a renderer's own does.
  fake.expire()
  assert.deepEqual(rendered(), {type: 'rendered', progress: 1, size: {width: 1276, height: 767}})
  client.dispose()
})

test("a renderer that holds its acknowledgement is acknowledged for after a resize only while it doesn't, for its latest document", () => {
  const fake = fakeWindow()
  const resizes = new Set()
  const frames = new Map()
  let nextFrame = 1
  const view = {
    ...fake.view,
    innerWidth: 1280,
    innerHeight: 480,
    requestAnimationFrame: callback => {
      frames.set(nextFrame, callback)
      return nextFrame++
    },
    cancelAnimationFrame: id => frames.delete(id),
    addEventListener: (type, listener) => (type === 'resize' ? resizes.add(listener) : fake.view.addEventListener(type, listener)),
    removeEventListener: (type, listener) => (type === 'resize' ? resizes.delete(listener) : fake.view.removeEventListener(type, listener)),
  }
  const paint = () => {
    for (const [id, callback] of frames) {
      frames.delete(id)
      callback()
    }
  }
  const resize = height => {
    view.innerHeight = height
    for (const listener of resizes) listener()
  }
  const received = []
  let held = true
  const client = connectRenderer(
    {init: payload => received.push(payload)},
    {capabilities: {changeHighlighting: 'none'}, window: view, acknowledgeResizes: () => !held},
  )
  const rendered = () => parseRendererMessage(fake.posted.at(-1).data, channel)
  const init = {type: 'init', mode: 'extraction', extraction, projection: {id: 'p', title: 'P', renderer: 'graph'}, ...environment}
  fake.deliver(envelope({...init, generation: 5, paintSize: true}))
  const earlier = received.at(-1)
  fake.deliver(envelope({...init, generation: 6, paintSize: true}))
  client.rendered(1)
  // Held: what the resize lays out again acknowledges as it releases, so nothing is acknowledged for it here.
  const posted = fake.posted.length
  resize(4000)
  paint()
  assert.equal(fake.posted.length, posted)
  // A paint of the earlier document, acknowledged late, isn't the one acknowledged again.
  client.rendered(1, earlier)
  assert.equal(rendered().generation, 5)
  held = false
  resize(4100)
  paint()
  assert.deepEqual(rendered(), {type: 'rendered', progress: 1, generation: 6, size: {width: 1280, height: 4100}})
  client.dispose()
})

test('badges at one corner of one item sit side by side, kept inside a clipped item as a strip', async () => {
  const {badgePositions} = await import('../dist/interactions/badges.js')
  const spot = (x, width = 100) => ({
    rect: {x, y: 50, width, height: 40},
    size: {width: 20, height: 16},
    corner: 'top-left',
    bounds: {x: 0, y: 0, width: 748, height: 600},
  })
  // An item's own badge and an alias's: the second along the edge, 4px on.
  assert.deepEqual(badgePositions([spot(100), spot(100)]), [
    {left: 94, top: 45},
    {left: 118, top: 45},
  ])
  // Cut off at the right: both pull back inside, still apart.
  const [first, second] = badgePositions([spot(743, 5), spot(743, 5)])
  assert.deepEqual([first.left, second.left], [704, 728])
})

test("an annotation badge's point is measured however small it gets as a renderer zooms out, unless clipped away", async () => {
  const {visibleMark, visibleRect} = await import('../dist/interactions/geometry.js')
  const view = {innerWidth: 800, innerHeight: 600, getComputedStyle: () => ({overflowX: 'visible', overflowY: 'visible'})}
  const mark = (left, top, size, laidOut = true) => ({
    ownerDocument: {documentElement: {}},
    parentElement: null,
    getClientRects: () => (laidOut ? [{}] : []),
    getBoundingClientRect: () => ({left, top, right: left + size, bottom: top + size, width: size, height: size}),
  })
  // A 2px point at a quarter scale is half a pixel: too small for an item, still where the badge goes.
  assert.equal(visibleRect(view, mark(100, 200, 0.5)), null)
  assert.deepEqual(visibleMark(view, mark(100, 200, 0.5)), {x: 100, y: 200, width: 0.5, height: 0.5})
  assert.equal(visibleMark(view, mark(900, 200, 0.5)), null)
  assert.equal(visibleMark(view, mark(100, 200, 0.5, false)), null)
})

test("a rewired relationship's badge goes on the route whose point shows, its host anchor on the first route", async () => {
  const {annotatedRects} = await import('../dist/interactions/entities.js')
  const view = {innerWidth: 800, innerHeight: 600, getComputedStyle: () => ({overflowX: 'visible', overflowY: 'visible'})}
  const box = (left, top, size) => ({left, top, right: left + size, bottom: top + size, width: size, height: size})
  const node = (rect, extra = {}) => ({
    ownerDocument: {documentElement: {}},
    parentElement: null,
    getClientRects: () => [{}],
    getBoundingClientRect: () => rect,
    ...extra,
  })
  const route = (shaft, point) => {
    const marks = []
    const element = node(shaft, {
      getAttribute: name => (name === 'data-entity-id' ? 'a->b' : null),
      querySelectorAll: () => marks,
    })
    marks.push(node(point, {closest: () => element}))
    return element
  }
  // The first route's shaft shows, its point is scrolled out of view; the second shows both.
  const routes = [route(box(100, 100, 300), box(900, 100, 2)), route(box(100, 300, 200), box(250, 350, 2))]
  const entities = {root: {querySelectorAll: () => routes}, attribute: 'data-entity-id', excluded: () => false}
  const {anchors, badges} = annotatedRects(
    entities,
    view,
    () => true,
    () => true,
    new Map(),
  )
  assert.deepEqual(anchors.get('a->b'), {x: 100, y: 100, width: 300, height: 300})
  // The badge takes its corner and clipping from the route its point is in.
  assert.deepEqual(badges.get('a->b'), {rect: {x: 250, y: 350, width: 2, height: 2}, element: routes[1]})
})

test('a read-only view marks the document root, from init and environment alike, and only from them', async () => {
  const {markSelectable} = await import('../dist/client/dataset.js')
  const attributes = new Map()
  const view = {
    document: {
      documentElement: {setAttribute: (name, value) => attributes.set(name, value), removeAttribute: name => attributes.delete(name)},
    },
  }
  markSelectable(view, {type: 'init', selectable: false})
  assert.equal(attributes.get('data-selectable'), 'false')
  markSelectable(view, {type: 'select', id: null})
  assert.equal(attributes.get('data-selectable'), 'false')
  markSelectable(view, {type: 'environment'})
  // A window without a document is left alone.
  markSelectable({}, {type: 'init', selectable: false})
  assert.equal(attributes.has('data-selectable'), false)
})

test('a static frame marks the document root, from init and environment alike, and only from them', async () => {
  const {markMedium} = await import('../dist/client/dataset.js')
  const attributes = new Map()
  const view = {
    document: {
      documentElement: {setAttribute: (name, value) => attributes.set(name, value), removeAttribute: name => attributes.delete(name)},
    },
  }
  markMedium(view, {type: 'init', medium: 'static'})
  assert.equal(attributes.get('data-medium'), 'static')
  markMedium(view, {type: 'select', id: null})
  assert.equal(attributes.get('data-medium'), 'static')
  markMedium(view, {type: 'environment', medium: 'interactive'})
  assert.equal(attributes.has('data-medium'), false)
  markMedium(view, {type: 'environment', medium: 'static'})
  markMedium(view, {type: 'environment'})
  assert.equal(attributes.has('data-medium'), false)
  // A window without a document is left alone.
  markMedium({}, {type: 'init', medium: 'static'})
})

test('the document root says the color mode of the last init or environment the renderer handled', async () => {
  const {markHandled} = await import('../dist/client/dataset.js')
  const attributes = new Map()
  const view = {
    document: {
      documentElement: {setAttribute: (name, value) => attributes.set(name, value), removeAttribute: name => attributes.delete(name)},
    },
  }
  markHandled(view, {type: 'init', theme: {colorMode: 'light'}})
  assert.equal(attributes.get('data-handled-color-mode'), 'light')
  markHandled(view, {type: 'progress', progress: 1})
  assert.equal(attributes.get('data-handled-color-mode'), 'light')
  markHandled(view, {type: 'environment', theme: {colorMode: 'dark'}})
  assert.equal(attributes.get('data-handled-color-mode'), 'dark')
})
