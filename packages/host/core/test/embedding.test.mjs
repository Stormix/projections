import {test} from 'node:test'
import assert from 'node:assert/strict'
import {explore} from '@githubnext/projections-machine/testing'
import {
  connectionMachine,
  createEmbeddingBridge,
  decodeAnchor,
  embeddingLimits,
  embeddingTheme,
  embeddingThemeColors,
  encodeAnchor,
  parseColor,
  parseEmbedderMessage,
  placedAnnotations,
  selectionMessage,
} from '../dist/index.js'
import {singleColorText, themeColor} from '../dist/embedding/theme.js'

const envelope = (type, fields = {}) => ({protocol: 'projections-embed', version: 1, type, ...fields})
const target = {kind: 'entity', id: 'package:api', side: 'after'}
const anchor = encodeAnchor('deps', target)

test('an anchor is URL-safe, names its projection and target, and only its own spelling decodes', () => {
  assert.equal(anchor, 'deps.entity.after.package%3Aapi')
  assert.match(encodeAnchor('a.b', {...target, path: '/owner'}), /^[\w%.~!*'()-]+$/u)
  assert.deepEqual(decodeAnchor(anchor), {projection: 'deps', target})
  const dotted = encodeAnchor('a.b', {kind: 'relationship', id: 'x.y', side: 'before', path: '/a.b'})
  assert.deepEqual(decodeAnchor(dotted), {projection: 'a.b', target: {kind: 'relationship', id: 'x.y', side: 'before', path: '/a.b'}})
  // Another spelling of the same target, a malformed one, an unknown kind and an overlong one are not anchors.
  for (const other of [
    'deps.entity.after.package:api',
    'deps',
    '.entity.after.x',
    'deps.widget.after.x',
    'deps.entity.after.%E0%A4%A',
    7,
  ]) {
    assert.equal(decodeAnchor(other), undefined, String(other))
  }
  assert.equal(decodeAnchor(`deps.entity.after.${'a'.repeat(embeddingLimits.anchorMaxLength)}`), undefined)
})

test('an ID percent-encoding lengthens still round-trips, and the bridge never sends an anchor it would refuse', () => {
  const long = {kind: 'entity', id: `pkg:${'ü/ '.repeat(200)}`, side: 'after', path: '/a.b'}
  const encoded = encodeAnchor('deps', long)
  assert.ok(encoded.length > long.id.length * 2)
  assert.ok(encoded.length <= embeddingLimits.anchorMaxLength)
  assert.deepEqual(decodeAnchor(encoded), {projection: 'deps', target: long})
  const huge = {kind: 'entity', id: 'ü'.repeat(embeddingLimits.anchorMaxLength), side: 'after'}
  const controller = {selection: {rowId: 'x', targets: [huge, target]}, selectedRow: {label: 'x'}, anchorFor: () => null}
  assert.deepEqual(selectionMessage(controller, 'deps'), {type: 'selection', anchor: null, anchors: [anchor], label: 'x', rect: null})
})

test('each message of version 1 parses, and the envelope, the type and every field are checked', () => {
  assert.deepEqual(parseEmbedderMessage(envelope('hello')), {type: 'hello', capabilities: []})
  assert.deepEqual(parseEmbedderMessage(envelope('hello', {capabilities: ['annotations']})), {type: 'hello', capabilities: ['annotations']})
  assert.deepEqual(parseEmbedderMessage(envelope('annotations', {items: [{anchor, count: 2, state: 'open', label: '2 comments'}]})), {
    type: 'annotations',
    items: [{anchor, count: 2, state: 'open', label: '2 comments'}],
  })
  assert.deepEqual(parseEmbedderMessage(envelope('focus', {anchor, id: 'r1'})), {type: 'focus', anchor, id: 'r1'})
  assert.deepEqual(parseEmbedderMessage(envelope('query', {anchors: [anchor]})), {type: 'query', anchors: [anchor]})
  assert.deepEqual(parseEmbedderMessage(envelope('theme', {colorMode: 'dark', tokens: {'bgColor-default': '#0d1117'}})), {
    type: 'theme',
    colorMode: 'dark',
    tokens: {'bgColor-default': '#0d1117'},
  })
  assert.deepEqual(parseEmbedderMessage(envelope('theme', {colorMode: 'dark', colors: {background: '#0d1117', focus: '#1f6feb'}})), {
    type: 'theme',
    colorMode: 'dark',
    colors: {background: '#0d1117', focus: '#1f6feb'},
  })
  const refused = [
    null,
    'hello',
    [envelope('hello')],
    {...envelope('hello'), protocol: 'other'},
    {...envelope('hello'), version: 2},
    {...envelope('hello'), version: '1'},
    envelope('ready'),
    envelope('constructor'),
    envelope('toString'),
    envelope('hello', {extra: true}),
    envelope('focus', {anchor: ''}),
    envelope('focus', {anchor, id: 7}),
    envelope('focus', {anchor, id: 'x'.repeat(embeddingLimits.requestIdMaxLength + 1)}),
    envelope('annotations', {items: {}}),
    envelope('annotations', {items: [{anchor, count: -1}]}),
    envelope('annotations', {items: [{anchor, count: 1.5}]}),
    envelope('annotations', {items: [{anchor, state: 'pending'}]}),
    envelope('annotations', {items: [{anchor, body: 'a comment'}]}),
    envelope('annotations', {items: [{anchor, label: 'x'.repeat(65)}]}),
    envelope('theme', {colorMode: 'sepia'}),
    envelope('theme', {colorMode: 'dark', tokens: ['#000']}),
    // colors takes a theme seed's color keys alone, never beside tokens.
    envelope('theme', {colorMode: 'dark', colors: {background: '#000', surface: '#111'}}),
    envelope('theme', {colorMode: 'dark', colors: {background: '#000', sans: 'Inter'}}),
    envelope('theme', {colorMode: 'dark', colors: {background: 0}}),
    envelope('theme', {colorMode: 'dark', colors: {background: '#000'}, tokens: {'bgColor-default': '#000'}}),
    envelope('theme', {colorMode: 'dark', colors: {background: '#000'}, tokens: undefined}),
    envelope('theme', {colorMode: 'dark', colors: {background: 'x'.repeat(embeddingLimits.themeTokenValueMaxLength + 1)}}),
    envelope('theme', {colorMode: 'dark', tokens: {'bgColor-default': 'x'.repeat(embeddingLimits.themeTokenValueMaxLength + 1)}}),
    envelope('hello', {capabilities: Array.from({length: embeddingLimits.capabilitiesMax + 1}, () => 'a')}),
  ]
  for (const data of refused) assert.equal(parseEmbedderMessage(data), undefined, JSON.stringify(data))
  // A class instance (not what a structured clone makes) isn't read.
  assert.equal(parseEmbedderMessage(Object.assign(Object.create({inherited: true}), envelope('hello'))), undefined)
})

test('every list and map an embedder sends is capped', () => {
  const many = count => Array.from({length: count}, (_, index) => encodeAnchor('deps', {...target, id: `p${index}`}))
  assert.ok(parseEmbedderMessage(envelope('query', {anchors: many(embeddingLimits.queryAnchorsMax)})))
  assert.equal(parseEmbedderMessage(envelope('query', {anchors: many(embeddingLimits.queryAnchorsMax + 1)})), undefined)
  const items = count => many(count).map(item => ({anchor: item}))
  assert.ok(parseEmbedderMessage(envelope('annotations', {items: items(embeddingLimits.annotationsMax)})))
  assert.equal(parseEmbedderMessage(envelope('annotations', {items: items(embeddingLimits.annotationsMax + 1)})), undefined)
  const tokens = count => Object.fromEntries(Array.from({length: count}, (_, index) => [`t${index}`, '#000']))
  assert.ok(parseEmbedderMessage(envelope('theme', {colorMode: 'light', tokens: tokens(embeddingLimits.themeTokensMax)})))
  assert.equal(parseEmbedderMessage(envelope('theme', {colorMode: 'light', tokens: tokens(embeddingLimits.themeTokensMax + 1)})), undefined)
  assert.equal(parseEmbedderMessage(envelope('focus', {anchor: 'a'.repeat(embeddingLimits.anchorMaxLength + 1)})), undefined)
})

test("a theme takes only colors, by design token names, as the numbers they resolve to; a value that isn't one refuses it whole", () => {
  assert.deepEqual(embeddingTheme('dark'), {colorMode: 'dark'})
  assert.deepEqual(
    embeddingTheme('dark', {
      '--bgColor-default': ' #0d1117 ',
      'fgColor-default': 'rgb(240 246 252)',
      'fgColor-accent': '#4493f8',
      'shadow-x': 'x',
    }),
    {colorMode: 'dark', colors: {background: 'rgb(13 17 23)', text: 'rgb(240 246 252)', accent: 'rgb(68 147 248)'}},
  )
  // Without its background there is nothing to derive a palette from: only the mode changes.
  assert.deepEqual(embeddingTheme('light', {'fgColor-default': '#000'}), {colorMode: 'light'})
  // Outside a browser, only the forms parsed here resolve: a named color or oklch() needs the browser.
  for (const value of [
    'url(https://example.com/x.png)',
    'red; background: url(x)',
    'var(--x)',
    'expression(alert(1))',
    'red',
    'oklch(0.5 0.1 200)',
  ]) {
    assert.equal(embeddingTheme('light', {'bgColor-default': value}), undefined, value)
  }
  // A token that isn't a color refuses the theme even when its other spelling, a color, comes after it.
  assert.equal(embeddingTheme('dark', {'bgColor-default': 'url(x)', '--bgColor-default': '#0d1117'}), undefined)
})

test('a theme token is one CSS color in any CSS Color 4 form, never a reference, a computation or more than one color', () => {
  for (const value of [
    '#0d1117',
    'rgb(240 246 252 / 50%)',
    'hsl(210 30% 10%)',
    'hsla(210, 30%, 10%, 0.5)',
    'hwb(210 5% 90%)',
    'lab(7% -1 -6)',
    'lch(7% 6 260)',
    'oklab(0.18 -0.004 -0.017)',
    'oklch(0.145 0 0)',
    ' OKLCH(0.985 0 0) ',
    'color(display-p3 0.05 0.07 0.09)',
    'color(srgb-linear 0.1 0.1 0.1 / 0.5)',
    'rebeccapurple',
  ]) {
    assert.equal(singleColorText(value), true, value)
  }
  for (const value of [
    'var(--orca-background)',
    'oklch(var(--l) 0 0)',
    'url(https://example.com/x.png)',
    'attr(data-x type(<color>))',
    'env(safe-area-inset-top)',
    'rgb(calc(1 + 2) 0 0)',
    'oklch(calc(0.5) 0 0)',
    'currentcolor',
    'currentColor',
    'inherit',
    'initial',
    'unset',
    'revert',
    'revert-layer',
    'red blue',
    'red, blue',
    'red; background: url(x)',
    'color-mix(in oklch, red, blue)',
    'light-dark(white, black)',
    'oklch(from var(--x) l c h)',
    'oklch(0.5 0.1 200) oklch(0.6 0.1 200)',
    'expression(alert(1))',
    '',
  ]) {
    assert.equal(singleColorText(value), false, value)
  }
})

test('a color the browser resolves reaches the theme only as the numbers it resolved to, and a refused one never reaches the browser', () => {
  const asked = []
  // A stand-in for the browser's resolution (themeColor in a document): oklch() of a near-black.
  const resolve = value => {
    asked.push(value)
    return value.trim().startsWith('oklch(') ? {r: 10, g: 10, b: 10, a: 1} : themeColor(value)
  }
  assert.deepEqual(embeddingTheme('dark', {'--orca-x': 'var(--y)', 'bgColor-default': 'oklch(0.145 0 0)'}, resolve), {
    colorMode: 'dark',
    colors: {background: 'rgb(10 10 10)'},
  })
  assert.deepEqual(asked, ['oklch(0.145 0 0)'], 'only the tokens the theme reads are resolved')
  // Without a document, themeColor parses the forms it can and refuses the rest before asking anything.
  assert.deepEqual(themeColor('rgb(10 10 10)', undefined), {r: 10, g: 10, b: 10, a: 1})
  assert.equal(themeColor('oklch(0.145 0 0)', undefined), undefined)
  assert.equal(themeColor('var(--x)', undefined), undefined)
})

test("an embedder's annotations mark only this projection's items, in their state's tone", () => {
  const other = encodeAnchor('other', target)
  assert.deepEqual(
    placedAnnotations(
      [
        {anchor, count: 3, state: 'open', label: '3 comments'},
        {anchor: encodeAnchor('deps', {...target, id: 'b'}), state: 'resolved'},
        {anchor: encodeAnchor('deps', {...target, id: 'c'}), state: 'outdated'},
        {anchor: other},
        {anchor: 'not an anchor'},
      ],
      'deps',
    ),
    [
      {target, count: 3, label: '3 comments', tone: 'attention'},
      {target: {...target, id: 'b'}, tone: 'done'},
      {target: {...target, id: 'c'}, tone: 'subtle'},
    ],
  )
  assert.deepEqual(placedAnnotations([{anchor}], undefined), [])
})

test('the connection answers a hello with ready only once a projection is presented, and only after a hello', () => {
  explore(connectionMachine, {
    from: {kind: 'inert', presenting: false},
    events: [{type: 'hello', origin: 'https://review.example'}, {type: 'presented'}, {type: 'withdrawn'}],
    invariants: {
      'only an open connection follows the selection': state =>
        connectionMachine.activities(state).some(activity => activity.type === 'track') === (state.kind === 'open'),
    },
    transitions: {
      'ready is sent only on a hello or once presented, never before a hello': ({from, event, effects}) =>
        effects.length === 0 || from.kind !== 'inert' || event.type === 'hello',
      'an open connection follows a presented view': ({to, event}) => to.kind !== 'open' || event.type !== 'withdrawn',
      'ready goes to the origin the hello came from': ({to, effects}) =>
        effects.every(effect => to.kind === 'open' && effect.origin === to.origin),
    },
    complete: true,
  })
})

/** A frame's window and the page that frames it, which records what it is sent. */
function framed() {
  const parent = {
    posted: [],
    postMessage(data, origin) {
      this.posted.push({data, origin})
    },
  }
  const listeners = new Map()
  const frames = []
  const win = {
    parent,
    addEventListener(type, listener) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener])
    },
    removeEventListener(type, listener) {
      listeners.set(
        type,
        (listeners.get(type) ?? []).filter(item => item !== listener),
      )
    },
    requestAnimationFrame(callback) {
      frames.push(callback)
      return frames.length
    },
    cancelAnimationFrame: () => undefined,
  }
  const dispatch = (data, {source = parent, origin = 'https://review.example'} = {}) => {
    for (const listener of listeners.get('message') ?? []) listener({data, source, origin})
  }
  const flush = () => {
    for (const callback of frames.splice(0)) callback()
  }
  return {win, parent, dispatch, flush, listeners}
}

