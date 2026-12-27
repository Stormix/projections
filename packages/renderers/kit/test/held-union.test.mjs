import {test} from 'node:test'
import assert from 'node:assert/strict'
import {comparisonModel, createGraphTransition, scheduleSteps} from '../dist/index.js'
import {heldUnion} from '../dist/graph-transition/held-union.js'
import {heldCrossings, heldRoutesCross, heldRoutesOverlap, heldSamples} from '../dist/graph-transition/held-crossings.js'
import {heldLinesClash, heldLinesDrawn} from '../dist/graph-transition/held-routes.js'
import {linesTravel} from '../dist/graph-transition/held-lines.js'
import {sampleSpline} from '../dist/splines.js'
import {compare, entity, extraction, relationship} from './engine.mjs'

// The union a staged transition holds between its first and last steps never moves a card one way that the last step
// moves back.

/** A workspace that swaps one dependency for another and keeps two, beside another workspace that changes nothing. */
async function swap(orientation) {
  const side = packages =>
    extraction(
      'graph/v0',
      [entity('web', 'workspace'), entity('api', 'workspace'), ...packages.map(id => entity(id)), entity('lodash')],
      [...packages.map(id => relationship(`web-${id}`, 'web', id)), relationship('api-lodash', 'api', 'lodash')],
    )
  const before = side(['moment', 'query', 'zod']),
    after = side(['sonner', 'query', 'zod'])
  const model = comparisonModel(before, after, await compare(before, after))
  return createGraphTransition(model, scheduleSteps(model), {orientation})
}

for (const orientation of ['horizontal', 'vertical']) {
  test(`no card a ${orientation} transition keeps moves one way and then back`, async () => {
    const transition = await swap(orientation)
    const web = frame => frame.nodes.find(node => node.id === 'web')
    // The union, which the diff draws, places the workspace beside the dependency arriving, where neither revision does:
    // this is the case.
    const ends = web(transition(0)),
      union = web(transition.diff)
    assert.deepEqual([ends.x, ends.y], [web(transition(1)).x, web(transition(1)).y])
    assert.notDeepEqual([union.x, union.y], [ends.x, ends.y])
    const paths = new Map()
    for (let index = 0; index <= 200; index += 1) {
      for (const node of transition(index / 200).nodes) paths.set(node.id, [...(paths.get(node.id) ?? []), node])
    }
    for (const [id, path] of paths) {
      for (const axis of ['x', 'y']) {
        const travel = path.slice(1).reduce((sum, node, index) => sum + Math.abs(node[axis] - path[index][axis]), 0)
        const net = Math.abs(path.at(-1)[axis] - path[0][axis])
        assert.ok(travel <= net + 0.5, `${id} travels ${travel} along ${axis} for a net ${net}`)
      }
    }
  })
}

const layout = (points, sizes = new Map()) => ({
  points: new Map(Object.entries(points)),
  sizes: new Map(Object.keys(points).map(id => [id, sizes.get(id) ?? {width: 50, height: 50}])),
  groups: new Map(),
  blocks: new Map(),
  routes: new Map(),
  shared: new Set(),
})

test('the held union keeps a card between its ends, unless it would land on another card', () => {
  const before = layout({card: {x: 0, y: 100}}),
    after = layout({card: {x: 0, y: 100}})
  const union = layout({card: {x: 0, y: 0}, other: {x: 200, y: 0}})
  const held = heldUnion(union, before, after)
  assert.deepEqual(held.points.get('card'), {x: 0, y: 100})
  assert.deepEqual(union.points.get('card'), {x: 0, y: 0}, 'the union itself, which the diff draws, is unchanged')
  const crowded = layout({card: {x: 0, y: 0}, other: {x: 0, y: 100}})
  assert.equal(heldUnion(crowded, before, after), crowded)
})

