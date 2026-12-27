import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {
  cardHeight,
  cardIconRoom,
  cardWidthRange,
  compactCard,
  compactCardMetrics,
  cardWidth,
  comparisonModel,
  arrowHeadLength,
  createGraphTransition,
  extractionModel,
  inflections,
  layoutGraph,
  columnGap,
  nodeSpacing,
  sampleSpline,
  scheduleSteps,
  stepHolds,
  wrapAcross,
} from '../dist/index.js'
import {cardTextMetrics} from '../dist/card-text.js'
import {wrapRows} from '../dist/layout/wraps.js'
import {alignRowTops} from '../dist/layout/row-tops.js'
import {layerGap} from '../dist/layout/placement.js'
import {LaidOutGraph} from '../dist/react/graph-canvas/laid-out-graph.js'
import {graphCap} from '../dist/graph-canvas/cap.js'
import {shownIn} from '../dist/react/graph-canvas/opened-view.js'
import {freePorts} from '../dist/layout/back-edge-ports.js'
import {cardWidths, compare, entity, extraction, relationship, sizedNodes} from './engine.mjs'
import {renderers, scenarioGraphs} from './scenario-graphs.mjs'

/** A scenario as the renderers lay it out: cards as wide as the graph's text needs (see `graphCardsWidth`). */
const layoutOf = async ({extraction: revision, options}) =>
  layoutGraph(await sizedNodes(revision.entities), revision.relationships, options)
const box = (layout, id) => {
  const point = layout.points.get(id) ?? layout.blocks.get(id),
    size = layout.sizes.get(id) ?? layout.blocks.get(id)
  return {
    left: point.x - size.width / 2,
    right: point.x + size.width / 2,
    top: point.y - size.height / 2,
    bottom: point.y + size.height / 2,
  }
}

/**
 * Problems with one layout: relationships through cards, and ends off the faces that face along the layers (a
 * self-loop's, off its card's far side across them).
 */
function layoutIssues(layout, edges, orientation) {
  const issues = []
  // A block's tray stands for its cards (see `GraphLayout.blocks`): its relationships leave and enter it.
  const blockOf = new Map([...layout.blocks].flatMap(([block, {members}]) => members.map(id => [id, block])))
  const end = id => blockOf.get(id) ?? id
  const cards = [...[...layout.points.keys()].filter(id => !layout.groups.has(id) && !blockOf.has(id)), ...layout.blocks.keys()]
  for (const edge of edges) {
    const route = layout.routes.get(edge.id)
    if (!route) continue
    const [start, finish] = [route[0], route.at(-1)]
    for (const [point, id, name] of [
      [start, end(edge.from), 'leaves'],
      [finish, end(edge.to), 'enters'],
    ]) {
      const card = box(layout, id)
      // A self-loop leaves and enters its card's far side across the layers (see `routeCycles`).
      const onFace =
        edge.from === edge.to
          ? orientation === 'horizontal'
            ? Math.abs(point.y - card.bottom) < 0.5 && point.x > card.left && point.x < card.right
            : Math.abs(point.x - card.right) < 0.5 && point.y > card.top && point.y < card.bottom
          : orientation === 'horizontal'
            ? (Math.abs(point.x - card.left) < 0.5 || Math.abs(point.x - card.right) < 0.5) &&
              point.y >= card.top - 0.5 &&
              point.y <= card.bottom + 0.5
            : (Math.abs(point.y - card.top) < 0.5 || Math.abs(point.y - card.bottom) < 0.5) &&
              point.x >= card.left - 0.5 &&
              point.x <= card.right + 0.5
      if (!onFace) issues.push(`${edge.id} ${name} ${id} off its ${orientation === 'horizontal' ? 'left/right' : 'top/bottom'} faces`)
    }
    for (const id of cards) {
      // A route may touch its own cards' faces; it never passes through any card.
      const card = box(layout, id),
        inset = id === end(edge.from) || id === end(edge.to) ? 1 : -2
      if (
        sampleSpline(route, 2).some(
          point =>
            point.x > card.left + inset && point.x < card.right - inset && point.y > card.top + inset && point.y < card.bottom - inset,
        )
      ) {
        issues.push(`${edge.id} crosses ${id}`)
      }
    }
  }
  return issues
}

test('scenario layouts route every relationship around the cards, between the faces that face along the layers', async () => {
  for (const graph of await scenarioGraphs()) {
    const layout = await layoutOf(graph)
    const edges = graph.extraction.relationships.filter(edge => !(edge.kind === 'contains' && layout.groups.has(edge.from)))
    assert.equal(layout.routes.size, edges.length, `${graph.name}: every relationship has a route`)
    assert.deepEqual(layoutIssues(layout, edges, graph.options.orientation ?? 'vertical'), [], graph.name)
  }
})

test('a graph whose routes into one card include some with their ends in line, which have no run to trade, lays out', async () => {
  // 43 modules and 84 imports where crossing routes into one card were swapped with trunks that included straight routes.
  const trunks = JSON.parse(await readFile(new URL('fixtures/in-line-trunks.json', import.meta.url), 'utf8'))
  const layout = await layoutGraph(await sizedNodes(trunks.entities), trunks.relationships, {})
  assert.equal(layout.routes.size, trunks.relationships.length)
})

test('a graph whose run lost its turn while its bundles took tracks, its hubs grown for their fan-in, lays out', async () => {
  // 37 components and 170 requirements, each card as wide as the canvas sizes it (`data.width`, hubs grown, see
  // `fanInWidths`): a run given a track it couldn't turn on went round the cards instead, and moving the trunks read the
  // turn it no longer had.
  const graph = JSON.parse(await readFile(new URL('fixtures/fan-in-trunks.json', import.meta.url), 'utf8'))
  const nodes = graph.entities.map(node => ({...node, width: node.data.width}))
  const layout = await layoutGraph(nodes, graph.relationships, {})
  assert.equal(layout.routes.size, graph.relationships.length)
})

test('layout is deterministic: the same graph in any input order produces the same geometry', async () => {
  for (const graph of await scenarioGraphs()) {
    const shuffled = {
      ...graph,
      extraction: {
        ...graph.extraction,
        entities: [...graph.extraction.entities].toReversed(),
        relationships: [...graph.extraction.relationships].toReversed(),
      },
    }
    const [a, b] = [await layoutOf(graph), await layoutOf(shuffled)]
    const geometry = layout => JSON.stringify([[...layout.points].toSorted(), [...layout.routes].toSorted()])
    assert.equal(geometry(a), geometry(b), graph.name)
  }
})

test('service platform: the gateway sits over one of its children, so that relationship runs straight down', async () => {
  for (const graph of (await scenarioGraphs()).filter(candidate => candidate.name.startsWith('graph/service-platform '))) {
    const layout = await layoutOf(graph)
    const gateway = layout.points.get('gateway')
    const below = graph.extraction.relationships.filter(edge => edge.from === 'gateway')
    const straight = below.filter(edge => Math.abs(layout.points.get(edge.to).x - gateway.x) < 0.5)
    assert.equal(straight.length, 1, `${graph.name}: gateway ${gateway.x} vs children ${below.map(edge => layout.points.get(edge.to).x)}`)
    const route = layout.routes.get(straight[0].id)
    assert.ok(Math.abs(route[0].x - route.at(-1).x) < 0.5 && Math.abs(route[0].x - gateway.x) < 0.5, `${graph.name}: straight`)
    // And above them, with the children in the layer just below.
    for (const edge of below) {
      assert.ok(box(layout, edge.to).top > box(layout, 'gateway').bottom)
    }
  }
})

/** The flow-wise extent of a card: its top and bottom, or its left and right in a left-to-right layout. */
const flowSpan = (layout, id, orientation) => {
  const card = box(layout, id)
  return orientation === 'horizontal' ? [card.left, card.right] : [card.top, card.bottom]
}

test('every layer has one baseline: cards side by side in a layer share their top (their left, left to right)', async () => {
  for (const graph of (await scenarioGraphs()).filter(candidate => !candidate.options.compound)) {
    const layout = await layoutOf(graph)
    const orientation = graph.options.orientation ?? 'vertical'
    // A block stands in its layer as one: its tray takes the baseline, its cards their lines in it.
    const inBlocks = new Set([...layout.blocks.values()].flatMap(block => block.members))
    const cards = [...[...layout.points.keys()].filter(id => !inBlocks.has(id)), ...layout.blocks.keys()]
    for (let i = 0; i < cards.length; i++) {
      for (let j = i + 1; j < cards.length; j++) {
        const [a, b] = [flowSpan(layout, cards[i], orientation), flowSpan(layout, cards[j], orientation)]
        if (Math.min(a[1], b[1]) - Math.max(a[0], b[0]) <= 0) continue
        assert.ok(Math.abs(a[0] - b[0]) < 0.5, `${graph.name}: ${cards[i]} at ${a[0]}, ${cards[j]} at ${b[0]}`)
      }
    }
  }
})

test('in a boundary too, cards side by side in a layer share their top, however tall each is', async () => {
  // As a service holds its endpoints, events and handlers: some reached from another service, some reaching one, some
  // neither, each as tall and as wide as its text.
  const members = {endpoint: [56, 200], other: [64, 260], event: [58, 220], handler: [76, 300], added: [92, 240]}
  const nodes = [
    ...['upstream', 'ordering', 'downstream'].map(id => ({id, kind: 'module'})),
    {id: 'source', kind: 'component'},
    {id: 'sink', kind: 'component'},
    ...Object.entries(members).map(([id, [height, width]]) => ({id, kind: 'component', height, width})),
  ]
  const contains = (from, to) => ({id: `contains:${from}->${to}`, from, to, kind: 'contains'})
  const edges = [
    contains('upstream', 'source'),
    contains('downstream', 'sink'),
    ...Object.keys(members).map(id => contains('ordering', id)),
    {id: 'calls:source->event', from: 'source', to: 'event', kind: 'calls'},
    {id: 'calls:handler->sink', from: 'handler', to: 'sink', kind: 'calls'},
    {id: 'calls:added->sink', from: 'added', to: 'sink', kind: 'calls'},
  ]
  for (const orientation of ['vertical', 'horizontal']) {
    const layout = await layoutGraph(nodes, edges, {compound: true, orientation})
    assert.deepEqual(layout.groups.get('ordering')?.toSorted(), Object.keys(members).toSorted(), orientation)
    const spans = Object.keys(members).map(id => [id, flowSpan(layout, id, orientation)])
    for (const [a, first] of spans) {
      for (const [b, second] of spans) {
        if (Math.min(first[1], second[1]) - Math.max(first[0], second[0]) <= 0) continue
        assert.ok(Math.abs(first[0] - second[0]) < 0.5, `${orientation}: ${a} at ${first[0]}, ${b} at ${second[0]}`)
      }
    }
  }
})

test('a boundary is laid out at least as wide as its heading needs, and a wider heading lays it out again', async () => {
  const edges = [{id: 'contains:module->card', from: 'module', to: 'card', kind: 'contains'}]
  const nodes = headingWidth => [
    {id: 'module', kind: 'module', headingWidth},
    {id: 'card', kind: 'component'},
  ]
  const narrow = await layoutGraph(nodes(100), edges, {compound: true})
  assert.ok(narrow.sizes.get('module').width < 400, 'a short heading leaves the boundary as wide as its card needs')
  const wide = await layoutGraph(nodes(400), edges, {compound: true})
  assert.deepEqual(wide.groups.get('module'), ['card'])
  assert.ok(wide.sizes.get('module').width >= 400, `as wide as its heading: ${wide.sizes.get('module').width}`)
  // Its card stays centred under the heading.
  assert.ok(Math.abs(wide.points.get('card').x - wide.points.get('module').x) < 1)
})

test('a card spanning two rows of its container keeps them where ELK placed them, rather than bringing both onto it', () => {
  for (const direction of ['DOWN', 'RIGHT']) {
    // Along the flow, then across it, turned for left to right.
    const placed = (id, along, across, length, breadth) =>
      direction === 'DOWN'
        ? {id, y: along, x: across, height: length, width: breadth}
        : {id, x: along, y: across, width: length, height: breadth}
    const children = [placed('tall', 0, 0, 240, 100), placed('upper', 20, 150, 50, 100), placed('lower', 160, 150, 50, 100)]
    // A row of its own that may line up, and a route into the card that moves.
    children.push(placed('short', 300, 0, 40, 100), placed('deep', 310, 150, 60, 100))
    const into = direction === 'DOWN' ? {x: 200, y: 310} : {x: 310, y: 200}
    const edge = {id: 'e', sources: ['tall'], targets: ['deep'], sections: [{id: 's', startPoint: {x: 50, y: 240}, endPoint: into}]}
    const result = {id: 'root', children, edges: [edge]}
    alignRowTops(result, new Set(children.map(child => child.id)), direction)
    const along = direction === 'DOWN' ? 'y' : 'x'
    const at = Object.fromEntries(children.map(child => [child.id, child[along]]))
    assert.deepEqual(at, {tall: 0, upper: 20, lower: 160, short: 300, deep: 300}, direction)
    assert.equal(edge.sections[0].endPoint[along], 300, direction)
  }
})

/**
 * Cards in a layer share its depth (see `layerBands`): b is taller than c (wider, left to right), and c grows to it.
 * The depths come from the union, so no card resizes while scrubbing, either way.
 */
test('cards in a layer share its depth, the same at every progress of a transition', async () => {
  const graph = (ids, links) =>
    extraction(
      'graph/v0',
      ids.map(id => entity(id)),
      links.map(([from, to]) => relationship(`${from}->${to}`, from, to)),
    )
  const before = graph(
    ['a', 'b', 'c'],
    [
      ['a', 'b'],
      ['a', 'c'],
    ],
  )
  const after = graph(
    ['a', 'b', 'c', 'e'],
    [
      ['a', 'b'],
      ['a', 'c'],
      ['c', 'e'],
    ],
  )
  const model = comparisonModel(before, after, await compare(before, after))
  for (const orientation of ['vertical', 'horizontal']) {
    const depth = orientation === 'vertical' ? 'height' : 'width'
    const grown = orientation === 'vertical' ? {grow: new Map([['b', 40]])} : {widths: new Map([['b', 280]])}
    const transition = await createGraphTransition(model, scheduleSteps(model), {orientation, ...grown})
    const sizes = new Map()
    for (let index = 0; index <= 40; index++) {
      const nodes = new Map(transition(index / 40).nodes.map(node => [node.id, node]))
      assert.equal(nodes.get('c')[depth], nodes.get('b')[depth], `${orientation} at ${index / 40}: c is as deep as b`)
      for (const [id, node] of nodes) sizes.set(id, new Set([...(sizes.get(id) ?? []), `${node.width}x${node.height}`]))
    }
    for (const [id, seen] of sizes) assert.equal(seen.size, 1, `${orientation}: ${id} keeps one size (${[...seen]})`)
    assert.ok(transition(1).nodes.find(node => node.id === 'a')[depth] < transition(1).nodes.find(node => node.id === 'b')[depth])
  }
})

/**
 * In the diff, each card keeps its own depth (see `bandsLayers`): b grows for its field lines (wider, left to right) and
 * c, unchanged beside it, doesn't grow with it. The layer still reads as a row, its cards starting together, and every
 * route still meets its cards' own faces, c's included.
 */
test('in the diff, a card keeps its own depth beside a deeper one in its layer, and its routes meet its own faces', async () => {
  const graph = (ids, links) =>
    extraction(
      'graph/v0',
      ids.map(id => entity(id)),
      links.map(([from, to]) => relationship(`${from}->${to}`, from, to)),
    )
  const before = graph(
    ['a', 'b', 'c', 'e'],
    [
      ['a', 'b'],
      ['a', 'c'],
      ['c', 'e'],
    ],
  )
  const after = graph(
    ['a', 'b', 'c', 'e'],
    [
      ['a', 'b'],
      ['a', 'c'],
      ['c', 'e'],
      ['b', 'e'],
    ],
  )
  const model = comparisonModel(before, after, await compare(before, after))
  for (const orientation of ['vertical', 'horizontal']) {
    const [flow, depth] = orientation === 'vertical' ? ['y', 'height'] : ['x', 'width']
    const grown = orientation === 'vertical' ? {diffOnly: {heights: new Map([['b', 124]])}} : {diffOnly: {}, widths: new Map([['b', 280]])}
    const {diff} = await createGraphTransition(model, [], {orientation, ...grown})
    const nodes = new Map(diff.nodes.map(node => [node.id, node]))
    const [b, c] = [nodes.get('b'), nodes.get('c')]
    const start = node => node[flow] - node[depth] / 2
    const end = node => node[flow] + node[depth] / 2
    assert.ok(c[depth] < b[depth], `${orientation}: c (${c[depth]}) keeps its own depth beside b (${b[depth]})`)
    assert.ok(Math.abs(start(b) - start(c)) < 0.5, `${orientation}: b and c start together (${start(b)}, ${start(c)})`)
    for (const edge of diff.edges) {
      const [from, to] = [nodes.get(edge.fromId), nodes.get(edge.toId)]
      const [first, last] = [edge.points[0], edge.points.at(-1)]
      assert.ok(
        Math.abs(first[flow] - end(from)) < 1,
        `${orientation}: ${edge.key} leaves ${edge.fromId}'s face (${first[flow]}, ${end(from)})`,
      )
      assert.ok(
        Math.abs(last[flow] - start(to)) <= arrowHeadLength + 1,
        `${orientation}: ${edge.key} meets ${edge.toId}'s face (${last[flow]}, ${start(to)})`,
      )
    }
  }
})