/** A presented view of the projection `deps` whose selection, drawn where `rect` says, can change. */
function presented() {
  const listeners = new Set()
  const state = {selection: null, selectedRow: undefined, rect: null, selected: []}
  const controller = () => ({
    selection: state.selection,
    selectedRow: state.selectedRow,
    subject: {mode: 'extraction', extraction: {}},
    anchorFor: () => state.rect,
    resolveTarget: asked => (asked.id === 'package:api' ? {status: 'present', rowId: 'package:api'} : {status: 'absent', reason: 'item'}),
    selectTarget(asked) {
      state.selected.push(asked)
      return this.resolveTarget(asked)
    },
  })
  let shown = null
  const view = {
    projection: () => ({id: 'deps', title: 'Dependencies'}),
    revisions: () => ({after: 'a'.repeat(40)}),
    controller: () => shown,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    digests: targets => Promise.resolve(targets.map(item => `sha256:${item.id}`)),
  }
  const change = next => {
    Object.assign(state, next)
    shown = controller()
    for (const listener of Array.from(listeners)) listener()
  }
  return {view, change, state}
}

const types = parent => parent.posted.map(({data}) => data.type)

test('the bridge says nothing until the framing page says hello, and hears only that page', async () => {
  const {win, parent, dispatch} = framed()
  const {view, change} = presented()
  const bridge = createEmbeddingBridge({window: win, view})
  change({})
  // Before a hello, nothing is posted and nothing is taken.
  dispatch(envelope('annotations', {items: [{anchor}]}))
  dispatch(envelope('focus', {anchor}))
  assert.deepEqual(parent.posted, [])
  assert.deepEqual(bridge.annotations.get(), [])
  // A hello from another window (one of the artifact's own frames, say) is ignored.
  dispatch(envelope('hello'), {source: {}})
  assert.deepEqual(parent.posted, [])
  dispatch(envelope('hello'))
  assert.deepEqual(types(parent), ['ready', 'selection'])
  const [ready, selection] = parent.posted
  assert.equal(ready.origin, 'https://review.example')
  assert.deepEqual(ready.data, {
    protocol: 'projections-embed',
    version: 1,
    type: 'ready',
    capabilities: ['selection', 'annotations', 'focus', 'query', 'theme', 'theme-colors'],
    projection: {id: 'deps', title: 'Dependencies'},
    revisions: {after: 'a'.repeat(40)},
  })
  assert.deepEqual(selection.data, {
    protocol: 'projections-embed',
    version: 1,
    type: 'selection',
    anchor: null,
    anchors: [],
    label: null,
    rect: null,
  })
  // A second hello is answered again, with the selection as it is now.
  parent.posted.length = 0
  dispatch(envelope('hello'))
  assert.deepEqual(types(parent), ['ready', 'selection'])
  bridge.dispose()
})