test('the held union is read across each move into and out of it, however short', () => {
  const [before, held, after] = [layout({}), layout({}), layout({})]
  // A hundred steps: the first move and the last are each a few thousandths of the timeline.
  const moves = [
    {time: 0.16, radius: 0.00229},
    {time: 0.5, radius: 0.00229},
    {time: 0.84, radius: 0.00229},
  ]
  const samples = heldSamples([before, held, held, after], moves, held)
  for (const move of [moves[0], moves[2]]) {
    const inside = samples.filter(value => value >= move.time - move.radius - 1e-9 && value <= move.time + move.radius + 1e-9)
    assert.ok(inside.length > 10, `${inside.length} samples in the move at ${move.time}`)
    assert.ok(
      inside.some(value => Math.abs(value - (move.time - move.radius)) < 1e-9),
      'its start',
    )
    assert.ok(
      inside.some(value => Math.abs(value - (move.time + move.radius)) < 1e-9),
      'its end',
    )
  }
  assert.ok(!samples.includes(0.5), 'not while it holds still, which is checked whatever shows when')
})

test('a kept card whose route would cross a card in the held union is found, whenever either shows', () => {
  const held = {
    ...layout({kept: {x: 0, y: 0}, target: {x: 300, y: 0}, between: {x: 150, y: 0}}),
    routes: new Map([
      [
        'link',
        [
          {x: 25, y: 0},
          {x: 125, y: 0},
          {x: 175, y: 0},
          {x: 275, y: 0},
        ],
      ],
    ]),
  }
  const ends = new Map([['link', {from: 'kept', to: 'target'}]])
  assert.deepEqual([...heldRoutesCross(held, new Set(['kept']), ends)], ['kept'])
  assert.deepEqual([...heldRoutesCross(held, new Set(['between']), ends)], ['between'])
  assert.deepEqual([...heldRoutesCross(held, new Set(['target']), new Map())], [])
})

test('a kept card whose own route back to it bends through it is found', () => {
  // A back edge from `kept`, leaving its right face and coming round through its middle.
  const back = [
    {x: 25, y: 0},
    {x: 60, y: 0},
    {x: 60, y: 40},
    {x: 0, y: 40},
    {x: -20, y: 30},
    {x: -10, y: 10},
    {x: 0, y: 0},
  ]
  const held = {...layout({kept: {x: 0, y: 0}, target: {x: 300, y: 0}}), routes: new Map([['back', back]])}
  assert.deepEqual([...heldRoutesCross(held, new Set(['kept']), new Map([['back', {from: 'kept', to: 'target'}]]))], ['kept'])
})

test('a card that sweeps past a route between two frames of a move is still found', () => {
  // A 50-unit card moving 1,000 units across a route that stands still: at a fixed dozen frames it is never on it.
  const [before, held] = [layout({card: {x: 0, y: 1040}}), layout({card: {x: 0, y: 40}})]
  const route = [
    {x: -100, y: 1000},
    {x: -30, y: 1000},
    {x: 30, y: 1000},
    {x: 100, y: 1000},
  ]
  const frame = progress => ({
    nodes: [{id: 'card', x: 0, y: 1040 - 1000 * progress, width: 50, height: 50, opacity: 1, group: false}],
    edges: [{key: 'line', fromId: 'a', toId: 'b', opacity: 1, containment: false, points: route}],
  })
  const samples = heldSamples([before, held], [{time: 0.5, radius: 0.5}], held)
  assert.deepEqual([...heldCrossings(frame, new Set(['card']), samples)], ['card'])
})

test('a move too long to read closely enough holds no union at all', () => {
  const [before, held] = [layout({card: {x: 0, y: 0}}), layout({card: {x: 0, y: 4000}})]
  assert.equal(heldSamples([before, held], [{time: 0.5, radius: 0.5}], held), undefined)
})

