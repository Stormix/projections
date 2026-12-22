import {test} from 'node:test'
import assert from 'node:assert/strict'
import {
  declaredKindLabels,
  edgeLabels,
  kindsAmbiguous,
  labelText,
  lineSpline,
  pillSize,
  placeEdgeLabels,
  straightRuns,
} from '../dist/index.js'

// Two cards joined by two kinds (an Aspire front end that references and waits for its API), and a third relationship.
const edges = [
  {key: 'r', fromId: 'web', toId: 'api', kind: 'references', change: 'unchanged'},
  {key: 'w', fromId: 'web', toId: 'api', kind: 'waits-for', change: 'modified'},
  {key: 'd', fromId: 'api', toId: 'db', kind: 'references', change: 'added'},
]
const aspire = {before: {vocabularies: ['aspire/v0']}, after: {vocabularies: ['aspire/v0']}}
const context = {
  comparing: true,
  kindsBetween: (from, to) => (from === 'web' && to === 'api' ? 2 : 1),
  kindLabel: declaredKindLabels(aspire),
}
const texts = result => Object.fromEntries(result.labels.map(label => [label.key, labelText(label)]))

test('only two cards joined by more than one kind of relationship are ambiguous', () => {
  assert.equal(kindsAmbiguous(0), false)
  assert.equal(kindsAmbiguous(1), false)
  assert.equal(kindsAmbiguous(2), true)
  assert.equal(kindsAmbiguous(3), true)
})

test('an ambiguous pair that changed alike is one route with one label naming each kind, and every other relationship has none', () => {
  const alike = edges.map(edge => ({...edge, change: edge.key === 'd' ? 'added' : 'modified'}))
  const result = edgeLabels(alike, context)
  assert.deepEqual(texts(result), {r: 'references · waits for'})
  assert.deepEqual([...result.merged], ['w'])
  const [label] = result.labels
  assert.deepEqual(label.members, ['r', 'w'])
  assert.deepEqual(
    label.parts.map(part => part.tone),
    ['modified', 'muted', 'modified'],
    'the kinds in their change hue, the separator muted',
  )
  // Outside a comparison (one extraction) every kind is muted.
  assert.ok(edgeLabels(alike, {...context, comparing: false}).labels[0].parts.every(part => part.tone === 'muted'))
})

test("relationships of a pair that changed differently keep a route and a label each, so neither takes the other's change", () => {
  // The reference is unchanged and the wait modified: one arrow would draw the reference as modified too.
  const result = edgeLabels(edges, context)
  assert.deepEqual(texts(result), {r: 'references', w: 'waits for'})
  assert.deepEqual([...result.merged], [])
  assert.deepEqual(
    result.labels.map(label => label.parts.map(part => part.tone)),
    [['muted'], ['modified']],
  )
})

test('each kind of a label is as highlighted as its own relationships, so one changing in a later step lights up then', () => {
  const alike = edges.map(edge => ({...edge, change: 'modified', emphasis: edge.key === 'w' ? 0.4 : 0}))
  const [merged] = edgeLabels(alike, context).labels
  assert.deepEqual(texts({labels: [merged]}), {r: 'references · waits for'})
  assert.deepEqual(
    merged.parts.map(part => part.emphasis),
    [0, 0, 0.4],
    'the wait highlighted in its step, the reference and the separator not',
  )
})

test("a kind's words come only from a declared vocabulary, never from its identifier", () => {
  assert.equal(declaredKindLabels(aspire)('waits-for'), 'waits for')
  assert.equal(declaredKindLabels({after: {vocabularies: ['dependency-injection/v0']}})('waits-for'), undefined)
  assert.equal(declaredKindLabels({after: {vocabularies: ['not-a-vocabulary/v0']}})('references'), undefined)
  // A pair no vocabulary names keeps a route each, and no label.
  const unnamed = edgeLabels(edges, {...context, kindLabel: declaredKindLabels({})})
  assert.deepEqual(unnamed.labels, [])
  assert.deepEqual([...unnamed.merged], [])
})

const card = (x, y, width = 100, height = 40) => ({x, y, width, height})
const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
const label = (key, text) => ({key, members: [key], parts: [{text, tone: 'muted'}]})