test('a hello before the projection is presented is answered once it is, and an opaque embedder is posted to with *', () => {
  const {win, parent, dispatch} = framed()
  const {view, change} = presented()
  createEmbeddingBridge({window: win, view})
  dispatch(envelope('hello'), {origin: 'null'})
  assert.deepEqual(parent.posted, [])
  change({})
  assert.deepEqual(types(parent), ['ready', 'selection'])
  assert.ok(parent.posted.every(({origin}) => origin === '*'))
})

test('the selection is reported with its anchor, plain label and rectangle, once per change', () => {
  const {win, parent, dispatch, flush} = framed()
  const {view, change} = presented()
  change({})
  createEmbeddingBridge({window: win, view})
  dispatch(envelope('hello'))
  parent.posted.length = 0
  const before = {kind: 'entity', id: 'package:api', side: 'before'}
  change({
    selection: {rowId: 'package:api', targets: [before, target]},
    selectedRow: {label: '<b>api</b>'},
    rect: {x: 10.4, y: 20.6, width: 100, height: 24, side: 'after'},
  })
  flush()
  change({})
  flush()
  assert.deepEqual(
    parent.posted.map(({data}) => data),
    [
      {
        protocol: 'projections-embed',
        version: 1,
        type: 'selection',
        anchor,
        anchors: [encodeAnchor('deps', before), anchor],
        label: '<b>api</b>',
        rect: {x: 10, y: 21, width: 100, height: 24},
      },
    ],
  )
})