test('a kept card whose route would run along one drawn differently is found; one drawn alike may share its course', () => {
  const line = y => [
    {x: 0, y},
    {x: 40, y},
    {x: 80, y},
    {x: 120, y},
  ]
  const held = {
    ...layout({kept: {x: -50, y: 0}, other: {x: -50, y: 100}}),
    routes: new Map([
      ['kept-link', line(0)],
      ['other-link', line(1)],
    ]),
  }
  const ends = new Map([
    ['kept-link', {from: 'kept', to: 'x'}],
    ['other-link', {from: 'other', to: 'y'}],
  ])
  const looks = other =>
    new Map([
      ['kept-link', 'added'],
      ['other-link', other],
    ])
  assert.deepEqual([...heldRoutesOverlap(held, new Set(['kept']), ends, looks('removed'))], ['kept'])
  assert.deepEqual([...heldRoutesOverlap(held, new Set(['kept']), ends, looks('added'))], [])
  const apart = {
    ...held,
    routes: new Map([
      ['kept-link', line(0)],
      ['other-link', line(30)],
    ]),
  }
  assert.deepEqual([...heldRoutesOverlap(apart, new Set(['kept']), ends, looks('removed'))], [])
  // Two routes each touching it for less than the run, one after the other: neither runs along it.
  const short = (from, to) => [
    {x: from, y: 1},
    {x: from + (to - from) / 3, y: 1},
    {x: from + ((to - from) * 2) / 3, y: 1},
    {x: to, y: 1},
  ]
  const brief = {
    ...held,
    routes: new Map([
      ['kept-link', line(0)],
      ['first', short(0, 6)],
      ['second', short(6, 12)],
    ]),
  }
  const briefEnds = new Map([...ends, ['first', {from: 'a', to: 'b'}], ['second', {from: 'c', to: 'd'}]])
  const briefLooks = new Map([
    ['kept-link', 'added'],
    ['first', 'removed'],
    ['second', 'unchanged'],
  ])
  assert.deepEqual([...heldRoutesOverlap(brief, new Set(['kept']), briefEnds, briefLooks)], [])
})

test('an end of a route through a shared-prerequisite junction stays where the union puts it', () => {
  const before = layout({card: {x: 0, y: 100}, next: {x: 300, y: 100}}),
    after = layout({card: {x: 0, y: 100}, next: {x: 300, y: 100}})
  const union = {...layout({card: {x: 0, y: 0}, next: {x: 300, y: 100}}), shared: new Set(['link'])}
  assert.equal(heldUnion(union, before, after, new Map([['link', {from: 'card', to: 'next'}]])), union)
})

for (const orientation of ['horizontal', 'vertical']) {
  test(`with the addition before the removal, a ${orientation} transition draws no relationship through a card`, async () => {
    const side = packages =>
      extraction(
        'graph/v0',
        [entity('web', 'workspace'), entity('api', 'workspace'), ...packages.map(id => entity(id)), entity('lodash')],
        [...packages.map(id => relationship(`web-${id}`, 'web', id)), relationship('api-lodash', 'api', 'lodash')],
      )
    const before = side(['moment', 'query', 'zod']),
      after = side(['sonner', 'query', 'zod'])
    const model = comparisonModel(before, after, await compare(before, after))
    // The steps in the other order, timed in that order: the addition comes first.
    const steps = model.steps.toReversed().map((step, index) => ({...step, index}))
    const schedule = scheduleSteps({...model, steps})
    const at = kind => schedule.find(step => step.kind === kind).time
    assert.ok(at('add') < at('remove'), `the addition at ${at('add')}, the removal at ${at('remove')}`)
    const transition = await createGraphTransition({...model, steps}, schedule, {orientation})
    const web = []
    for (let index = 0; index <= 400; index += 1) {
      const frame = transition(index / 400)
      web.push(frame.nodes.find(node => node.id === 'web'))
      const cards = frame.nodes.filter(node => !node.group && node.opacity > 0.5)
      for (const edge of frame.edges.filter(each => !each.containment && each.opacity > 0.5)) {
        const points = sampleSpline(edge.points, 3)
        for (const card of cards.filter(each => each.id !== edge.fromId && each.id !== edge.toId)) {
          const crosses = points.some(
            point => Math.abs(point.x - card.x) < card.width / 2 - 2 && Math.abs(point.y - card.y) < card.height / 2 - 2,
          )
          assert.ok(!crosses, `${edge.key} through ${card.id} at ${index / 400}`)
        }
      }
    }
    // Nor, in this order, does the workspace move one way and back.
    for (const axis of ['x', 'y']) {
      const travel = web.slice(1).reduce((sum, node, index) => sum + Math.abs(node[axis] - web[index][axis]), 0)
      assert.ok(travel <= Math.abs(web.at(-1)[axis] - web[0][axis]) + 0.5, `web travels ${travel} along ${axis}`)
    }
  })
}