/**
 * Three teams over the flags they own: design over dark-mode, payments over checkout-v2, identity over passkeys,
 * which payments co-owns. As one revision (no status footers), as the After of a comparison, and with dark-mode's card
 * taller than the rest of its layer (as diff mode sizes cards to their text).
 */
test('feature flags: level rows, each team over its flag with a straight route, and passkeys takes its two owners at its thirds', async () => {
  const graph = JSON.parse(await readFile(new URL('graph/fixtures/feature-flags-after.json', renderers), 'utf8'))
  const nodes = await sizedNodes(graph.entities)
  const variants = [
    ['one revision', nodes.map(node => ({...node, height: cardHeight(node.kind, false)}))],
    ['comparison', nodes],
    ['taller dark-mode', nodes.map(node => (node.id === 'flag:dark-mode' ? {...node, height: cardHeight(node.kind) + 26} : node))],
  ]
  for (const [name, variant] of variants) {
    const layout = await layoutGraph(variant, graph.relationships)
    const top = id => box(layout, id).top
    for (const row of [
      ['team:design', 'team:payments', 'team:identity'],
      ['flag:dark-mode', 'flag:checkout-v2', 'flag:passkeys'],
    ]) {
      for (const id of row) assert.ok(Math.abs(top(id) - top(row[0])) < 0.5, `${name}: ${id} top ${top(id)} vs ${top(row[0])}`)
      // In this order, left to right, with equal gaps.
      const xs = row.map(id => layout.points.get(id).x)
      assert.ok(xs[0] < xs[1] && xs[1] < xs[2], `${name}: ${row} in order`)
      assert.ok(Math.abs(xs[1] - xs[0] - (xs[2] - xs[1])) < 0.5, `${name}: ${row} evenly spaced`)
    }
    for (const [team, flag] of [
      ['design', 'dark-mode'],
      ['payments', 'checkout-v2'],
      ['identity', 'passkeys'],
    ]) {
      const [parent, child] = [layout.points.get(`team:${team}`), layout.points.get(`flag:${flag}`)]
      assert.ok(Math.abs(parent.x - child.x) < 0.5, `${name}: ${team} over ${flag} (${parent.x} vs ${child.x})`)
      // Straight down: no bend at all.
      const route = layout.routes.get(`owns:${team}:${flag}`)
      for (const point of route) assert.ok(Math.abs(point.x - route[0].x) < 0.5, `${name}: ${team} → ${flag} is straight`)
    }
    // payments → passkeys needs one S and no more, leaving with payments → checkout-v2 as one trunk.
    const across = layout.routes.get('owns:payments:passkeys')
    assert.equal(inflections(across), 1, `${name}: payments → passkeys is one S`)
    assert.ok(Math.abs(across[0].x - layout.points.get('team:payments').x) < 0.5, `${name}: payments → passkeys leaves the middle`)
    // Arrowheads into passkeys at its thirds, payments' on the left, far apart.
    const tips = ['owns:payments:passkeys', 'owns:identity:passkeys'].map(id => layout.routes.get(id).at(-1))
    const card = box(layout, 'flag:passkeys')
    const third = (card.right - card.left) / 3
    assert.ok(Math.abs(tips[0].x - (card.left + third)) < 0.5 && Math.abs(tips[1].x - (card.right - third)) < 0.5, `${name}: thirds`)
    for (const tip of tips) assert.ok(Math.abs(tip.y - card.top) < 0.5, `${name}: tips touch passkeys`)
    assert.ok(tips[1].x - tips[0].x >= 4 * arrowHeadLength, `${name}: arrowheads ${tips[1].x - tips[0].x} apart`)
  }
})

test("a pipeline's shared prerequisites join and split at one point", async () => {
  const graph = (await scenarioGraphs()).find(candidate => candidate.name === 'graph/release-workflow extraction')
  const layout = await layoutOf(graph)
  assert.ok(layout.junctions.length > 0, 'the release workflow has a complete shared-prerequisite stage')
  for (const id of layout.shared) {
    const route = layout.routes.get(id)
    assert.ok(
      layout.junctions.some(junction => route.some(point => Math.hypot(point.x - junction.x, point.y - junction.y) < 1)),
      `${id} passes its junction`,
    )
  }
})

test('comparison layouts keep each relationship around the cards at Before, at After and while holding between steps', async () => {
  for (const graph of (await scenarioGraphs()).filter(candidate => candidate.name.endsWith(' before'))) {
    const after = (await scenarioGraphs()).find(other => other.name === graph.name.replace(/ before$/u, ' after'))
    const model = comparisonModel(graph.extraction, after.extraction, await compare(graph.extraction, after.extraction))
    const transition = await createGraphTransition(model, scheduleSteps(model), graph.options)
    for (const [index, layout] of transition.layouts.entries()) {
      const edges = [...layout.routes.keys()].map(id => {
        const relationshipRow = model.relationships.find(candidate => candidate.id === id.replace(/:(before|after)$/u, ''))
        const side = id.endsWith(':before') ? relationshipRow.before : (relationshipRow.after ?? relationshipRow.before)
        const rows = id.endsWith(':before')
          ? model.entityRow.before
          : relationshipRow.after
            ? model.entityRow.after
            : model.entityRow.before
        return {id, from: rows.get(side.from), to: rows.get(side.to)}
      })
      assert.deepEqual(layoutIssues(layout, edges, graph.options.orientation ?? 'vertical'), [], `${graph.name} layout ${index}`)
    }
  }
})

test('relationships a renderer draws differently between the same two cards leave from ports of their own', async () => {
  // `api` both calls `queue` and publishes to it: in their kinds' colors, one route on the other would hide it.
  const revision = extraction(
    'graph/v0',
    ['api', 'queue'].map(id => entity(id, 'service')),
    [
      relationship('calls', 'api', 'queue', 'calls'),
      relationship('publishes', 'api', 'queue', 'publishes'),
      relationship('reads', 'api', 'db', 'calls'),
    ],
  )
  const starts = async drawn => {
    const {diff} = await createGraphTransition(extractionModel(revision), [], {...(drawn ? {drawn} : {}), diffOnly: {}})
    return new Map(diff.edges.map(edge => [edge.id, `${Math.round(edge.points[0].x)},${Math.round(edge.points[0].y)}`]))
  }
  const plain = await starts()
  assert.equal(plain.get('calls'), plain.get('publishes'), 'drawn alike, they leave as one trunk')
  const colored = await starts(edge => edge.kind)
  assert.notEqual(colored.get('calls'), colored.get('publishes'))
})

test('extractions lay out once and never move', async () => {
  const graph = (await scenarioGraphs()).find(candidate => candidate.name === 'graph/snapshot extraction')
  const model = extractionModel(graph.extraction)
  const transition = await createGraphTransition(model, [])
  assert.equal(transition.layouts.length, 1)
  assert.equal(JSON.stringify(transition(0)), JSON.stringify(transition(1)))
})

const unlinkedGraph = unlinked => {
  const linked = ['a', 'b', 'c', 'd']
  return extraction(
    'graph/v0',
    [...linked, ...unlinked].map(id => entity(id)),
    [
      ['a', 'b'],
      ['b', 'c'],
      ['c', 'd'],
      ['a', 'c'],
    ].map(([from, to]) => relationship(`${from}->${to}`, from, to)),
  )
}

test('cards with no relationships take places on the layers of the rest, clear of it, without moving it', async () => {
  for (const orientation of ['horizontal', 'vertical']) {
    const [flowStart, acrossStart, acrossEnd] = orientation === 'horizontal' ? ['left', 'top', 'bottom'] : ['top', 'left', 'right']
    const flowEnd = orientation === 'horizontal' ? 'right' : 'bottom'
    const axis = orientation === 'horizontal' ? 'y' : 'x'
    for (const unlinked of [
      ['x', 'y'],
      ['p', 'q', 'r', 's', 't', 'u', 'v'],
    ]) {
      for (const width of [cardWidth, 136]) {
        const name = `${orientation}, ${unlinked.length} unlinked, ${width} wide`
        const lay = async graph =>
          layoutGraph(
            graph.entities.map(node => ({...node, width})),
            graph.relationships,
            {orientation},
          )
        const alone = await lay(unlinkedGraph([]))
        const layout = await lay(unlinkedGraph(unlinked))
        const rest = ['a', 'b', 'c', 'd'].map(id => ({id, ...box(layout, id)}))
        // Nothing ELK placed moves to make room.
        for (const card of rest) assert.deepEqual(card, {id: card.id, ...box(alone, card.id)}, `${name}: ${card.id} stays put`)
        const layers = new Set(rest.map(card => card[flowStart]))
        assert.equal(layers.size, 4, `${name}: the rest has four layers`)
        const placed = unlinked.map(id => ({id, ...box(layout, id)}))
        const routes = [...layout.routes.values()].flatMap(route => sampleSpline(route, 2))
        for (const card of placed) {
          // On the rest's layer grid: its leading edge is a layer's, never between two.
          assert.ok(
            [...layers].some(start => Math.abs(start - card[flowStart]) < 0.5),
            `${name}: ${card.id} at ${card[flowStart]} is on a layer of ${[...layers]}`,
          )
          // As far from every other card in its layer, and from every route across it, as cards in a layer are.
          for (const other of [...rest, ...placed]) {
            if (other === card || other[flowStart] >= card[flowEnd] || other[flowEnd] <= card[flowStart]) continue
            const gap = Math.max(other[acrossStart] - card[acrossEnd], card[acrossStart] - other[acrossEnd])
            assert.ok(gap >= nodeSpacing - 0.5, `${name}: ${card.id} is ${gap} from ${other.id}`)
          }
          const near = routes.filter(
            point =>
              point[axis === 'y' ? 'x' : 'y'] > card[flowStart] &&
              point[axis === 'y' ? 'x' : 'y'] < card[flowEnd] &&
              point[axis] > card[acrossStart] - nodeSpacing + 2 &&
              point[axis] < card[acrossEnd] + nodeSpacing - 2,
          )
          assert.deepEqual(near, [], `${name}: routes keep clear of ${card.id}`)
        }
      }
    }
  }
})

test('a card with no relationships takes free room beside the roots rather than a row of its own', async () => {
  for (const orientation of ['horizontal', 'vertical']) {
    const [flowStart, acrossStart, acrossEnd] = orientation === 'horizontal' ? ['left', 'top', 'bottom'] : ['top', 'left', 'right']
    const fan = unlinked =>
      extraction(
        'graph/v0',
        ['r', 'c1', 'c2', 'c3', 'c4', ...unlinked].map(id => entity(id)),
        ['c1', 'c2', 'c3', 'c4'].map(to => relationship(`r->${to}`, 'r', to)),
      )
    const alone = await layoutGraph(fan([]).entities, fan([]).relationships, {orientation})
    const layout = await layoutGraph(fan(['z']).entities, fan(['z']).relationships, {orientation})
    assert.deepEqual([layout.width, layout.height], [alone.width, alone.height], `${orientation}: the layout doesn't grow`)
    const root = box(layout, 'r'),
      z = box(layout, 'z')
    assert.equal(z[flowStart], root[flowStart], `${orientation}: in the roots' layer`)
    const gap = Math.max(z[acrossStart] - root[acrossEnd], root[acrossStart] - z[acrossEnd])
    // On the layout's grid: a column apart, top to bottom; left to right, rows keep ELK's spacing.
    const apart = orientation === 'horizontal' ? nodeSpacing : columnGap
    assert.ok(Math.abs(gap - apart) < 0.5, `${orientation}: next to the root (${gap})`)
  }
})

test('cards with no relationships and nothing else make a grid, in ID order', async () => {
  for (const orientation of ['horizontal', 'vertical']) {
    const [flowStart, acrossStart] = orientation === 'horizontal' ? ['left', 'top'] : ['top', 'left']
    const ids = ['e', 'a', 'c', 'b', 'd']
    const layout = await layoutGraph(
      ids.map(id => entity(id)),
      [],
      {orientation},
    )
    const cards = ids.map(id => ({id, ...box(layout, id)}))
    const layers = [...new Set(cards.map(card => card[flowStart]))].toSorted((a, b) => a - b)
    assert.equal(layers.length, 3, `${orientation}: √5 rounded up layers`)
    const read = cards.toSorted((a, b) => a[flowStart] - b[flowStart] || a[acrossStart] - b[acrossStart]).map(card => card.id)
    assert.deepEqual(read, ['a', 'b', 'c', 'd', 'e'], `${orientation}: in ID order, layer by layer`)
    if (orientation === 'vertical') {
      // On the layout's column grid, as cards ELK places are: a column apart, `columnGap` between neighbours.
      const pitch = cards[0].right - cards[0].left + columnGap
      for (const card of cards) assert.ok(Number.isInteger((card.left - 32) / pitch), `${card.id} at ${card.left}, off the ${pitch} grid`)
      const first = cards.filter(card => card.top === layers[0]).toSorted((a, b) => a.left - b.left)
      assert.equal(first[1].left - first[0].right, columnGap, 'neighbours a column gap apart')
    }
  }
})

test('a grid of cards with no relationships keeps one gap between its layers, however deep each layer is, and keeps them where it hints', async () => {
  for (const orientation of ['horizontal', 'vertical']) {
    const [flowStart, flowEnd] = orientation === 'horizontal' ? ['left', 'right'] : ['top', 'bottom']
    // Ten cards in four layers (3, 3, 2 and 2); the deep ones only in the first two, the last two all shallow.
    const deep = new Set(['a', 'b', 'e', 'f', 'j'])
    const ids = [...'abcdefghij']
    // Deep along the flow: tall top to bottom, wide left to right.
    const sized = id =>
      orientation === 'horizontal'
        ? {width: deep.has(id) ? 460 : cardWidth, height: 76}
        : {width: cardWidth, height: deep.has(id) ? 460 : 76}
    const nodes = ids.map(id => ({...entity(id), ...sized(id)}))
    const layout = await layoutGraph(nodes, [], {orientation})
    const layers = new Map()
    for (const id of ids) {
      const card = box(layout, id)
      layers.set(card[flowStart], Math.max(layers.get(card[flowStart]) ?? 0, card[flowEnd]))
    }
    const starts = [...layers.keys()].toSorted((a, b) => a - b)
    assert.equal(starts.length, 4, `${orientation}: √10 rounded up layers`)
    const gaps = starts.slice(1).map((start, index) => start - layers.get(starts[index]))
    for (const gap of gaps) assert.ok(Math.abs(gap - layerGap) < 0.5, `${orientation}: layers ${gaps} apart, not ${layerGap}`)
    // Laid out again where it hints (a transition's step, a held pane), every card keeps its place, its row included;
    // so do the step's smaller cards, each at the start of its row.
    const hinted = {orientation, hints: layout.points, hintSizes: layout.sizes, layerGap: layout.layerGap, columnPitch: layout.columnPitch}
    const again = await layoutGraph(nodes, [], hinted)
    for (const id of ids) assert.deepEqual(box(again, id), box(layout, id), `${orientation}: ${id} keeps its place where it hints`)
    const step = await layoutGraph(
      ids.map(id => ({...entity(id), width: cardWidth, height: 76})),
      [],
      hinted,
    )
    for (const id of ids) {
      assert.equal(box(step, id)[flowStart], box(layout, id)[flowStart], `${orientation}: ${id} keeps its row in a step`)
    }
  }
})

test('a card that loses or gains its last relationship moves nothing else, and keeps beside its neighbour', async () => {
  const ids = ['a', 'b', 'c', 'd', 'x', 'r', 'c1', 'c2', 'c3']
  const graph = (extra, without = []) =>
    extraction(
      'graph/v0',
      ids.filter(id => !without.includes(id)).map(id => entity(id)),
      [['a', 'b'], ['b', 'c'], ['c', 'd'], ['a', 'c'], ['r', 'c1'], ['r', 'c2'], ['r', 'c3'], ...extra].map(([from, to]) =>
        relationship(`${from}->${to}`, from, to),
      ),
    )
  const linked = graph([['b', 'x']])
  const places = async (from, to, orientation) => {
    const model = comparisonModel(from, to, await compare(from, to))
    const transition = await createGraphTransition(model, scheduleSteps(model), {orientation})
    return Array.from({length: 101}, (_, index) => new Map(transition(index / 100).nodes.map(node => [node.id, node])))
  }
  for (const orientation of ['horizontal', 'vertical']) {
    for (const unlinking of [true, false]) {
      const name = `${orientation}, ${unlinking ? 'unlinking' : 'linking'}`
      const ends = other => (unlinking ? [linked, other] : [other, linked])
      // The rest moves no more than it would if the card were removed rather than left without relationships.
      const isolated = await places(...ends(graph([])), orientation)
      const removed = await places(...ends(graph([], ['x'])), orientation)
      const motion = frames =>
        ids
          .filter(id => id !== 'x')
          .reduce(
            (sum, id) => sum + Math.hypot(frames[100].get(id).x - frames[0].get(id).x, frames[100].get(id).y - frames[0].get(id).y),
            0,
          )
      assert.ok(
        motion(isolated) <= motion(removed) + 0.5,
        `${name}: the rest moves ${motion(isolated)}, removing the card ${motion(removed)}`,
      )
      // The card keeps its place beside the card nearest it, c, while c moves.
      const offsets = new Set(
        isolated.map(frame => `${Math.round(frame.get('x').x - frame.get('c').x)},${Math.round(frame.get('x').y - frame.get('c').y)}`),
      )
      assert.equal(offsets.size, 1, `${name}: x keeps beside c (${[...offsets]})`)
    }
  }
})