test('a label sits on its longest straight run, clear of every card and every other label', () => {
  const long = [...lineSpline({x: 0, y: 0}, {x: 0, y: 20}), ...lineSpline({x: 0, y: 20}, {x: 0, y: 200}).slice(1)]
  assert.equal(straightRuns(long).length, 1, 'collinear segments form one run')
  const routes = new Map([
    ['a', long],
    ['b', lineSpline({x: 150, y: 0}, {x: 150, y: 200})],
  ])
  const cards = [card(-50, -40), card(-50, 200), card(240, 90, 120, 20)]
  const {placed, hidden} = placeEdgeLabels(
    [...routes].map(([key, route]) => ({label: label(key, 'references · waits for'), route})),
    {cards, lines: routes},
  )
  assert.deepEqual(hidden, [])
  for (const one of placed) {
    assert.ok(!cards.some(box => overlaps(one.box, box)), `${one.label.key} overlaps a card`)
    assert.ok(!placed.some(other => other !== one && overlaps(one.box, other.box)), `${one.label.key} overlaps a label`)
    assert.ok(Math.abs(one.centre.x - routes.get(one.label.key)[0].x) < 0.5, `${one.label.key} is off its route`)
  }
})

test('a label with no room is left out, never shrunk, and one left out at either end of a transition stays out', () => {
  const short = new Map([['a', lineSpline({x: 0, y: 0}, {x: 0, y: 40})]])
  const request = [{label: label('a', 'references · waits for'), route: short.get('a')}]
  assert.deepEqual(
    placeEdgeLabels(request, {cards: [card(-200, 2, 400, 36)], lines: short}).hidden.map(one => one.key),
    ['a'],
  )
  assert.equal(placeEdgeLabels(request, {cards: [], lines: short}).placed.length, 1)
  assert.deepEqual(placeEdgeLabels(request, {cards: [], lines: short, hidden: new Set(['a'])}).placed, [])
  // A pill the drawing's bounds can't hold is left out, never cut off by the view.
  assert.deepEqual(placeEdgeLabels(request, {cards: [], lines: short, frame: card(-10, -5, 20, 50)}).placed, [])
  assert.equal(placeEdgeLabels(request, {cards: [], lines: short, frame: card(-200, -50, 400, 140)}).placed.length, 1)
})

test('a label a move keeps is drawn with no room rather than blinking out, and one it pins rides its route', () => {
  const short = new Map([['a', lineSpline({x: 0, y: 0}, {x: 0, y: 40})]])
  const request = [{label: label('a', 'references · waits for'), route: short.get('a')}]
  const crowded = {cards: [card(-200, 2, 400, 36)], lines: short}
  assert.deepEqual(placeEdgeLabels(request, crowded).placed, [])
  const [kept] = placeEdgeLabels(request, {...crowded, kept: new Set(['a'])}).placed
  assert.ok(kept, 'a kept label is drawn')
  assert.deepEqual(kept.centre, placeEdgeLabels(request, {cards: [], lines: short}).placed[0].centre, 'at its first place')
  // On a route too short to offer any place, it sits at the route's middle.
  const tiny = lineSpline({x: 0, y: 0}, {x: 0, y: 10})
  const [middle] = placeEdgeLabels([{label: label('a', 'waits for'), route: tiny}], {
    cards: [],
    lines: new Map([['a', tiny]]),
    kept: new Set(['a']),
  }).placed
  assert.ok(middle && Math.abs(middle.centre.x) < 0.5 && Math.abs(middle.centre.y - 5) < 0.5, 'at the middle of a 10-unit route')
  // Pinned a quarter of the way along, it is there wherever its route has moved to, free or not.
  const moved = lineSpline({x: 100, y: 0}, {x: 100, y: 200})
  const [pinned] = placeEdgeLabels([{label: label('a', 'waits for'), route: moved}], {
    cards: [card(0, 0, 300, 200)],
    lines: new Map([['a', moved]]),
    pinned: new Map([['a', {share: 0.25, hang: 0}]]),
  }).placed
  assert.ok(pinned && Math.abs(pinned.centre.x - 100) < 0.5 && Math.abs(pinned.centre.y - 50) < 0.5, 'a quarter of the way along')
})