// A relationship drawn alike at both ends, between cards that never move, never moves: the union spreads a card's
// ports and an S's tracks for relationships that are never there together, and holding its course would move it on
// the first step and straight back on the last.

/** A workspace that drops one dependency, bumps another (with its own summarized dependency) and adds a third. */
const dropBumpAdd = (removed, kept, added) => {
  const side = (name, version) => {
    const packages = [name, kept]
    return extraction(
      'graph/v0',
      [
        entity('web', 'workspace', {data: {version}}),
        entity('api', 'workspace', {data: {version}}),
        ...packages.map(id => entity(id, 'package', {data: {version: id === kept ? version : '1.0.0'}})),
        entity('summary', 'transitive', {data: {count: 1}}),
      ],
      [...packages.map(id => relationship(`web-${id}`, 'web', id)), relationship(`${kept}-summary`, kept, 'summary')],
    )
  }
  return [side(removed, '1.0.0'), side(added, '2.0.0')]
}

/**
 * A workspace's dependency swapped for another that also depends on the same package, beside one kept: the kept one's
 * relationships share a card with the leaving and arriving ones at each end.
 */
const swapThrough = () => {
  const side = dependency =>
    extraction(
      'graph/v0',
      [entity('core'), entity('app', 'workspace'), entity('kept'), entity(dependency)],
      [
        relationship(`app-${dependency}`, 'app', dependency),
        relationship('app-kept', 'app', 'kept'),
        relationship(`${dependency}-core`, dependency, 'core'),
        relationship('kept-core', 'kept', 'core'),
      ],
    )
  return [side('leaving'), side('replacement')]
}

const scrub = 400

/** How far apart two routes' points are, at most: infinite for routes of different shape. */
const pathApart = (a, b) =>
  a.length === b.length ? Math.max(0, ...a.map((point, index) => Math.hypot(point.x - b[index].x, point.y - b[index].y))) : Infinity

/**
 * Every relationship a transition draws alike at Before and After between cards that never move, with its course at
 * Before: the ones that must stand still throughout.
 */
function stillRelationships(transition) {
  const frames = Array.from({length: scrub + 1}, (_, index) => transition(index / scrub))
  const moved = new Set()
  const places = new Map()
  for (const frame of frames) {
    for (const node of frame.nodes) {
      const was = places.get(node.id)
      if (!was) places.set(node.id, node)
      else if (Math.hypot(was.x - node.x, was.y - node.y) > 0.01) moved.add(node.id)
    }
  }
  const last = new Map(frames.at(-1).edges.map(edge => [edge.key, edge]))
  return frames[0].edges.filter(edge => {
    const end = last.get(edge.key)
    return end && !moved.has(edge.fromId) && !moved.has(edge.toId) && pathApart(edge.points, end.points) <= 0.5
  })
}

/** Asserts that every relationship `stillRelationships` finds keeps its course, scrubbing forward and back. */
function assertStill(transition, label) {
  const still = stillRelationships(transition)
  const forward = Array.from({length: scrub + 1}, (_, index) => index / scrub)
  for (const progress of [...forward, ...forward.toReversed()]) {
    const edges = new Map(transition(progress).edges.map(edge => [edge.key, edge]))
    for (const {key, points} of still) {
      const now = edges.get(key)
      assert.ok(now, `${label}: ${key} is drawn at ${progress}`)
      // Its whole course: the port it leaves, the bends and lane of its S, and where it enters its target.
      const apart = pathApart(points, now.points)
      assert.ok(apart <= 0.5, `${label}: ${key} moves ${apart} at ${progress}`)
    }
  }
  return still
}

