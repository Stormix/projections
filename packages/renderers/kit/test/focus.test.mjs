import {test} from 'node:test'
import assert from 'node:assert/strict'
import {focusArea} from '../dist/graph-canvas/focus.js'
import {createModel, focusContainers, focusedIds} from '../dist/index.js'
import {drawsFocus} from '../dist/react/shell/focus.js'

// A dependency path laid out left to right, root to the added package `new`, which depends on `leaf`: the Changes scope
// shows the whole path as the context that pulls the change in.
const path = ['root', 'a', 'b', 'c', 'd', 'parent', 'new', 'leaf']
const node = (id, index) => ({id, x: index * 200, y: 0, width: 120, height: 40})
const link = (from, to, status = 'unchanged') => ({
  id: `${from}>${to}`,
  fromId: from,
  toId: to,
  status,
  points: [
    {x: path.indexOf(from) * 200 + 60, y: 0},
    {x: path.indexOf(to) * 200 - 60, y: 0},
  ],
})
const frame = {
  nodes: path.map(node),
  edges: [...path.slice(1).map((to, index) => link(path[index], to, to === 'new' ? 'added' : 'unchanged'))],
}
const transition = Object.assign(() => frame, {diff: frame})
const model = {mode: 'comparison', entities: path.map(id => ({id, status: id === 'new' ? 'added' : 'unchanged'}))}
const shown = new Set([...path, ...frame.edges.map(edge => edge.id)])
const framed = area => area && area.cards.map(card => path[(card.x + card.width / 2) / 200]).toSorted()

test('--focus changes under a wide Changes scope frames the changes and one neighbour, not the whole path', () => {
  const area = focusArea(transition, true, model, {on: 'changes'}, shown)
  assert.deepEqual(framed(area), ['leaf', 'new', 'parent'])
  // Hugging the area, an image is as wide as the change and its neighbours, not the path from the root.
  assert.ok(area.box.x > node('d', path.indexOf('d')).x + 60, 'the path before the change is left out')
  assert.ok(area.box.x + area.box.width >= node('leaf', path.indexOf('leaf')).x + 60, 'the change and its dependency are framed')
  assert.equal(area.drawn.length, path.length, 'every drawn card still bounds where the view may stop')
})

test('only scope context is a neighbour: a card the scope leaves out is not framed', () => {
  const area = focusArea(transition, true, model, {on: 'changes'}, new Set(['new', 'parent', 'parent>new']))
  assert.deepEqual(framed(area), ['new', 'parent'])
})

test('without a scope, and for other focus requests, framing is unchanged; a diff without a request frames nothing', () => {
  assert.deepEqual(framed(focusArea(transition, true, model, {on: 'changes'})), ['new', 'parent'], 'a changed relationship brings its ends')
  // A diff, in the Changes scope or not, opens at its start: only a request frames anything.
  assert.equal(focusArea(transition, true, model, undefined), undefined)
  assert.equal(focusArea(transition, true, model, undefined, shown), undefined)
  assert.equal(focusArea(transition, true, model, {fit: true}, shown), undefined)
  assert.equal(focusArea(transition, true, model, {on: 'all'}, shown), undefined)
  assert.equal(focusArea(transition, false, model, undefined, shown), undefined)
  assert.deepEqual(framed(focusArea(transition, true, model, {id: 'b'}, shown)), ['a', 'b', 'c'])
})

test('a list focuses only what a request names: nothing for a diff on its own', () => {
  const rows = {
    mode: 'comparison',
    entities: [
      {id: 'a', status: 'unchanged'},
      {id: 'b', status: 'modified'},
    ],
    relationships: [{id: 'a>b', status: 'added'}],
  }
  assert.equal(focusedIds(rows, undefined), undefined)
  assert.equal(focusedIds(rows, {fit: true}), undefined)
  assert.equal(focusedIds(rows, {on: 'all'}), undefined)
  assert.deepEqual([...focusedIds(rows, {on: 'changes'})], ['b', 'a>b'])
  assert.deepEqual([...focusedIds(rows, {id: 'a'})], ['a'])
  assert.equal(focusedIds({...rows, mode: 'extraction'}, {on: 'changes'}), undefined)
})

