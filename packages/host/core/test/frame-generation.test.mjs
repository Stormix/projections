// A renderer's paint acknowledgements belong to the document it was sent: the frame numbers each `init`, the renderer
// echoes the latest it received, and an acknowledgement of an earlier one is dropped. And the channel a host may give it.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {RendererFrame} from '../dist/frame.js'

const noop = () => undefined

/** A window, its frame's contentWindow, the messages the frame sent its renderer, and a way to answer as the renderer. */
function setup(options = {}) {
  const listeners = new Set()
  const sent = []
  const contentWindow = {postMessage: data => sent.push(data)}
  const view = {
    location: {href: 'http://host.test/', origin: 'http://host.test'},
    crypto: globalThis.crypto,
    performance: globalThis.performance,
    btoa: globalThis.btoa,
    setTimeout: () => 0,
    clearTimeout: noop,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: noop,
    addEventListener: (type, listener) => type === 'message' && listeners.add(listener),
    removeEventListener: (type, listener) => listeners.delete(listener),
    getComputedStyle: () => ({}),
  }
  const iframe = {
    contentWindow,
    style: {},
    dataset: {},
    attributes: {},
    clientWidth: 800,
    clientHeight: 600,
    isConnected: true,
    setAttribute(name, value) {
      this.attributes[name] = value
    },
    getAttribute(name) {
      return this.attributes[name] ?? null
    },
    removeAttribute: noop,
    addEventListener: noop,
    removeEventListener: noop,
    getBoundingClientRect: () => ({width: 800, height: 600, left: 0, top: 0}),
    remove: noop,
  }
  const container = {ownerDocument: {createElement: () => iframe, defaultView: view}, append: noop}
  const events = []
  const document = {protocolVersion: 0, schema: 'graph/v0', entities: [], relationships: []}
  const init = generation => ({
    projection: {id: 'p', title: 'P', renderer: 'graph'},
    mode: 'extraction',
    extraction: {...document, generation},
    theme: {colorMode: 'light', tokens: {}},
    reducedMotion: false,
    locale: 'en',
  })
  const frame = new RendererFrame({
    container,
    url: '/graph/index.html',
    title: 'Graph',
    init: init(1),
    onEvent: event => events.push(event),
    window: view,
    ...options,
  })
  const channel = new URLSearchParams(new URL(iframe.src ?? frame.iframe.src ?? iframe.attributes.src).hash.slice(1)).get('channel')
  const answer = message => {
    for (const listener of Array.from(listeners)) {
      listener({data: {projections: 0, channel, ...message}, source: contentWindow, origin: 'null'})
    }
  }
  return {frame, events, sent, answer, init, channel, src: iframe.src}
}

const inits = sent => sent.filter(message => message.type === 'init')

test("a frame numbers each init, and drops a renderer's acknowledgement of an earlier one", () => {
  const {frame, events, sent, answer, init} = setup()
  answer({type: 'ready', capabilities: {changeHighlighting: 'supported'}})
  assert.equal(inits(sent).at(-1).generation, 0)
  frame.setInit(init(2))
  assert.equal(inits(sent).at(-1).generation, 1)
  // Sent before the renderer received the new init.
  answer({type: 'rendered', progress: 1, generation: 0})
  assert.equal(frame.renderedProgress, undefined)
  assert.equal(events.filter(event => event.type === 'rendered').length, 0)
  answer({type: 'rendered', progress: 1, generation: 1})
  assert.equal(frame.renderedProgress, 1)
  assert.deepEqual(
    events.filter(event => event.type === 'rendered'),
    [{type: 'rendered', progress: 1}],
  )
})

test("every init asks for the size each paint was made at, and the renderer's size passes on with its acknowledgement", () => {
  const {frame, events, sent, answer, init} = setup()
  answer({type: 'ready', capabilities: {changeHighlighting: 'supported'}})
  assert.equal(inits(sent).at(-1).paintSize, true)
  frame.setInit(init(2))
  assert.equal(inits(sent).at(-1).paintSize, true)
  answer({type: 'rendered', progress: 1, generation: 1, size: {width: 800, height: 600}})
  assert.deepEqual(
    events.findLast(event => event.type === 'rendered'),
    {type: 'rendered', progress: 1, size: {width: 800, height: 600}},
  )
})

test('a renderer that echoes no generation is taken at its word, as before', () => {
  const {frame, answer, init} = setup()
  answer({type: 'ready', capabilities: {changeHighlighting: 'supported'}})
  frame.setInit(init(2))
  answer({type: 'rendered', progress: 0.5})
  assert.equal(frame.renderedProgress, 0.5)
})

test('a view that is not selectable passes no selection or hover either way, and every init says so', () => {
  const {frame, events, sent, answer, init} = setup()
  answer({type: 'ready', capabilities: {changeHighlighting: 'supported', hover: true}})
  frame.setEnvironment({theme: {colorMode: 'light', tokens: {}}, reducedMotion: false, locale: 'en', selectable: false})
  // A new document without `selectable` keeps what the frame enforces.
  frame.setInit(init(2))
  assert.equal(inits(sent).at(-1).selectable, false)
  const since = sent.length
  frame.select('a')
  frame.hover('a')
  assert.equal(sent.slice(since).filter(message => message.type === 'select' || message.type === 'hover').length, 0)
  answer({type: 'select', id: 'a'})
  answer({type: 'hover', id: 'a'})
  assert.equal(events.filter(event => event.type === 'select' || event.type === 'hover').length, 0)
  // Selectable again: the selection and hover the host held are replayed, and both pass.
  frame.setEnvironment({theme: {colorMode: 'light', tokens: {}}, reducedMotion: false, locale: 'en'})
  assert.deepEqual(
    sent.slice(-3).map(({type, id, selectable}) => ({type, id, selectable})),
    [
      {type: 'environment', id: undefined, selectable: true},
      {type: 'select', id: 'a', selectable: undefined},
      {type: 'hover', id: 'a', selectable: undefined},
    ],
  )
  // Not selectable again: what was shown is cleared.
  frame.setEnvironment({theme: {colorMode: 'light', tokens: {}}, reducedMotion: false, locale: 'en', selectable: false})
  assert.deepEqual(
    sent.slice(-2).map(({type, id}) => ({type, id})),
    [
      {type: 'select', id: null},
      {type: 'hover', id: null},
    ],
  )
  frame.setEnvironment({theme: {colorMode: 'light', tokens: {}}, reducedMotion: false, locale: 'en'})
  answer({type: 'select', id: 'a'})
  assert.equal(events.filter(event => event.type === 'select').length, 1)
})

