import assert from 'node:assert/strict'
import {mock, test} from 'node:test'
import {blinkingLabels, hoppingLabels, jumpedItems, scopeSwitchChecks, vanishedItems} from '../dist/src/checks/frame/scope-switch.js'

const viewport = {width: 800, height: 600}
/** A recording of one item at each of `ys` in turn, a frame every `ms`. */
const path = (ys, ms = 16, item = 'row') => ys.map((y, index) => ({ms: index * ms, items: {[item]: [10, y, 200, 30]}}))
/** The items a recording moves at once (`jumpedItems`'s `moved`). */
const moved = (frames, at = viewport) => jumpedItems(frames, at).moved
/** `count` frames easing from `from` to `to`, as a glide draws them. */
const glide = (from, to, count) => Array.from({length: count + 1}, (_, index) => from + (to - from) * (1 - (1 - index / count) ** 3))

test('an item that takes most of a view change to cross its path moves; one that crosses it in a frame jumps', () => {
  assert.deepEqual(moved(path([100, ...glide(100, 300, 25), 300]), viewport), [])
  assert.deepEqual(moved(path([100, 100, 100, 300, 300]), viewport), [{item: 'row', px: 200, ms: 16}])
})

test('an item that swings past where it goes and back moves, though one of its steps spans its two ends', () => {
  // An arrow's end that ends 55 px on, swinging 60 px a frame out to 700 and back: a step crosses its two ends.
  const out = Array.from({length: 11}, (_, index) => 100 + 60 * index)
  const back = Array.from({length: 11}, (_, index) => 700 - 54.5 * index)
  assert.deepEqual(moved(path([100, ...out, ...back, 155])), [])
  // Going there in that one step and staying, it jumps.
  assert.deepEqual(moved(path([100, 100, 160, 155, 155])), [{item: 'row', px: 55, ms: 16}])
})

test('a quick move drawn through a few frames moves', () => {
  assert.deepEqual(moved(path([100, ...glide(100, 300, 4), 300]), viewport), [])
})

test("an arrow whose end sweeps past its fixed start's side moves, though its box's near side gets there in a frame", () => {
  // From a start fixed at (640, 437), its end sweeping from (610, 525) to (776, 533), a frame every 33 ms as a busy
  // machine paints them: the box's left side is the nearer end, which crosses the start between two frames and stops
  // there, while its right side follows the end the rest of the way (graph/storage-module's storage->db).
  const arrow = ends =>
    ends.map(([x, y], index) => ({
      ms: index * 33,
      items: {arrow: [Math.min(640, x), 437, Math.abs(x - 640), y - 437]},
    }))
  const sweep = [610, 610, 611, 645, 680, 715, 745, 765, 776, 776].map((x, index) => [x, 525 + index])
  assert.deepEqual(moved(arrow(sweep)), [])
  // Its end half its way a frame: the near side crosses in one step and the far side in the next, so the box never
  // goes there whole in one.
  const staggered = [610, 610, 640, 670, 670].map(x => [x, 525])
  assert.deepEqual(moved(arrow(staggered)), [])
  // Drawn at its new end at once, both sides cross together: it jumps.
  const leap = [610, 610, 610, 776, 776].map((x, index) => [x, index < 3 ? 525 : 533])
  assert.deepEqual(moved(arrow(leap)), [{item: 'arrow', px: 30, ms: 33}])
})

test('on a machine that paints few frames, a jump between close frames jumps; one between distant frames is not read', () => {
  assert.deepEqual(moved(path([100, 100, 300, 300], 150), viewport), [{item: 'row', px: 200, ms: 150}])
  assert.deepEqual(moved(path([100, 100, 300, 300], 400), viewport), [])
})

test('an item drawn at its new place for a frame, then back where it was before it moves there, jumps', () => {
  assert.deepEqual(moved(path([100, 300, 100, ...glide(100, 300, 25)]), viewport), [{item: 'row', px: 200, ms: 0}])
})