test('a step of 0 slots, first or last, moves no card while the host holds: the timed steps move the layout', async () => {
  const from = extraction(
    'graph/v0',
    ['a', 'b', 'c'].map(id => entity(id)),
    [relationship('a->b', 'a', 'b'), relationship('b->c', 'b', 'c')],
  )
  const to = extraction(
    'graph/v0',
    ['a', 'b', 'd', 'e'].map(id => entity(id)),
    [relationship('a->b', 'a', 'b'), relationship('a->d', 'a', 'd'), relationship('a->e', 'a', 'e')],
  )
  const model = comparisonModel(from, to, await compare(from, to))
  assert.ok(model.steps.length >= 2, 'the comparison has a step to give 0 slots and one that moves')
  for (const zero of [0, model.steps.length - 1]) {
    const weighted = {...model, steps: model.steps.map((step, index) => (index === zero ? {...step, slots: 0} : step))}
    for (const direction of [1, -1]) {
      const schedule = scheduleSteps(weighted, direction)
      const transition = await createGraphTransition(weighted, schedule)
      // The cards both revisions have: only a layout move moves them (the step's own cards come and go at its time).
      const places = t =>
        transition(t)
          .nodes.filter(node => node.id === 'a' || node.id === 'b')
          .map(node => `${node.id}:${Math.round(node.x)},${Math.round(node.y)}`)
          .toSorted()
          .join(' ')
      for (const {start, end} of stepHolds(schedule)) {
        const reference = places((start + end) / 2)
        for (let index = 0; index <= 20; index++) {
          const t = start + ((end - start) * index) / 20
          assert.equal(places(t), reference, `step ${zero} of 0 slots, direction ${direction}: cards move at ${t} in ${start}..${end}`)
        }
      }
    }
  }
})

test('where every step has 0 slots, the layout changes at once: no card is ever between its two places', async () => {
  const from = extraction(
    'graph/v0',
    ['a', 'b', 'c'].map(id => entity(id)),
    [relationship('a->b', 'a', 'b'), relationship('b->c', 'b', 'c')],
  )
  const to = extraction(
    'graph/v0',
    ['a', 'b', 'd', 'e'].map(id => entity(id)),
    [relationship('a->b', 'a', 'b'), relationship('a->d', 'a', 'd'), relationship('a->e', 'a', 'e')],
  )
  const model = comparisonModel(from, to, await compare(from, to))
  const weighted = {...model, steps: model.steps.map(step => ({...step, slots: 0}))}
  for (const direction of [1, -1]) {
    const schedule = scheduleSteps(weighted, direction)
    const transition = await createGraphTransition(weighted, schedule)
    const places = t =>
      transition(t)
        .nodes.filter(node => node.id === 'a' || node.id === 'b')
        .map(node => `${node.id}:${Math.round(node.x)},${Math.round(node.y)}`)
        .toSorted()
        .join(' ')
    const ends = new Set([places(0), places(1)])
    for (let index = 0; index <= 100; index++) {
      assert.ok(ends.has(places(index / 100)), `direction ${direction}: cards between their places at ${index / 100}`)
    }
  }
})

test('a card with no relationships a little off a column in another layer moves onto it where it fits', async () => {
  const {alignColumns, columnReach} = await import('../dist/layout/unlinked-columns.js')
  const axes = {flow: 'y', across: 'x', depth: 'height', breadth: 'width'}
  const span = (start, end) => ({start, end})
  // A card in the layer above, at 100; the unlinked card below it, at 100 + `offset`; perhaps a route beside it.
  const align = (offset, route) => {
    const above = {flow: span(0, 56), across: span(100, 300), card: true}
    const placed = {x: 100 + offset, y: 120, width: 200, height: 56}
    const own = {flow: span(120, 176), across: span(placed.x, placed.x + 200), card: true}
    const blocks = [above, own, ...(route === undefined ? [] : [{flow: span(60, 300), across: span(route, route), card: false}])]
    const reach = alignColumns(['u'], new Map([['u', placed]]), new Map([['u', own]]), blocks, axes, 400)
    return {x: placed.x, reach}
  }
  assert.equal(align(15).x, 100, 'moves left onto the column')
  assert.equal(align(-15).x, 100, 'moves right onto the column')
  assert.equal(align(-15).reach, 400, 'within the layout, it stays as wide')
  assert.equal(align(columnReach + 10).x, 100 + columnReach + 10, 'too far off a column to be a slip')
  assert.equal(align(15, 90).x, 115, 'a route beside the column keeps it off')
  assert.equal(align(15, 60).x, 100, 'a route further off leaves room')
})

test('top to bottom, every card starts on a column line of one grid, in every layer of every scenario without boundaries', async () => {
  for (const graph of (await scenarioGraphs()).filter(candidate => !candidate.options.compound && !candidate.options.orientation)) {
    const layout = await layoutOf(graph)
    const cards = [...layout.points.keys()].map(id => box(layout, id))
    const widths = cards.map(card => card.right - card.left).toSorted((a, b) => a - b)
    const pitch = widths[Math.floor(widths.length / 2)] + columnGap
    for (const card of cards) {
      const column = (card.left - 32) / pitch
      assert.ok(Math.abs(column - Math.round(column)) < 1e-6, `${graph.name}: a card at ${card.left} is off the ${pitch} grid`)
    }
  }
})

test('cards take the columns nearest where they were placed, in order and a column apart', async () => {
  const {placeInColumns} = await import('../dist/layout/grid.js')
  assert.deepEqual(placeInColumns([0.1, 1.2, 2.4], [1, 1, 1]), [0, 1, 2], 'each to its nearest')
  assert.deepEqual(placeInColumns([1.6, 1.7], [1, 1]), [1, 2], 'two wanting one column share the move')
  assert.deepEqual(placeInColumns([0.2, 0.3, 0.4], [1, 1, 1]), [0, 1, 2], 'never left of the first column')
  assert.deepEqual(placeInColumns([0, 1.1, 5], [2, 1, 1]), [0, 2, 5], 'a card two columns wide keeps both')
  const pressed = placeInColumns([3, 3, 3, 0.2], [1, 1, 1, 1])
  assert.ok(
    pressed.every((column, index) => index === 0 || column > pressed[index - 1]),
    `order is kept whatever they want (${pressed})`,
  )
})

test('cards with no relationships share the first layer, beside its cards, and nothing else moves', async () => {
  for (const orientation of ['horizontal', 'vertical']) {
    const [flowStart, acrossStart, acrossEnd] = orientation === 'horizontal' ? ['left', 'top', 'bottom'] : ['top', 'left', 'right']
    // The first layer's one card, b, is placed beside its successors, leaving room before it.
    const pairs = ['a-e', 'a-f', 'a-g', 'b-c', 'b-d', 'b-f', 'c-f', 'd-e', 'e-f', 'f-g'].map(pair => pair.split('-'))
    const linked = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
    const relationships = pairs.map(([from, to]) => relationship(`${from}->${to}`, from, to))
    const alone = await layoutGraph(
      linked.map(id => entity(id)),
      relationships,
      {orientation},
    )
    const graph = await layoutGraph(
      [...linked, 'x'].map(id => entity(id)),
      relationships,
      {orientation},
    )
    const name = orientation
    assert.ok(Math.abs(box(graph, 'x')[flowStart] - box(graph, 'b')[flowStart]) < 0.5, `${name}: x is on the first layer`)
    const [x, b] = [box(graph, 'x'), box(graph, 'b')]
    const apart = Math.max(x[acrossStart] - b[acrossEnd], b[acrossStart] - x[acrossEnd])
    const spacing = orientation === 'horizontal' ? nodeSpacing : columnGap
    assert.ok(Math.abs(apart - spacing) < 0.5, `${name}: x is beside b, ${spacing} apart (${apart})`)
    for (const id of linked) assert.deepEqual(box(graph, id), box(alone, id), `${name}: ${id} stays where it was`)
    assert.deepEqual([graph.width, graph.height], [alone.width, alone.height], `${name}: the drawing keeps its size`)
  }
})

test('a card with no relationships keeps its place while another arrives beside it, in both directions', async () => {
  const before = unlinkedGraph(['x'])
  const after = unlinkedGraph(['w', 'x'])
  for (const [from, to] of [
    [before, after],
    [after, before],
  ]) {
    const model = comparisonModel(from, to, await compare(from, to))
    const transition = await createGraphTransition(model, scheduleSteps(model), {orientation: 'horizontal'})
    const places = new Set()
    for (let index = 0; index <= 100; index++) {
      const node = transition(index / 100).nodes.find(candidate => candidate.id === 'x')
      places.add(`${node.x},${node.y}`)
    }
    assert.equal(places.size, 1, `x stays put (${[...places]})`)
    const layout = transition.layouts.at(-1)
    const layers = new Set(['a', 'b', 'c', 'd'].map(id => box(layout, id).left))
    assert.ok(layers.has(box(layout, 'x').left), 'x stays on a layer')
  }
})

test("a fitted drawing keeps clear of the host's cover only where its fit would reach it", async () => {
  const {coveredTop, parseStageCover} = await import('../dist/index.js')
  assert.deepEqual(parseStageCover('8 6 180 18, 412 6 140 18'), [
    {x: 8, y: 6, width: 180, height: 18},
    {x: 412, y: 6, width: 140, height: 18},
  ])
  assert.deepEqual(parseStageCover('8 6 180, 0 0 0 10, nope'), [], 'malformed and empty rectangles cover nothing')
  assert.equal(parseStageCover(undefined), undefined)
  const padding = {x: 16, y: 16}
  const chip = {x: 8, y: 6, width: 180, height: 18}
  const bar = {x: 220, y: 8, width: 560, height: 42}
  const view = {width: 1000, height: 600}
  // A flat drawing fitted to the width sits centred far below a chip: it keeps its own top.
  assert.equal(coveredTop({cover: [chip, bar], view, size: {width: 1000, height: 200}, padding}), 16)
  // A tall one fitted to the height reaches the bar across its middle, but not the chip at the side.
  assert.equal(coveredTop({cover: [chip], view, size: {width: 400, height: 1000}, padding}), 16)
  assert.equal(coveredTop({cover: [chip, bar], view, size: {width: 400, height: 1000}, padding}), 58, "the bar's bottom and 8px")
  // The stage starts below a notice in the frame: the cover reaches less far into it.
  assert.equal(coveredTop({cover: [bar], view, origin: {x: 0, y: 40}, size: {width: 400, height: 1000}, padding}), 18)
})

test('a drawing drawn larger than its fit keeps clear of the bands at its ends, and moves no more than it must', async () => {
  const {scrolledPadding} = await import('../dist/index.js')
  const own = {top: 16, y: 16}
  const inset = {top: 54, bottom: 0}
  // Zoomed in, a flat drawing still sits centred well below the band: it keeps its own padding, so it doesn't move.
  assert.deepEqual(scrolledPadding({own, inset, height: 300, view: 600}), own)
  // Centred, it would reach the band: just enough more at the top that it clears it, still fitting the stage.
  assert.deepEqual(scrolledPadding({own, inset, height: 520, view: 600}), {top: 44, y: 16})
  // That much more no longer fits: it scrolls, and opens a band's height down.
  assert.deepEqual(scrolledPadding({own, inset, height: 533, view: 600}), {top: 54, y: 16})
  assert.deepEqual(scrolledPadding({own, inset, height: 2000, view: 600}), {top: 54, y: 16})
  // A band at the foot too: each end clears its own.
  assert.deepEqual(scrolledPadding({own, inset: {top: 54, bottom: 70}, height: 470, view: 600}), {top: 16, y: 26})
  assert.deepEqual(scrolledPadding({own, inset: {top: 54, bottom: 70}, height: 480, view: 600}), {top: 54, y: 70})
})

test("a fitted drawing keeps clear of a cover at the stage's foot only where its fit would reach it", async () => {
  const {coveredBottom, coveredTop} = await import('../dist/index.js')
  const padding = {x: 16, y: 16}
  const view = {width: 1000, height: 600}
  // A floating foot 12px above the stage's bottom: 61px tall, centred, 600px wide.
  const foot = {x: 200, y: 527, width: 600, height: 61}
  // A flat drawing centred well above it keeps its own bottom; a tall one opens above it, by 8px.
  assert.equal(coveredBottom({cover: [foot], view, size: {width: 1000, height: 200}, padding}), 16)
  assert.equal(coveredBottom({cover: [foot], view, size: {width: 400, height: 1000}, padding}), 81, '600 − (527 − 8)')
  // It never moves the top, and a cover at the top never moves the bottom.
  assert.equal(coveredTop({cover: [foot], view, size: {width: 400, height: 1000}, padding}), 16)
  assert.equal(coveredBottom({cover: [{x: 220, y: 8, width: 560, height: 42}], view, size: {width: 400, height: 1000}, padding}), 16)
})

test('a fitted drawing between a top cover and a foot clears both once refitted', async () => {
  const {coveredPadding} = await import('../dist/index.js')
  const bar = {x: 220, y: 12, width: 560, height: 42}
  const foot = {x: 200, y: 527, width: 600, height: 61}
  const view = {width: 1000, height: 600}
  // Raising the bottom alone for the foot (81) would recentre this drawing up under the bar.
  const {top, y} = coveredPadding({cover: [bar, foot], view, size: {width: 400, height: 450}, padding: {x: 16, y: 16}})
  const free = view.height - 450 - top - y
  const drawnTop = top + Math.max(0, free) / 2
  assert.ok(drawnTop >= bar.y + bar.height + 8, `top at ${drawnTop}`)
  assert.ok(drawnTop + 450 <= foot.y - 8 || free < 0, `bottom at ${drawnTop + 450}`)
})

test("in a content-sized frame, the host's insets place its cover, wherever the foot was measured", async () => {
  const {coveredBottom, coveredPadding} = await import('../dist/index.js')
  const padding = {x: 16, y: 16}
  const size = {width: 400, height: 380}
  const insets = {top: 0, bottom: 56}
  const foot = y => ({x: 458, y, width: 429, height: 30})
  // The foot 12px above the bottom of a 320, 448 or 646px frame (its `stage-inset-bottom` 56px), placed in a stage of
  // 448 or 646px: each is the frame's foot, even one above the stage's middle, and each pads the bottom alike.
  for (const height of [448, 646]) {
    for (const y of [277, 405, 603]) {
      assert.deepEqual(coveredPadding({cover: [foot(y)], view: {width: 1344, height}, size, padding, insets}), {top: 16, y: 56})
    }
  }
  // A chip within the top inset stays at the top, and the drawing opens below it.
  const view = {width: 1344, height: 448}
  const chip = {x: 458, y: 12, width: 200, height: 28}
  assert.deepEqual(coveredPadding({cover: [chip, foot(603)], view, size, padding, insets: {top: 52, bottom: 56}}), {top: 48, y: 56})
  // A footer below the stage that keeps clear of the inset itself takes it off the drawing's bottom.
  assert.deepEqual(coveredPadding({cover: [foot(603)], view, size, padding, insets: {...insets, below: 70}}), {top: 16, y: 16})
  assert.deepEqual(coveredPadding({cover: [foot(603)], view, size, padding, insets: {...insets, below: 20}}), {top: 16, y: 36})
  // A foot that lies beside the drawing keeps its own bottom.
  assert.equal(coveredBottom({cover: [{x: 1100, y: 405, width: 200, height: 30}], view, size, padding, insets}), 16)
})