test('a label with no room centered on its line hangs from it, its first letter on the line, covering no other line', () => {
  const measure = text => text.length * 6
  const route = lineSpline({x: 0, y: 0}, {x: 0, y: 200})
  // Another relationship's line 20 to the left: a centered pill, 66 wide, would cover it everywhere.
  const lines = new Map([
    ['a', route],
    ['z', lineSpline({x: -20, y: 0}, {x: -20, y: 200})],
  ])
  const [hung] = placeEdgeLabels([{label: label('a', 'waits for'), route}], {cards: [], lines, measure}).placed
  assert.ok(hung, 'it is placed')
  assert.equal(hung.hang, 1, 'hung')
  assert.equal(hung.anchor.x, 0, 'from its own line')
  // Its first letter's middle on the line: inset 6, then half a letter.
  assert.equal(hung.box.x + 6 + measure('w') / 2, 0)
  assert.ok(hung.box.x > -20 + 1, 'its border keeps off the other line')
  assert.ok(hung.box.y > 10 && hung.box.y + hung.box.height < 190, 'clear of its route’s ends')
  // With room, the same label is centered on its line.
  const [centered] = placeEdgeLabels([{label: label('a', 'waits for'), route}], {cards: [], lines: new Map([['a', route]]), measure}).placed
  assert.equal(centered.hang, 0)
  assert.equal(centered.centre.x, 0)
})

test('a label a transition hangs at both ends hangs in every frame between, crowded rather than jumping to another place', () => {
  const measure = text => text.length * 6
  const route = lineSpline({x: 0, y: 0}, {x: 0, y: 200})
  const request = [{label: label('a', 'waits for'), route}]
  // Mid-reflow, another line runs through every place it could hang (its pill reaching right, -9 to 57), but leaves room
  // centered (-33 to 33).
  const blocking = new Map([
    ['a', route],
    ['z', lineSpline({x: 45, y: 0}, {x: 45, y: 200})],
  ])
  const free = placeEdgeLabels(request, {cards: [], lines: blocking, measure}).placed[0]
  assert.equal(free.hang, 0, 'otherwise centered')
  const [hung] = placeEdgeLabels(request, {cards: [], lines: blocking, measure, hung: new Set(['a'])}).placed
  assert.equal(hung.hang, 1, 'still hung')
  assert.equal(hung.crowded, true)
  assert.equal(hung.box.x + 6 + measure('w') / 2, 0, 'its first letter on its own line')
  // With room to hang, it hangs freely.
  const [room] = placeEdgeLabels(request, {cards: [], lines: new Map([['a', route]]), measure, hung: new Set(['a'])}).placed
  assert.equal(room.hang, 1)
  assert.equal(room.crowded, undefined)
})

test('a label placed off its run never pushes out one placed as before, and a move carries how far it hangs', () => {
  const measure = text => text.length * 6
  const routes = new Map([
    ['a', lineSpline({x: 0, y: 0}, {x: 0, y: 200})],
    ['b', lineSpline({x: 60, y: 0}, {x: 60, y: 200})],
    ['z', lineSpline({x: -20, y: 0}, {x: -20, y: 200})],
  ])
  const request = key => ({label: label(key, 'waits for'), route: routes.get(key)})
  const alone = placeEdgeLabels([request('b')], {cards: [], lines: routes, measure}).placed[0]
  // `a` sorts first, but finds no centered place; `b` keeps the place it has without `a`, and `a` hangs clear of it.
  const {placed, hidden} = placeEdgeLabels([request('a'), request('b')], {cards: [], lines: routes, measure})
  assert.deepEqual(hidden, [])
  const [a, b] = placed
  assert.deepEqual(b.box, alone.box)
  assert.equal(a.hang, 1)
  assert.ok(!overlaps(a.box, b.box), 'the pills overlap')
  // Halfway through a move from centered to hung, it is drawn halfway between, at the share it is carried to.
  const [carried] = placeEdgeLabels([request('a')], {
    cards: [],
    lines: routes,
    measure,
    pinned: new Map([['a', {share: 0.5, hang: 0.5}]]),
  }).placed
  const shift = carried.box.width / 2 - 6 - measure('w') / 2
  assert.equal(carried.anchor.y, 100)
  assert.equal(carried.centre.x, shift / 2)
})