test('an arrow drawn again, its old course swinging past where it goes, is no jump there and back', () => {
  // Its width: 166 growing to 206 on its old course as it fades out, then drawn in no frame, then 151 growing to 188 on
  // its new one as it fades in.
  const widths = [166, 166, 176, 186, 196, 206, undefined, undefined, 151, 163, 176, 188, 188]
  const fading = new Set([5, 8])
  const frames = widths.map((width, index) => ({
    ms: index * 16,
    items: width === undefined ? {} : {arrow: [10, 10, width, 150]},
    own: ['arrow'],
    ...(fading.has(index) ? {fading: ['arrow']} : {}),
  }))
  assert.deepEqual(jumpedItems(frames, viewport).resized, [])
  // Drawn whole either side of the frames it is missing from, it jumps there and back.
  const whole = frames.map(({fading: _fading, ...frame}) => frame)
  assert.deepEqual(jumpedItems(whole, viewport).resized, [{item: 'arrow', px: 22, ms: 0}])
})

test('an item that fades out where it was and back in where it goes, drawn in no frame between, is drawn again, not moved', () => {
  const frames = [100, 100, undefined, undefined, 300, 300].map((y, index) => ({
    ms: index * 40,
    items: y === undefined ? {} : {row: [10, y, 200, 30]},
    // Fading out on the frame before the gap, and in on the frame after it.
    ...(index === 1 || index === 4 ? {fading: ['row']} : {}),
  }))
  assert.deepEqual(moved(frames, viewport), [])
  // Drawn whole either side of a blank frame, it jumps: the view was drawn blank, and then the new one at once.
  const blank = frames.map(({fading: _fading, ...frame}) => frame)
  assert.deepEqual(moved(blank, viewport), [{item: 'row', px: 200, ms: 120}])
})

test("in a picture that moves itself, a box that resizes at once while it glides jumps; elsewhere its size is the glide's", () => {
  // A boundary gliding 20 px a frame across, its width doubling halfway: its place moves, its size jumps.
  const box = (width, own) =>
    Array.from({length: 22}, (_, index) => ({
      ms: index * 16,
      items: {boundary: [10 + 20 * index, 10, width(index), 300]},
      ...(own ? {own: ['boundary']} : {}),
    }))
  const doubling = index => (index < 11 ? 100 : 200)
  assert.deepEqual(jumpedItems(box(doubling, true), viewport), {moved: [], resized: [{item: 'boundary', px: 100, ms: 16}]})
  assert.deepEqual(
    jumpedItems(
      box(index => 100 + (100 * index) / 21, true),
      viewport,
    ),
    {moved: [], resized: []},
  )
  // One that both leaps and doubles in one frame is read for each.
  const leap = [0, 0, 0, 1, 1].map((at, index) => ({
    ms: index * 16,
    items: {boundary: [10 + 300 * at, 10, 100 + 100 * at, 300]},
    own: ['boundary'],
  }))
  assert.deepEqual(jumpedItems(leap, viewport), {
    moved: [{item: 'boundary', px: 300, ms: 16}],
    resized: [{item: 'boundary', px: 100, ms: 16}],
  })
  // The kit's page glide moves what CSS lays out by where it is: its size isn't read.
  assert.deepEqual(jumpedItems(box(doubling, false), viewport).resized, [])
  // Its height, read on its own, as its width is.
  const tall = Array.from({length: 22}, (_, index) => ({
    ms: index * 16,
    items: {boundary: [10, 10 + 20 * index, 300, index < 11 ? 100 : 160]},
    own: ['boundary'],
  }))
  assert.deepEqual(jumpedItems(tall, viewport).resized, [{item: 'boundary', px: 60, ms: 16}])
})

/** A recording of labels, each by its key at its box (`[x, y]`), or hidden (undefined), a frame every 16 ms. */
const labelled = frames =>
  frames.map((labels, index) => ({
    ms: index * 16,
    items: {},
    labels: Object.fromEntries(Object.entries(labels).flatMap(([key, at]) => (at ? [[key, [at[0], at[1], 60, 20]]] : []))),
  }))