/** Where a drawn relationship leaves its source and enters its target, relative to each card's centre. */
function ports(frame, key) {
  const edge = frame.edges.find(each => each.key === key)
  const card = id => frame.nodes.find(node => node.id === id)
  const [source, target] = [card(edge.fromId), card(edge.toId)]
  const [start, end] = [edge.points[0], edge.points.at(-1)]
  return [start.x - source.x, start.y - source.y, end.x - target.x, end.y - target.y]
}

for (const [name, sides, orientations, keys] of [
  // The case as the dependency graph draws it: the bumped package's route leaves its workspace lower and on another lane
  // in the union, which spreads the workspace's ports for the removed and added packages together.
  ['beside a removed and an added one', () => dropBumpAdd('moment', 'query', 'sonner'), ['horizontal'], ['web-query']],
  ['into and out of a card swapped for another', swapThrough, ['horizontal', 'vertical'], ['app-kept', 'kept-core']],
]) {
  for (const orientation of orientations) {
    test(`a ${orientation} relationship whose cards never move keeps its whole course ${name}, both ways`, async () => {
      const [before, after] = sides()
      for (const [from, to, direction] of [
        [before, after, 'forward'],
        [after, before, 'reversed'],
      ]) {
        const model = comparisonModel(from, to, await compare(from, to))
        const transition = await createGraphTransition(model, scheduleSteps(model), {orientation})
        const still = new Set(assertStill(transition, `${direction} ${orientation}`).map(edge => edge.key))
        for (const key of keys) {
          assert.ok(still.has(key), `${direction}: ${key} is among them`)
          // The union, which the diff draws, has its own ports for it: this is the case.
          const union = ports(transition.diff, key),
            ends = ports(transition(0), key)
          assert.ok(
            union.some((value, index) => Math.abs(value - ends[index]) > 0.5),
            `${direction}: the union draws ${key} at ports ${union}, not ${ends}`,
          )
        }
      }
    })
  }
}

test('a held route that a route drawn differently, from other cards, passes along mid-move is found', () => {
  const line = (y, from = 0, to = 120) => [
    {x: from, y},
    {x: from + (to - from) / 3, y},
    {x: from + ((to - from) * 2) / 3, y},
    {x: to, y},
  ]
  const edge = (key, fromId, toId, points) => ({key, fromId, toId, opacity: 1, containment: false, points})
  // The held route stands still; another, between two other cards, sweeps across it and lies along it at the move's middle.
  const frame = progress => ({
    nodes: [],
    edges: [edge('held', 'a', 'b', line(0)), edge('passing', 'c', 'd', line(60 - 120 * progress, -20, 140))],
  })
  const looks = passing =>
    new Map([
      ['held', 'unchanged'],
      ['passing', passing],
    ])
  const samples = [0, 0.25, 0.5, 0.75, 1]
  assert.deepEqual([...heldLinesDrawn(frame, new Set(['held']), samples, looks('added')).crossing], ['held'])
  // One drawn alike may share its course, as a trunk does.
  assert.deepEqual([...heldLinesDrawn(frame, new Set(['held']), samples, looks('unchanged')).crossing], [])
  // Nor one the transition already draws along it without holding it.
  const along = new Map([['held', new Set(['passing'])]])
  assert.deepEqual([...heldLinesDrawn(frame, new Set(['held']), samples, looks('added'), along).crossing], [])
  // Away from the middle it never meets it.
  assert.deepEqual([...heldLinesDrawn(frame, new Set(['held']), [0, 0.25, 0.75, 1], looks('added')).crossing], [])
})