test('focus selects a present anchor, and query answers with presence and digests', async () => {
  const {win, parent, dispatch} = framed()
  const {view, change, state} = presented()
  change({})
  createEmbeddingBridge({window: win, view})
  dispatch(envelope('hello'))
  parent.posted.length = 0
  const missing = encodeAnchor('deps', {...target, id: 'gone'})
  dispatch(envelope('focus', {anchor, id: 'f1'}))
  dispatch(envelope('focus', {anchor: missing}))
  assert.deepEqual(state.selected, [target])
  dispatch(envelope('query', {anchors: [anchor, missing, encodeAnchor('other', target), 'nonsense'], id: 'q1'}))
  await new Promise(resolve => {
    setTimeout(resolve, 0)
  })
  assert.deepEqual(
    parent.posted.map(({data: {protocol, version, ...data}}) => data),
    [
      {type: 'anchorStatus', id: 'f1', items: [{anchor, present: true}]},
      {type: 'anchorStatus', items: [{anchor: missing, present: false, reason: 'item'}]},
      {
        type: 'anchorStatus',
        id: 'q1',
        items: [
          {anchor, present: true, digest: 'sha256:package:api'},
          {anchor: missing, present: false, reason: 'item'},
          {anchor: encodeAnchor('other', target), present: false, reason: 'projection'},
          {anchor: 'nonsense', present: false, reason: 'invalid'},
        ],
      },
    ],
  )
})