test('a label hidden mid-move and shown again blinks; one that arrives or leaves once does not', () => {
  const blinking = labelled([{pill: [0, 0]}, {pill: [0, 0]}, {}, {pill: [0, 0]}, {pill: [0, 0]}])
  assert.deepEqual(blinkingLabels(blinking), [{label: 'pill', changes: 2}])
  assert.deepEqual(blinkingLabels(labelled([{pill: [0, 0]}, {pill: [0, 0]}, {}, {}])), [])
  assert.deepEqual(blinkingLabels(labelled([{}, {}, {pill: [0, 0]}, {pill: [0, 0]}])), [])
})

test('a label that fades out and back in with its redrawn relationship, hidden between, does not blink', () => {
  const frames = labelled([{pill: [0, 0]}, {pill: [0, 0]}, {pill: [0, 0]}, {}, {pill: [40, 0]}, {pill: [40, 0]}]).map((frame, index) => ({
    ...frame,
    ...(index === 2 || index === 4 ? {fadingLabels: ['pill']} : {}),
  }))
  assert.deepEqual(blinkingLabels(frames), [])
  // Shown whole either side of the frame it's hidden in, it blinks.
  assert.deepEqual(blinkingLabels(frames.map(({fadingLabels: _fading, ...frame}) => frame)), [{label: 'pill', changes: 2}])
})

test('a pill that grows where it is has not moved', () => {
  // Centred at x 150 throughout, its width doubling in one frame.
  const growing = [100, 100, 100, 200, 200].map((width, index) => ({
    ms: index * 16,
    items: {},
    labels: {pill: [150 - width / 2, 100, width, 20]},
  }))
  assert.deepEqual(hoppingLabels(growing), [])
})

test('a label that travels with its arrow moves; one that leaps along it in one frame hops', () => {
  const travelling = labelled(glide(0, 300, 25).map(x => ({pill: [x, 100]})))
  assert.deepEqual(hoppingLabels(travelling), [])
  const hopping = labelled([0, 2, 4, 6, 110, 112, 114].map(x => ({pill: [x, 100]})))
  assert.deepEqual(hoppingLabels(hopping), [{label: 'pill', px: 104, ms: 64}])
  // A busy machine that misses three frames: the pill stands still for them, then catches up four frames' travel at once.
  const caughtUp = labelled([0, 23, 46, 46, 46, 46, 138, 161, 184].map(x => ({pill: [x, 100]})))
  assert.deepEqual(hoppingLabels(caughtUp), [])
  // A frame that draws three frames' travel at once, its cards with it: the picture's pace, not the label's hop.
  const xs = [0, 15, 30, 45, 90, 105, 120]
  const together = xs.map((x, index) => ({ms: index * 16, items: {card: [x, 50, 100, 40]}, labels: {pill: [x * 1.5, 100, 60, 20]}}))
  assert.deepEqual(hoppingLabels(together), [])
  // Its cards moving at their pace while the label leaps: it hops.
  const alone = together.map((frame, index) => ({...frame, items: {card: [index * 15, 50, 100, 40]}}))
  assert.deepEqual(hoppingLabels(alone), [{label: 'pill', px: 68, ms: 64}])
  // A long frame its cards cross at their pace, while the label crosses it four times as fast: it hops.
  const times = [0, 16, 32, 48, 96, 112, 128]
  const lagging = times.map((ms, index) => ({
    ms,
    items: {card: [ms, 50, 100, 40]},
    labels: {pill: [index < 4 ? ms : ms + 144, 100, 60, 20]},
  }))
  assert.deepEqual(hoppingLabels(lagging), [{label: 'pill', px: 192, ms: 96}])
  // One at rest for longer, which then leaps: it hops.
  const leaping = labelled([0, 0, 0, 0, 0, 0, 0, 0, 0, 104, 104].map(x => ({pill: [x, 100]})))
  assert.deepEqual(hoppingLabels(leaping), [{label: 'pill', px: 104, ms: 144}])
})