test('a label on an S-bend sits on its curve, and never covers another line or crosses a boundary outline', () => {
  // An S-bend from (0, 0) to (60, 120), with no straight run.
  const bend = [
    {x: 0, y: 0},
    {x: 0, y: 60},
    {x: 60, y: 60},
    {x: 60, y: 120},
  ]
  const request = [{label: label('a', 'waits for'), route: bend}]
  const [placed] = placeEdgeLabels(request, {cards: [], lines: new Map([['a', bend]])}).placed
  assert.ok(placed && Math.abs(placed.centre.x - 30) < 10 && Math.abs(placed.centre.y - 60) < 10, 'it sits near the bend middle')
  const across = new Map([
    ['a', bend],
    ['other', lineSpline({x: 30, y: -100}, {x: 30, y: 220})],
  ])
  // Another line runs through every place centered on it: the pill hangs from a steep stretch, clear of that line.
  const [hung] = placeEdgeLabels(request, {cards: [], lines: across}).placed
  assert.equal(hung?.hang, 1)
  assert.ok(hung.box.x > 30 || hung.box.x + hung.box.width < 30, 'it covers the other line')
  const outline = {x: 20, y: -50, width: 200, height: 220}
  const kept = placeEdgeLabels(request, {cards: [], lines: new Map([['a', bend]]), outlines: [outline]}).placed
  for (const one of kept) assert.ok(one.box.x >= outline.x || one.box.x + one.box.width <= outline.x, 'it straddles the outline')
})

test('a wide label fits on a short route running across it, keeping clear of its ends only along the route', () => {
  // A route between two layers of cards 100 units apart, with a small jog (no straight run), and a pill wider than the
  // route is long.
  const jog = [
    {x: 0, y: 0},
    {x: 0, y: 50},
    {x: 6, y: 50},
    {x: 6, y: 100},
  ]
  const request = [{label: label('a', 'references · waits for'), route: jog}]
  const cards = [card(-50, -40), card(-44, 100)]
  const {placed, hidden} = placeEdgeLabels(request, {cards, lines: new Map([['a', jog]])})
  assert.deepEqual(hidden, [])
  assert.ok(placed[0].box.width > 100, 'the pill is wider than the route is long')
  assert.ok(!cards.some(box => overlaps(placed[0].box, box)), 'it overlaps a card')
})

test('two relationships drawn as one arrow keep their own routes when its label has no room', async () => {
  const {labelLinks} = await import('../dist/react/graph-canvas/labelled-links.js')
  const {drawnEdge} = await import('../dist/graph-canvas/edges.js')
  const node = (id, y) => ({id, x: 100, y, width: 100, height: 40, opacity: 1})
  const web = node('web', 50),
    api = node('api', 400)
  const link = (key, kind, x) => {
    const edge = {key, id: key, fromId: 'web', toId: 'api', opacity: 1, points: lineSpline({x, y: 70}, {x, y: 380})}
    return {
      edge,
      arrow: drawnEdge(edge, web, api),
      relationship: {kind},
      name: `web → api, ${kind}`,
      emphasis: 0,
      change: 'modified',
      paint: {},
      crosses: [],
    }
  }
  const links = [link('r', 'references', 95), {...link('w', 'waits-for', 105), emphasis: 0.5, paint: {stroke: 'wait'}}]
  const canvas = {
    comparing: false,
    model: aspire,
    nodes: [web, api],
    nodeById: new Map([web, api].map(each => [each.id, each])),
    blocks: [],
    blockOf: new Map(),
    borders: {normal: 1, strong: 2},
  }
  const merged = labelLinks(links, canvas)
  assert.equal(merged.placed.length, 1)
  const carrier = merged.links.find(drawn => drawn.members)
  assert.deepEqual(
    carrier.members.map(member => member.id),
    ['r', 'w'],
  )
  assert.equal(merged.links.find(drawn => drawn.edge.key === 'w').mergedInto, 'r', "the wait's own element lies on the arrow")
  // Highlighted in the wait's step though it carries the reference, and the wait drawn in the arrow's paint.
  assert.equal(carrier.emphasis, 0.5)
  assert.deepEqual(carrier.paint, {stroke: 'wait'})
  assert.deepEqual(merged.links.find(drawn => drawn.edge.key === 'w').paint, carrier.paint)
  // Left out (no room, or out throughout a transition), the label leaves each relationship its own route and element.
  const apart = labelLinks(links, {...canvas, hidden: new Set(['r'])})
  assert.deepEqual(apart.placed, [])
  assert.deepEqual(
    apart.hidden.map(left => left.key),
    ['r'],
  )
  assert.deepEqual(apart.links, links)
  // Routes round opposite sides of a card between them would average through it: they keep their own.
  const between = node('between', 225)
  const around = [link('r', 'references', 30), link('w', 'waits-for', 170)]
  const cards = [web, api, between]
  const kept = labelLinks(around, {...canvas, nodes: cards, nodeById: new Map(cards.map(each => [each.id, each]))})
  assert.deepEqual(kept.links, around)
  assert.deepEqual(
    kept.hidden.map(left => left.key),
    ['r'],
  )
})