test('fitting centres content, never magnifies it, and always fits both dimensions, however small', async () => {
  const {fitScale} = await import('../dist/index.js')
  const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≈ ${expected}`)
  // Small content keeps its size.
  assert.deepEqual(fitScale({width: 400, height: 300}, {width: 1200, height: 800}), {scale: 1, widthFirst: 1})
  // Large content scales down to fit both dimensions, with the padding (16 by default) on every side.
  close(fitScale({width: 2000, height: 1000}, {width: 1632, height: 632}).scale, 0.6)
  // Taller than the stage: fits the height, with no readable floor (the user can zoom in).
  const tall = fitScale({width: 1000, height: 2000}, {width: 1232, height: 1032})
  close(tall.scale, 0.5)
  assert.equal(tall.widthFirst, 1, 'a content-sized host still gets the width-fitted height')
  // Wider than the stage: fits the width.
  close(fitScale({width: 4000, height: 500}, {width: 1032, height: 832}).scale, 0.25)
  // A narrow stage fits both dimensions, far below any former floor.
  const phone = fitScale({width: 700, height: 1400}, {width: 452, height: 700})
  close(phone.scale, 668 / 1400)
  close(phone.widthFirst, 420 / 700)
  close(fitScale({width: 3000, height: 1400}, {width: 358, height: 532}).scale, 326 / 3000)
  // A custom padding and maximum.
  close(fitScale({width: 500, height: 500}, {width: 600, height: 400}, {padding: 0, maxScale: 2}).scale, 0.8)
  close(fitScale({width: 100, height: 100}, {width: 600, height: 400}, {padding: 0, maxScale: 2}).scale, 2)
  // Fitted content plus its padding never exceeds the stage.
  for (const [size, stage] of [
    [
      {width: 2400, height: 1800},
      {width: 1752, height: 709},
    ],
    [
      {width: 2400, height: 1800},
      {width: 868, height: 716},
    ],
    [
      {width: 2400, height: 1800},
      {width: 358, height: 300},
    ],
    [
      {width: 300, height: 4000},
      {width: 1440, height: 700},
    ],
  ]) {
    const {scale} = fitScale(size, stage)
    assert.ok(
      size.width * scale + 32 <= stage.width + 1e-9 && size.height * scale + 32 <= stage.height + 1e-9,
      JSON.stringify({size, stage}),
    )
  }
})

test('zoom starts fitted, stops at the fit going out, and can always reach a legible size going in', async () => {
  const {clampZoom, maxZoom, zoomLimits} = await import('../dist/index.js')
  assert.equal(clampZoom(0.4, 0.6), 1, 'never below the fit')
  assert.equal(clampZoom(1 / zoomLimits.step, 0.6), 1, 'a step out from just above the fit lands on it, never skips it')
  assert.equal(clampZoom(1.5 / zoomLimits.step, 0.6), 1)
  assert.equal(clampZoom(1.5 * zoomLimits.step, 0.6), 2.25)
  assert.equal(clampZoom(2.25 / zoomLimits.step, 0.6), 1.5, 'stepping back returns exactly')
  assert.equal(maxZoom(1), zoomLimits.max)
  assert.equal(maxZoom(0.1) * 0.1, zoomLimits.readable, 'a tiny fit can zoom to a legible scale')
  assert.equal(clampZoom(100, 1), zoomLimits.max)
})

test('a stage opens fitted unless that draws text below the floor, then at the floor on its top row', async () => {
  const {contentStart, openingFloorPx, openingZoom} = await import('../dist/index.js')
  assert.equal(openingFloorPx, 8)
  // Smallest text 12 content units: the floor scale is 8 / 12.
  const floor = openingFloorPx / 12
  assert.equal(openingZoom(1, floor), 1, 'text drawn at 12 px opens fitted')
  assert.equal(openingZoom(floor, floor), 1, 'text exactly at the floor opens fitted')
  assert.equal(openingZoom(floor * 0.999, floor), 1, 'a hair below the floor still opens fitted')
  assert.ok(Math.abs(openingZoom(0.2, floor) * 0.2 * 12 - 8) < 1e-4, 'a small fit opens where the smallest text is 8 px')
  assert.equal(openingZoom(0.5, 0), 1, 'no text measured yet: fitted')
  // The top row's leftmost box, 12 units clear, at the view's top left, never the empty room the bounds begin with.
  const bounds = {x: 0, y: 0, width: 1000, height: 600}
  const start = contentStart(
    [
      {x: 600, y: 20, width: 100, height: 40},
      {x: 400, y: 30, width: 100, height: 40},
      {x: 0, y: 300, width: 100, height: 40},
    ],
    bounds,
    16,
  )
  assert.deepEqual(start({scale: 0.5}), {left: (400 - 12) * 0.5 + 16, top: (20 - 12) * 0.5 + 16})
  assert.deepEqual(start({scale: 0}), {left: 0, top: 0})
  // Centred, a top-to-bottom layout's top row is cut evenly on both sides, even when it sits to one side of the bounds.
  const boxes = [
    {x: 400, y: 30, width: 100, height: 40},
    {x: 520, y: 30, width: 100, height: 40},
    {x: 0, y: 300, width: 100, height: 40},
  ]
  const centred = contentStart(boxes, bounds, 16, 12, 'centre')
  assert.deepEqual(centred({scale: 0.5, width: 300}), {left: 510 * 0.5 + 16 - 150, top: (30 - 12) * 0.5 + 16})
  // A top row wider than the view opens from its leftmost box, 12 units clear, never centred with that box cut.
  const wide = [
    {x: 100, y: 30, width: 200, height: 40},
    {x: 340, y: 30, width: 200, height: 40},
    {x: 580, y: 30, width: 200, height: 40},
  ]
  const narrow = contentStart(wide, bounds, 16, 12, 'centre')({scale: 1, width: 400, height: 300})
  assert.deepEqual(narrow, {left: (100 - 12) * 1 + 16, top: (30 - 12) * 1 + 16})
  // Nor does a lower box the view reaches straddle its left edge: the start moves left until that box is whole.
  const lower = [...wide, {x: 60, y: 200, width: 200, height: 40}]
  assert.equal(contentStart(lower, bounds, 16, 12, 'centre')({scale: 1, width: 400, height: 300}).left, 60 - 12 + 16)
  assert.equal(contentStart(lower, bounds, 16)({scale: 1, width: 400, height: 300}).left, 60 - 12 + 16)
  // One below the view's reach leaves the start where the top row puts it.
  assert.equal(contentStart(lower, bounds, 16)({scale: 1, width: 400, height: 150}).left, 100 - 12 + 16)
  // Or right, to the nearest edge between boxes that keeps the top row's leftmost box whole.
  const between = [
    {x: 400, y: 30, width: 100, height: 40},
    {x: 150, y: 200, width: 200, height: 40},
    {x: 380, y: 200, width: 200, height: 40},
  ]
  assert.equal(contentStart(between, bounds, 16, 12, 'centre')({scale: 1, width: 300, height: 300}).left, 350 + 12 + 16)
  // Edges are chosen where the scroll range lets the view be: a start past its end would be clamped onto a card.
  const ending = [
    {x: 450, y: 30, width: 100, height: 40},
    {x: 140, y: 200, width: 100, height: 40},
    {x: 270, y: 200, width: 100, height: 40},
  ]
  const narrowBounds = {x: 0, y: 0, width: 600, height: 400}
  assert.equal(contentStart(ending, narrowBounds, 0, 12, 'centre')({scale: 1, width: 300, height: 300}).left, 270 - 12)
  // The range is the bounds and the inset on each side: an edge past a card at the range's end would cut it.
  const atEnd = [
    {x: 450, y: 30, width: 100, height: 40},
    {x: 140, y: 200, width: 100, height: 40},
    {x: 270, y: 200, width: 55, height: 40},
  ]
  assert.equal(contentStart(atEnd, narrowBounds, 16, 12, 'centre')({scale: 1, width: 300, height: 300}).left, 270 - 12 + 16)
  // Where every edge that keeps that box whole cuts one, the nearest that keeps its left side in view.
  const partly = [
    {x: 400, y: 30, width: 200, height: 40},
    {x: 150, y: 200, width: 200, height: 40},
    {x: 360, y: 200, width: 200, height: 40},
  ]
  assert.equal(contentStart(partly, bounds, 0)({scale: 1, width: 300, height: 300}).left, 150 - 12)
  // Where every edge that keeps it in view cuts one, the drawing's own left side.
  const far = {x: -500, y: 0, width: 1500, height: 600}
  const long = [...wide, {x: -300, y: 200, width: 500, height: 40}]
  assert.equal(contentStart(long, far, 16)({scale: 1, width: 400, height: 300}).left, 16)
  // A group's frame may cross the edge while the cards it holds are whole.
  const grouped = [...wide, {x: 40, y: 180, width: 300, height: 100}, {x: 120, y: 200, width: 200, height: 40}]
  assert.equal(contentStart(grouped, bounds, 16)({scale: 1, width: 400, height: 300}).left, 100 - 12 + 16)
  // Laid out left to right, the top row is a middle column's: the top left corner keeps the first column in view.
  const columns = [
    {x: 0, y: 260, width: 100, height: 40},
    {x: 300, y: 20, width: 100, height: 40},
    {x: 300, y: 500, width: 100, height: 40},
  ]
  assert.equal(contentStart(columns, bounds, 16)({scale: 1, width: 400, height: 300}).left, 300 - 12 + 16, 'left reads the top row')
  const corner = contentStart(columns, bounds, 16, 12, 'top-left')
  assert.deepEqual(corner({scale: 0.5, width: 400, height: 300}), {left: 16, top: (20 - 12) * 0.5 + 16})
  assert.deepEqual(corner({scale: 0}), {left: 0, top: 0})
  // A view too narrow to reach the top row keeps it in view: from the drawing's top, where the first column's top box
  // is still whole in view below it, so the first column is in view too, never only empty canvas.
  assert.deepEqual(corner({scale: 2 / 3, width: 180, height: 240}), {left: 16, top: (20 - 12) * (2 / 3) + 16})
  // Where it isn't (a first column far down a drawing taller than the view, as a phone shows jobs fanning out of their
  // trigger), on the top row from its leftmost box, as 'left' opens: the start of the content, never the first column's
  // top with the top row above the view.
  const view = {scale: 2 / 3, width: 180, height: 120}
  assert.deepEqual(corner(view), contentStart(columns, bounds, 16)(view))
  assert.equal(corner(view).top, (20 - 12) * (2 / 3) + 16)
  // The height is what shows below a host's cover (see useStageZoom): under an 80 px cover, the 240 px view that held
  // the first column's top card from the drawing's top holds 160 px, which doesn't, so it opens on the top row.
  assert.deepEqual(
    corner({scale: 2 / 3, width: 180, height: 160}),
    contentStart(columns, bounds, 16)({scale: 2 / 3, width: 180, height: 160}),
  )
  // Flush with a host's stage inset, the first column opens that inset from the view's left edge.
  assert.equal(contentStart(columns, bounds, {x: 8, y: 16}, 12, 'top-left', 8)({scale: 0.5, width: 300}).left, 0)
})

test('a view opens on what it focuses where that fits, else on the window that holds the most of it', async () => {
  const {busiestWindow, focusStart} = await import('../dist/index.js')
  const bounds = {x: 0, y: 0, width: 1000, height: 1200}
  // A trigger at the left, half way down, and the two jobs it starts at the top of a column to its right.
  const changes = [
    {x: 0, y: 560, width: 200, height: 80},
    {x: 600, y: 20, width: 300, height: 100},
    {x: 600, y: 140, width: 300, height: 100},
  ]
  assert.deepEqual(busiestWindow({cards: changes}, {width: 400, height: 300}, 'horizontal'), {x: 592, y: 12})
  // Across a desktop's view they all fit: the opening is contentStart's.
  const start = focusStart({cards: changes}, bounds, 16, 12, 'top-left', 'horizontal')
  assert.deepEqual(start({scale: 1, width: 1000, height: 700}), {left: 16, top: 20 - 12 + 16})
  // A phone's view holds the two jobs, never the trigger with them: it opens on the jobs.
  assert.deepEqual(start({scale: 1, width: 400, height: 300}), {left: 592 + 16, top: 12 + 16})
  assert.deepEqual(start({scale: 0}), {left: 0, top: 0})
  // Cards wider than the window are never whole in it: it opens where the most of them start, on the jobs, from their
  // own corner, as the window has no room for a margin beside them.
  assert.deepEqual(busiestWindow({cards: changes}, {width: 180, height: 400}, 'horizontal'), {x: 600, y: 12})
})

test("a phone's view of a diff too large for it opens on a changed card before more unchanged ones", async () => {
  const {busiestWindow, focusStart} = await import('../dist/index.js')
  const bounds = {x: 0, y: 0, width: 1000, height: 1200}
  // Two unchanged jobs at the ends of changed needs at the top left, and a changed job far down a column to the right.
  const ends = [
    {x: 0, y: 20, width: 200, height: 80},
    {x: 0, y: 120, width: 200, height: 80},
  ]
  const job = {x: 600, y: 900, width: 300, height: 100}
  const focus = {cards: [...ends, job], changed: [job]}
  // Without changed cards, the window holding the two ends is the fullest.
  assert.deepEqual(busiestWindow({cards: focus.cards}, {width: 400, height: 300}, 'horizontal'), {x: -8, y: 12})
  // With them, the one holding the change is, though it holds fewer cards.
  assert.deepEqual(busiestWindow(focus, {width: 400, height: 300}, 'horizontal'), {x: 592, y: 892})
  const start = focusStart(focus, bounds, 16, 12, 'top-left', 'horizontal')
  assert.deepEqual(start({scale: 1, width: 400, height: 300}), {left: 592 + 16, top: 892 + 16})
  // Across a desktop's view they all fit: the opening is contentStart's on them all.
  assert.deepEqual(start({scale: 1, width: 1000, height: 1100}), {left: 16, top: 20 - 12 + 16})
})

test("content flush with a host's stage inset fits apart across and down, opens on its column and is capped as the host asks", async () => {
  const {contentStart, contentHeightCap, contentMinimumCap, fitScale} = await import('../dist/index.js')
  // Padding across (the host's 8 px stage inset) and down (16) apart.
  assert.equal(fitScale({width: 2000, height: 100}, {width: 1016, height: 1000}, {padding: {x: 8, y: 16}}).scale, 0.5)
  assert.equal(fitScale({width: 100, height: 2000}, {width: 1000, height: 1032}, {padding: {x: 8, y: 16}}).scale, 0.5)
  // Bounds that reach exactly to the boxes across, padded by the inset: with `clear` the same, the leftmost box opens
  // that inset from the view's left edge (scrolled to 0), where the host's column is.
  const boxes = [
    {x: 0, y: 12, width: 200, height: 40},
    {x: 240, y: 12, width: 200, height: 40},
  ]
  const bounds = {x: 0, y: 0, width: 1400, height: 400}
  assert.deepEqual(contentStart(boxes, bounds, {x: 8, y: 16}, 12, 'left', 8)({scale: 0.5, width: 300, height: 300}), {left: 0, top: 16})
  // Without it, the view starts past the padding, the box at its very edge.
  assert.equal(contentStart(boxes, bounds, {x: 8, y: 16}, 12)({scale: 0.5, width: 300, height: 300}).left, 8)
  // A content-sized stage asks for at most the host window's height, never less than the minimum.
  // Only when the host sends `stage-max-height`: in px, or in vh of its window once it has reported it.
  assert.equal(contentHeightCap(undefined, {height: 900}), undefined)
  assert.equal(contentHeightCap('100vh', undefined), undefined)
  assert.equal(contentHeightCap('100vh', {height: 900}), 900)
  assert.equal(contentHeightCap('50vh', {height: 900}), 450)
  assert.equal(contentHeightCap('640px', undefined), 640)
  assert.equal(contentHeightCap('100vh', {height: 200}), contentMinimumCap)
})

test('the dot grid stays on the content as it pans and zooms, and fades out zoomed far out', async () => {
  const {dotGrid, dotGridSpacing} = await import('../dist/index.js')
  const {units, fade} = dotGridSpacing
  const at = (scale, origin) => dotGrid(scale, origin)
  // Its spacing is the zoom's: a dot every `units` content units.
  assert.equal(at(1, {x: 0, y: 0}).spacing, units)
  assert.equal(at(2, {x: 0, y: 0}).spacing, units * 2)
  // A dot sits on the content's origin, wherever the content is drawn in its scroll container (centred, or padded).
  const placed = at(1.5, {x: 100, y: 37})
  assert.equal((100 - placed.x) % placed.spacing, 0)
  assert.equal((37 - placed.y) % placed.spacing, 0)
  assert.ok(placed.x >= 0 && placed.x < placed.spacing && placed.y >= 0 && placed.y < placed.spacing)
  // So a content point at a dot stays at a dot at another zoom: 32 units in is 2 dots at any scale.
  for (const scale of [0.75, 1, 3]) {
    const grid = at(scale, {x: 20, y: 20})
    assert.ok(Math.abs(((20 + 32 * scale - grid.x) / grid.spacing) % 1) < 1e-9, `scale ${scale}`)
  }
  // Fully drawn while the dots are far enough apart, gone before they are noise, and fading between.
  assert.equal(at(fade.from / units, {x: 0, y: 0}).opacity, 1)
  assert.equal(at(fade.to / units, {x: 0, y: 0}).opacity, 0)
  const between = at((fade.from + fade.to) / 2 / units, {x: 0, y: 0}).opacity
  assert.ok(between > 0 && between < 1, `${between}`)
  assert.equal(at(0, {x: 5, y: 5}).opacity, 0, 'not measured yet')
})

test('layout moves start and stop softly and span most of their step', async () => {
  const {motionWindow, stepWindows} = await import('../dist/index.js')
  const graphs = await scenarioGraphs()
  for (const graph of graphs.filter(candidate => candidate.name.endsWith(' before'))) {
    const after = graphs.find(other => other.name === graph.name.replace(/ before$/u, ' after'))
    const model = comparisonModel(graph.extraction, after.extraction, await compare(graph.extraction, after.extraction))
    const schedule = scheduleSteps(model)
    const transition = await createGraphTransition(model, schedule, graph.options)
    const rows = new Map(model.entities.map(row => [row.id, row]))
    const positions = t => new Map(transition(t).nodes.map(node => [node.id, node]))
    const travel = (a, b) =>
      Math.max(0, ...[...a].filter(([id]) => b.has(id)).map(([id, node]) => Math.hypot(node.x - b.get(id).x, node.y - b.get(id).y)))
    for (const step of schedule) {
      const {move} = stepWindows(step, rows)
      // A reading lead is still by design; the move spans most of the rest.
      assert.ok(move.radius >= motionWindow(step).radius * 0.6 - 1e-12, `${graph.name}: the move spans most of its step`)
      const [start, end] = [move.time - move.radius, move.time + move.radius]
      const total = travel(positions(start), positions(end))
      if (total < 1) continue
      const edge = (end - start) / 50
      // In the first and last 2% of the window a card covers well under 1% of its journey.
      assert.ok(travel(positions(start), positions(start + edge)) < total * 0.01, `${graph.name}: the move starts softly`)
      assert.ok(travel(positions(end - edge), positions(end)) < total * 0.01, `${graph.name}: the move stops softly`)
    }
  }
})

test('a laid-out graph renders at every progress, and in the diff, without updating itself on every render', async () => {
  const before = extraction('graph/v0', [entity('api', 'service'), entity('db', 'database')], [relationship('api->db', 'api', 'db')])
  const after = extraction(
    'graph/v0',
    [entity('api', 'service'), entity('db', 'database'), entity('pay', 'service')],
    [relationship('api->db', 'api', 'db'), relationship('pay->db', 'pay', 'db')],
  )
  const model = comparisonModel(before, after, await compare(before, after))
  const transition = await createGraphTransition(model, scheduleSteps(model), {})
  const cap = graphCap(model, 500)
  const props = {model, transition, comparing: true, onSelect: () => undefined, orientation: 'vertical', cap, textScale: 1}
  for (const view of [{progress: 0}, {progress: 0.5}, {progress: 1}, {progress: 1, diff: true}]) {
    // React stops a component that sets state in every render ("Too many re-renders").
    const markup = renderToStaticMarkup(createElement(LaidOutGraph, {...props, selectedId: null, emphasis: () => 0, ...view}))
    assert.match(markup, /<svg/u, JSON.stringify(view))
    assert.doesNotMatch(markup, /graph-notice/u, 'a graph drawn whole has no notice')
  }
})

test('a capped graph keeps both boundaries of a moved card, the same either way, and counts a rewire it cuts as left out', async () => {
  const leaves = Array.from({length: 10}, (_, index) => `leaf0${index}`)
  const graph = (holder, target, size) =>
    extraction(
      'graph/v0',
      [
        ...leaves.map(id => entity(id, 'module')),
        entity('a-box', 'module'),
        entity('b-box', 'module'),
        entity('mover', 'module', {data: {size}}),
        entity('zhub'),
      ],
      [
        ...leaves.map(id => relationship(`${id}->zhub`, id, 'zhub')),
        relationship('holds', holder, 'mover', 'contains'),
        relationship('rw', 'mover', target),
      ],
    )
  const before = graph('a-box', 'leaf00', 1)
  const after = graph('b-box', 'leaf09', 2)
  const forward = graphCap(comparisonModel(before, after, await compare(before, after)), 5)
  const backward = graphCap(comparisonModel(after, before, await compare(after, before)), 5)
  // The modified card comes with the boundary that holds it in each revision, then the hub and the best connected leaf.
  assert.deepEqual([...forward.include].toSorted(), ['a-box', 'b-box', 'leaf00', 'mover', 'zhub'])
  assert.deepEqual([...backward.include].toSorted(), [...forward.include].toSorted())
  // The rewired relationship loses its After end, so the transition draws neither route: it is left out, with nine leaves'.
  assert.equal(forward.relationshipsLeftOut, 10)
})

/** A graph of `leaves` modules, each importing one of two hubs whose IDs sort last, and a boundary holding one module. */
function hubGraph(leaves, extra = []) {
  const ids = Array.from({length: leaves}, (_, index) => `leaf${String(index).padStart(2, '0')}`)
  const hubs = ['zhub-a', 'zhub-b']
  return extraction(
    'graph/v0',
    [
      ...ids.map(id => entity(id, 'module')),
      ...hubs.map(id => entity(id)),
      entity('zz-group', 'module'),
      ...extra.map(id => entity(id, 'module')),
    ],
    [
      ...ids.map((id, index) => relationship(`${id}->hub`, id, hubs[index % 2])),
      ...extra.map(id => relationship(`${id}->hub`, id, 'zhub-b')),
      ...extra.map(id => relationship(`group->${id}`, 'zz-group', id, 'contains')),
    ],
  )
}

test('past the entity limit a graph keeps its changes, then its hubs, and the relationships among what it keeps', async () => {
  const before = hubGraph(30)
  const after = hubGraph(30, ['zz-new'])
  const model = comparisonModel(before, after, await compare(before, after))
  const cap = graphCap(model, 10)
  // The added module and the boundary that holds it, then both hubs (whose IDs sort last), then the best connected rest.
  assert.ok(cap.include.has('zz-new') && cap.include.has('zz-group'), 'the change and its boundary stay')
  assert.ok(cap.include.has('zhub-a') && cap.include.has('zhub-b'), 'the hubs stay')
  assert.equal(cap.include.size, 10)
  assert.deepEqual(
    {total: cap.total, leftOut: cap.leftOut, changesLeftOut: cap.changesLeftOut, relationshipsLeftOut: cap.relationshipsLeftOut},
    {total: 34, leftOut: 24, changesLeftOut: 0, relationshipsLeftOut: 24},
  )
  // Every relationship between kept rows is laid out.
  const transition = await createGraphTransition(model, scheduleSteps(model), {include: cap.include})
  const drawn = new Set(transition(1).edges.map(edge => edge.id))
  for (const id of ['zz-new->hub', 'group->zz-new', 'leaf00->hub', 'leaf01->hub']) assert.ok(drawn.has(id), `${id} is drawn`)
  // The notice says how many it shows, what it kept first and what it left out.
  const markup = renderToStaticMarkup(
    createElement(LaidOutGraph, {
      model,
      transition,
      comparing: true,
      onSelect: () => undefined,
      orientation: 'vertical',
      cap,
      textScale: 1,
      progress: 1,
      selectedId: null,
      emphasis: () => 0,
    }),
  )
  assert.match(markup, /class="graph-notice" role="status" data-projections-surface="band">Showing 10 of 34 entities\. Changes come first/u)
  assert.match(markup, /left out are 24 entities and 24 relationships\./u)
  // Within the limit, everything is laid out.
  assert.equal(graphCap(model, 34).include.size, 34)
  // A view narrowed by search counts only what it presents.
  assert.equal(graphCap(model, 10, new Set(['leaf00', 'zhub-a'])).leftOut, 0)
})

test('a graph opened on one item lays out the item and those nearest it, whatever its size, and nothing it does not reach', async () => {
  // A chain a00 → a01 → … → a29, with a hub every link of which is to a chain member far from a10, and an island.
  const ids = Array.from({length: 30}, (_, index) => `a${String(index).padStart(2, '0')}`)
  const graph = extraction(
    'graph/v0',
    [...ids.map(id => entity(id, 'module')), entity('hub'), entity('island')],
    [
      ...ids.slice(1).map((id, index) => relationship(`${ids[index]}->${id}`, ids[index], id)),
      ...ids.slice(20).map(id => relationship(`hub->${id}`, 'hub', id)),
    ],
  )
  const model = comparisonModel(graph, graph, await compare(graph, graph))
  const cap = graphCap(model, 5, undefined, 'a10')
  // Nearest first, both ways along the chain; the hub, most connected but far, isn't among them.
  assert.deepEqual([...cap.include].toSorted(), ['a08', 'a09', 'a10', 'a11', 'a12'])
  assert.equal(cap.around, 'a10')
  assert.equal(cap.leftOut, 27)
  // Its notice says how many it shows and what it's focused on.
  const notice = shown =>
    renderToStaticMarkup(
      createElement(LaidOutGraph, {
        model,
        transition: shown.transition,
        comparing: true,
        onSelect: () => undefined,
        orientation: 'vertical',
        cap: shown.cap,
        focusRequest: {id: 'a10'},
        textScale: 1,
        progress: 1,
        selectedId: null,
        emphasis: () => 0,
      }),
    ).match(/class="graph-notice"[^>]*>([^<]*)</u)?.[1]
  const opened = async limit => {
    const shown = graphCap(model, limit, undefined, 'a10')
    return {cap: shown, transition: await createGraphTransition(model, scheduleSteps(model), {include: shown.include})}
  }
  assert.equal(notice(await opened(5)), 'Showing 5 of 32 entities, focused on a10 and its neighbors.')
  assert.equal(notice(await opened(1)), 'Showing 1 of 32 entities, focused on a10.')
  // Drawing every one, it keeps its band, hidden, so the stage the item is framed in never resizes.
  const whole = await opened(500)
  assert.match(
    renderToStaticMarkup(
      createElement(LaidOutGraph, {
        model,
        transition: whole.transition,
        comparing: true,
        onSelect: () => undefined,
        orientation: 'vertical',
        cap: {...whole.cap, total: whole.cap.include.size},
        focusRequest: {id: 'a10'},
        textScale: 1,
        progress: 1,
        selectedId: null,
        emphasis: () => 0,
      }),
    ),
    /class="graph-notice graph-notice-reserved"/u,
  )
  // Under the limit, everything it reaches, but not the island it doesn't.
  assert.deepEqual(graphCap(model, 500, undefined, 'a10').include.has('island'), false)
  assert.equal(graphCap(model, 500, undefined, 'a10').include.size, 31)
  // A relationship opens on its ends, when the view presents both.
  assert.ok(graphCap(model, 3, undefined, 'a00->a01').include.has('a00'))
  const withoutEnd = new Set([...ids.filter(id => id !== 'a01'), 'hub', 'island'])
  assert.equal(graphCap(model, 500, withoutEnd, 'a00->a01', 5).around, undefined)
  // An item the view doesn't present is ignored: the graph lays out as it would unopened.
  assert.deepEqual(graphCap(model, 500, undefined, 'missing').include.size, 32)
  assert.deepEqual(graphCap(model, 500, undefined, 'missing', 5), graphCap(model, 500))
  // The item is laid out with the boundaries that hold it even when they alone are past the limit.
  const depth = 6
  const boxes = Array.from({length: depth}, (_, index) => `box${index}`)
  const nested = extraction(
    'graph/v0',
    [...boxes.map(id => entity(id, 'module')), entity('leaf'), entity('other')],
    [
      ...boxes.slice(1).map((id, index) => relationship(`${boxes[index]}>${id}`, boxes[index], id, 'contains')),
      relationship(`${boxes.at(-1)}>leaf`, boxes.at(-1), 'leaf', 'contains'),
      relationship('leaf->other', 'leaf', 'other'),
    ],
  )
  const deep = comparisonModel(nested, nested, await compare(nested, nested))
  const held = graphCap(deep, 500, undefined, 'leaf', depth - 1)
  assert.ok(held.include.has('leaf') && boxes.every(id => held.include.has(id)), [...held.include].join(', '))
  assert.equal(held.around, 'leaf')
  assert.deepEqual(graphCap(model, 500, undefined, 'a10', 5), cap)
})

test('a view opened on one item draws the cards wholly in it and only the relationships whose two ends it draws', () => {
  const card = (id, x, y, group = false) => ({id, x, y, width: 40, height: 20, group})
  const link = (fromId, toId) => ({id: `${fromId}->${toId}`, fromId, toId, points: [{x: 0, y: 0}], containment: false})
  const frame = {
    // In view; cut off at the right; out of view; a boundary reaching into view.
    nodes: [card('in', 50, 50), card('cut', 195, 50), card('far', 500, 50), card('box', 215, 80, true), card('item', 900, 900)],
    edges: [link('in', 'cut'), link('in', 'far'), link('in', 'box'), link('in', 'item')],
    junctions: [],
  }
  const shown = shownIn(frame, {x: 0, y: 0, width: 200, height: 100}, 1, new Set(['item']))
  assert.deepEqual(
    shown.nodes.map(node => node.id),
    ['in', 'box', 'item'],
  )
  assert.deepEqual(
    shown.edges.map(edge => edge.id),
    ['in->box', 'in->item'],
  )
  // Without a view, everything.
  assert.equal(shownIn(frame, undefined, 1, new Set(['item'])).edges.length, 4)
})

/** The longest stretch, in layout units, along which two routes lie within a unit of one another. */
function sharedStretch(a, b) {
  const p = sampleSpline(a, 1),
    q = sampleSpline(b, 1)
  let run = 0,
    best = 0
  for (const point of q) {
    run = p.some(other => Math.hypot(other.x - point.x, other.y - point.y) < 1) ? run + 1 : 0
    best = Math.max(best, run)
  }
  return best
}

test('routes leaving one card drawn differently (removed, added, plain) leave from ports of their own and never run together', async () => {
  const nodes = ['source', 'one', 'two', 'three', 'four', 'five'].map(id => ({id, kind: 'resource'}))
  const edges = [
    {id: 'plain', from: 'source', to: 'one', kind: 'references'},
    {id: 'removed', from: 'source', to: 'two', kind: 'references', bundle: 'removed'},
    {id: 'removed-too', from: 'source', to: 'three', kind: 'references', bundle: 'removed'},
    {id: 'added', from: 'source', to: 'four', kind: 'references', bundle: 'added'},
    {id: 'plain-too', from: 'source', to: 'five', kind: 'references'},
  ]
  for (const orientation of ['vertical', 'horizontal']) {
    const layout = await layoutGraph(nodes, edges, {orientation})
    const across = point => (orientation === 'vertical' ? point.x : point.y)
    const source = layout.points.get('source')
    const heading = edge => Math.sign(Math.round(across(layout.points.get(edge.to)) - across(source)))
    const start = edge => {
      const point = layout.routes.get(edge.id)[0]
      return `${point.x.toFixed(1)},${point.y.toFixed(1)}`
    }
    for (const [index, a] of edges.entries()) {
      for (const b of edges.slice(index + 1)) {
        const alike = (a.bundle ?? '') === (b.bundle ?? '')
        // Drawn alike and heading one way, one port and trunk; drawn differently, a port each, never running together.
        if (alike && heading(a) === heading(b)) assert.equal(start(a), start(b), `${orientation}: ${a.id} and ${b.id}`)
        if (alike) continue
        assert.notEqual(start(a), start(b), `${orientation}: ${a.id} and ${b.id} leave from one port`)
        const together = sharedStretch(layout.routes.get(a.id), layout.routes.get(b.id))
        assert.ok(together < 6, `${orientation}: ${a.id} and ${b.id} run together for ${together}`)
      }
    }
  }
  // Drawn alike, as every route in a graph without a comparison: one port, one trunk, as before.
  const plain = await layoutGraph(
    nodes,
    edges.map(({bundle, ...edge}) => edge),
  )
  assert.equal(new Set(edges.map(edge => `${plain.routes.get(edge.id)[0].x.toFixed(1)}`)).size, 1)
})

/** A toolset over `count` tools that each require one scope, and beside it a toolset of two (fewer than `blockMinimum`). */
function fanOut(count, prefix = 'fan') {
  const tools = Array.from({length: count}, (_, index) => `${prefix}:tool${String(index).padStart(2, '0')}`)
  const few = [`${prefix}:few0`, `${prefix}:few1`]
  return extraction(
    'graph/v0',
    [
      entity(`${prefix}:set`, 'toolset'),
      entity(`${prefix}:other`, 'toolset'),
      ...[...tools, ...few].map(id => entity(id, 'tool')),
      entity(`${prefix}:repo`, 'scope'),
    ],
    [
      ...tools.flatMap(id => [
        relationship(`${prefix}:set->${id}`, `${prefix}:set`, id, 'contains'),
        relationship(`${id}->repo`, id, `${prefix}:repo`, 'requires'),
      ]),
      ...few.flatMap(id => [
        relationship(`${prefix}:other->${id}`, `${prefix}:other`, id, 'contains'),
        relationship(`${id}->repo`, id, `${prefix}:repo`, 'requires'),
      ]),
    ],
  )
}

test('cards that share all their relationships wrap into a block: lines of cards in a tray, their routes one into it and one out', async () => {
  for (const orientation of ['vertical', 'horizontal']) {
    const graph = fanOut(11, `fan-${orientation}`)
    const layout = await layoutGraph(await sizedNodes(graph.entities), graph.relationships, {orientation})
    assert.equal(layout.blocks.size, 1, orientation)
    const [block] = layout.blocks.values()
    const tools = graph.entities.filter(node => /tool\d/u.test(node.id)).map(node => node.id)
    assert.deepEqual([...block.members].toSorted(), tools.toSorted(), `${orientation}: the two others stand on their own`)
    const tray = box(layout, [...layout.blocks.keys()][0])
    for (const id of tools) {
      const card = box(layout, id)
      assert.ok(
        card.left > tray.left && card.right < tray.right && card.top > tray.top && card.bottom < tray.bottom,
        `${orientation}: ${id} in its tray`,
      )
    }
    // Wrapped: in more than one line, each of more than one card.
    const [flow, across] = orientation === 'vertical' ? ['y', 'x'] : ['x', 'y']
    const lines = new Set(tools.map(id => Math.round(box(layout, id)[flow === 'y' ? 'top' : 'left'])))
    assert.ok(lines.size > 1 && lines.size < tools.length, `${orientation}: ${lines.size} lines`)
    assert.ok(new Set(tools.map(id => Math.round(layout.points.get(id)[across]))).size > 1)
    // Every tool's route in shares one course, and every route out another.
    const into = tools.map(id => JSON.stringify(layout.routes.get(`fan-${orientation}:set->${id}`)))
    const out = tools.map(id => JSON.stringify(layout.routes.get(`${id}->repo`)))
    assert.equal(new Set(into).size, 1, orientation)
    assert.equal(new Set(out).size, 1, orientation)
    assert.deepEqual(layoutIssues(layout, graph.relationships, orientation), [], orientation)
  }
})

test('a block holds only cards drawn alike: a few, or ones whose relationships are drawn differently, stand on their own', async () => {
  const graph = fanOut(5, 'few')
  assert.equal((await layoutGraph(await sizedNodes(graph.entities), graph.relationships, {})).blocks.size, 0, 'five stay in their row')
  const wide = fanOut(9, 'mixed')
  // Three of the routes in are drawn as added: the six others still make a block, without them.
  const edges = wide.relationships.map(edge => (/tool0[0-2]$/u.test(edge.to) ? {...edge, bundle: 'added'} : edge))
  const layout = await layoutGraph(await sizedNodes(wide.entities), edges, {})
  assert.deepEqual(
    [...layout.blocks.values()].map(block => block.members.length),
    [6],
  )
})

test("a transition's stages keep their union's blocks, under the same IDs, and a frame draws each block's tray", async () => {
  const before = fanOut(3, 'grow')
  const after = fanOut(9, 'grow')
  const model = comparisonModel(before, after, await compare(before, after))
  const transition = await createGraphTransition(model, scheduleSteps(model))
  const union = transition.layouts.find(layout => layout.points.size === model.entities.length)
  // The six arrivals' relationships are added, unlike the three that stay: the arrivals make a block of their own.
  assert.deepEqual(
    [...union.blocks.values()].map(block => block.members.length),
    [6],
  )
  const [key] = union.blocks.keys()
  for (const layout of transition.layouts) for (const id of layout.blocks.keys()) assert.equal(id, key)
  assert.equal(transition(0).blocks.length, 0, 'Before has no arrivals to wrap')
  assert.deepEqual(
    transition(1).blocks.map(block => block.key),
    [key],
  )
  assert.deepEqual(
    transition.diff.blocks.map(block => [block.key, block.opacity]),
    [[key, 1]],
  )
})

/**
 * A wide layer of cards that differ: a root starts `count` jobs, and each of five checks needs every fifth of them, so
 * no six share all their relationships (none wraps into a sibling block).
 */
function wideLayer(count, prefix, skip = new Set()) {
  const jobs = Array.from({length: count}, (_, index) => `${prefix}:job${String(index).padStart(2, '0')}`).filter(id => !skip.has(id))
  const checks = Array.from({length: 5}, (_, index) => `${prefix}:check${index}`)
  return extraction(
    'graph/v0',
    [entity(`${prefix}:root`), ...jobs.map(id => entity(id)), ...checks.map(id => entity(id))],
    [
      ...jobs.map(id => relationship(`${prefix}:root->${id}`, `${prefix}:root`, id)),
      ...jobs.map(id => relationship(`${id}->check`, id, checks[Number(id.slice(-2)) % 5])),
    ],
  )
}

/** Each wrapped card's cell, as `row/column`. */
const cellsOf = layout =>
  new Map([...layout.wraps.values()].flatMap(wrap => [...wrap.cells].map(([id, cell]) => [id, `${cell.row}/${cell.column}`])))

test('wrapRows wraps a wide layer into as few rows of six columns as it takes, about as full, in its order', () => {
  const rows = spans => wrapRows(spans).map(row => row.length)
  const ones = count => Array.from({length: count}, () => 1)
  assert.equal(wrapAcross, 6)
  assert.deepEqual(rows(ones(6)), [6], 'six stay in one row')
  assert.deepEqual(rows(ones(7)), [4, 3])
  assert.deepEqual(rows(ones(22)), [6, 6, 6, 4])
  assert.deepEqual(
    wrapRows(ones(13)),
    [
      [0, 1, 2, 3, 4],
      [5, 6, 7, 8, 9],
      [10, 11, 12],
    ],
    'in order',
  )
  // A block five columns wide between cards: rows as full as six columns allow, rather than three.
  assert.deepEqual(wrapRows([1, 1, 5, 1]), [
    [0, 1],
    [2, 3],
  ])
})

test('a layer of more than six cards wraps into rows six wide, its relationships in from above and out below, around every card', async () => {
  const graph = wideLayer(22, 'wrap')
  const layout = await layoutGraph(await sizedNodes(graph.entities), graph.relationships, {})
  assert.equal(layout.blocks.size, 0)
  assert.equal(layout.wraps.size, 1)
  const [wrap] = layout.wraps.values()
  const jobs = graph.entities.filter(node => node.id.includes(':job')).map(node => node.id)
  assert.deepEqual([...wrap.cells.keys()].toSorted(), jobs.toSorted())
  const rows = Map.groupBy([...wrap.cells], ([, cell]) => cell.row)
  assert.deepEqual(
    [...rows.values()].map(row => row.length),
    [6, 6, 6, 4],
  )
  // Each row is a level line of cards a column apart from the block's first column, and the rows are a layer apart.
  const lefts = new Set()
  let previous = -Infinity
  for (const row of rows.values()) {
    const ordered = row.toSorted((a, b) => a[1].column - b[1].column)
    assert.deepEqual(
      ordered.map(([, cell]) => cell.column),
      ordered.map((_, index) => index),
    )
    const cards = ordered.map(([id]) => box(layout, id))
    for (const card of cards) assert.ok(Math.abs(card.top - cards[0].top) < 0.5, 'one baseline a row')
    for (let index = 1; index < cards.length; index++) {
      assert.ok(Math.abs(cards[index].left - cards[index - 1].left - (cards[0].right - cards[0].left) - columnGap) < 0.5, 'a column apart')
    }
    lefts.add(Math.round(cards[0].left))
    assert.ok(cards[0].top > previous, 'rows top to bottom')
    previous = cards[0].bottom
  }
  assert.equal(lefts.size, 1, 'every row starts in the same column')
  // The root above the block, the checks below it: relationships enter from above and leave below.
  const top = Math.min(...jobs.map(id => box(layout, id).top)),
    bottom = Math.max(...jobs.map(id => box(layout, id).bottom))
  assert.ok(box(layout, 'wrap:root').bottom < top)
  for (let index = 0; index < 5; index++) assert.ok(box(layout, `wrap:check${index}`).top > bottom)
  for (const edge of graph.relationships) {
    const route = layout.routes.get(edge.id)
    if (edge.from === 'wrap:root') assert.ok(Math.abs(route.at(-1).y - box(layout, edge.to).top) < 0.5, `${edge.id} enters from above`)
    else assert.ok(Math.abs(route[0].y - box(layout, edge.from).bottom) < 0.5, `${edge.id} leaves below`)
  }
  assert.deepEqual(layoutIssues(layout, graph.relationships, 'vertical'), [])
  // Six columns wide, not 22.
  assert.ok(layout.width < 8 * (cardWidth + columnGap), `${layout.width} wide`)
  // Left to right, a layer keeps one row.
  const horizontal = await layoutGraph(await sizedNodes(graph.entities), graph.relationships, {orientation: 'horizontal'})
  assert.equal(horizontal.wraps.size, 0)
})

test('a wrapped layer keeps its cards in their cells through a comparison, in both directions', async () => {
  // Before has job07; After trades it for job22, which takes the cell job07 leaves.
  const before = wideLayer(23, 'cells', new Set(['cells:job22']))
  const after = wideLayer(23, 'cells', new Set(['cells:job07']))
  for (const [from, to] of [
    [before, after],
    [after, before],
  ]) {
    const model = comparisonModel(from, to, await compare(from, to))
    const transition = await createGraphTransition(model, scheduleSteps(model), {widths: await cardWidths(model.entities, true)})
    const union = transition.layouts.find(layout => layout.points.size === model.entities.length)
    const cells = cellsOf(union)
    assert.equal(cells.size, 23)
    // Every layout keeps the union's cells, and a card in its cell keeps its column: it never moves sideways.
    for (const layout of transition.layouts) {
      for (const [id, cell] of cellsOf(layout)) assert.equal(cell, cells.get(id), id)
      for (const id of cells.keys()) {
        const point = layout.points.get(id)
        if (point) assert.equal(point.x, union.points.get(id).x, `${id} keeps its column`)
      }
    }
    // While scrubbing, no visible relationship passes through a visible card, and no two cards overlap.
    const failures = new Set()
    for (let index = 0; index <= 200; index++) {
      const frame = transition(index / 200)
      const cards = frame.nodes.filter(node => node.opacity > 0.5)
      const inside = (point, card, inset) =>
        point.x > card.x - card.width / 2 + inset &&
        point.x < card.x + card.width / 2 - inset &&
        point.y > card.y - card.height / 2 + inset &&
        point.y < card.y + card.height / 2 - inset
      for (const edge of frame.edges.filter(candidate => candidate.opacity > 0.5)) {
        const points = sampleSpline(edge.points, 3)
        for (const card of cards) {
          if (card.id !== edge.fromId && card.id !== edge.toId && points.some(point => inside(point, card, 2))) {
            failures.add(`${edge.key} through ${card.id} at ${index / 200}`)
          }
        }
      }
      for (const [at, a] of cards.entries()) {
        for (const b of cards.slice(at + 1)) {
          if (Math.abs(a.x - b.x) < (a.width + b.width) / 2 && Math.abs(a.y - b.y) < (a.height + b.height) / 2) {
            failures.add(`${a.id} overlaps ${b.id} at ${index / 200}`)
          }
        }
      }
    }
    assert.deepEqual([...failures].slice(0, 8), [])
  }
})

/**
 * Seven wide jobs a root starts, each needed by one of five checks (no six alike), and `narrow` narrow cards with no
 * relationships, which set the grid's median breadth when there are enough of them.
 */
function narrowGrid(prefix, narrow) {
  const jobs = Array.from({length: 7}, (_, index) => `${prefix}:job${index}`)
  const checks = Array.from({length: 5}, (_, index) => `${prefix}:check${index}`)
  const loose = Array.from({length: narrow}, (_, index) => `${prefix}:loose${String(index).padStart(2, '0')}`)
  const graph = extraction(
    'graph/v0',
    [entity(`${prefix}:root`), ...jobs.map(id => entity(id)), ...checks.map(id => entity(id)), ...loose.map(id => entity(id))],
    [
      ...jobs.map(id => relationship(`${prefix}:root->${id}`, `${prefix}:root`, id)),
      ...jobs.map((id, index) => relationship(`${id}->check`, id, checks[index % 5])),
    ],
  )
  const widths = new Map(graph.entities.map(node => [node.id, node.id.includes(':loose') ? 112 : 300]))
  return {graph, jobs, widths}
}

/** Each wrapped card's left edge, against where its cell puts it: the wrap's start and the cell's column along. */
function cellIssues(layout) {
  const issues = []
  for (const wrap of layout.wraps.values()) {
    for (const [id, cell] of wrap.cells) {
      const left = box(layout, id).left
      const at = 32 + (wrap.start + cell.column) * layout.columnPitch
      if (Math.abs(left - at) > 0.5) issues.push(`${id} at ${left}, its cell at ${at}`)
    }
  }
  return issues
}

test('a wrapped layer counts its cards’ columns as the grid does, narrow cards with no relationships included', async () => {
  const {graph, jobs, widths} = narrowGrid('narrow', 14)
  const nodes = graph.entities.map(node => ({id: node.id, kind: node.kind, width: widths.get(node.id)}))
  const layout = await layoutGraph(nodes, graph.relationships, {})
  // The 14 narrow cards make the grid's columns narrow: each job spans three of them, so two fit in a row.
  assert.equal(layout.columnPitch, 112 + columnGap)
  const [wrap] = layout.wraps.values()
  assert.deepEqual([...wrap.cells.keys()].toSorted(), jobs.toSorted())
  assert.deepEqual(
    [...Map.groupBy([...wrap.cells.values()], cell => cell.row).values()].map(row => row.length),
    [2, 2, 2, 1],
  )
  assert.deepEqual(cellIssues(layout), [])
  for (const row of Map.groupBy(jobs, id => wrap.cells.get(id).row).values()) {
    const span = Math.max(...row.map(id => box(layout, id).right)) - Math.min(...row.map(id => box(layout, id).left))
    assert.ok(span <= wrapAcross * layout.columnPitch, `a row ${span} across, at most ${wrapAcross} columns`)
  }
  assert.deepEqual(layoutIssues(layout, graph.relationships, 'vertical'), [])
})

test('a step keeps its reference’s column pitch, so wrapped cards keep their places when removals change the cards’ breadths', async () => {
  // Before has 14 narrow cards, which set its columns; After has none, and its own median breadth would be 300.
  const {graph: before, jobs, widths} = narrowGrid('pitch', 14)
  const after = {...before, entities: before.entities.filter(node => !node.id.includes(':loose'))}
  for (const [from, to] of [
    [before, after],
    [after, before],
  ]) {
    const model = comparisonModel(from, to, await compare(from, to))
    const transition = await createGraphTransition(model, scheduleSteps(model), {widths})
    const union = transition.layouts.find(layout => layout.points.size === model.entities.length)
    assert.ok(union.wraps.size > 0)
    for (const layout of transition.layouts) {
      assert.equal(layout.columnPitch, union.columnPitch)
      assert.deepEqual(cellIssues(layout), [])
      for (const id of jobs) assert.equal(layout.points.get(id).x, union.points.get(id).x, `${id} keeps its column`)
    }
  }
})

test('held side-by-side panes keep the union’s cells, so when one of seven wrapped cards leaves the rest stay put', async () => {
  // After, alone, would lay its six cards in one row; held against the union, it keeps the union's rows of four and three.
  const before = wideLayer(7, 'held')
  const after = wideLayer(7, 'held', new Set(['held:job03']))
  for (const [from, to] of [
    [before, after],
    [after, before],
  ]) {
    const model = comparisonModel(from, to, await compare(from, to))
    const widths = await cardWidths(model.entities, true)
    const transition = await createGraphTransition(model, scheduleSteps(model), {widths})
    const union = transition.layouts.find(layout => layout.points.size === model.entities.length)
    const cells = cellsOf(union)
    assert.equal(cells.size, 7)
    for (const held of ['before', 'after']) {
      const [pane] = (await createGraphTransition(model, scheduleSteps(model), {widths, held})).layouts
      const kept = cellsOf(pane)
      assert.equal(kept.size, (held === 'before' ? from : to).entities.filter(node => node.id.includes(':job')).length, held)
      for (const [id, cell] of kept) assert.equal(cell, cells.get(id), `${held}: ${id} keeps its cell`)
      for (const id of kept.keys()) assert.equal(pane.points.get(id).x, union.points.get(id).x, `${held}: ${id} keeps its column`)
      assert.equal(pane.columnPitch, union.columnPitch)
      assert.deepEqual(cellIssues(pane), [])
    }
  }
})

test('held side-by-side panes keep both revisions’ layouts, so both panes are framed to one height', async () => {
  const before = wideLayer(7, 'framed')
  const after = wideLayer(7, 'framed', new Set(['framed:job03']))
  const model = comparisonModel(before, after, await compare(before, after))
  const widths = await cardWidths(model.entities, true)
  const panes = await Promise.all(['before', 'after'].map(held => createGraphTransition(model, scheduleSteps(model), {widths, held})))
  const points = layout => [...layout.points].map(([id, point]) => [id, point.x, point.y])
  for (const [index, pane] of panes.entries()) {
    // It frames across only what it draws, and keeps both revisions' layouts for its height.
    assert.equal(pane.layouts.length, 1)
    assert.equal(pane.paired.length, 2)
    assert.deepEqual(points(pane.layouts[0]), points(pane.paired[index]))
  }
  for (const index of [0, 1]) assert.deepEqual(points(panes[0].paired[index]), points(panes[1].paired[index]))
})

test('routes out of one card into a wrapped layer share a trunk when drawn alike, leaving tracks for those drawn differently', async () => {
  // 22 jobs that all start on push, one traded for another: push's unchanged routes, and its added and removed one, all
  // jog in the gap below it, which holds four tracks.
  const fixture = async name => JSON.parse(await readFile(new URL(`graph/fixtures/${name}.json`, renderers), 'utf8'))
  const [before, after] = [await fixture('parallel-jobs-before'), await fixture('parallel-jobs-after')]
  const model = comparisonModel(before, after, await compare(before, after))
  const {diff} = await createGraphTransition(model, scheduleSteps(model), {widths: await cardWidths(model.entities, true), diffOnly: {}})
  // Each route's straight runs, and how it is drawn.
  const runs = diff.edges.map(edge => {
    const points = sampleSpline(edge.points, 2)
    const straight = points.slice(1).flatMap((point, index) => {
      const last = points[index]
      if (Math.abs(point.y - last.y) < 0.5 && Math.abs(point.x - last.x) > 0.5) {
        return [{flat: true, at: point.y, low: Math.min(point.x, last.x), high: Math.max(point.x, last.x)}]
      }
      if (Math.abs(point.x - last.x) < 0.5 && Math.abs(point.y - last.y) > 0.5) {
        return [{flat: false, at: point.x, low: Math.min(point.y, last.y), high: Math.max(point.y, last.y)}]
      }
      return []
    })
    return {key: edge.key, drawn: edge.part ?? edge.status, straight}
  })
  const hidden = []
  for (const [index, a] of runs.entries()) {
    for (const b of runs.slice(index + 1)) {
      if (a.drawn === b.drawn) continue
      let length = 0
      for (const p of a.straight) {
        for (const q of b.straight) {
          if (p.flat === q.flat && Math.abs(p.at - q.at) < 3) length += Math.max(0, Math.min(p.high, q.high) - Math.max(p.low, q.low))
        }
      }
      if (length > 12) hidden.push(`${a.key} on ${b.key}, ${Math.round(length)}`)
    }
  }
  assert.deepEqual(hidden, [])
})

test('type roles carry their class; code is an identifier; plain Text keeps the body size', async () => {
  const {Text, Code, Slot, Tag} = await import('../dist/react.js')
  const {typeRoleClass} = await import('../dist/index.js')
  const html = element => renderToStaticMarkup(element)
  assert.equal(html(createElement(Text, {variant: 'title'}, 'build')), '<span class="pk-text pk-type-title">build</span>')
  assert.match(html(createElement(Text, {variant: 'code'}, 'x')), /class="pk-text pk-type-code" data-projections-identifier=""/u)
  assert.match(
    html(createElement(Text, null, 'x')),
    /font-size:var\(--projections-font-size\);font-weight:var\(--projections-font-weight-normal\)/u,
  )
  assert.match(
    html(createElement(Text, {variant: 'meta', size: 'sm'}, 'x')),
    /pk-type-meta" style="font-size:var\(--projections-font-size-sm\)"/u,
  )
  assert.equal(typeRoleClass('kind'), 'pk-type-kind')
  // Its text breaks only between its words and separators (`BreakableText`), its runs of text joined first.
  assert.equal(
    html(createElement(Code, null, '-', '-body-', 2)),
    '<code data-projections-identifier="" class="pk-code-inline"><span class="pk-breakable"><span class="pk-joined">--</span><span class="pk-wbr"></span>body-<span class="pk-wbr"></span>2</span></code>',
  )
  // A line break in code a parent keeps (`<pre>`) stays outside a word set whole.
  assert.match(
    html(createElement('pre', null, createElement(Code, null, 'longcommandname\n--flag'))),
    /<\/span>\n<span class="pk-wbr">|<\/span>\n/u,
  )
  assert.equal(
    html(createElement(Code, null, 'a.b')),
    '<code data-projections-identifier="" class="pk-code-inline"><span class="pk-breakable">a.<span class="pk-wbr"></span>b</span></code>',
  )
  assert.equal(
    html(createElement(Slot, {title: 'matrix.os'}, 'os')),
    '<code data-projections-identifier="" class="pk-slot" title="matrix.os">os</code>',
  )
  assert.equal(html(createElement(Tag, null, 'Scoped')), '<span class="pk-tag"><span class="pk-label">Scoped</span></span>')
  assert.equal(
    html(createElement(Tag, {code: true}, 'net/http')),
    '<span class="pk-tag" data-projections-font="code"><span class="pk-label" data-projections-identifier="">net/http</span></span>',
  )
})

test('a card titled with a long code name breaks it only between its words, as Identifier does', async () => {
  const {EntityCard} = await import('../dist/react.js')
  const card = renderToStaticMarkup(
    createElement(EntityCard, {
      id: 'procedure',
      label: 'OrderPendingReview_DeleteByCollectionId',
      titleFont: 'code',
      selected: false,
      onSelect: () => undefined,
    }),
  )
  assert.match(
    card,
    /<span class="pk-entity-card-label pk-type-title pk-label" data-projections-identifier="" data-projections-font="code"><span class="pk-breakable">Order<span class="pk-wbr"><\/span>Pending<span class="pk-wbr"><\/span>Review_<span class="pk-wbr"><\/span>Delete<span class="pk-wbr"><\/span>By<span class="pk-wbr"><\/span>Collection<span class="pk-wbr"><\/span>Id<\/span><\/span>/u,
  )
})

test('a card leads with its title, its kind above it, a subtitle under it and an aside at the end of its first line', async () => {
  const {EntityCard} = await import('../dist/react.js')
  const card = renderToStaticMarkup(
    createElement(EntityCard, {
      id: 'job:build',
      label: 'build',
      titleFont: 'code',
      kind: 'Matrix job',
      subtitle: '6 runs',
      aside: '40 min',
      selected: false,
      onSelect: () => undefined,
    }),
  )
  assert.match(
    card,
    /<span class="pk-entity-card-top"><span class="pk-entity-card-kind pk-type-kind">Matrix job<\/span><span class="pk-entity-card-aside pk-type-meta">40 min<\/span><\/span><span class="pk-name-line"><span class="pk-name"><span class="pk-entity-card-label pk-type-title pk-label" data-projections-identifier="" data-projections-font="code"><span class="pk-breakable">build<\/span><\/span><\/span><\/span><span class="pk-entity-card-subtitle pk-type-meta">6 runs<\/span>/u,
  )
  // Given a change, it shows status in a band at its foot, framed; renamed and changed, it is drawn neutral (a region
  // whose hues `pk-mixed-change` drains).
  const changed = renderToStaticMarkup(
    createElement(EntityCard, {
      id: 'b',
      label: 'b',
      selected: false,
      onSelect: () => undefined,
      change: {status: 'modified', renamed: true},
      emphasis: 1,
    }),
  )
  assert.match(changed, /<li class="pk-entity-card pk-frame pk-mixed-change pk-region"/u)
  assert.match(
    changed,
    /<div class="pk-entity-card-foot"><div class="pk-change-footer" data-change-footer="" data-projections-surface="band">/u,
  )
  // Without a kind, the name is the first line.
  const plain = renderToStaticMarkup(createElement(EntityCard, {id: 'a', label: 'a', selected: false, onSelect: () => undefined}))
  assert.match(
    plain,
    /<button[^>]*><span class="pk-entity-card-top"><span class="pk-name-line"><span class="pk-name"><span class="pk-entity-card-label pk-type-title"><span class="pk-breakable">a<\/span><\/span><\/span><\/span><\/span><\/button>/u,
  )
})

test("a card's subject icon leads its kind word, hidden from assistive technology, and never stands without it", async () => {
  const {EntityCard} = await import('../dist/react.js')
  const card = props =>
    renderToStaticMarkup(createElement(EntityCard, {id: 'a', label: 'build', selected: false, onSelect: () => undefined, ...props}))
  assert.match(
    card({kind: 'Job', icon: 'job'}),
    /<span class="pk-entity-card-kind pk-type-kind"><span class="pk-icon pk-kind-icon" data-icon="job" aria-hidden="true"><\/span>Job<\/span>/u,
  )
  // No kind, no icon: the icon never takes the word's place.
  assert.doesNotMatch(card({icon: 'job'}), /data-icon/u)
  // Only a subject draws: an untrusted name, or a status icon, draws nothing.
  for (const icon of ['added', 'not-an-icon', '<svg>', 'constructor']) assert.doesNotMatch(card({kind: 'Job', icon}), /data-icon/u, icon)
})

test('by depth, every card takes the layer of its longest chain from a source, wherever a shorter route would put it', async () => {
  // `w` follows only the source but leads to the chain's end: kept short, its relationships would put it beside `c`.
  const nodes = ['s', 'a', 'b', 'c', 'w', 't', 'u'].map(id => ({id, kind: 'job'}))
  const edges = [
    ['s', 'a'],
    ['a', 'b'],
    ['b', 'c'],
    ['c', 't'],
    ['c', 'u'],
    ['s', 'w'],
    ['w', 't'],
    ['w', 'u'],
  ].map(([from, to]) => ({id: `${from}>${to}`, from, to, kind: 'needs'}))
  for (const [orientation, flow] of [
    ['horizontal', 'x'],
    ['vertical', 'y'],
  ]) {
    const short = await layoutGraph(nodes, edges, {orientation})
    assert.ok(short.points.get('w')[flow] > short.points.get('a')[flow], `${orientation}: by default w sits after a`)
    const deep = await layoutGraph(nodes, edges, {orientation, layering: 'depth'})
    assert.equal(deep.points.get('w')[flow], deep.points.get('a')[flow], `${orientation}: by depth w shares a's layer`)
    for (const [id, previous] of [
      ['b', 'a'],
      ['c', 'b'],
      ['t', 'c'],
    ]) {
      assert.ok(deep.points.get(id)[flow] > deep.points.get(previous)[flow], `${orientation}: ${id} after ${previous}`)
    }
    // Laid out again from its own places, a depth layout keeps its layers.
    const hinted = await layoutGraph(nodes, edges, {orientation, layering: 'depth', hints: deep.points})
    assert.equal(hinted.points.get('w')[flow], hinted.points.get('a')[flow])
  }
  // A shared-prerequisite stage (a and b each before c and d) would route through a junction of its own layer, putting
  // c and d a stage after f; by depth there are none, and c, d and f share a layer.
  const shared = ['s', 'a', 'b', 'e', 'c', 'd', 'f'].map(id => ({id, kind: 'job'}))
  const links = [
    ['s', 'a'],
    ['s', 'b'],
    ['s', 'e'],
    ['a', 'c'],
    ['a', 'd'],
    ['b', 'c'],
    ['b', 'd'],
    ['e', 'f'],
  ].map(([from, to]) => ({id: `${from}>${to}`, from, to, kind: 'precedes'}))
  assert.ok((await layoutGraph(shared, links, {junctions: true})).junctions.length, 'the stage has a junction by default')
  const staged = await layoutGraph(shared, links, {orientation: 'horizontal', layering: 'depth', junctions: true})
  assert.deepEqual(staged.junctions, [])
  assert.deepEqual(
    ['c', 'd'].map(id => staged.points.get(id).x),
    [staged.points.get('f').x, staged.points.get('f').x],
  )
  // Cards with no relationships are sources: by depth, all in the first layer, alone or beside the rest.
  const loose = ['p', 'q', 'r', 'v', 'x'].map(id => ({id, kind: 'job'}))
  for (const [cards, relationships] of [
    [loose, []],
    [[...nodes, ...loose], edges],
  ]) {
    const placed = await layoutGraph(cards, relationships, {orientation: 'horizontal', layering: 'depth'})
    const first = Math.min(...cards.map(card => placed.points.get(card.id).x - placed.sizes.get(card.id).width / 2))
    for (const card of loose) {
      assert.equal(placed.points.get(card.id).x - placed.sizes.get(card.id).width / 2, first, `${card.id} starts the first layer`)
    }
  }
  const grid = await layoutGraph(loose, [], {orientation: 'horizontal'})
  assert.ok(new Set(loose.map(card => Math.round(grid.points.get(card.id).x))).size > 1, 'by default they form a grid')
})

