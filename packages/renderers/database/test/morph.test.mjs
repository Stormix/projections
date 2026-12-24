import {test} from 'node:test'
import assert from 'node:assert/strict'

// A scope switch between two layouts of a schema: what only one draws fades with the move rather than going or coming in
// one frame.

const column = {change: {id: 'orders.id'}, kind: 'column', top: 30, height: 20, opacity: 1}
const frame = () => ({
  mode: 'compact',
  width: 300,
  height: 200,
  tables: [{change: {id: 'orders'}, box: {x: 0, y: 0, width: 200, height: 80}, header: 30, status: 0, opacity: 1, columns: [column]}],
  links: [],
  tags: [],
  stage: {from: 0, to: 0, mix: 0},
})

test('a row only the old layout has fades out where it was as its card shrinks, not at once as the edge passes it', async () => {
  const {morphSchemaFrame} = await import('../node_modules/.cache/test/morph.js')
  const row = (id, top) => ({change: {id}, kind: 'key', top, height: 32, opacity: 1})
  const card = (height, rows) => ({...frame().tables[0], box: {x: 0, y: 0, width: 200, height}, columns: rows})
  const from = {...frame(), tables: [card(400, [row('kept', 30), row('index', 360)])]}
  const to = {...frame(), tables: [card(100, [row('kept', 30)])]}
  // A tenth of the way the card would have crossed the leaving row; it is still mostly drawn, fading, and the card,
  // which clips what it holds, still holds it.
  const tenth = morphSchemaFrame(from, to, 0.1).tables[0]
  const leaving = tenth.columns.find(item => item.change.id === 'index')
  assert.ok(leaving.opacity > 0.5 && leaving.opacity < 1, `opacity ${leaving.opacity}`)
  assert.ok(tenth.box.height > 360 + 32 * leaving.opacity - 1, `card ${tenth.box.height}`)
  // A move that starts from this one mid-way (another fold changing) starts at the card's height as drawn.
  const midway = morphSchemaFrame(from, to, 0.3)
  const again = morphSchemaFrame(midway, to, 0).tables[0].box.height
  assert.ok(Math.abs(again - midway.tables[0].box.height) < 1e-9, `restarts at ${again}, not ${midway.tables[0].box.height}`)
  // The card closes in step: never taller than it was, on its way to its new height as the row goes.
  let last = 400
  for (let step = 1; step <= 20; step++) {
    const {height} = morphSchemaFrame(from, to, step / 20).tables[0].box
    assert.ok(height <= last + 1e-9, `grows at ${step / 20}`)
    last = height
  }
})

test('a tag only one frame draws fades in or out, and the move says which tags each draws', async () => {
  const {morphSchemaFrame} = await import('../node_modules/.cache/test/morph.js')
  const tag = id => ({change: {id}, opacity: 1, label: {from: id, to: id, mix: 0}})
  const from = {...frame(), tags: [tag('pgcrypto'), tag('citext')]}
  const to = {...frame(), tags: [tag('citext'), tag('uuid')]}
  const half = morphSchemaFrame(from, to, 0.3)
  const opacity = id => half.tags.find(item => item.change.id === id)?.opacity
  assert.ok(opacity('pgcrypto') > 0 && opacity('pgcrypto') < 1, 'fading out')
  assert.equal(opacity('citext'), 1)
  assert.equal(opacity('uuid'), 0, 'arrives late, as cards do')
  assert.deepEqual(half.tagMove, {origin: from, to: ['citext', 'uuid'], mix: 0.3})
  assert.equal(morphSchemaFrame(from, to, 1).tagMove, undefined, 'landed')
})

test("a tag's slot moves from one wrap to the other; one only either wrap places stays in its slot", async () => {
  const {movedTags, wrapTags} = await import('../node_modules/.cache/test/tag-wrap.js')
  const sizes = {widths: [100, 100, 100], height: 20, columnGap: 10, rowGap: 5}
  const tags = [{id: 'a'}, {id: 'b'}, {id: 'c'}]
  const was = wrapTags(tags, sizes, 400, 'a\u0000b\u0000c')
  const now = wrapTags(tags, sizes, 400, 'b\u0000c')
  const half = movedTags(was, now, 0.5)
  for (const id of ['b', 'c']) assert.equal(half.slots.get(id).x, (was.slots.get(id).x + now.slots.get(id).x) / 2)
  assert.deepEqual(half.slots.get('a'), was.slots.get('a'), 'the leaving tag fades where it was')
  assert.deepEqual(movedTags(was, now, 1).slots.get('b'), now.slots.get('b'))
})

test("a link's shaft runs into its arrowhead in one straight piece, however short a stub its last turn leaves", async () => {
  const {linkPath} = await import('../node_modules/.cache/test/link-geometry.js')
  // database/expression-index's foreign key as switching to All moves its row from 54 to 86: partway, the S's shallow
  // turns stop a unit or two short of the lead-in, a stub that drawn on its own reads as part of the turn.
  const pieces = []
  for (let step = 0; step <= 320; step++) {
    const y = 54 + step / 10
    const link = {
      points: [
        {x: 506, y},
        {x: 440, y: 54},
      ],
      sides: ['left', 'right'],
      shape: 'curved',
      tracks: [0],
    }
    const numbers = linkPath(link)
      .match(/-?\d+(\.\d+)?/gu)
      .map(Number)
    const points = []
    for (let index = 0; index + 1 < numbers.length; index += 2) points.push({x: numbers[index], y: numbers[index + 1]})
    // Cubics after the move to the first point, by their four points; those straight along the arrowhead's line.
    const straight = []
    for (let index = 0; index + 3 < points.length; index += 3) straight.push(points.slice(index, index + 4).every(point => point.y === 54))
    const last = straight.lastIndexOf(false)
    if (y > 54 && straight.length - 1 - last !== 1) pieces.push(`y ${y}: ${straight.length - 1 - last}`)
  }
  assert.deepEqual(pieces, [])
})