test('annotations and a theme are taken after a hello; an invalid theme is dropped whole', () => {
  const {win, dispatch} = framed()
  const {view} = presented()
  const bridge = createEmbeddingBridge({window: win, view})
  dispatch(envelope('hello'))
  let heard = 0
  bridge.annotations.subscribe(() => heard++)
  dispatch(envelope('annotations', {items: [{anchor, count: 2, state: 'open'}]}))
  assert.equal(heard, 1)
  assert.deepEqual(bridge.annotations.get(), [{target, count: 2, tone: 'attention'}])
  assert.equal(bridge.annotations.get(), bridge.annotations.get())
  dispatch(envelope('theme', {colorMode: 'dark', tokens: {'bgColor-default': '#0d1117'}}))
  assert.deepEqual(bridge.theme.get(), {colorMode: 'dark', colors: {background: 'rgb(13 17 23)'}})
  dispatch(envelope('theme', {colorMode: 'light', tokens: {'bgColor-default': 'url(x)'}}))
  assert.deepEqual(bridge.theme.get(), {colorMode: 'dark', colors: {background: 'rgb(13 17 23)'}})
})

test('an activated marker is reported by the anchors it carries', () => {
  const {win, parent, dispatch} = framed()
  const {view, change} = presented()
  change({})
  const bridge = createEmbeddingBridge({window: win, view})
  bridge.annotationActivated({rowId: 'package:api', targets: [target], annotations: [{target}]})
  assert.deepEqual(parent.posted, [])
  dispatch(envelope('hello'))
  parent.posted.length = 0
  bridge.annotationActivated({rowId: 'package:api', targets: [target], annotations: [{target}, {target}]})
  assert.deepEqual(
    parent.posted.map(({data}) => data),
    [{protocol: 'projections-embed', version: 1, type: 'annotationActivate', anchor, anchors: [anchor]}],
  )
})