test("the labels left out at a transition's ends are placed once for it, not every frame it plays", async () => {
  const {transitionHidden} = await import('../dist/react/graph-canvas/labelled-links.js')
  let framed = 0
  const transition = () => {
    framed++
    return {nodes: [], blocks: [], edges: []}
  }
  const rows = new Map()
  const placing = {
    comparing: true,
    model: {...aspire, relationships: [], entityRow: {before: rows, after: rows}},
    borders: {normal: 1, strong: 2},
    frame: {x: 0, y: 0, width: 400, height: 300},
    drawing: {},
    labelsIn: {before: new Map(), after: new Map()},
  }
  const first = transitionHidden(transition, placing)
  assert.equal(framed, 2, 'both ends')
  // Played on: a new drawing each frame, the same placement.
  assert.equal(transitionHidden(transition, {...placing, drawing: {}}), first)
  assert.equal(framed, 2)
  // Resized: placed again.
  transitionHidden(transition, {...placing, frame: {...placing.frame, width: 500}})
  assert.equal(framed, 4)
})

test("a pill recedes with its arrow outside a focus, and an animated drawing keeps the note's band while it says nothing", async () => {
  const {createElement} = await import('react')
  const {renderToStaticMarkup} = await import('react-dom/server')
  const {EdgeLabelLayer, EdgeLabelNote} = await import('../dist/react/graph-canvas/edge-labels.js')
  const pill = key => ({
    label: {
      key,
      members: [key],
      parts: [
        {text: 'references', tone: 'muted', emphasis: 0},
        {text: 'waits for', tone: 'added', emphasis: 1},
      ],
    },
    box: {x: 0, y: 0, width: 80, height: 16},
    centre: {x: 40, y: 8},
    anchor: {x: 40, y: 8},
    hang: 0,
  })
  const markup = renderToStaticMarkup(
    createElement(
      'svg',
      null,
      createElement(EdgeLabelLayer, {
        placed: [pill('a'), pill('b')],
        opacityOf: () => 1,
        recedes: key => key === 'b',
        inkOf: key => (key === 'a' ? 'var(--green)' : undefined),
      }),
    ),
  )
  // Each pill is tinted from its arrow's color, which the stylesheet mixes into its fill and border.
  assert.match(markup, /class="pk-edge-label" opacity="1" style="--pk-edge-label-ink:var\(--green\)" data-edge-label-of="a"/u)
  assert.match(markup, /class="pk-edge-label receded" opacity="1" data-edge-label-of="b"/u)
  // A changed word's hue takes the pill's share of the text color, so it reads on a pill tinted with that hue.
  assert.match(markup, /<tspan class="pk-edge-label-muted">references<\/tspan>/u)
  assert.match(
    markup,
    /class="pk-edge-label-added" style="fill:color-mix\(in srgb, var\(--muted\) 0%, color-mix\(in srgb, var\(--text\) var\(--pk-edge-label-word-share, 0%\), var\(--green\)\) 100%\)">waits for/u,
  )
  // Nothing hidden: reserved, the band is drawn, hidden and unannounced; else nothing.
  const reserved = renderToStaticMarkup(createElement(EdgeLabelNote, {hidden: [], reserved: true}))
  assert.match(reserved, /class="pk-edge-label-note graph-notice-reserved" aria-hidden="true"/u)
  assert.equal(renderToStaticMarkup(createElement(EdgeLabelNote, {hidden: [], reserved: false})), '')
  const said = renderToStaticMarkup(createElement(EdgeLabelNote, {hidden: [{key: 'a'}], reserved: true}))
  assert.match(
    said,
    /role="note" title="1 edge label had no room: hover an edge for its kinds\." data-edge-labels-hidden="a">1 edge label had no room/u,
  )
})