test('only items in view at either end that move at least a few pixels are read', () => {
  assert.deepEqual(moved(path([100, 104])), [], 'a nudge is no move')
  assert.deepEqual(moved(path([900, 1400])), [], 'out of view at both ends')
  assert.deepEqual(moved(path([500, 900])), [{item: 'row', px: 400, ms: 16}], 'leaving the view')
})

test('an item only one end draws arrives or leaves, which is not a jump', () => {
  const frames = [
    {ms: 0, items: {kept: [0, 0, 10, 10]}},
    {ms: 16, items: {kept: [0, 0, 10, 10], added: [0, 40, 10, 10]}},
  ]
  assert.deepEqual(moved(frames), [])
})

test('an item only the old scope draws that is gone the next frame vanishes; one that fades out first leaves', () => {
  const row = [10, 100, 200, 30]
  const gone = [
    {ms: 0, items: {kept: row, row}},
    {ms: 16, items: {kept: row}},
  ]
  assert.deepEqual(vanishedItems(gone, viewport), [{item: 'row', ms: 0}], 'last drawn as the switch starts')
  const fading = [
    {ms: 0, items: {kept: row, row}},
    {ms: 16, items: {kept: row, row}, fading: ['row']},
    {ms: 32, items: {kept: row}},
  ]
  assert.deepEqual(vanishedItems(fading, viewport), [])
})

test('an item that leaves the view, or whose last frame is too far from the next to tell, does not vanish', () => {
  const below = [
    {ms: 0, items: {row: [10, 100, 200, 30]}},
    {ms: 16, items: {row: [10, 700, 200, 30]}},
    {ms: 32, items: {}},
  ]
  assert.deepEqual(vanishedItems(below, viewport), [])
  const slow = [
    {ms: 0, items: {row: [10, 100, 200, 30]}},
    {ms: 400, items: {}},
  ]
  assert.deepEqual(vanishedItems(slow, viewport), [])
})

test('an item drawn another way the next frame, a link between other rows of its relationship, is still drawn', () => {
  const frames = [
    {ms: 0, items: {'rel→table': [10, 100, 200, 30]}, drawings: {'rel→table': 'rel'}},
    {ms: 16, items: {'rel→column': [10, 120, 200, 30]}, drawings: {'rel→column': 'rel'}},
  ]
  assert.deepEqual(vanishedItems(frames, viewport), [])
  // Its element still drawn where it was, no longer naming it (a key marker the new scope keeps), it is still drawn.
  const unnamed = [frames[0], {ms: 16, items: {}, unnamed: ['rel→table']}]
  assert.deepEqual(vanishedItems(unnamed, viewport), [])
  // Drawn another way, then gone at once in turn, it vanishes.
  const thenGone = [...frames, {ms: 32, items: {}}]
  assert.deepEqual(vanishedItems(thenGone, viewport), [{item: 'rel→table', ms: 16}])
  // Drawn two ways, one of which stays to the end, it is still drawn.
  const oneStays = [
    {ms: 0, items: {'rel→table': [10, 100, 200, 30]}, drawings: {'rel→table': 'rel'}},
    {ms: 16, items: {'rel→column': [10, 120, 200, 30], 'rel→row': [10, 160, 200, 30]}, drawings: {'rel→column': 'rel', 'rel→row': 'rel'}},
    {ms: 32, items: {'rel→row': [10, 160, 200, 30]}, drawings: {'rel→row': 'rel'}},
  ]
  assert.deepEqual(vanishedItems(oneStays, viewport), [])
  // Both going at once in turn, it vanishes when the last does.
  const bothGo = [...oneStays, {ms: 48, items: {}}]
  assert.deepEqual(vanishedItems(bothGo, viewport), [{item: 'rel→table', ms: 32}])
  // Another item's new drawing doesn't keep it.
  const other = [frames[0], {ms: 16, items: {'fk→column': [10, 120, 200, 30]}, drawings: {'fk→column': 'fk'}}]
  assert.deepEqual(vanishedItems(other, viewport), [{item: 'rel→table', ms: 0}])
})