test('a back edge goes round the layers into its target from after it, and a self-loop arcs on its card side, in either direction', async () => {
  const nodes = ['a', 'b', 'c', 'd', 'e'].map(id => ({id, kind: 'service'}))
  const edges = [
    ['a', 'b'],
    ['b', 'c'],
    ['c', 'd'],
    ['b', 'e'],
    ['d', 'a'],
    ['c', 'b'],
    ['e', 'e'],
  ].map(([from, to]) => ({id: `${from}>${to}`, from, to, kind: 'calls'}))
  for (const orientation of ['vertical', 'horizontal']) {
    const layout = await layoutGraph(nodes, edges, {orientation})
    assert.equal(layout.routes.size, edges.length, `${orientation}: every relationship has a route`)
    const along = orientation === 'vertical' ? 'y' : 'x',
      across = orientation === 'vertical' ? 'x' : 'y'
    const length = orientation === 'vertical' ? 'height' : 'width'
    // The cycle a > b > c > d breaks at the relationship returning to a card on its path: d > a, then c > b.
    for (const [from, to] of [
      ['d', 'a'],
      ['c', 'b'],
    ]) {
      assert.ok(layout.points.get(to)[along] < layout.points.get(from)[along], `${orientation}: ${to} is laid out before ${from}`)
      const route = layout.routes.get(`${from}>${to}`)
      const target = layout.points.get(to),
        source = layout.points.get(from)
      // Leaves its source's out face and enters its target's out face, its arrowhead pointing against the layers.
      assert.ok(
        Math.abs(route[0][along] - (source[along] + layout.sizes.get(from)[length] / 2)) < 0.5,
        `${orientation}: ${from}>${to} leaves`,
      )
      assert.ok(
        Math.abs(route.at(-1)[along] - (target[along] + layout.sizes.get(to)[length] / 2)) < 0.5,
        `${orientation}: ${from}>${to} enters`,
      )
      assert.ok(route.at(-4)[along] > route.at(-1)[along] + arrowHeadLength, `${orientation}: ${from}>${to} has a straight lead-in`)
      assert.equal(route.at(-4)[across], route.at(-1)[across])
    }
    assert.deepEqual(layoutIssues(layout, edges, orientation), [], orientation)
    // Everything drawn lies inside the drawing.
    for (const [id, route] of layout.routes) {
      for (const point of sampleSpline(route, 2)) {
        assert.ok(
          point.x > 0 && point.x < layout.width && point.y > 0 && point.y < layout.height,
          `${orientation}: ${id} inside the drawing`,
        )
      }
    }
  }
})