test("in the Changes scope, identity changes and changed containment links are framed though they don't change status", () => {
  const changes = ['leaf', 'new', 'parent']
  // A split's further part keeps `unchanged`: it is framed with its neighbours, in scope only.
  const split = {...model, entities: model.entities.map(row => (row.id === 'b' ? {...row, correspondence: 'split'} : row))}
  assert.deepEqual(framed(focusArea(transition, true, split, {on: 'changes'}, shown)), ['a', 'b', 'c', ...changes].toSorted())
  assert.deepEqual(framed(focusArea(transition, true, split, {on: 'changes'})), ['new', 'parent'])
  // So is a relationship's further part, with the cards at its ends.
  const part = {...frame, edges: frame.edges.map(edge => (edge.id === 'c>d' ? {...edge, correspondence: 'split'} : edge))}
  const parted = Object.assign(() => part, {diff: part})
  assert.deepEqual(framed(focusArea(parted, true, model, {on: 'changes'}, shown)), ['c', 'd', ...changes].toSorted())
  // A changed containment link has no route: its boundary draws it, and its member card is framed.
  const boxed = {
    nodes: [...frame.nodes, {id: 'box', group: true, x: 0, y: 0, width: 400, height: 200}],
    edges: [...frame.edges, {id: 'box>root', fromId: 'box', toId: 'root', status: 'added', containment: true, points: []}],
  }
  const contained = Object.assign(() => boxed, {diff: boxed})
  assert.deepEqual(
    framed(focusArea(contained, true, model, {on: 'changes'}, new Set([...shown, 'box', 'box>root']))),
    ['root', ...changes].toSorted(),
  )
})

test("a diff's opening holds a changed card as wide as the view, from the card's own corner", async () => {
  const {busiestWindow} = await import('../dist/index.js')
  const card = (x, width) => ({x, y: 100, width, height: 60})
  const changed = card(1000, 280)
  const area = {cards: [card(0, 100), card(120, 100), changed], changed: [changed]}
  assert.deepEqual(busiestWindow(area, {width: 280, height: 400}, 'vertical'), {x: 1000, y: 92})
  // With room to spare, the window keeps its margin before the card.
  assert.equal(busiestWindow(area, {width: 400, height: 400}, 'vertical').x, 992)
})

test('an item the picture may not draw on its own opens on what holds it, nearest first', () => {
  const entity = id => ({id, kind: id.split(':')[0], label: id})
  const contains = (from, to) => ({id: `${from}>${to}`, kind: 'contains', from, to})
  const evals = createModel({
    mode: 'extraction',
    projection: {id: 'evals', title: 'Evals', renderer: 'custom'},
    extraction: {
      protocolVersion: 0,
      schema: 'graph/v0',
      entities: ['area:merge', 'eval:merge', 'stimulus:merge/one', 'expect:merge/one/a', 'tool:other'].map(entity),
      relationships: [
        contains('area:merge', 'eval:merge'),
        contains('eval:merge', 'stimulus:merge/one'),
        contains('stimulus:merge/one', 'expect:merge/one/a'),
        {id: 'uses', kind: 'uses', from: 'tool:other', to: 'expect:merge/one/a'},
        // A cycle ends the walk rather than repeating it.
        contains('expect:merge/one/a', 'area:merge'),
      ],
    },
  })
  assert.deepEqual(focusContainers(evals, 'expect:merge/one/a'), ['stimulus:merge/one', 'eval:merge', 'area:merge'])
  assert.deepEqual(focusContainers(evals, 'tool:other'), [])
  // The picture opens on an item it draws, or one a fold or a container it draws presents; not on an ID it draws
  // nothing of (mistyped, or left out by a cap or the Changes scope).
  const element = (id, aliases, placed = null) => ({
    getAttribute: name => (name === 'data-entity-id' ? id : (aliases ?? null)),
    closest: () => placed,
  })
  // A container that places its own view, opening on the focused item or not.
  const placedBy = opens => ({hasAttribute: name => opens && name === 'data-projections-opens-focus'})
  const page = elements => ({querySelectorAll: () => elements})
  const drawn = page([element('uses'), element('fold', JSON.stringify(['tool:other'])), element('eval:merge')])
  const all = () => true
  assert.equal(drawsFocus(drawn, 'uses', [], all), true)
  assert.equal(drawsFocus(drawn, 'tool:other', [], all), true)
  assert.equal(drawsFocus(drawn, 'expect:merge/one/a', focusContainers(evals, 'expect:merge/one/a'), all), true)
  assert.equal(drawsFocus(drawn, 'does-not-exist', [], all), false)
  assert.equal(drawsFocus(page([element('uses')]), 'tool:other', [], all), false)
  assert.equal(drawsFocus(null, 'uses', []), false)
  // Drawn where a renderer places its own view: opened on only where that renderer opens on the item, else unsaid.
  assert.equal(drawsFocus(page([element('uses', null, placedBy(true))]), 'uses', [], all), true)
  assert.equal(drawsFocus(page([element('uses', null, placedBy(false))]), 'uses', [], all), undefined)
  // An element kept but not shown (a removed row faded out at After) isn't drawn.
  assert.equal(
    drawsFocus(drawn, 'uses', [], () => false),
    false,
  )
})