test('messages past the rate cap are dropped, and a page nobody frames never listens', () => {
  const {win, parent, dispatch} = framed()
  const {view, change} = presented()
  change({})
  let clock = 0
  createEmbeddingBridge({window: win, view, now: () => clock})
  for (let index = 0; index < embeddingLimits.inboundMessagesMax; index++) dispatch(envelope('theme', {colorMode: 'light'}))
  dispatch(envelope('hello'))
  assert.deepEqual(parent.posted, [])
  clock += embeddingLimits.inboundWindowMs
  dispatch(envelope('hello'))
  assert.deepEqual(types(parent), ['ready', 'selection'])

  const top = framed()
  top.win.parent = top.win
  createEmbeddingBridge({window: top.win, view})
  assert.equal(top.listeners.get('message'), undefined)
})

test('a translucent color reaches the seed at the precision it was sent, as the text itself would', () => {
  // rgba(0, 0, 0, 0.5) on white is #808080; rounded to a hex alpha (128/255) it would be #7f7f7f.
  const theme = embeddingTheme('light', {'bgColor-default': 'rgba(0, 0, 0, 0.5)', 'fgColor-default': 'rgb(0.4 10.6 20)'})
  assert.deepEqual(theme?.colors, {background: 'rgb(0 0 0 / 0.5)', text: 'rgb(0.4 10.6 20)'})
  assert.deepEqual(
    [theme?.colors?.background, theme?.colors?.text].map(color => parseColor(color)),
    [parseColor('rgba(0, 0, 0, 0.5)'), parseColor('rgb(0.4 10.6 20)')],
  )
})

test("a theme's colors, keyed as a seed's mode is, resolve as its tokens do", () => {
  assert.deepEqual(embeddingThemeColors('dark'), {colorMode: 'dark'})
  assert.deepEqual(
    embeddingThemeColors('dark', {background: ' #0d1117 ', text: 'rgb(240 246 252)', accent: '#4493f8'}),
    embeddingTheme('dark', {'bgColor-default': '#0d1117', 'fgColor-default': 'rgb(240 246 252)', 'fgColor-accent': '#4493f8'}),
  )
  assert.deepEqual(embeddingThemeColors('light', {text: '#000'}), {colorMode: 'light'})
  assert.equal(embeddingThemeColors('light', {background: 'var(--x)'}), undefined)
  // A key the bridge refuses, such as a seed's font family, refuses the theme here too.
  assert.equal(embeddingThemeColors('dark', {background: '#000', sans: 'Inter'}), undefined)
})

test('each token is resolved as it comes, though another has the same value', () => {
  let calls = 0
  const once = value => (++calls === 1 ? parseColor(value) : undefined)
  assert.equal(embeddingTheme('dark', {'bgColor-default': '#000000', 'fgColor-default': '#000000'}, once), undefined)
  assert.equal(calls, 2)
})

test('each color a resolver gives is kept as it was then, though the resolver gives the same object again', () => {
  const shared = {r: 0, g: 0, b: 0, a: 1}
  const reused = value => Object.assign(shared, parseColor(value))
  assert.deepEqual(
    embeddingTheme('dark', {'bgColor-default': '#000000', 'fgColor-default': '#ffffff'}, reused),
    embeddingTheme('dark', {'bgColor-default': '#000000', 'fgColor-default': '#ffffff'}),
  )
})

test("in a browser, a color it wouldn't take isn't one, though a lenient reading has numbers", () => {
  const browser = supports => ({defaultView: {CSS: {supports: () => supports}}})
  assert.equal(themeColor('rgb(12 34 56 1)', browser(false)), undefined)
  assert.deepEqual(themeColor('rgb(12 34 56)', browser(true)), parseColor('rgb(12 34 56)'))
})