test('a move is read closely enough that a route passing along a held one is never between two frames', () => {
  const line = y => [
    {x: 0, y},
    {x: 40, y},
    {x: 80, y},
    {x: 120, y},
  ]
  // No card moves, so the cards alone ask for only a dozen frames; the passing route crosses 180 units, 15 a frame,
  // and lies along the held one (7 units from its start) between two of them.
  const [before, held] = [-90, 90].map(y => ({
    ...layout({}),
    routes: new Map([
      ['kept', line(7)],
      ['passing', line(y)],
    ]),
  }))
  const moves = [{time: 0.5, radius: 0.5}]
  const frame = progress => ({
    nodes: [],
    edges: [
      {key: 'kept', fromId: 'a', toId: 'b', opacity: 1, containment: false, points: line(7)},
      {key: 'passing', fromId: 'c', toId: 'd', opacity: 1, containment: false, points: line(-90 + 180 * progress)},
    ],
  })
  const looks = new Map([
    ['kept', 'unchanged'],
    ['passing', 'added'],
  ])
  const coarse = heldSamples([before, held], moves, held)
  assert.deepEqual([...heldLinesDrawn(frame, new Set(['kept']), coarse, looks).crossing], [], 'the cards alone miss it')
  const close = heldSamples([before, held], moves, held, (from, to) => linesTravel(from, to, [{route: line(7), look: 'unchanged'}], looks))
  assert.deepEqual([...heldLinesDrawn(frame, new Set(['kept']), close, looks).crossing], ['kept'])
})

test('the held union, standing still, may run a held route along another only where it runs at rest', () => {
  const line = y => [
    {x: 0, y},
    {x: 40, y},
    {x: 80, y},
    {x: 120, y},
  ]
  const held = {
    ...layout({}),
    routes: new Map([
      ['kept', line(0)],
      ['other', line(1)],
    ]),
  }
  const looks = new Map([
    ['kept', 'unchanged'],
    ['other', 'removed'],
  ])
  const drawing = {cards: new Set(), routes: new Set(['kept', 'other'])}
  assert.deepEqual([...heldLinesClash(held, new Set(['kept']), looks, drawing)], ['kept'])
  assert.deepEqual([...heldLinesClash(held, new Set(['kept']), looks, drawing, new Map([['kept', new Set(['other'])]]))], [])
  // Not drawn while the union is held: nothing to hide.
  assert.deepEqual([...heldLinesClash(held, new Set(['kept']), looks, {...drawing, routes: new Set(['kept'])})], [])
})

test('a relationship between cards that never move stays drawn while a card arrives beside its course, both ways', async () => {
  // Two stars side by side. `app` gains a child where `worker`'s route to `tool` runs straight down at Before, so the
  // router sends that route round the far side of `tls` at After: no morph carries a route across a card, and it would
  // fade out on one course and in on the other while none of its cards moved.
  const side = arrives =>
    extraction(
      'graph/v0',
      ['app', 'base', 'tls', 'certs', ...(arrives ? ['extra'] : []), 'worker', 'runtime', 'tool', 'lib'].map(id => entity(id)),
      [
        ...['base', 'tls', 'certs', ...(arrives ? ['extra'] : [])].map(id => relationship(`app->${id}`, 'app', id)),
        ...['runtime', 'tool', 'lib'].map(id => relationship(`worker->${id}`, 'worker', id)),
      ],
    )
  for (const [before, after] of [
    [side(false), side(true)],
    [side(true), side(false)],
  ]) {
    const model = comparisonModel(before, after, await compare(before, after))
    const transition = await createGraphTransition(model, scheduleSteps(model))
    const drawn = progress =>
      new Set(
        transition(progress)
          .edges.filter(edge => edge.opacity >= 0.999)
          .map(edge => edge.key),
      )
    const kept = [...drawn(0)].filter(key => drawn(1).has(key))
    assert.ok(kept.includes('worker->tool'))
    const steps = Array.from({length: 101}, (_, index) => index / 100)
    for (const progress of [...steps, ...steps.toReversed()]) {
      const frame = transition(progress)
      for (const key of kept) {
        const edge = frame.edges.find(each => each.key === key)
        assert.ok((edge?.opacity ?? 0) >= 0.999, `${key} fades to ${edge?.opacity ?? 0} at ${progress}`)
        const through = frame.nodes.filter(
          node =>
            node.opacity > 0.5 &&
            node.id !== edge.fromId &&
            node.id !== edge.toId &&
            sampleSpline(edge.points).some(
              point => Math.abs(point.x - node.x) < node.width / 2 - 2 && Math.abs(point.y - node.y) < node.height / 2 - 2,
            ),
        )
        assert.deepEqual(
          through.map(node => node.id),
          [],
          `${key} passes through a card at ${progress}`,
        )
      }
    }
  }
})
