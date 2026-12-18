import {test} from 'node:test'
import assert from 'node:assert/strict'
import {corridorLanes, corridorWidth, routeBoxEdge, routeTracks, sBend, splinePath, trackSpacing} from '../dist/index.js'

// A row of cards between a source and a target below and far to its left: every gap between them is as near the way.
const row = [0, 160, 320, 480, 640].map(x => ({x, y: 120, width: 100, height: 40}))
const source = {x: 640, y: 0, width: 100, height: 40}
const target = {x: -60, y: 300, width: 100, height: 40}

/** The x of a path's longest vertical run. */
function verticalRun(d) {
  const points = [...d.matchAll(/(-?[\d.]+)[ ,](-?[\d.]+)/gu)].map(match => ({x: Number(match[1]), y: Number(match[2])}))
  let best
  for (let index = 1; index < points.length; index++) {
    const [a, b] = [points[index - 1], points[index]]
    if (Math.abs(a.x - b.x) < 0.01 && (!best || Math.abs(b.y - a.y) > best.length)) best = {x: a.x, length: Math.abs(b.y - a.y)}
  }
  return best?.x
}

test('a drafted route drops down the corridor beside its card, of those as near, on its lane, kept inside the corridor', () => {
  const routed = routeBoxEdge(source, target, row)
  assert.equal(routed.corridor?.x, 610)
  assert.equal(verticalRun(routed.d), 610)
  assert.equal(verticalRun(routeBoxEdge(source, target, row, 'curved', {}, undefined, [], 7).d), 617)
  // A lane wider than the corridor stops at its side, clear of the card.
  assert.equal(verticalRun(routeBoxEdge(source, target, row, 'curved', {}, undefined, [], 100).d), 640 - corridorWidth(1) / 2)
})

test('runs sharing a corridor take lanes a track apart: from the left on the left, later entries outermost, a trunk on one', () => {
  const run = (x, y, top) => ({start: {x, y}, end: {x: 0, y: 500}, x: 100, low: 70, high: 130, top, bottom: 400})
  const lanes = corridorLanes([
    run(0, 0, 50),
    run(200, 100, 150),
    run(0, 100, 150),
    // Leaves with the first, as a trunk.
    run(0, 0, 50),
    // Down another corridor, and down this one where the others aren't.
    {...run(0, 0, 50), x: 500, low: 470, high: 530},
    {...run(0, 0, 420), top: 420, bottom: 480},
    undefined,
  ])
  assert.deepEqual(lanes, [0, trackSpacing, -trackSpacing, 0, 0, 0, 0])
})

test("runs down a corridor outside the cards take lanes on its open side, a track apart, none clamped onto another's", () => {
  // Seven arrows leave one card from ports of their own, each blocked by the card below it, and the corridor left of
  // the cards is the nearest the way: no lane may lie past its side, at the cards.
  const above = {x: -150, y: 0, width: 100, height: 40}
  const below = {x: -150, y: 300, width: 100, height: 40}
  const cards = [
    {x: -150, y: 120, width: 100, height: 40},
    {x: 200, y: 120, width: 100, height: 40},
  ]
  const ports = Array.from({length: 7}, (_, index) => ({start: {x: -124 + index * 8, y: 40}, end: {x: -124 + index * 8, y: 300}}))
  const drafted = ports.map(port => routeBoxEdge(above, below, cards, 'curved', port))
  const side = -150 - corridorWidth(1) / 2
  assert.ok(
    drafted.every(routed => routed.corridor && routed.corridor.x < side),
    'down the corridor left of the cards',
  )
  const lanes = corridorLanes(drafted.map(routed => routed.corridor))
  const runs = ports
    .map((port, index) => verticalRun(routeBoxEdge(above, below, cards, 'curved', port, undefined, [], lanes[index]).d))
    .toSorted((a, b) => a - b)
  for (const [index, x] of runs.slice(1).entries()) {
    assert.ok(x - runs[index] >= trackSpacing - 0.01, `runs at ${runs.map(run => run.toFixed(1)).join(', ')}`)
  }
  assert.ok(runs.at(-1) <= side + 0.01, `the innermost run, at ${runs.at(-1)}, clear of the cards`)
})

test('links ending at a table and links continuing past it stay apart in a narrow gap', () => {
  const runs = Array.from({length: 7}, (_, index) => ({
    start: {x: 0, y: index * 10},
    end: {x: 66, y: 220 + index * 10},
    axis: {x: 1, y: 0},
    lead: index % 2 === 0,
  }))
  const tracks = routeTracks(runs)
  const crossings = runs.map(({start, end, axis, lead}, index) =>
    verticalRun(splinePath(sBend(start, end, axis, {lead, track: tracks[index]}))),
  )
  assert.ok(
    crossings.slice(1).every((x, index) => x < crossings[index]),
    `runs at ${crossings.join(', ')}`,
  )
})

test('a lone run that leaves beside where another arrives turns first, and the other last, so their legs never lie side by side', () => {
  // One gap, 200 deep: an arrow drops from (0, 0) to 7 across, and another, from far left, to -7, beside its first leg.
  const axis = {x: 0, y: 1}
  const [leaves, arrives] = routeTracks([
    {start: {x: 0, y: 0}, end: {x: 7, y: 200}, axis},
    {start: {x: -150, y: 0}, end: {x: -7, y: 200}, axis},
  ])
  assert.ok(leaves < 0 && arrives > 0, `tracks ${leaves} and ${arrives}`)
  // Apart, beyond a track, each keeps the middle.
  assert.deepEqual(
    routeTracks([
      {start: {x: 0, y: 0}, end: {x: 7, y: 200}, axis},
      {start: {x: -150, y: 0}, end: {x: -20, y: 200}, axis},
    ]),
    [0, 0],
  )
})

test('anyInside finds a sample inside a box as a check of every box does, passing over boxes clear of the samples', async () => {
  const {anyInside, contains} = await import('../dist/edge-arrows/boxes.js')
  const samples = [
    {x: 10, y: 10},
    {x: 50, y: 60},
    {x: 90, y: 110},
  ]
  const boxes = [
    {x: 200, y: 0, width: 40, height: 40},
    {x: 40, y: 50, width: 20, height: 20},
    {x: 0, y: 200, width: 40, height: 40},
  ]
  const naive = (points, list, pad) => list.some(box => points.some(point => contains(box, point, pad)))
  for (const list of [boxes, [boxes[0], boxes[2]], []]) {
    for (const pad of [0, 1]) assert.equal(anyInside(samples, list, pad), naive(samples, list, pad))
  }
  // A box just outside the samples' bounds holds one only with its pad.
  const edge = [{x: 91, y: 0, width: 10, height: 200}]
  assert.equal(anyInside(samples, edge, 0), false)
  assert.equal(anyInside(samples, edge, 1.5), true)
  assert.equal(anyInside([], boxes, 1), false)
})