test('a switch whose new scope is still drawn busy when the wait ends fails as one that never lands', async () => {
  mock.timers.enable({apis: ['Date']})
  try {
    const extraction = ids => ({
      protocolVersion: 0,
      schema: 'graph/v0',
      entities: ids.map(id => ({id, kind: 'item', label: id})),
      relationships: [],
    })
    const subject = {
      mode: 'comparison',
      before: extraction(['b']),
      after: extraction(['a', 'b']),
      comparison: {
        protocolVersion: 0,
        changes: [{id: 'a', collection: 'entities', before: [], after: ['a'], status: 'added', correspondence: 'exact'}],
        steps: [{changes: ['a']}],
      },
    }
    const measured = []
    const driver = {
      load: async () => ({capabilities: {changesScope: 'supported'}}),
      filter: async () => undefined,
      async measure(call) {
        measured.push(call)
        if (call === 'frameState') return {waiting: true}
        if (call === 'motionRead') return {frames: [], viewport}
        return undefined
      },
      sleep: async ms => {
        mock.timers.tick(ms)
      },
    }
    const failures = await scopeSwitchChecks['scope-switch'](driver, subject, {modes: ['diff']})
    assert.equal(failures.length, 1)
    assert.match(
      failures[0],
      /^Switching from the Changes scope to All, the renderer still draws the new scope busy after 30 s: the switch never lands/u,
    )
    assert.equal(measured.at(-1), 'motionRead', 'the recording is ended')
  } finally {
    mock.timers.reset()
  }
})

test('a switch is read once the renderer has drawn it, and recorded until its view rests, however long that takes', async () => {
  mock.timers.enable({apis: ['Date']})
  try {
    const extraction = ids => ({
      protocolVersion: 0,
      schema: 'graph/v0',
      entities: ids.map(id => ({id, kind: 'item', label: id})),
      relationships: [],
    })
    const subject = {
      mode: 'comparison',
      before: extraction(['b']),
      after: extraction(['a', 'b']),
      comparison: {
        protocolVersion: 0,
        changes: [{id: 'a', collection: 'entities', before: [], after: ['a'], status: 'added', correspondence: 'exact'}],
        steps: [{changes: ['a']}],
      },
    }
    const measured = []
    let moving = 0
    const driver = {
      load: async () => ({capabilities: {changesScope: 'supported'}}),
      filter: async () => undefined,
      async measure(call) {
        measured.push(call)
        if (call === 'frameState') return {waiting: false}
        if (call === 'motionStart') moving = 3
        // Still moving for the first three reads after each switch, as on a machine stepping a long move.
        if (call === 'motionQuiet') return moving-- <= 0 ? {quietMs: 500, stillFrames: 3} : {quietMs: 0, stillFrames: 0}
        if (call === 'motionRead') return {frames: [], viewport}
        return undefined
      },
      sleep: async ms => {
        mock.timers.tick(ms)
      },
    }
    assert.deepEqual(await scopeSwitchChecks['scope-switch'](driver, subject, {modes: ['diff']}), [])
    const first = measured.slice(measured.indexOf('motionStart'), measured.indexOf('motionRead') + 1)
    assert.ok(first.indexOf('motionFrames') < first.indexOf('frameState'), 'drawn before it is read')
    assert.ok(first.indexOf('frameState') < first.indexOf('motionLanded'), 'its quiet counted from when it lands')
    assert.equal(first.filter(call => call === 'motionQuiet').length, 4, 'recorded until it rests')
  } finally {
    mock.timers.reset()
  }
})

/**
 * A switch recorded on a simulated clock, through the probe's own `motionLanded` and `motionQuiet`: the renderer draws a
 * frame every 16 ms, the new scope lands at 40 ms, and `row` moves 300 px over 300 ms from `moveStart`.
 */