test("a renamed pair's words take the rename's hue, and a pill grows with its text's size", () => {
  const renamed = edges.filter(edge => edge.key !== 'd').map(edge => ({...edge, change: 'renamed', emphasis: 1}))
  assert.deepEqual(
    edgeLabels(renamed, context).labels[0].parts.map(part => part.tone),
    ['renamed', 'muted', 'renamed'],
  )
  const named = {parts: [{text: 'references', tone: 'muted', emphasis: 0}]}
  const measure = text => text.length * 6
  assert.equal(pillSize(named, measure).height, 18)
  // Text twice the size: a pill twice as tall, so its glyphs stay inside the box collisions are checked against.
  assert.equal(pillSize(named, measure, 2).height, 36)
  assert.equal(pillSize(named, measure, 2).width, pillSize(named, measure).width)
})

test('only a pair whose kinds a declared vocabulary all names is labelled, so only then does a drawing reserve its note', async () => {
  const {labelledPairs} = await import('../dist/graph-canvas/relationship-fields.js')
  const rows = new Map(['web', 'api'].map(id => [id, id]))
  const relationship = kind => ({id: `${kind}:web->api`, kind, from: 'web', to: 'api'})
  const row = kind => ({id: `${kind}:web->api`, status: 'unchanged', before: relationship(kind), after: relationship(kind)})
  const model = kinds => ({relationships: kinds.map(row), entityRow: {before: rows, after: rows}})
  assert.equal(labelledPairs({...model(['references', 'waits-for']), ...aspire}), true)
  // No vocabulary names them, a kind it doesn't name, or only one kind: none.
  assert.equal(labelledPairs(model(['references', 'waits-for'])), false)
  assert.equal(labelledPairs({...model(['references', 'calls']), ...aspire}), false)
  assert.equal(labelledPairs({...model(['references']), ...aspire}), false)
})

test("an arrow labelled with one kind beside its pair's other arrow is inspected directly, not through a list", async () => {
  const {labelLinks} = await import('../dist/react/graph-canvas/labelled-links.js')
  const {drawnEdge} = await import('../dist/graph-canvas/edges.js')
  const node = (id, y) => ({id, x: 100, y, width: 100, height: 40, opacity: 1})
  const web = node('web', 50),
    api = node('api', 400)
  const link = (key, kind, change, x) => {
    const edge = {key, id: key, fromId: 'web', toId: 'api', opacity: 1, points: lineSpline({x, y: 70}, {x, y: 380})}
    return {
      edge,
      arrow: drawnEdge(edge, web, api),
      relationship: {kind},
      name: `web → api, ${kind}`,
      emphasis: 0,
      change,
      paint: {},
      crosses: [],
    }
  }
  // They changed differently: each keeps its own arrow and its own label.
  const links = [link('r', 'references', 'unchanged', 60), link('w', 'waits-for', 'added', 140)]
  const canvas = {
    comparing: true,
    model: aspire,
    nodes: [web, api],
    nodeById: new Map([web, api].map(each => [each.id, each])),
    blocks: [],
    blockOf: new Map(),
    borders: {normal: 1, strong: 2},
  }
  const drawn = labelLinks(links, canvas)
  assert.ok(drawn.placed.length > 0, 'labelled')
  assert.ok(
    drawn.links.every(each => each.members === undefined),
    'no list for an arrow that draws one relationship',
  )
})

test('a pill keeps clear of another line between the points it is sampled at, as where two arrows fork', () => {
  const own = lineSpline({x: 0, y: 0}, {x: 0, y: 200})
  const request = [{label: label('a', 'references · waits for'), route: own}]
  const [first] = placeEdgeLabels(request, {cards: [], lines: new Map([['a', own]])}).placed
  // Another line clipping that place's corner by a sliver shorter than the line's sampling.
  const right = first.box.x + first.box.width
  const [from, to] = [
    {x: right - 40, y: first.box.y - 39.5},
    {x: right + 40, y: first.box.y + 40.5},
  ]
  const lines = new Map([
    ['a', own],
    ['b', lineSpline(from, to)],
  ])
  const [{box}] = placeEdgeLabels(request, {cards: [], lines}).placed
  for (let step = 0; step <= 2000; step++) {
    const point = {x: from.x + ((to.x - from.x) * step) / 2000, y: from.y + ((to.y - from.y) * step) / 2000}
    const within = point.x > box.x && point.x < box.x + box.width && point.y > box.y && point.y < box.y + box.height
    assert.ok(!within, `the pill at ${JSON.stringify(box)} covers the other line at ${JSON.stringify(point)}`)
  }
})