test('back edges and self-loops keep clear of cards, of each other, and off one another ports, when crowded', async () => {
  const edge = (from, to, bundle) => ({
    id: `${from}>${to}${bundle ? `:${bundle}` : ''}`,
    from,
    to,
    kind: 'calls',
    ...(bundle ? {bundle} : {}),
  })
  const distance = (a, b) => Math.min(...sampleSpline(a, 2).flatMap(p => sampleSpline(b, 2).map(q => Math.hypot(p.x - q.x, p.y - q.y))))
  const cases = [
    {
      what: 'a back edge whose source has a taller card toward the lanes',
      nodes: [
        {id: 'a', kind: 'service'},
        {id: 's', kind: 'service'},
        {id: 't', kind: 'service', height: 260},
      ],
      edges: [edge('a', 's'), edge('a', 't'), edge('s', 'a')],
    },
    {
      what: 'a loop on the middle card of a cycle in one column',
      nodes: ['a', 'b', 'c'].map(id => ({id, kind: 'service'})),
      edges: [edge('a', 'b'), edge('b', 'c'), edge('c', 'a'), edge('b', 'b')],
    },
    {
      what: 'a card with two loops beside a card with no relationships, left to right',
      orientation: 'horizontal',
      nodes: [
        {id: 'l', kind: 'service'},
        {id: 'i', kind: 'service'},
      ],
      edges: [edge('l', 'l'), edge('l', 'l', 'added')],
    },
    {
      what: 'a card with five loops beside another on the grid',
      nodes: ['r', 'p', 'q'].map(id => ({id, kind: 'service'})),
      edges: [edge('r', 'p'), edge('r', 'q'), ...['', 'added', 'removed', 'renamed', 'moved'].map(bundle => edge('p', 'p', bundle))],
    },
    {
      what: 'four back edges drawn differently from one card, left to right',
      orientation: 'horizontal',
      nodes: ['r', 'w1', 'w2', 'w3', 'w4', 'u'].map(id => ({id, kind: 'service'})),
      edges: [
        edge('r', 'w1'),
        edge('w1', 'w2'),
        edge('w2', 'w3'),
        edge('w3', 'w4'),
        edge('w4', 'u'),
        edge('u', 'w1'),
        edge('u', 'w2', 'added'),
        edge('u', 'w3', 'removed'),
        edge('u', 'w4', 'renamed'),
      ],
    },
    {
      what: 'a back edge in a fourth bundle from a card three bundles already leave, left to right',
      orientation: 'horizontal',
      nodes: ['r', 'u', 'p1', 'p2', 'p3'].map(id => ({id, kind: 'service'})),
      edges: [edge('r', 'u'), edge('u', 'p1'), edge('u', 'p2', 'added'), edge('u', 'p3', 'removed'), edge('u', 'r', 'renamed')],
    },
    {
      what: 'five back edges into one card, left to right',
      orientation: 'horizontal',
      nodes: ['r', 's1', 's2', 's3', 's4', 's5'].map(id => ({id, kind: 'service'})),
      edges: ['s1', 's2', 's3', 's4', 's5'].flatMap(id => [edge('r', id), edge(id, 'r')]),
    },
  ]
  const problems = []
  for (const {what, nodes, edges, orientation = 'vertical'} of cases) {
    const layout = await layoutGraph(nodes, edges, {orientation})
    if (layout.routes.size !== edges.length) problems.push(`${what}: ${layout.routes.size} routes for ${edges.length} relationships`)
    problems.push(...layoutIssues(layout, edges, orientation).map(issue => `${what}: ${issue}`))
    // Routes drawn differently leave from ports of their own (see `LayoutEdge.bundle`), and none meets a self-loop.
    for (const [index, a] of edges.entries()) {
      for (const b of edges.slice(index + 1)) {
        const [p, q] = [layout.routes.get(a.id), layout.routes.get(b.id)]
        if (a.from === b.from && (a.bundle ?? '') !== (b.bundle ?? '') && Math.hypot(p[0].x - q[0].x, p[0].y - q[0].y) < 6) {
          problems.push(`${what}: ${a.id} and ${b.id} leave from one port`)
        }
        // Routes into one card arrive at ports of their own, and none arrives where another leaves.
        if (a.to === b.to && Math.hypot(p.at(-1).x - q.at(-1).x, p.at(-1).y - q.at(-1).y) < 6) {
          problems.push(`${what}: ${a.id} and ${b.id} enter at one port`)
        }
        for (const [into, out, [i, o]] of [
          [a, b, [p, q]],
          [b, a, [q, p]],
        ]) {
          if (
            into.to === out.from &&
            into.from !== into.to &&
            out.from !== out.to &&
            Math.hypot(i.at(-1).x - o[0].x, i.at(-1).y - o[0].y) < 6
          ) {
            problems.push(`${what}: ${into.id} enters where ${out.id} leaves`)
          }
        }
        const loops = [a, b].filter(link => link.from === link.to).length
        const apart = loops === 2 ? a.from === b.from : loops === 1 && a.from !== b.from && a.to !== b.to
        if (apart && distance(p, q) <= 2) problems.push(`${what}: ${a.id} and ${b.id} meet`)
      }
    }
  }
  assert.deepEqual(problems, [])
})