async function recordedOnClock(moveStart) {
  const {recordSwitch} = await import('../dist/src/checks/frame/switches.js')
  const {motionLanded, motionQuiet} = await import('../dist/src/measure/motion.js')
  const frameMs = 16
  const landsMs = 40
  let now = 0
  const place = ms => 100 + Math.min(300, Math.max(0, ms - moveStart))
  const drawn = ms => ({ms, items: {row: [10, place(ms), 200, 30]}})
  const frames = []
  const advance = ms => {
    const until = now + ms
    for (let next = (Math.floor(now / frameMs) + 1) * frameMs; next <= until; next += frameMs) frames.push(drawn(next))
    now = until
    mock.timers.tick(ms)
  }
  mock.timers.enable({apis: ['Date']})
  mock.method(performance, 'now', () => now)
  try {
    const driver = {
      filter: async () => undefined,
      async measure(call) {
        if (call === 'motionStart') {
          frames.push(drawn(0))
          globalThis.projectionsMotion = {frames, start: 0, stop: () => undefined, drawn, changed: {checked: 0, index: 0}}
        }
        if (call === 'motionFrames') advance(2 * frameMs)
        if (call === 'frameState') return {waiting: now < landsMs}
        if (call === 'motionLanded') return motionLanded()
        if (call === 'motionQuiet') return motionQuiet()
        if (call === 'motionRead') return {frames: [...frames, drawn(now)], viewport}
        return undefined
      },
      sleep: async ms => advance(ms),
    }
    return await recordSwitch(driver, {query: '', changesOnly: false, ids: null, scope: null})
  } finally {
    globalThis.projectionsMotion = undefined
    mock.restoreAll()
    mock.timers.reset()
  }
}

test('a switch is watched until its view has drawn nothing new for a while, so a move that starts late is still read', async () => {
  // Starting 360 ms after the scope lands, after a frame or two of quiet past any one a renderer took: read whole.
  const late = await recordedOnClock(400)
  const lastY = frames => frames.at(-1).items.row[1]
  assert.equal(lastY(late.frames), 400, 'recorded until the late move ends')
  assert.ok(
    late.frames.some(frame => frame.items.row[1] > 100 && frame.items.row[1] < 400),
    'its frames under way are read',
  )
  assert.ok(late.frames.at(-1).ms >= 700 + 500, 'watched for the quiet window after it ends')
  // A move that starts as the scope lands is read once it has rested for the window, not after a fixed watch.
  const prompt = await recordedOnClock(40)
  assert.equal(lastY(prompt.frames), 400)
  assert.ok(prompt.frames.at(-1).ms < 1000, `read at ${prompt.frames.at(-1).ms} ms, not after 1.6 s`)
})

test('a view whose frames stall after it lands is not quiet, however long it waits', async () => {
  const {motionLanded, motionQuiet} = await import('../dist/src/measure/motion.js')
  let now = 0
  mock.method(performance, 'now', () => now)
  try {
    const frame = (ms, y = 100) => ({ms, items: {row: [10, y, 200, 30]}})
    const frames = [frame(0), frame(16), frame(32), frame(48)]
    globalThis.projectionsMotion = {frames, start: 0, stop: () => undefined, drawn: frame, changed: {checked: 0, index: 0}}
    now = 50
    motionLanded()
    // Frames drawn before it landed, and none since: nothing is known about the new scope yet.
    now = 700
    assert.deepEqual(motionQuiet(), {quietMs: 0, stillFrames: 0})
    // Once frames are drawn again, its quiet is counted from the landing, through the latest of them.
    for (let ms = 64; ms <= 600; ms += 16) frames.push(frame(ms))
    assert.deepEqual(motionQuiet(), {quietMs: 592 - 50, stillFrames: 34})
    // A frame that moves starts the count again.
    frames.push(frame(608, 140))
    assert.deepEqual(motionQuiet(), {quietMs: 0, stillFrames: 0})
  } finally {
    globalThis.projectionsMotion = undefined
    mock.restoreAll()
  }
})