test('an environment without a medium makes a static frame interactive again, through later inits and resizes', () => {
  const {frame, sent, answer, init} = setup()
  answer({type: 'ready', capabilities: {changeHighlighting: 'supported'}})
  const environment = {theme: {colorMode: 'light', tokens: {}}, reducedMotion: false, locale: 'en'}
  frame.setEnvironment({...environment, medium: 'static'})
  frame.setInit(init(2))
  assert.equal(inits(sent).at(-1).medium, 'static')
  frame.setEnvironment(environment)
  assert.equal(sent.findLast(message => message.type === 'environment').medium, undefined)
  frame.setInit(init(3))
  assert.equal(inits(sent).at(-1).medium, 'interactive')
  frame.setFill(true)
  assert.equal(sent.findLast(message => message.type === 'environment').medium, 'interactive')
})

test("the words from catalogs an init carries are sent again with the frame's environment", () => {
  const {frame, sent, answer, init} = setup()
  answer({type: 'ready', capabilities: {changeHighlighting: 'supported'}})
  const messages = {definition: {fr: {'/title': 'Flux'}}}
  frame.setInit({...init(2), messages})
  frame.setFill(!frame.sizeReport().fill)
  assert.deepEqual(sent.findLast(message => message.type === 'environment').messages, messages)
  // An environment without them clears them: a later resize doesn't send back what an earlier init said.
  frame.setEnvironment({theme: {colorMode: 'light', tokens: {}}, reducedMotion: false, locale: 'en'})
  frame.setFill(!frame.sizeReport().fill)
  assert.equal(sent.findLast(message => message.type === 'environment').messages?.definition, undefined)
  // A later init's new catalogs replace the none the environment held.
  const refreshed = {definition: {fr: {'/title': 'Flux de travail'}}}
  frame.setInit({...init(3), messages: refreshed})
  assert.deepEqual(inits(sent).at(-1).messages, refreshed)
})

test("an init sent again with the catalogs it had keeps a newer environment's words", () => {
  const {frame, sent, answer, init} = setup()
  answer({type: 'ready', capabilities: {changeHighlighting: 'supported'}})
  const english = {definition: {en: {'/title': 'Workflows'}}}
  const polish = {definition: {pl: {'/title': 'Przepływy'}}}
  frame.setInit({...init(2), messages: english})
  frame.setEnvironment({theme: {colorMode: 'light', tokens: {}}, reducedMotion: false, locale: 'pl', messages: polish})
  frame.setInit({...init(3), messages: english})
  assert.equal(inits(sent).at(-1).locale, 'pl')
  assert.deepEqual(inits(sent).at(-1).messages, polish)
  // An init's new catalogs win, and stay through the same init sent again.
  const czech = {definition: {cs: {'/title': 'Toky'}}}
  frame.setInit({...init(4), messages: czech})
  frame.setInit({...init(5), messages: czech})
  assert.deepEqual(inits(sent).at(-1).messages, czech)
  // An init without catalogs, after one with them (another definition's view), clears them.
  frame.setInit(init(6))
  assert.equal(inits(sent).at(-1).messages?.definition, undefined)
})

test("an init that changes whether the view is selectable clears or replays the selection, and the host's environment wins", () => {
  const {frame, sent, answer, init} = setup()
  answer({type: 'ready', capabilities: {changeHighlighting: 'supported'}})
  frame.setInit({...init(2), selectable: false})
  frame.select('a')
  frame.setInit({...init(3), selectable: true})
  assert.deepEqual(
    sent.slice(-2).map(({type, id, selectable}) => ({type, id, selectable})),
    [
      {type: 'init', id: undefined, selectable: true},
      {type: 'select', id: 'a', selectable: undefined},
    ],
  )
  // Selectable by the host's environment: an init that says otherwise doesn't take it away.
  frame.setEnvironment({theme: {colorMode: 'light', tokens: {}}, reducedMotion: false, locale: 'en'})
  frame.setInit({...init(4), selectable: false})
  assert.equal(inits(sent).at(-1).selectable, true)
})

test("frames a host gives one channel load one address, and admit their renderer's messages on it", () => {
  const channel = 'stage-channel-0123456789abcdef'
  const first = setup({channel})
  const second = setup({channel})
  assert.equal(first.channel, channel)
  assert.equal(first.src, second.src)
  first.answer({type: 'ready', capabilities: {changeHighlighting: 'supported'}})
  assert.equal(first.events.at(-1)?.type, 'ready')
  // By default each frame has a channel, and so an address, of its own.
  assert.notEqual(setup().src, setup().src)
})

test('a channel a renderer could not read from its fragment is refused', () => {
  for (const channel of ['short', 'has spaces in it, sixteen+', 'x'.repeat(129)]) {
    assert.throws(() => setup({channel}), TypeError)
  }
})