test('a new bundle takes a port between the ports a face already has when there is no room past them', () => {
  // A 74-unit face, 21 either side of its middle inside its corners, already leaving at -16, 0 and 16.
  const [port] = freePorts([-16, 0, 16], 1, 21)
  for (const taken of [-16, 0, 16]) assert.ok(Math.abs(port - taken) >= 6, `${port} is at least 6 from ${taken}`)
  // Ports apart from each other too, however many.
  const ports = freePorts([0], 3, 21)
  for (const [index, a] of [0, ...ports].entries()) for (const b of [0, ...ports].slice(index + 1)) assert.ok(Math.abs(a - b) >= 6)
})

test("a back edge's way down to its run jogs past a card after its source, beside a taller boundary", async () => {
  // r > s > v in one boundary, s > r back, beside a taller boundary toward the lanes: the back edge's run passes
  // beneath that boundary, past v, so its way down from s jogs aside rather than through v.
  for (const tall of [3, 4, 5, 6]) {
    const chain = Array.from({length: tall}, (_, index) => `t${index}`)
    const edges = [
      ...['r', 's', 'v'].map(id => ({id: `a-box>${id}`, from: 'a-box', to: id, kind: 'contains'})),
      ...chain.map(id => ({id: `b-box>${id}`, from: 'b-box', to: id, kind: 'contains'})),
      ...[['r', 's'], ['s', 'v'], ['s', 'r'], ...chain.slice(1).map((id, index) => [chain[index], id])].map(([from, to]) => ({
        id: `${from}>${to}`,
        from,
        to,
        kind: 'calls',
      })),
    ]
    const nodes = ['a-box', 'b-box', 'r', 's', 'v', ...chain].map(id => ({id, kind: id.endsWith('box') ? 'module' : 'service'}))
    const layout = await layoutGraph(nodes, edges, {compound: true})
    assert.deepEqual(
      layoutIssues(
        layout,
        edges.filter(edge => edge.kind !== 'contains'),
        'vertical',
      ),
      [],
      `${tall} cards beside`,
    )
  }
})