test('a label that moves or fades while its cards stand still keeps a switch from being quiet', async () => {
  const {motionLanded, motionQuiet} = await import('../dist/src/measure/motion.js')
  mock.method(performance, 'now', () => 0)
  try {
    const frame = (ms, label = {}) => ({ms, items: {row: [10, 100, 200, 30]}, ...label})
    const frames = [frame(0)]
    globalThis.projectionsMotion = {frames, start: 0, stop: () => undefined, drawn: frame, changed: {checked: 0, index: 0}}
    motionLanded()
    for (let ms = 16; ms <= 400; ms += 16) frames.push(frame(ms))
    assert.equal(motionQuiet().quietMs, 400)
    frames.push(frame(416, {labels: {'a->b': [40, 60, 30, 12]}}))
    assert.deepEqual(motionQuiet(), {quietMs: 0, stillFrames: 0}, 'a label shown resets the count')
    frames.push(frame(432, {labels: {'a->b': [44, 60, 30, 12]}}))
    assert.deepEqual(motionQuiet(), {quietMs: 0, stillFrames: 0}, 'a label that moves resets it')
    frames.push(frame(448, {labels: {'a->b': [44, 60, 30, 12]}, fadingLabels: ['a->b']}))
    assert.deepEqual(motionQuiet(), {quietMs: 0, stillFrames: 0}, 'a label that starts to fade resets it')
  } finally {
    globalThis.projectionsMotion = undefined
    mock.restoreAll()
  }
})

test('link-shape reads the routes drawn while a switch moves them, and fails a renderer whose routes are square at rest', async () => {
  const {runChecks} = await import('../dist/src/checks/runner.js')
  const extraction = ids => ({
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: ids.map(id => ({id, kind: 'item', label: id})),
    relationships: [],
  })
  const subject = {
    mode: 'comparison',
    before: extraction(['b']),
    after: extraction(['a', 'b']),
    comparison: {
      protocolVersion: 0,
      changes: [{id: 'a', collection: 'entities', before: [], after: ['a'], status: 'added', correspondence: 'exact'}],
      steps: [{changes: ['a']}],
    },
  }
  const square = 'M0,0 C0,33 0,67 0,100'
  // Mid-switch the route is blended point by point into a diagonal: from straight down to straight down further right.
  const slanted = 'M0,0 C10,30 20,60 30,90'
  const frames = [
    {ms: 0, items: {}, routes: {link: square}},
    {ms: 16, items: {}, routes: {link: slanted}},
    {ms: 600, items: {}, routes: {link: 'M60,0 C60,33 60,67 60,100'}},
  ]
  const driver = (resting, recorded = frames) => ({
    load: async () => ({capabilities: {changesScope: 'supported'}}),
    filter: async () => undefined,
    async measure(call) {
      if (call === 'frameState') return {waiting: false}
      if (call === 'motionQuiet') return {quietMs: 500, stillFrames: 3}
      if (call === 'motionRead') return {frames: recorded, viewport}
      if (call === 'routes') return {count: 1, crossing: [], craft: [], shape: resting}
      return undefined
    },
    sleep: async () => undefined,
  })
  const [binding] = await runChecks(driver([]), subject, {checks: ['link-shape']})
  assert.equal(binding.status, 'fail', 'routes square at rest bind it')
  assert.match(binding.details[0], /^Switching from the Changes scope to All, 16 ms in, link runs diagonally/u)
  const [advice] = await runChecks(driver([{id: 'other', diagonal: [12]}]), subject, {checks: ['link-shape']})
  assert.equal(advice.status, 'advice', 'a renderer whose routes break the shape at rest is advised')
  assert.ok(advice.details.some(detail => detail.startsWith('Switching')))
  // Square in the scope it opens in, but slanted at rest in the one a switch lands in: that is resting, so advice.
  const landsSlanted = [...frames.slice(0, -1), {ms: 600, items: {}, routes: {link: 'M60,0 C70,30 80,60 90,90'}}]
  const [elsewhere] = await runChecks(driver([], landsSlanted), subject, {checks: ['link-shape']})
  assert.equal(elsewhere.status, 'advice', 'a route breaking the shape at rest in the other scope is read at rest')
  assert.match(elsewhere.details[0], /^At rest after switching from the Changes scope to All, link runs diagonally/u)
})