test('cards whose relationships all run back in their union are laid out in its layers, in a held pane too', async () => {
  // A > B > C before, C > B > A after: the union breaks one revision's relationships as back edges, which still link
  // its cards, so they keep the union's three layers rather than taking places as cards with no relationships.
  const chain = pairs =>
    extraction(
      'graph/v0',
      ['a', 'b', 'c'].map(id => entity(id)),
      pairs.map(([from, to]) => relationship(`${from}->${to}`, from, to)),
    )
  const before = chain([
    ['a', 'b'],
    ['b', 'c'],
  ])
  const after = chain([
    ['c', 'b'],
    ['b', 'a'],
  ])
  const model = comparisonModel(before, after, await compare(before, after))
  for (const held of [undefined, 'before', 'after']) {
    const transition = await createGraphTransition(model, scheduleSteps(model), {
      widths: await cardWidths(model.entities, true),
      ...(held ? {held} : {}),
    })
    for (const layout of transition.layouts) {
      const tops = ['a', 'b', 'c'].map(id => Math.round(box(layout, id).top))
      assert.equal(new Set(tops).size, 3, `${held ?? 'transition'}: ${tops}`)
      const edges = [...layout.routes.keys()].map(key => {
        const [from, to] = key.split(':')[0].split('->')
        return {id: key, from, to}
      })
      assert.deepEqual(layoutIssues(layout, edges, 'vertical'), [], held ?? 'transition')
    }
  }
})

test("a wider-gap try places its cards as the first did, though their straight relationships can't name its alignment", async () => {
  // Three endpoints, two applying a specification each, all reaching one aggregate: which relationships run straight
  // can't tell the alignment ELK kept, an endpoint over each specification in three columns, from one that names a
  // column more. Its routes need a wider layer gap; that try once took the alignment named and drew four columns.
  const nodes = ['update', 'get', 'list', 'page', 'byId', 'catalog'].map(id => ({id, kind: 'card', width: 216, height: 72}))
  const edges = [
    ['list', 'catalog'],
    ['list', 'page'],
    ['get', 'catalog'],
    ['get', 'byId'],
    ['update', 'catalog'],
    ['update', 'byId'],
    ['page', 'catalog'],
    ['byId', 'catalog'],
  ].map(([from, to], index) => ({id: `e${index}`, from, to, kind: 'uses'}))
  const across = layout => [...layout.points].map(([id, point]) => [id, Math.round(point.x)])
  const first = await layoutGraph(nodes, edges, {layerGap})
  const fitted = await layoutGraph(nodes, edges)
  assert.ok(fitted.layerGap > layerGap, 'the routes ask for a wider gap')
  assert.deepEqual(across(fitted), across(first))
  assert.equal(new Set(across(fitted).map(([, x]) => x)).size, 3)
})

test('a compact card is one line, as wide as its icon, label and expander need, and never wider than the widest card, its long label wrapping before it is cut', () => {
  const {height, inset, gap} = compactCardMetrics
  const plain = compactCard({
    label: '2 unchanged packages',
    icon: false,
    expander: false,
  })
  assert.equal(plain.height, height)
  assert.ok(plain.height < cardHeight('package', false), 'shorter than an entity card without a footer')
  assert.equal(plain.label, '2 unchanged packages')
  assert.equal(plain.width % 2, 0, 'an even width, so its sides fall on whole units')
  const full = compactCard({
    label: '2 unchanged packages',
    icon: true,
    expander: true,
  })
  assert.ok(full.width >= plain.width + gap + 14, 'room for the icon and the expander')
  assert.equal(full.label, '2 unchanged packages')
  const long = compactCard({
    label: `Unchanged: ${'x'.repeat(80)}`,
    icon: true,
    expander: true,
  })
  const widest = 2 * Math.floor((cardWidthRange.max + cardIconRoom) / 2)
  assert.equal(long.width, widest, 'the widest graph card with an icon')
  assert.match(long.label, /…$/u, 'a word too long for the widest card is cut short')
  // It is cut where its line ends, never broken inside onto another line (the text-breaks rule).
  assert.equal(long.lines.length, 2)
  assert.equal(long.lines[0], 'Unchanged: ')
  assert.match(long.lines[1], /^x+…$/u)
  assert.ok(
    long.lines.every(line => line.trimEnd().length * 6.6 <= widest - 2 * inset),
    'each line of the cut label fits between the insets',
  )
  // A long qualified name, dotted or hyphenated, wraps after its separators, whole, the card growing for each line.
  for (const label of ['Storefront.Plugin.Recommendations.SearchAssistant', 'storefront-docker-compose-service-connections']) {
    const named = compactCard({label, icon: true, expander: true})
    assert.ok(named.lines.length > 1, `${label} wraps`)
    assert.equal(named.lines.join(''), label, `${label} is whole`)
    assert.ok(
      named.lines.slice(0, -1).every(line => /[.-]$/u.test(line)),
      `${label} breaks after its separators`,
    )
    assert.equal(named.height, height + (named.lines.length - 1) * cardTextMetrics.labelLine)
    assert.ok(named.width <= widest)
  }
  // A renderer's own widest card holds what the graph's would cut.
  const own = compactCard({label: '21 unchanged registrations', icon: true, expander: true, max: 264})
  assert.equal(own.label, '21 unchanged registrations')
  assert.ok(own.width <= 264)
})

test('a card of a fixed height keeps it in every layout, whatever its footer, growth or diff height', async () => {
  const before = extraction(
    'graph/v0',
    [entity('a'), entity('b'), entity('group', 'package')],
    [relationship('ab', 'a', 'b'), relationship('ag', 'a', 'group')],
  )
  const after = extraction(
    'graph/v0',
    [entity('a', 'module', {data: {v: 2}}), entity('b'), entity('group', 'package')],
    [relationship('ab', 'a', 'b'), relationship('ag', 'a', 'group')],
  )
  const model = comparisonModel(before, after, await compare(before, after))
  const heights = new Map([['group', compactCardMetrics.height]])
  for (const options of [{heights}, {heights, grow: new Map([['group', 40]])}, {heights, diffOnly: {heights: new Map([['group', 120]])}}]) {
    const transition = await createGraphTransition(model, scheduleSteps(model), options)
    for (let index = 0; index <= 10; index++) {
      const group = transition(index / 10).nodes.find(node => node.id === 'group')
      assert.equal(group.height, compactCardMetrics.height, `${JSON.stringify(Object.keys(options))} at ${index / 10}`)
    }
    // Its relationship meets its border: the route ends on its top face.
    const frame = transition(1)
    const group = frame.nodes.find(node => node.id === 'group')
    const link = frame.edges.find(edge => edge.id === 'ag')
    const end = link.points.at(-1)
    assert.ok(
      Math.abs(end.y - (group.y - group.height / 2)) < 1,
      `the route ends at the card's top (${end.y}, ${group.y - group.height / 2})`,
    )
  }
})

test('a compact card draws one line: its icon, its label and its expander, with no kind line and no status footer', async () => {
  const revision = extraction(
    'graph/v0',
    [entity('a'), entity('group', 'package', {label: '2 unchanged packages'})],
    [relationship('ag', 'a', 'group')],
  )
  const model = comparisonModel(revision, revision, await compare(revision, revision))
  const heights = new Map([['group', compactCardMetrics.height]])
  const transition = await createGraphTransition(model, [], {heights})
  const props = {
    model,
    transition,
    comparing: true,
    onSelect: () => undefined,
    orientation: 'vertical',
    cap: graphCap(model, 100),
    textScale: 1,
  }
  const markup = renderToStaticMarkup(
    createElement(LaidOutGraph, {
      ...props,
      progress: 1,
      selectedId: null,
      emphasis: () => 0,
      icon: () => 'package',
      compact: row => row.id === 'group',
      synthetic: id => id === 'group',
      syntheticAction: row => (row.id === 'group' ? {label: `Show ${row.label}`, expanded: false} : undefined),
    }),
  )
  const card = /<g data-graph-synthetic="group"[^>]*>(.*?)<\/g>(?=<g data-|<g class="graph-arrow|<\/svg)/su.exec(markup)
  assert.ok(card, markup)
  assert.match(card[0], /class="graph-node[^"]* pk-compact"/u)
  assert.match(card[0], /aria-expanded="false"/u)
  assert.match(card[0], /aria-label="Show 2 unchanged packages"/u)
  assert.match(card[1], /class="node-compact-label"[^>]*>2 unchanged packages</u)
  assert.match(card[1], /data-card-icon="package"/u)
  assert.match(card[1], /class="node-expander"/u)
  assert.doesNotMatch(card[1], /node-kind|node-label|node-footer|node-status/u)
  assert.match(card[1], new RegExp(`<rect class="node-surface"[^>]* height="${compactCardMetrics.height}"`, 'u'))
})

test('a trunk swap begun with the polish budget spent counts no crossings and moves nothing', async () => {
  const {swapTrunks} = await import('../dist/layout/routing/trunk-swaps.js')
  const {runAt} = await import('../dist/layout/routing/runs.js')
  // Two direct routes into one card, each turning in its own gap: each is its own trunk.
  const a = {key: 'a', from: 'p', to: 'q', lead: true, start: {x: 0, y: 0}, end: {x: 300, y: 400}, band: [40, 360], run: 120}
  const b = {key: 'b', from: 'r', to: 'q', lead: true, start: {x: 600, y: 0}, end: {x: 320, y: 400}, band: [40, 360], run: 240}
  let counted = 0
  const ctx = {
    axis: {x: 0, y: 1},
    along: point => point.y,
    across: point => point.x,
    state: {all: () => [a, b], crossingsOf: () => ++counted, polishing: () => false},
  }
  assert.ok(!Number.isNaN(runAt(ctx, a)) && !Number.isNaN(runAt(ctx, b)), 'both routes turn')
  assert.equal(swapTrunks(ctx, a, b), false)
  assert.equal(counted, 0)
  assert.deepEqual([a.run, b.run], [120, 240])
})

test('a corridor attempt the polish budget runs out on tests no more routes and is dropped', async () => {
  const {corridorAttempt} = await import('../dist/layout/routing/corridor-attempt.js')
  const segment = {key: 's', from: 'p', to: 'q', lead: true, start: {x: 0, y: 0}, end: {x: 400, y: 800}}
  // Hundreds of routes into the same card, as round a hub.
  const others = Array.from({length: 300}, (_, index) => ({
    key: `o${index}`,
    from: `r${index}`,
    to: 'q',
    lead: true,
    start: {x: 10 * index, y: 0},
    end: {x: 400, y: 800},
    route: [
      {x: 10 * index, y: 0},
      {x: 10 * index, y: 400},
      {x: 400, y: 400},
      {x: 400, y: 800},
    ],
  }))
  let tested = 0
  let polishing = false
  const ctx = {
    axis: {x: 0, y: 1},
    along: point => point.y,
    across: point => point.x,
    at: (along, across) => ({x: across, y: along}),
    clear: () => true,
    crossRuns: () => [],
    firstGap: () => 0,
    state: {
      sharingAnEnd: () => others,
      all: () => [],
      polishing: () => polishing,
      quickCross: () => {
        tested++
        return false
      },
    },
  }
  const attempt = corridorAttempt(ctx, segment, [], 200, 600, segment.start, segment.end)
  assert.equal(attempt.route(300, 200, 600), undefined)
  assert.equal(tested, 0)
  // With budget left, the same attempt is scored against every route.
  polishing = true
  assert.ok(attempt.route(300, 200, 600))
  assert.equal(tested, others.length)
})

test('a compact card moving between a full card and its compact size draws its surface at the size it is routed to', async () => {
  const revision = extraction(
    'graph/v0',
    [entity('a'), entity('group', 'package', {label: '2 unchanged packages'})],
    [relationship('ag', 'a', 'group')],
  )
  const model = comparisonModel(revision, revision, await compare(revision, revision))
  const laid = await createGraphTransition(model, [], {heights: new Map([['group', compactCardMetrics.height]])})
  // Halfway through a move from a full card's 74 units, as `morphFrames` draws it: taller and wider than compact.
  const moving = {width: 220, height: 51}
  // The same transition, its own properties kept (its bounds, its layouts), with the group drawn mid-move.
  const transition = Object.assign(progress => {
    const frame = laid(progress)
    return {...frame, nodes: frame.nodes.map(node => (node.id === 'group' ? {...node, ...moving} : node))}
  }, laid)
  const markup = renderToStaticMarkup(
    createElement(LaidOutGraph, {
      model,
      transition,
      comparing: true,
      onSelect: () => undefined,
      orientation: 'vertical',
      cap: graphCap(model, 100),
      textScale: 1,
      progress: 1,
      selectedId: null,
      emphasis: () => 0,
      icon: () => 'package',
      compact: row => row.id === 'group',
      synthetic: id => id === 'group',
      syntheticAction: row => (row.id === 'group' ? {label: `Show ${row.label}`, expanded: false} : undefined),
    }),
  )
  const card = /<g data-graph-synthetic="group"[^>]*>(.*?)<\/g>(?=<g data-|<g class="graph-arrow|<\/svg)/su.exec(markup)
  assert.ok(card, markup)
  assert.match(
    card[1],
    new RegExp(
      `<rect class="node-surface"[^>]* x="${-moving.width / 2}" y="${-moving.height / 2}" width="${moving.width}" height="${moving.height}"`,
      'u',
    ),
  )
})
