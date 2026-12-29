import assert from 'node:assert/strict'
import {mkdtempSync, mkdirSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {
  allChecks,
  behaviorChecks,
  checkGroups,
  checkTitles,
  lookChecks,
  ProbeUnanswered,
  runChecks,
  selectedChecks,
} from '../dist/src/index.js'
import {checkFailures, connectInspector, samples, scenarioKeys} from '../dist/playwright/index.js'
import {StageRecord, bounded, stageLiveness} from '../dist/playwright/bounded.js'

const noop = () => undefined

test('scenario keys use the directory name for scenarios.json and the file name otherwise', () => {
  const root = mkdtempSync(join(tmpdir(), 'projections-testing-'))
  mkdirSync(join(root, 'graph'))
  const document = JSON.stringify({format: 'projections.scenarios', version: 0, scenarios: [{id: 'one'}, {id: 'two'}]})
  writeFileSync(join(root, 'graph', 'scenarios.json'), document)
  writeFileSync(join(root, 'edge-cases.scenarios.json'), document)
  assert.deepEqual(scenarioKeys(join(root, 'graph')), ['graph/one', 'graph/two'])
  assert.deepEqual(scenarioKeys(join(root, 'graph', 'scenarios.json')), ['graph/one', 'graph/two'])
  assert.deepEqual(scenarioKeys(join(root, 'edge-cases.scenarios.json')), ['edge-cases/one', 'edge-cases/two'])
})

test('connectInspector builds page URLs on the workbench origin', () => {
  const inspector = connectInspector('http://127.0.0.1:4400/?view=stage')
  assert.equal(inspector.page(), 'http://127.0.0.1:4400/')
  assert.equal(inspector.page({view: 'stage'}), 'http://127.0.0.1:4400/?view=stage')
  assert.equal(inspector.page({scenario: 'graph/one'}), 'http://127.0.0.1:4400/?scenario=graph%2Fone')
})

test('check failures are flattened with their titles; samples round trip', () => {
  assert.equal(allChecks.length, 61)
  const failures = checkFailures([
    {id: 'legend', title: checkTitles.legend, status: 'fail', details: ['two legends'], durationMs: 1},
    {id: 'selection', title: checkTitles.selection, status: 'pass', details: [], durationMs: 1},
    {id: 'step-holds', title: checkTitles['step-holds'], status: 'skip', details: ['no holds'], durationMs: 1},
  ])
  assert.deepEqual(failures, ['Legend drawn by the host: two legends'])
  assert.deepEqual(samples(2, {roundTrip: true}), [0, 0.5, 1, 0.5, 0])
})

/** Resolves after `ms` milliseconds. */
const delay = ms =>
  new Promise(resolve => {
    setTimeout(resolve, ms)
  })
/** A promise that never settles: a call the renderer never answers. */
const never = new Promise(() => {
  // Never resolved.
})

/** A stage that records how it is driven, for a renderer declaring `modes`, drawing `drawn` entities in diff mode. */
function fakeDriver(
  modes,
  {
    clipped = [],
    drawn = [],
    presents = {},
    capabilities = {},
    opening = () => ({
      viewport: {width: 1280, height: 650},
      canvases: [],
      scroll: {top: 0, left: 0},
      scrolled: [],
      changes: {count: 0, inView: 0},
    }),
    overflow = () => ({scrollWidth: 300, clientWidth: 300, offenders: []}),
  } = {},
) {
  const loads = []
  let mode
  const sample = (id, paint) => ({
    key: id,
    id,
    box: [0, 0, 10, 10],
    opacity: 1,
    paint,
    text: id,
    parts: [],
    categories: {},
    ...(presents[id] ? {aliases: presents[id]} : {}),
  })
  return {
    loads,
    driver: {
      async load(subject, options) {
        loads.push({subject, ...options})
        mode = options.comparisonMode
        return {
          status: 'ready',
          capabilities: {changeHighlighting: 'supported', ...(modes ? {comparisonModes: modes} : {}), ...capabilities},
          progress: 1,
          highlighting: 0,
          direction: 1,
          selection: null,
          selections: [],
          steps: [],
          controls: [],
          opened: [],
          errors: [],
          rejected: [],
        }
      },
      // Seeking keeps the loaded subject and mode.
      async seek(progress) {
        const {subject, ...options} = loads.at(-1)
        return this.load(subject, {...options, progress})
      },
      select: noop,
      hover: noop,
      state: () => ({selections: []}),
      async measure(call) {
        const unchanged = loads.at(-1).subject.comparison?.changes.length === 0
        if (call === 'samples') {
          return mode === 'diff' ? [sample('a', unchanged ? 'plain' : 'tinted'), sample('b', 'plain')] : [sample('b', 'plain')]
        }
        if (call === 'clipping') return clipped
        if (call === 'entities') return drawn
        if (call === 'overflow') return overflow(loads.at(-1))
        if (call === 'opening') return opening(loads.at(-1))
        return []
      },
      async compare() {
        return {protocolVersion: 0, changes: [], steps: []}
      },
      sleep: () => Promise.resolve(),
    },
  }
}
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

test('still-controls draws a comparison static under Changes and All, and reports the controls left', async () => {
  const run = async controls => {
    const {driver, loads} = fakeDriver(['animated', 'diff'])
    const measure = driver.measure
    driver.measure = async call =>
      call === 'stillControls' ? (loads.at(-1).filter?.changesOnly ? controls : []) : measure.call(driver, call)
    const [result] = await runChecks(driver, subject, {checks: ['still-controls']})
    return {result, still: loads.filter(load => load.medium === 'static')}
  }
  const {result, still} = await run(['button.fold "Show 3 unchanged fields"'])
  assert.deepEqual(
    still.map(load => [load.progress, load.comparisonMode, load.filter ? 'changes' : 'all']),
    [
      [1, 'diff', 'changes'],
      [1, 'diff', 'all'],
    ],
  )
  assert.equal(result.status, 'fail')
  assert.equal(result.details.length, 1)
  assert.match(result.details[0], /^In the Changes scope, a still image draws the control button\.fold "Show 3 unchanged fields"/u)
  assert.match(result.details[0], /the kit's Control/u)
  assert.equal((await run([])).result.status, 'pass')
})

test('checks share a presentation they only read, and load it again once one acts on it', async () => {
  const diffLoads = loads => loads.filter(load => load.comparisonMode === 'diff' && !load.width)
  const separately = []
  for (const id of ['diff-changes', 'diff-neutral', 'diff-clipping']) {
    const {driver} = fakeDriver(['diff'])
    separately.push(...(await runChecks(driver, subject, {checks: [id]})))
  }
  const shared = fakeDriver(['diff'])
  const together = await runChecks(shared.driver, subject, {checks: ['diff-changes', 'diff-neutral', 'diff-clipping']})
  const findings = results => results.map(({durationMs: _, ...result}) => result)
  assert.deepEqual(findings(together), findings(separately))
  // The comparison's diff and the unchanged diffs of each revision are loaded once by diff-changes; diff-neutral reads
  // its samples of two of them, and diff-clipping loads the comparison's diff again only to measure what isn't kept.
  assert.equal(diffLoads(shared.loads).length, 4)
  // A selection acts on the presentation: the next check that asks for it loads it anew.
  const acted = fakeDriver(['diff'], {drawn: ['a']})
  await runChecks(acted.driver, subject, {checks: ['affordances', 'identifiers']})
  assert.equal(diffLoads(acted.loads).length, 2)
})

test("checks that each read a settled view once share its load, and a read that fails is left to the check's own", async () => {
  const checks = ['text-breaks', 'kind-lines', 'content-top', 'stage-insets']
  const viewLoads = loads => loads.filter(load => load.comparisonMode === 'diff')
  const separately = []
  for (const id of checks) {
    const {driver} = fakeDriver(['diff'])
    separately.push(...(await runChecks(driver, subject, {checks: [id]})))
  }
  const shared = fakeDriver(['diff'])
  const failing = new Set(['kindLines'])
  const measure = shared.driver.measure
  const measured = []
  shared.driver.measure = async call => {
    measured.push(call)
    if (failing.delete(call)) throw new Error('Not answered')
    return measure(call)
  }
  const together = await runChecks(shared.driver, subject, {checks})
  const findings = results => results.map(({durationMs: _, ...result}) => result)
  assert.deepEqual(findings(together), findings(separately))
  // text-breaks loads the diff at full and phone width and takes every settled read of each, and the other checks read
  // theirs from those loads, except kind-lines at full width: taking it along failed there, so it loads that view again
  // and measures it itself.
  assert.equal(viewLoads(shared.loads).length, 3)
  assert.equal(measured.filter(call => call === 'kindLines').length, 3)
  // A run takes along only the reads of the checks it runs.
  const focused = fakeDriver(['diff'])
  const focusedMeasure = focused.driver.measure
  const reads = new Set()
  focused.driver.measure = async call => {
    reads.add(call)
    return focusedMeasure(call)
  }
  await runChecks(focused.driver, subject, {checks: ['kind-lines']})
  assert.deepEqual(
    [...reads].filter(call => ['textBreaks', 'subjectIcons', 'labelLines', 'contentTop', 'stageInsets'].includes(call)),
    [],
  )
})

test('a shared presentation is loaded before a check waits on it, and a reload that fails answers nothing', async () => {
  const events = []
  const logged = fakeDriver(['diff'])
  const {load, measure, sleep, state} = logged.driver
  Object.assign(logged.driver, {
    load: (loaded, options) => {
      events.push('load')
      return load(loaded, options)
    },
    measure: (call, args) => {
      events.push(call)
      return measure(call, args)
    },
    sleep: ms => {
      events.push('sleep')
      return sleep(ms)
    },
    state: () => {
      events.push('state')
      return state()
    },
  })
  await runChecks(logged.driver, subject, {checks: ['diff-clipping', 'legend']})
  // The legend check's load is answered from diff-clipping's, but its wait for the legend message follows a real load.
  assert.deepEqual(events.slice(-5), ['load', 'settle', 'sleep', 'legends', 'state'])
  // Once the comparison's diff fails to load again, a check that only samples it fails too, rather than being answered
  // from the load before.
  const failing = fakeDriver(['diff'])
  const real = failing.driver.load
  failing.driver.load = async (loaded, options) => {
    if (failing.loads.length >= 4) throw new Error('The renderer failed')
    return real(loaded, options)
  }
  const [changes, clipping, neutral] = await runChecks(failing.driver, subject, {checks: ['diff-changes', 'diff-clipping', 'diff-neutral']})
  assert.equal(changes.status, 'pass', changes.details.join('\n'))
  assert.equal(clipping.status, 'fail')
  assert.equal(neutral.status, 'fail')
})

test('stable-layout compares two diffs once each frame has the height its renderer asked for', async () => {
  // A new frame paints first at 320 px, then the host applies the renderer's 1217 px; a fitted drawing re-centres.
  let height = 1217
  let pending = 0
  const sample = () => ({
    key: 'a',
    id: 'a',
    box: [0, height === 320 ? 12 : 28.5, 10, 10],
    opacity: 1,
    paint: 'plain',
    text: 'a',
    parts: [],
    categories: {},
  })
  const driver = {
    async load(_subject, options) {
      // Only the first load starts a frame; the second reuses it at its height.
      height = options.highlighting === 1 ? 320 : 1217
      pending = options.highlighting === 1 ? 3 : 0
      return {
        status: 'ready',
        capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff']},
        progress: 1,
        highlighting: 0,
        direction: 1,
        selection: null,
        selections: [],
        steps: [],
        controls: [],
        opened: [],
        errors: [],
        rejected: [],
      }
    },
    seek: () => Promise.resolve(),
    select: noop,
    hover: noop,
    state: () => ({selections: [], height: 1217}),
    async measure(call) {
      if (call === 'settle' && pending && !--pending) height = 1217
      if (call === 'samples') return [sample()]
      if (call === 'opening') return {viewport: {width: 1280, height}, canvases: []}
      return []
    },
    async compare() {
      return {protocolVersion: 0, changes: [], steps: []}
    },
    sleep: () => Promise.resolve(),
  }
  const [result] = await runChecks(driver, subject, {checks: ['stable-layout']})
  assert.equal(result.status, 'pass', result.details.join('\n'))
})

test('stable-layout passes a diff that highlighting scrolls to its change, and fails one that status moves', async () => {
  // A tall diff whose change is far below the fold: with highlighting, its scroll container shows the change, so every
  // item's box is 3639 px higher, at the same place in what scrolls.
  const check = async (moved, anchored = false) => {
    const {driver, loads} = fakeDriver(['diff'])
    const measure = driver.measure
    driver.measure = async call => {
      if (call !== 'samples') return measure(call)
      const on = loads.at(-1).highlighting === 1
      return ['service', 'rpc'].map((id, index) => ({
        key: id,
        id,
        box: [25, (on && !anchored ? -3615.5 : 23.5) + index * 40 + (on && moved && !anchored ? 4 : 0), 185.5, 15],
        placed: [25, 23.5 + index * 40 + (on && moved ? 4 : 0)],
        opacity: 1,
        paint: 'plain',
        text: id,
        parts: [],
        categories: {},
      }))
    }
    const [result] = await runChecks(driver, subject, {checks: ['stable-layout']})
    return result
  }
  const scrolled = await check(false)
  assert.equal(scrolled.status, 'pass', scrolled.details.join('\n'))
  const moved = await check(true)
  assert.equal(moved.status, 'fail')
  assert.match(
    moved.details[0],
    /"service" is at \[25, 23.5, 185.5, 15\] in what scrolls around it without highlighting but \[25, 27.5, 185.5, 15\] with it/u,
  )
  // A shift that a scroll hides (scroll anchoring keeps the moved item where it was in the viewport) still fails.
  const anchored = await check(true, true)
  assert.equal(anchored.status, 'fail')
})

test('a card that presents a changed item in data-entity-aliases draws its change, and may show it', async () => {
  // A package folded into the card of the package that brought it: no element of its own. Only the comparison's card
  // presents it; an unchanged comparison draws the same card plain and presenting nothing.
  const card = (paint, aliases) => ({
    key: 'b',
    id: 'b',
    box: [0, 0, 10, 10],
    opacity: 1,
    paint,
    text: 'b',
    parts: [],
    categories: {},
    aliases,
  })
  const check = async (id, aliases, marked = true) => {
    const {driver, loads} = fakeDriver(['diff'])
    driver.measure = async call => {
      if (call !== 'samples') return []
      const unchanged = loads.at(-1).subject.comparison?.changes.length === 0
      return [unchanged ? card('plain', []) : card(marked ? 'tinted' : 'plain', aliases)]
    }
    const [result] = await runChecks(driver, subject, {checks: [id]})
    return result
  }
  assert.equal((await check('diff-changes', ['a'])).status, 'pass')
  const missing = await check('diff-changes', [])
  assert.equal(missing.status, 'fail')
  assert.match(missing.details[0], /presents it in data-entity-aliases/u)
  // Presented, but drawn as an unchanged comparison draws the same card: nothing marks the change.
  const unmarked = await check('diff-changes', ['a'], false)
  assert.equal(unmarked.status, 'fail')
  assert.match(unmarked.details[0], /drawn exactly as an unchanged comparison draws it/u)
  // The card's emphasis is the change's, not an unchanged item's.
  assert.notEqual((await check('diff-neutral', ['a'])).status, 'fail')
  assert.equal((await check('diff-neutral', [])).status, 'fail')
  // After the step that changes it, highlighting may tint the card that presents it.
  const highlighted = async aliases => {
    const {driver, loads} = fakeDriver(['animated'])
    const load = driver.load.bind(driver)
    driver.load = async (loaded, options) => ({...(await load(loaded, options)), steps: [0, 0.5, 1]})
    driver.seek = async (progress, options = {}) => {
      const {subject: loaded, ...rest} = loads.at(-1)
      return driver.load(loaded, {...rest, ...options, progress})
    }
    driver.measure = async call => (call === 'samples' ? [card(loads.at(-1).highlighting === 1 ? 'tinted' : 'plain', aliases)] : [])
    const [result] = await runChecks(driver, subject, {checks: ['highlight-scope']})
    return result
  }
  assert.equal((await highlighted(['a'])).status, 'pass')
  assert.equal((await highlighted([])).status, 'fail')
})

test('quiet-endpoints reads status from status parts, not from an item’s own name', async () => {
  const route = 'endpoint:POST /Library/Movies/Added'
  const named = {
    mode: 'comparison',
    before: {...extraction([]), entities: [{id: route, kind: 'endpoint', label: 'POST /Library/Movies/Added'}]},
    after: {
      ...extraction([]),
      entities: [
        {id: route, kind: 'endpoint', label: 'POST /Library/Movies/Added'},
        {id: 'member:ChangeKind.Removed', kind: 'member', label: 'Removed'},
        {id: 'job:nightly', kind: 'job', label: 'nightly', data: {steps: [{run: {when: {on: {kind: {name: 'Modified'}}}}}]}},
      ],
    },
    comparison: {
      protocolVersion: 0,
      changes: [
        {id: 'member:ChangeKind.Removed', collection: 'entities', before: [], after: ['member:ChangeKind.Removed'], status: 'added'},
      ],
      steps: [{changes: ['member:ChangeKind.Removed']}],
    },
  }
  const run = async drawn => {
    // Endpoints are an animated transition's: a held pane is a static comparison, which quiet-endpoints skips.
    const driver = fakeDriver(['animated']).driver
    driver.measure = async call =>
      call === 'samples'
        ? drawn.map(sample => ({box: [0, 0, 10, 10], opacity: 1, paint: 'plain', parts: [], categories: {}, ...sample}))
        : []
    return (await runChecks(driver, named, {checks: ['quiet-endpoints']}))[0]
  }
  // Labels that hold status words are names, at both endpoints.
  const names = await run([
    {key: route, id: route, text: 'POST /Library/Movies/Added', status: []},
    {key: 'member:ChangeKind.Removed', id: 'member:ChangeKind.Removed', text: 'Removed', status: []},
    // However deep its data holds the word.
    {key: 'job:nightly', id: 'job:nightly', text: 'nightly Modified', status: []},
  ])
  assert.equal(names.status, 'pass', names.details.join('\n'))
  // A status badge fails, even beside a name holding the same word.
  const badged = await run([{key: route, id: route, text: 'POST /Library/Movies/Added Added', status: ['Added']}])
  assert.equal(badged.status, 'fail')
  assert.match(
    badged.details[0],
    /At Before \(progress 0\), "endpoint:POST \/Library\/Movies\/Added" shows "Added"; endpoints carry no status\./u,
  )
  // Status text the item's name doesn't hold still fails, marked or not.
  const loose = await run([{key: 'member:ChangeKind.Removed', id: 'member:ChangeKind.Removed', text: 'Removed Added', status: []}])
  assert.equal(loose.status, 'fail')
  assert.match(loose.details[0], /shows "Added"/u)
})

test('quiet-endpoints reads a status word in the name of what an item relates as a name', async () => {
  const job = 'job:send.recipient.removed.email'
  const link = `enqueues:admin->${job}`
  const jobs = {
    ...extraction([]),
    entities: [
      {id: 'enqueuer:admin', kind: 'enqueuer', label: 'admin'},
      {id: job, kind: 'job', label: 'Send Recipient Removed Email'},
    ],
    relationships: [{id: link, kind: 'enqueues', from: 'enqueuer:admin', to: job, data: {}}],
  }
  const related = {
    mode: 'comparison',
    before: jobs,
    after: jobs,
    comparison: {protocolVersion: 0, changes: [], steps: []},
  }
  const run = async drawn => {
    const driver = fakeDriver(['animated']).driver
    driver.measure = async call =>
      call === 'samples'
        ? drawn.map(sample => ({box: [0, 0, 10, 10], opacity: 1, paint: 'plain', parts: [], categories: {}, status: [], ...sample}))
        : []
    return (await runChecks(driver, related, {checks: ['quiet-endpoints']}))[0]
  }
  // A relationship row drawn with its target's name, and the enqueuer's card holding that row.
  const named = await run([
    {key: link, id: link, text: 'enqueues Send Recipient Removed Email'},
    {key: 'enqueuer:admin', id: 'enqueuer:admin', text: 'admin enqueues Send Recipient Removed Email', parts: [link]},
  ])
  assert.equal(named.status, 'pass', named.details.join('\n'))
  // A status word no name it draws holds still fails.
  const loose = await run([{key: link, id: link, text: 'enqueues Send Recipient Removed Email Added'}])
  assert.equal(loose.status, 'fail')
  assert.match(loose.details[0], /shows "Added"/u)
})

test('quiet-endpoints reads a status word that ends a segment of an identifier the item holds as its name', async () => {
  const setting = 'setting:MetadataConfiguration.UseFileCreationTimeForDateAdded'
  const settings = {
    ...extraction([]),
    entities: [
      {id: setting, kind: 'setting', label: 'UseFileCreationTimeForDateAdded'},
      {id: 'setting:Library.dateadded', kind: 'setting', label: 'dateadded'},
    ],
  }
  const run = async drawn => {
    const driver = fakeDriver(['animated']).driver
    driver.measure = async call =>
      call === 'samples'
        ? drawn.map(sample => ({box: [0, 0, 10, 10], opacity: 1, paint: 'plain', parts: [], categories: {}, status: [], ...sample}))
        : []
    const compared = {mode: 'comparison', before: settings, after: settings, comparison: {protocolVersion: 0, changes: [], steps: []}}
    return (await runChecks(driver, compared, {checks: ['quiet-endpoints']}))[0]
  }
  // A code cell breaks an identifier between its segments, so its text reads "…ForDate Added": the word is the name's.
  const named = await run([{key: setting, id: setting, text: 'UseFileCreationTimeForDate Added'}])
  assert.equal(named.status, 'pass', named.details.join('\n'))
  // A name that holds the letters in another word, or in lowercase, doesn't hold the status word.
  const loose = await run([{key: 'setting:Library.dateadded', id: 'setting:Library.dateadded', text: 'dateadded Added'}])
  assert.equal(loose.status, 'fail')
  assert.match(loose.details[0], /shows "Added"/u)
})

test('touching fails a boxed value against its card’s frame, as well as against another box', async () => {
  const unit = (edges, touching = []) => ({unit: 'li.card', text: 20, boxes: 1, examples: [], touching, edges, mixed: []})
  const run = async units => {
    const {driver} = fakeDriver(['diff'])
    const {measure} = driver
    driver.measure = async call => (call === 'craft' ? {units, tables: [], bands: []} : measure(call))
    return (await runChecks(driver, subject, {checks: ['touching']}))[0]
  }
  assert.equal((await run([unit([])])).status, 'pass')
  const flush = await run([unit([{box: 'span.pk-chip', side: 'left', gap: 0}])])
  assert.equal(flush.status, 'fail')
  assert.match(flush.details[0], /^In the diff, span\.pk-chip in li\.card is 0px from its left edge: inset boxed values inside a card/u)
})

test('checks run per declared comparison mode', async () => {
  const status = results => Object.fromEntries(results.map(result => [result.id, result.status]))
  const diffOnly = fakeDriver(['diff'])
  const only = await runChecks(diffOnly.driver, subject, {
    checks: ['neutral-endpoints', 'step-holds', 'highlight-scope', 'diff-changes', 'diff-neutral', 'diff-clipping', 'legend'],
  })
  assert.deepEqual(status(only), {
    'neutral-endpoints': 'skip',
    'step-holds': 'skip',
    'highlight-scope': 'skip',
    'diff-changes': 'pass',
    'diff-neutral': 'pass',
    'diff-clipping': 'pass',
    legend: 'pass',
  })
  // The default mode (side by side when supported, else the first in canonical order) presents the other checks.
  assert.equal(diffOnly.loads.at(-1).comparisonMode, 'diff')

  const defaults = fakeDriver(undefined)
  const all = status(await runChecks(defaults.driver, subject, {checks: ['diff-changes', 'diff-clipping', 'legend']}))
  assert.deepEqual(all, {'diff-changes': 'skip', 'diff-clipping': 'skip', legend: 'pass'})
  assert.equal(defaults.loads.at(-1).comparisonMode, undefined)

  const clipped = await runChecks(
    fakeDriver(['diff', 'side-by-side'], {clipped: ['div.row shows 10×0px of its 10×20px content']}).driver,
    subject,
    {checks: ['diff-clipping']},
  )
  assert.equal(clipped[0].status, 'fail')
  assert.match(clipped[0].details[0], /10×0px/u)
})

test('a zoomable renderer opens fitted in a fixed frame, or at the 8 px text floor on its start; its smallest text is reported', async () => {
  const canvas = (load, overrides = {}) => ({
    element: 'div.graph-scroll',
    zoom: 1,
    entities: 3,
    area: [0, 0, load.width ?? 1280, load.height],
    content: [16, 16, 300, 200],
    outside: [],
    start: {element: 'g.graph-node[data-entity-id="a"]', corner: [16, 16], inView: 'top-left'},
    cut: [],
    changes: {count: 0, inView: 0, whole: 0},
    scrolls: false,
    smallestText: load.width ? 4.2 : 9.8,
    ...overrides,
  })
  const run = async (modes, opening) => {
    const fake = fakeDriver(modes, {
      opening: load => ({viewport: {width: load.width ?? 1280, height: load.height}, canvases: opening(load)}),
    })
    const [result] = await runChecks(fake.driver, subject, {checks: ['opens-fitted']})
    return {result, loads: fake.loads.slice(1)}
  }
  // Document-style renderers have no zoomable canvas.
  assert.equal((await run(['diff'], () => [])).result.status, 'skip')
  // Fitted everywhere: passes, and says how small the text is.
  const fitted = await run(['diff', 'side-by-side', 'animated'], load => [canvas(load)])
  assert.equal(fitted.result.status, 'pass')
  assert.ok(
    fitted.result.details.some(detail =>
      /full width \(1280×650\), the diff: fitted, 3 entities in view, smallest text 9\.8px/u.test(detail),
    ),
    fitted.result.details.join('\n'),
  )
  assert.ok(fitted.result.details.some(detail => /390px \(390×700\), side by side at After \(progress 1\): fitted.*4\.2px/u.test(detail)))
  // Each presentation in a frame of fixed size: the diff, then the first progress mode, at full and phone width.
  assert.deepEqual(
    fitted.loads.map(load => [load.comparisonMode, load.width, load.height]),
    [
      ['diff', undefined, 650],
      ['side-by-side', undefined, 650],
      ['side-by-side', undefined, 650],
      ['diff', 390, 700],
      ['side-by-side', 390, 700],
      ['side-by-side', 390, 700],
    ],
  )
  // At the floor: zoomed until the smallest text is 8 px, its start in view, the rest scrolled to. Passes and says so.
  const outside = ['g.graph-node[data-entity-id="c"] at [1400, 10, 1520, 90]']
  const floored = await run(['diff'], load => [canvas(load, {zoom: 2, scrolls: true, smallestText: 8, outside})])
  assert.equal(floored.result.status, 'pass', floored.result.details.join('\n'))
  assert.ok(
    floored.result.details.some(detail => /at the 8px floor \(zoom 2, fitted text would be 4px\), opens on its top-left/u.test(detail)),
  )
  // Opened zoomed further than the floor (the former 11 px floor), below it, where the fit was readable, or away
  // from its start: fails, naming the fix.
  const zoomed = await run(['diff'], load => [canvas(load, {zoom: 1.4, scrolls: true, smallestText: 11})])
  assert.equal(zoomed.result.status, 'fail')
  assert.match(zoomed.result.details[0], /opens zoomed \(1\.4\) further than the 8px floor \(smallest text 11px\)/u)
  const small = await run(['diff'], load => [canvas(load, {zoom: 1.4, scrolls: true, smallestText: 7, outside})])
  assert.match(small.result.details[0], /with smallest text 7px, below the 8px floor, and not everything fits/u)
  const readable = await run(['diff'], load => [canvas(load, {zoom: 1.2, scrolls: true, smallestText: 10})])
  assert.match(readable.result.details[0], /although fitted its smallest text would be 8\.33px, at least the 8px floor; open fitted/u)
  const away = await run(['diff'], load => [
    canvas(load, {zoom: 2, scrolls: true, smallestText: 8, outside, start: {element: 'g.graph-node', corner: [-200, 300], inView: false}}),
  ])
  assert.match(
    away.result.details[0],
    /opens at the 8px floor scrolled away from the start of its content: g\.graph-node at \[-200, 300\]/u,
  )
  // Its top row's middle in view, but a card cut off at the left edge (a row too wide to centre): fails.
  const leftCut = await run(['diff'], load => [
    canvas(load, {
      zoom: 2,
      scrolls: true,
      smallestText: 8,
      outside,
      start: {element: 'g.graph-node', corner: [-40, 16], inView: 'top-centre'},
      cut: ['g.graph-node[data-entity-id="vscode"] at [-40, 16, 120, 96]'],
    }),
  ])
  assert.equal(leftCut.result.status, 'fail')
  assert.match(
    leftCut.result.details[0],
    /with an entity cut off at the left or top edge of the visible canvas \[0, 0, 1280, 650\], for example g\.graph-node\[data-entity-id="vscode"\]/u,
  )
  // A diff opens at its start too: one zoomed on its changes, away from its start, fails.
  const start = {element: 'g.graph-node', corner: [-200, 300], inView: false}
  const onChanges = await run(['diff'], load => [
    canvas(load, {zoom: 2, scrolls: true, smallestText: 9.6, outside, start, changes: {count: 3, inView: 3, whole: 3}}),
  ])
  assert.equal(onChanges.result.status, 'fail')
  assert.match(onChanges.result.details[0], /opens at the 8px floor scrolled away from the start of its content/u)
  // Below the floor but fitted, everything in view: passes (the phone frame above, at 4.2 px).
  const cut = await run(['diff'], load =>
    load.width ? [canvas(load, {outside: ['g.graph-node[data-entity-id="a"] at [400, 10, 520, 90]']})] : [canvas(load)],
  )
  assert.equal(cut.result.status, 'fail')
  assert.deepEqual(cut.result.details.length, 1)
  assert.match(
    cut.result.details[0],
    /^At 390px \(390×700\), the diff, 1 of 3 entities are outside the visible canvas \[0, 0, 390, 700\], for example g\.graph-node/u,
  )
})

test('a view opens at its start without a focus, in the Changes scope too, and an explicit focus lands on a change', async () => {
  // A list whose first change is far down: opened at the top, unless it is asked for the changes.
  const list = ({moves = () => false, lands = true} = {}) =>
    fakeDriver(['diff', 'animated'], {
      opening: load => {
        const focused = load.focus?.on === 'changes'
        const top = focused || moves(load) ? 1180 : 0
        return {
          viewport: {width: load.width ?? 1280, height: load.height},
          canvases: [],
          scroll: {top, left: 0},
          scrolled: [],
          changes: {count: 2, inView: focused && lands ? 1 : 0},
        }
      },
    })
  const run = async fake => {
    const [result] = await runChecks(fake.driver, subject, {checks: ['opens-at-start']})
    return {result, loads: fake.loads.slice(1)}
  }
  const passing = await run(list())
  assert.equal(passing.result.status, 'pass', passing.result.details.join('\n'))
  assert.ok(passing.result.details.some(detail => /1 of 2 changes in view, none of which open in view without it/u.test(detail)))
  // Each width and mode, without a focus and in the Changes scope, then the diff with and without a focus on the changes.
  assert.deepEqual(
    passing.loads.map(load => [load.width ?? 'full', load.comparisonMode, load.progress, load.filter ? 'changes' : 'all', load.focus?.on]),
    [
      ['full', 'diff', 1, 'all', undefined],
      ['full', 'diff', 1, 'changes', undefined],
      ['full', 'animated', 0, 'all', undefined],
      ['full', 'animated', 0, 'changes', undefined],
      [390, 'diff', 1, 'all', undefined],
      [390, 'diff', 1, 'changes', undefined],
      [390, 'animated', 0, 'all', undefined],
      [390, 'animated', 0, 'changes', undefined],
      ['full', 'diff', 1, 'all', undefined],
      ['full', 'diff', 1, 'all', 'changes'],
    ],
  )
  // The diff, or the Changes scope, moving the view on its own fails.
  const diffMoves = await run(list({moves: load => load.comparisonMode === 'diff' && !load.focus}))
  assert.equal(diffMoves.result.status, 'fail')
  assert.match(
    diffMoves.result.details[0],
    /^At full width \(1280×650\), the diff, with no focus, opens away from its start: the document scrolled to \[0, 1180\]/u,
  )
  const scopeMoves = await run(list({moves: load => Boolean(load.filter?.changesOnly)}))
  assert.match(scopeMoves.result.details[0], /the diff in the Changes scope, with no focus, opens away from its start/u)
  // A container scrolled away from its start fails too.
  const inner = fakeDriver(['diff'], {
    opening: load => ({
      viewport: {width: 1280, height: load.height},
      canvases: [],
      scroll: {top: 0, left: 0},
      scrolled: ['div.pk-table-scroll scrolled to [0, 400]'],
      changes: {count: 0, inView: 0},
    }),
  })
  assert.match((await run(inner)).result.details[0], /div\.pk-table-scroll scrolled to \[0, 400\]/u)
  // A zoomable canvas that opens away from its start only in the Changes scope, which opens-fitted doesn't load, fails.
  const canvas = (scoped, focused) => ({
    element: 'div.graph-scroll',
    zoom: 2,
    entities: 3,
    area: [0, 0, 1280, 650],
    content: [-200, 300, 300, 900],
    outside: ['g.graph-node[data-entity-id="a"] at [-200, 300, -80, 380]'],
    start: scoped
      ? {element: 'g.graph-node', corner: [-200, 300], inView: false}
      : {element: 'g.graph-node', corner: [16, 16], inView: 'top-left'},
    cut: [],
    changes: {count: 1, inView: focused ? 1 : 0, whole: focused ? 1 : 0},
    scrolls: true,
    smallestText: 8,
  })
  const zoomedInScope = fakeDriver(['diff'], {
    opening: load => ({
      viewport: {width: 1280, height: load.height},
      canvases: [canvas(Boolean(load.filter?.changesOnly), Boolean(load.focus))],
      scroll: {top: 0, left: 0},
      scrolled: [],
      changes: {count: 0, inView: 0},
    }),
  })
  const scopedCanvas = await run(zoomedInScope)
  assert.equal(scopedCanvas.result.status, 'fail')
  assert.ok(
    scopedCanvas.result.details.every(detail => /in the Changes scope/u.test(detail)),
    scopedCanvas.result.details.join('\n'),
  )
  assert.match(scopedCanvas.result.details[0], /opens at the 8px floor scrolled away from the start of its content/u)
  // An explicit focus that leaves every change out of view fails.
  const missed = await run(list({lands: false}))
  assert.match(missed.result.details.at(-1), /with focus \{on: 'changes'\}, opens with none of its 2 changes in view/u)
})

test('the relationships check expects a drawn relationship between drawn entities, unless the renderer opts out', async () => {
  const linked = {
    mode: 'extraction',
    extraction: {...extraction(['a', 'b', 'c']), relationships: [{id: 'calls:a->b', kind: 'calls', from: 'a', to: 'b'}]},
  }
  const run = async options => (await runChecks(fakeDriver(undefined, options).driver, linked, {checks: ['relationships']}))[0]
  const missing = await run({drawn: ['a', 'b', 'c']})
  assert.equal(missing.status, 'fail')
  assert.match(missing.details[0], /calls:a->b/u)
  assert.match(missing.details[0], /drawsRelationships: false/u)
  assert.equal((await run({drawn: ['a', 'b', 'c', 'calls:a->b']})).status, 'pass')
  // Nothing to expect when an endpoint isn't drawn, or when the renderer declares it draws none.
  assert.equal((await run({drawn: ['a', 'c']})).status, 'skip')
  assert.equal((await run({drawn: ['a', 'b'], capabilities: {drawsRelationships: false}})).status, 'skip')
})

test('the relationships check counts a relationship a drawn card presents in its aliases, as in an unchanged comparison', async () => {
  // Nothing changed: a card presents the relationship that puts it in its group, and draws nothing of its own for it.
  const linked = {...extraction(['a', 'b']), relationships: [{id: 'contains:a->b', kind: 'contains', from: 'a', to: 'b'}]}
  const unchanged = {mode: 'comparison', before: linked, after: linked, comparison: {protocolVersion: 0, changes: [], steps: []}}
  const run = async options => (await runChecks(fakeDriver(['diff'], options).driver, unchanged, {checks: ['relationships']}))[0]
  assert.equal((await run({drawn: ['a', 'b'], presents: {b: ['contains:a->b']}})).status, 'pass')
  const missing = await run({drawn: ['a', 'b']})
  assert.equal(missing.status, 'fail')
  assert.match(missing.details[0], /data-entity-aliases/u)
})

test('the relationships check expects only the relationships the presentation draws', async () => {
  const linked = {
    mode: 'extraction',
    extraction: {
      ...extraction(['a', 'b', 'c']),
      relationships: [
        {id: 'bundles:a->b', kind: 'bundles', from: 'a', to: 'b'},
        {id: 'depends-on:a->c', kind: 'depends-on', from: 'a', to: 'c'},
      ],
    },
  }
  const run = async (drawn, rendererOptions) =>
    (await runChecks(fakeDriver(undefined, {drawn}).driver, linked, {checks: ['relationships'], rendererOptions}))[0]
  // Drawing only depends-on, the renderer passes without the bundles relationship it was asked not to draw.
  assert.equal((await run(['a', 'b', 'c', 'depends-on:a->c'], {relationships: 'depends-on'})).status, 'pass')
  // A kind it draws between drawn entities must still be marked.
  const missing = await run(['a', 'b', 'c', 'bundles:a->b'], {relationships: 'depends-on'})
  assert.equal(missing.status, 'fail')
  assert.match(missing.details[0], /depends-on:a->c/u)
  // No relationship of that kind between drawn entities: nothing to expect.
  assert.equal((await run(['a', 'b'], {relationships: 'depends-on'})).status, 'skip')
  // `all`, or no option, expects every kind; relationships turned off expect none.
  assert.equal((await run(['a', 'b', 'c'], {relationships: 'all'})).status, 'fail')
  assert.equal((await run(['a', 'b', 'c'], {showRelationships: false})).status, 'skip')
})

/**
 * A stage whose renderer document measures as `elements(colorMode)`, with a small theme, its subtrees marked off the
 * design system `offSystem`, and its cards set evenly on the stage.
 */
function styledDriver(elements, offSystem = []) {
  let colorMode = 'light'
  const tokens = mode => ({
    colors:
      mode === 'light'
        ? {'color-fg': '#111111', 'color-bg': '#ffffff', 'color-added': '#00aa00'}
        : {'color-fg': '#eeeeee', 'color-bg': '#000000', 'color-added': '#33ff33'},
    fontSizes: [12, 13, 14],
    fontFamilies: ['sans'],
    fontWeights: [400, 600],
    spaces: [4, 8],
    radii: [6],
    borderWidths: [1, 2],
  })
  return {
    async load(_subject, options) {
      colorMode = options.colorMode ?? 'light'
      return {status: 'ready', capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff']}}
    },
    async measure(call) {
      if (call === 'styles') return {tokens: tokens(colorMode), elements: elements(colorMode)}
      if (call === 'offSystem') return offSystem
      if (call === 'stageInsets') return {cards: 1, first: 'div.panel', insets: {top: 12, right: 12, bottom: 12, left: 12}}
      return undefined
    },
    sleep: () => Promise.resolve(),
  }
}
const element = (index, properties) => ({
  element: `span.part${index}`,
  index,
  colors: {},
  spacing: {},
  radii: {},
  borders: {},
  category: false,
  ...properties,
})

test('the styling checks hold colors, type and spacing to the theme, in both color modes', async () => {
  const pair = (light, dark) => mode => (mode === 'light' ? light : dark)
  const colors = [
    // The token, the token faded, and one mix of two tokens in the same proportion in both modes.
    pair('#111111', '#eeeeee'),
    pair('rgba(0, 170, 0, 0.50)', 'rgba(51, 255, 51, 0.50)'),
    pair('#888888', '#777777'),
    // A literal; and a gray that is a mix in light mode but not in dark.
    pair('#3366cc', '#3366cc'),
    pair('#888888', '#888888'),
  ]
  const driver = styledDriver(mode => [
    ...colors.map((color, index) =>
      element(index, {colors: {color: color(mode)}, font: {size: 14, family: 'sans', weight: 400, text: 'ok'}}),
    ),
    // Categorical parts follow the palette, not the theme.
    element(10, {colors: {'background-color': '#123456'}, category: true}),
    element(11, {font: {size: 10, family: 'sans', weight: 400, text: 'tiny'}}),
    element(12, {font: {size: 15, family: 'serif', weight: 500, text: 'odd'}}),
    element(13, {font: {size: 11, family: 'sans', weight: 600, text: 'floor'}}),
    element(14, {
      spacing: {'padding-top': 5, 'padding-bottom': 5, 'margin-left': -8, 'padding-left': 1},
      radii: {'top-left': 5, 'top-right': 3, 'bottom-left': 'pill'},
      borders: {top: 1, left: 3},
    }),
  ])
  const results = await runChecks(driver, subject, {checks: ['palette', 'type-scale', 'spacing']})
  const by = Object.fromEntries(results.map(result => [result.id, result]))
  assert.deepEqual(
    results.map(result => result.status),
    ['fail', 'fail', 'fail'],
  )
  const palette = by.palette.details.join('\n')
  assert.match(palette, /span\.part3 color is #3366cc in light, #3366cc in dark, not a theme color/u)
  assert.match(palette, /span\.part4 color is #888888 in light, #888888 in dark/u)
  assert.doesNotMatch(palette, /part[0-2]\b|part10/u)
  // Measured in diff mode at full and phone width, each in light and dark: reported once per element and value.
  assert.equal(by.palette.details.filter(line => line.includes('part3')).length, 1)
  const type = by['type-scale'].details.join('\n')
  assert.match(type, /span\.part11 \("tiny"\) is 10px, below the 11px floor/u)
  assert.match(type, /span\.part12 \("odd"\) is 15px, not on the type scale \(11, 12, 13, 14 px\)/u)
  assert.match(type, /span\.part12 \("odd"\) is set in serif/u)
  assert.match(type, /span\.part12 \("odd"\) has font-weight 500/u)
  assert.doesNotMatch(type, /part13|part[0-4] /u)
  const spacing = by.spacing.details.join('\n')
  assert.match(spacing, /span\.part14 padding-top, padding-bottom are 5px, off the space scale \(0, 1, 2, 4, 8 px\)/u)
  assert.match(spacing, /span\.part14 border-top-right-radius is 3px, not a radius token/u)
  assert.match(spacing, /span\.part14 border-left-width is 3px, not a border-width token/u)
  assert.doesNotMatch(spacing, /margin-left|padding-left|top-left|bottom-left|border-top-width/u)
})

test('stage-surface passes a field on the stage or transparent and names whatever paints a lighter page', async () => {
  const stage = {light: '#efeee9', dark: '#0b0b0d'}
  const fieldDriver = paint => {
    let colorMode = 'light'
    return {
      async load(_subject, options) {
        colorMode = options.colorMode ?? 'light'
        return {status: 'ready', capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff']}}
      },
      async measure(call) {
        if (call !== 'stageSurface') return undefined
        const surface = ['top left', 'top right', 'left side', 'right side'].map(where => ({where, at: '2, 2', ...paint(where, colorMode)}))
        return {stage: stage[colorMode], samples: surface}
      },
      sleep: () => Promise.resolve(),
    }
  }
  const onStage = fieldDriver((where, mode) =>
    where === 'top right' ? {color: 'transparent', element: 'nothing (the host frame)'} : {color: stage[mode], element: 'div.view'},
  )
  const [passing] = await runChecks(onStage, subject, {checks: ['stage-surface']})
  assert.equal(passing.status, 'pass')
  const onPage = fieldDriver((where, mode) =>
    where === 'left side'
      ? {color: mode === 'light' ? '#fbfaf8' : '#101012', element: 'div.fp-stage'}
      : {color: stage[mode], element: 'div.view'},
  )
  const [failing] = await runChecks(onPage, subject, {checks: ['stage-surface']})
  assert.equal(failing.status, 'fail')
  assert.equal(failing.details.length, 2)
  assert.match(
    failing.details[0],
    /In diff mode \(light\), the field at its left side \(2, 2\) is #fbfaf8, painted by div\.fp-stage, not the stage \(#efeee9\)/u,
  )
  assert.match(failing.details[1], /In diff mode \(dark\), .* is #101012/u)
})

test('stage-insets passes equal insets, names uneven ones and skips fitted drawings and stages without cards', async () => {
  const insetDriver = measured => ({
    load: async () => ({status: 'ready', capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff']}}),
    measure: async (call, _args) => (call === 'stageInsets' ? measured : undefined),
    sleep: () => Promise.resolve(),
  })
  const even = {cards: 1, first: 'div.panel', insets: {top: 12, right: 12, bottom: 12.4, left: 12}}
  const [passing] = await runChecks(insetDriver(even), subject, {checks: ['stage-insets']})
  assert.equal(passing.status, 'pass')
  const uneven = {cards: 2, first: 'section.group', insets: {top: 8, right: 12, bottom: 60, left: 12}}
  const [failing] = await runChecks(insetDriver(uneven), subject, {checks: ['stage-insets']})
  assert.equal(failing.status, 'fail')
  assert.equal(failing.details.length, 2)
  assert.match(
    failing.details[0],
    /^At full width, the cards on the stage \(section\.group and 1 more\) are 8px from the frame's top, 12px from its right, 60px from the content's end and 12px from its left/u,
  )
  assert.match(failing.details[1], /^At 390px/u)
  const [fitted] = await runChecks(insetDriver({cards: 0, fitted: 'div.canvas'}), subject, {checks: ['stage-insets']})
  assert.equal(fitted.status, 'skip')
  assert.match(fitted.details[0], /centres a fitted drawing \(div\.canvas\)/u)
  const overlaid = {cards: 1, first: 'div.panel', overlaid: 30, insets: {top: 30, right: 8, bottom: 8, left: 8}}
  const [clear] = await runChecks(insetDriver(overlaid), subject, {checks: ['stage-insets']})
  assert.equal(clear.status, 'pass')
  const under = {...overlaid, insets: {top: 8, right: 8, bottom: 8, left: 8}}
  const [covered] = await runChecks(insetDriver(under), subject, {checks: ['stage-insets']})
  assert.equal(covered.status, 'fail')
  assert.match(covered.details[0], /the host overlays the top 30px: stage-inset-top/u)
  const [bare] = await runChecks(insetDriver({cards: 0}), subject, {checks: ['stage-insets']})
  assert.equal(bare.status, 'skip')
})

test('every check is a look or a behavior check, and only the look checks pass a subtree off the design system by', () => {
  assert.deepEqual(Object.keys(checkGroups).toSorted(), [...allChecks].toSorted())
  for (const id of allChecks) assert.ok(['look', 'behavior'].includes(checkGroups[id]), `${id} has no group`)
  assert.deepEqual([...lookChecks, ...behaviorChecks].toSorted(), [...allChecks].toSorted())
})

test('a look check lists the subtrees off the design system it passed by, with their reasons; a behavior check does not', async () => {
  const driver = styledDriver(
    mode => [element(0, {colors: {color: mode === 'light' ? '#111111' : '#eeeeee'}}), element(1, {spacing: {'padding-top': 5}})],
    [
      {element: 'div.heatmap', reason: 'values are colored by magnitude'},
      {element: 'div.swatch', reason: ''},
    ],
  )
  const checks = ['palette', 'spacing', 'stage-insets']
  const results = await runChecks(driver, {mode: 'extraction', extraction: extraction(['a'])}, {checks})
  const by = Object.fromEntries(results.map(result => [result.id, result]))
  const listed = [
    'Exempt (data-projections-off-system): div.heatmap: values are colored by magnitude',
    'Exempt (data-projections-off-system): div.swatch: (no reason given)',
  ]
  // A look check that passes lists them; one that fails lists them after what it found, once each.
  assert.equal(by.palette.status, 'pass')
  assert.deepEqual(by.palette.details, listed)
  assert.equal(by.spacing.status, 'fail')
  assert.match(by.spacing.details[0], /span\.part1 padding-top is 5px, off the space scale/u)
  assert.deepEqual(by.spacing.details.slice(1), listed)
  assert.deepEqual(by['stage-insets'], {...by['stage-insets'], status: 'pass', details: []})
})

test('a summary the renderer sends must count what the documents have, per kind', async () => {
  const run = async summary => {
    const {driver} = fakeDriver(undefined)
    driver.state = () => ({selections: [], ...(summary ? {summary} : {})})
    const [result] = await runChecks(driver, subject, {checks: ['summary']})
    return result
  }
  const noun = {singular: 'item', plural: 'items'}
  assert.equal((await run(undefined)).status, 'skip')
  assert.equal((await run([{collection: 'entities', kind: 'item', noun, count: 2, added: 1}])).status, 'pass')
  const wrong = await run([
    {kind: 'item', noun, count: 3},
    {kind: 'ghost', noun: {singular: 'ghost', plural: 'ghosts'}, count: 1},
  ])
  assert.equal(wrong.status, 'fail')
  assert.match(wrong.details.join('\n'), /a total of 3 for "items" \(kind item\); the documents have 2/u)
  assert.match(wrong.details.join('\n'), /reports 0 added for "items" \(kind item\); the documents have 1/u)
  assert.match(wrong.details.join('\n'), /counts "ghosts" \(kind ghost\), which neither document has/u)
  const fact = {type: 'fact', id: 'new', noun: {singular: 'new item', plural: 'new items'}, count: 1}
  assert.equal(
    (
      await run([
        {...fact, ids: ['a']},
        {...fact, id: 'loose', count: 9},
      ])
    ).status,
    'pass',
  )
  const ghost = await run([{...fact, ids: ['a', 'ghost']}])
  assert.equal(ghost.status, 'fail')
  assert.match(ghost.details.join('\n'), /fact "new" names 1 item neither document has: ghost/u)
  // A fact's changes are part of what it counts.
  assert.equal((await run([{...fact, id: 'measure', count: 10, added: 4, removed: 6}])).status, 'pass')
  const over = await run([{...fact, count: 1, added: 2}])
  assert.equal(over.status, 'fail')
  assert.match(over.details.join('\n'), /fact "new" reports 2 added of a count of 1; what was added is part of the count/u)
})

test("one extraction's facts have no changes, and the summary is the same at every progress", async () => {
  const noun = {singular: 'rule', plural: 'rules'}
  const {driver} = fakeDriver(undefined)
  driver.state = () => ({selections: [], summary: [{type: 'fact', id: 'rules', noun, count: 1, added: 1}]})
  const [single] = await runChecks(driver, {mode: 'extraction', extraction: extraction(['a'])}, {checks: ['summary']})
  assert.equal(single.status, 'fail')
  assert.match(single.details.join('\n'), /fact "rules" reports added counts for one extraction, which has no changes/u)
  // A summary that follows the progress fails: the bar describes the whole comparison.
  const scrubbed = fakeDriver(undefined)
  let progress = 0
  const {seek} = scrubbed.driver
  scrubbed.driver.seek = async function (next) {
    progress = next
    return seek.call(this, next)
  }
  scrubbed.driver.state = () => ({selections: [], summary: [{type: 'fact', id: 'rules', noun, count: progress < 1 ? 0 : 1}]})
  const [moving] = await runChecks(scrubbed.driver, subject, {checks: ['summary']})
  assert.equal(moving.status, 'fail')
  assert.match(moving.details.join('\n'), /The summary changes while scrubbing/u)
})

test('frame-edges fails a rounded corner whose fill is painted over its edge, in either color mode, once', async () => {
  const frameDriver = covered => ({
    async load() {
      return {status: 'ready', steps: [], capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff']}}
    },
    async measure(call) {
      return call === 'frames' ? covered : undefined
    },
    sleep: () => Promise.resolve(),
  })
  const [passing] = await runChecks(frameDriver([]), subject, {checks: ['frame-edges']})
  assert.equal(passing.status, 'pass', passing.details.join('\n'))
  const [failing] = await runChecks(frameDriver([{element: 'div.stage', fill: 'p.note'}]), subject, {checks: ['frame-edges']})
  assert.equal(failing.status, 'fail')
  // The same finding in light and dark is one line.
  assert.deepEqual(failing.details, [
    "p.note fills a rounded corner of div.stage over its edge: draw the edge over it (the kit's `pk-frame`) (2 like it)",
  ])
  const [claimed] = await runChecks(frameDriver([{element: 'section.pk-group', rule: '.card::after { content }'}]), subject, {
    checks: ['frame-edges'],
  })
  assert.deepEqual(claimed.details, [
    '`.card::after { content }` draws in the `::after` of section.pk-group, a kit frame, which is its edge: draw it in an element of its own (2 like it)',
  ])
})

test('region-insets fails text of several lines against a change region, once per region kind and side', async () => {
  const insetDriver = flush => ({
    async load() {
      return {status: 'ready', steps: [], capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff']}}
    },
    async measure(call) {
      return call === 'insets' ? flush : undefined
    },
    sleep: () => Promise.resolve(),
  })
  const [passing] = await runChecks(insetDriver([]), subject, {checks: ['region-insets']})
  assert.equal(passing.status, 'pass', passing.details.join('\n'))
  const [failing] = await runChecks(
    insetDriver([
      {element: 'li.pk-relationship.pk-region[data-entity-id="a"]', side: 'left', gap: 3},
      {element: 'li.pk-relationship.pk-region[data-entity-id="b"]', side: 'left', gap: 3},
    ]),
    subject,
    {checks: ['region-insets']},
  )
  assert.equal(failing.status, 'fail')
  // Two regions alike, at full and phone width, are one line.
  assert.deepEqual(failing.details, [
    'In the diff, li.pk-relationship.pk-region[data-entity-id="a"]\'s lines of text are drawn 3px from its left edge: pad a region or row that holds several lines, or set its text as a label (the kit\'s `pk-label` and `RelationshipItem` do) (4 like it)',
  ])
})

test('label-centring fails a label off its centre, once per kind, saying which way', async () => {
  const labelDriver = labels => ({
    async load() {
      return {status: 'ready', steps: [], capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff']}}
    },
    async measure(call) {
      return call === 'labels' ? labels : undefined
    },
    sleep: () => Promise.resolve(),
  })
  const [passing] = await runChecks(labelDriver([]), subject, {checks: ['label-centring']})
  assert.equal(passing.status, 'pass', passing.details.join('\n'))
  const [failing] = await runChecks(
    labelDriver([
      {element: 'span.chip[data-entity-id="a"]', above: 4, below: 5},
      {element: 'span.chip[data-entity-id="b"]', above: 4.2, below: 5.1},
    ]),
    subject,
    {checks: ['label-centring']},
  )
  assert.equal(failing.status, 'fail')
  assert.deepEqual(failing.details, [
    'span.chip[data-entity-id="a"] sets its text 0.5px high of its centre (4px above the capitals, 5px below the baseline): put the text in the kit\'s `pk-label` (2 like it)',
  ])
  // Text in a `pk-label` already: the hint says what else sets it off.
  const [trimmed] = await runChecks(labelDriver([{element: 'li.row[data-entity-id="c"]', above: 6, below: 5, trimmed: true}]), subject, {
    checks: ['label-centring'],
  })
  assert.match(
    trimmed.details[0],
    /low of its centre .*: its text is in a \x60pk-label\x60 already, centred in the label's box: give the box equal room/u,
  )
})

test('centred-pixels fails a box centred off whole pixels, once per kind, naming its gaps', async () => {
  const pixelDriver = children => ({
    async load() {
      return {status: 'ready', steps: [], capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff']}}
    },
    async measure(call) {
      return call === 'pixels' ? children : undefined
    },
    sleep: () => Promise.resolve(),
  })
  const [passing] = await runChecks(pixelDriver([]), subject, {checks: ['centred-pixels']})
  assert.equal(passing.status, 'pass', passing.details.join('\n'))
  const off = (id, before, after) => ({
    element: `span.pk-icon[data-entity-id="${id}"]`,
    holder: 'header.band',
    axis: 'vertical',
    before,
    after,
  })
  const [failing] = await runChecks(pixelDriver([off('a', 11.5, 11.5), off('b', 9.5, 9.5)]), subject, {checks: ['centred-pixels']})
  assert.equal(failing.status, 'fail')
  assert.deepEqual(failing.details, [
    'span.pk-icon[data-entity-id="a"] sits 11.5px above and 11.5px below in header.band: centre it on whole pixels, in whole, even room (the kit\'s `pk-label` and even icons) (2 like it)',
  ])
})

test('text-breaks allows a break before an opening bracket, never inside one or a name', async () => {
  const {breaksWord} = await import('../dist/src/measure/text-breaks.js')
  // categorize|(transactions): before the bracket that opens the arguments.
  assert.equal(breaksWord('e', '(', 't', 'z'), false)
  // categorize(|transactions) and categorize(transactions|): inside the brackets.
  assert.equal(breaksWord('(', 't', 'r', 'e'), true)
  assert.equal(breaksWord('s', ')', '', 'n'), true)
  // categ|orize: inside the name.
  assert.equal(breaksWord('g', 'o', 'r', 'e'), true)
  // Base64|Encoder: after a digit, a capital a lowercase letter follows starts a word; "4C8|P" and "4|C8P" are inside one
  // code.
  assert.equal(breaksWord('4', 'E', 'n', '6'), false)
  assert.equal(breaksWord('8', 'P', ' ', 'C'), true)
  assert.equal(breaksWord('4', 'C', '8', '"'), true)
  // '3.|11': after the dot inside a version; Foo.|Bar, after a dot between words, is fine.
  assert.equal(breaksWord('.', '1', '1', '3'), true)
  assert.equal(breaksWord('.', 'B', 'a', 'o'), false)
})

test('text-breaks, kind-lines and label-lines read every view, counting like findings once', async () => {
  const loads = []
  const textDriver = (breaks, cuts, labels = []) => ({
    async load(_subject, options) {
      loads.push(options)
      return {status: 'ready', steps: [], capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff', 'animated']}}
    },
    async measure(call) {
      return call === 'textBreaks' ? breaks : call === 'kindLines' ? cuts : call === 'labelLines' ? labels : undefined
    },
    sleep: () => Promise.resolve(),
  })
  const [clean] = await runChecks(textDriver([], []), subject, {checks: ['text-breaks']})
  assert.equal(clean.status, 'pass', clean.details.join('\n'))
  // The diff and phone width, then both ends of the animation.
  assert.deepEqual(
    loads.slice(1).map(options => [options.comparisonMode, options.width, options.progress]),
    [
      ['diff', undefined, 1],
      ['diff', 390, 1],
      ['animated', undefined, 0],
      ['animated', undefined, 1],
    ],
  )
  const broken = {element: 'g.graph-node[data-entity-id="a"]', text: 'OrderFulfil|lmentService'}
  const [breaks] = await runChecks(textDriver([broken], []), subject, {checks: ['text-breaks']})
  assert.equal(breaks.status, 'fail')
  assert.equal(breaks.details.length, 1)
  assert.match(
    breaks.details[0],
    /^In the diff: g\.graph-node\[data-entity-id="a"\] breaks a line inside a word, at "OrderFulfil\|lmentService".*\(4 like it\)$/u,
  )
  const [cuts] = await runChecks(
    textDriver(
      [],
      [
        {element: 'g.graph-node[data-entity-id="a"]', kind: '…dency', cut: 'start'},
        {element: 'g.graph-node[data-entity-id="b"]', kind: 'Depend…', cut: 'before-note', note: 'Inferred'},
      ],
    ),
    subject,
    {checks: ['kind-lines']},
  )
  assert.equal(cuts.status, 'fail')
  assert.match(cuts.details[0], /cuts its kind at its start \("…dency"\)/u)
  assert.match(cuts.details[1], /cuts its kind \("Depend…"\) while its note \("Inferred"\) still shows/u)
  const [labels] = await runChecks(
    textDriver(
      [],
      [],
      [{element: 'li[data-entity-id="event"]', label: 'handled by', value: 'OrderCancelled DomainEventHandler', offset: -39}],
    ),
    subject,
    {checks: ['label-lines']},
  )
  assert.equal(labels.status, 'fail')
  assert.match(labels.details[0], /draws the name "handled by" 39px below the first line of its value "OrderCancelled DomainEventHandler"/u)
})

test("wrap-before-cut's break opportunities are the kit's, and a middle cut is read on both sides", async () => {
  const {breakOpportunities, couldWrap, hashCut} = await import('../dist/src/measure/text-cuts/shared.js')
  // As the kit's `textBreaks` (its wrap tests): an acronym's end and a word after digits, no break inside a version's
  // number or before a closing bracket.
  assert.deepEqual(breakOpportunities('HTTPServer'), [4])
  assert.deepEqual(breakOpportunities('Base64Encoder'), [6])
  assert.deepEqual(breakOpportunities('v2Beta'), [2])
  assert.deepEqual(breakOpportunities('IClock'), [])
  assert.deepEqual(breakOpportunities("'3.11'"), [])
  assert.deepEqual(breakOpportunities('f(a_)'), [1])
  // None inside an opaque hash, though it mixes cases (the kit's hash rule); a short run is a camelCase word.
  assert.deepEqual(breakOpportunities('aAbB'.repeat(16)), [])
  assert.deepEqual(breakOpportunities(`digest: ${'aAbB'.repeat(16)}`), [8])
  assert.deepEqual(breakOpportunities('aAbB'), [1, 3])
  // A middle cut (`cutKeepingEnd`) could wrap where its end could, though its start is one word.
  assert.equal(couldWrap('Refresh…missing episodes'), true)
  assert.equal(couldWrap('Supercalifragilistic…'), false)
  // A hash cut at its stable start (the kit's hash rule, in SVG) is cut on purpose, though its first digits in mixed
  // case read as a camelCase name; so is one in brackets. A shorter or longer cut, or one in a word, is not.
  const shown = 'aAbB'.repeat(3)
  assert.equal(hashCut(`${shown}…`), true)
  assert.equal(hashCut(`[${shown}…`), true)
  assert.equal(hashCut('aAbB…'), false)
  assert.equal(hashCut(`${shown}aA…`), false)
  assert.equal(hashCut(`x${shown}…`), false)
})

test('wrap-before-cut reads every view and says how to wrap a cut title', async () => {
  const cutDriver = cuts => ({
    async load() {
      return {status: 'ready', steps: [], capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff', 'animated']}}
    },
    async measure(call) {
      return call === 'textCuts' ? cuts : undefined
    },
    sleep: () => Promise.resolve(),
  })
  const [clean] = await runChecks(cutDriver([]), subject, {checks: ['wrap-before-cut']})
  assert.equal(clean.status, 'pass', clean.details.join('\n'))
  const [cut] = await runChecks(
    cutDriver([
      {element: 'g.graph-node[data-entity-id="refresh"]', text: 'Refresh upcoming and miss…', lines: 1},
      {element: 'g.graph-node[data-entity-id="db"]', text: 'Optimize the…', lines: 2},
    ]),
    subject,
    {checks: ['wrap-before-cut']},
  )
  assert.equal(cut.status, 'fail')
  assert.match(
    cut.details[0],
    /^In the diff: g\.graph-node\[data-entity-id="refresh"\] cuts "Refresh upcoming and miss…" on one line, though it could wrap between its words/u,
  )
  assert.match(cut.details[1], /cuts "Optimize the…" on its 2 lines, though it could wrap onto 3/u)
})

test("subject-icons reads every view, and the probe's subjects are the SDK's", async () => {
  const {subjectIcons} = await import('../dist/src/measure/subject-icons.js')
  const {subjectIconNames} = await import('@githubnext/projections-renderer-sdk/protocol')
  assert.deepEqual(subjectIcons, [...subjectIconNames])
  const iconDriver = placements => ({
    async load() {
      return {status: 'ready', steps: [], capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff', 'animated']}}
    },
    async measure(call) {
      return call === 'subjectIcons' ? placements : undefined
    },
    sleep: () => Promise.resolve(),
  })
  const [clean] = await runChecks(iconDriver([]), subject, {checks: ['subject-icons']})
  assert.equal(clean.status, 'pass', clean.details.join('\n'))
  const [misplaced] = await runChecks(
    iconDriver([
      {element: 'li.pk-entity-card[data-entity-id="a"]', icon: 'job', problem: 'exposed'},
      {element: 'li.pk-entity-card[data-entity-id="b"]', icon: 'package', problem: 'wordless'},
      {element: 'tr.row[data-entity-id="c"]', icon: 'table', problem: 'row'},
    ]),
    subject,
    {checks: ['subject-icons']},
  )
  assert.equal(misplaced.status, 'fail')
  assert.match(misplaced.details[0], /shows the job icon to assistive technology: mark it aria-hidden="true"/u)
  assert.match(misplaced.details[1], /shows the package icon with no word beside it/u)
  assert.match(misplaced.details[2], /shows the table icon in a row, cell, chip, value or status/u)
})

test('status-glyphs reads a text glyph as a status only where it says one: before a status word, or alone where a change is marked', async () => {
  const {statusGlyphProblem} = await import('../dist/src/measure/status-glyphs.js')
  // A glyph before a status word, anywhere, its word in the same run or not.
  for (const text of ['− Removed', '~ Modified', '+Added', '→ Renamed', '−/+ Replaced']) {
    assert.equal(statusGlyphProblem(text, false), 'before-word', text)
  }
  // Where a change is marked: a sign alone, a sign before what changed, a tilde before a count.
  for (const text of ['+', ' − ', '~', '-', '±', '−/+']) assert.equal(statusGlyphProblem(text, true), 'alone', text)
  assert.equal(statusGlyphProblem('+ lodash', true), 'before-value')
  assert.equal(statusGlyphProblem('~3', true), 'count')
  // Quantities and transitions state the change, and a lone glyph outside a change is the document's own text.
  for (const text of ['+9 lines', '−340 B', '+3', '77 → 158 lines', '→', 'Removed', 'a-b', '-v']) {
    assert.equal(statusGlyphProblem(text, true), undefined, text)
  }
  for (const text of ['-', '~', '+ lodash', '~3']) assert.equal(statusGlyphProblem(text, false), undefined, text)
})

test('status-glyphs fails a status drawn as a text glyph in the diff and the animation, and skips an extraction', async () => {
  const loads = []
  const glyphDriver = (found, comparisonModes = ['diff', 'animated']) => ({
    async load(_subject, options) {
      loads.push(options.comparisonMode ?? options.pane ?? 'extraction')
      return {status: 'ready', steps: [0.4], capabilities: {changeHighlighting: 'supported', comparisonModes}}
    },
    async seek(progress, options) {
      loads.push(`seek ${progress} ${options.highlighting}`)
      return {status: 'ready', steps: [0.4]}
    },
    async measure(call) {
      return call === 'statusGlyphs' ? found : undefined
    },
    sleep: () => Promise.resolve(),
  })
  const [clean] = await runChecks(glyphDriver([]), subject, {checks: ['status-glyphs']})
  assert.equal(clean.status, 'pass', clean.details.join('\n'))
  assert.ok(loads.includes('diff') && loads.includes('animated') && loads.includes('seek 0.4 1'), loads.join(', '))
  const [failing] = await runChecks(
    glyphDriver([
      {element: 'span.pk-status-part in li.card[data-entity-id="a"]', text: '− Removed', problem: 'before-word'},
      {element: 'span.sign in li.card[data-entity-id="a"]', text: '+', problem: 'alone'},
      {element: 'span.sign in li.card[data-entity-id="b"]', text: '+', problem: 'alone'},
      {element: 'span.pk-icon in li.card[data-entity-id="a"]', text: 'added', problem: 'filled-mark'},
    ]),
    subject,
    {checks: ['status-glyphs']},
  )
  assert.equal(failing.status, 'fail')
  assert.match(
    failing.details[0],
    /^In the diff, span\.pk-status-part in li\.card\[data-entity-id="a"\] shows "− Removed": .*removed was removed/u,
  )
  // Like glyphs in like elements are named once, counted over every view (two items, in the diff and the animation).
  assert.equal(failing.details.length, 3)
  assert.match(failing.details[1], /shows "\+": .*bare variant.*\(4 like it\)$/u)
  // A change icon drawn filled where it marks what changed: its bare glyph belongs there.
  assert.match(failing.details[2], /shows the added icon filled: .*draw its bare variant/u)
  loads.length = 0
  const [panes] = await runChecks(glyphDriver([], ['side-by-side']), subject, {checks: ['status-glyphs']})
  assert.equal(panes.status, 'pass')
  assert.ok(loads.includes('before') && loads.includes('after'), loads.join(', '))
  const [single] = await runChecks(glyphDriver([]), {mode: 'extraction', extraction: subject.after}, {checks: ['status-glyphs']})
  assert.equal(single.status, 'skip')
})

test('nested-accents fails a change hue drawn on another, and lets a hue sit on its own tint', async () => {
  const paint = (painted, family, property, entity) => ({element: painted, family, property, ...(entity ? {entity} : {})})
  const accentDriver = nestings => ({
    async load() {
      return {status: 'ready', steps: [], capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff']}}
    },
    async measure(call) {
      return call === 'accents' ? nestings : undefined
    },
    sleep: () => Promise.resolve(),
  })
  const card = paint('li.card[data-entity-id="a"]', 'modified', 'background-color', 'a')
  const own = [
    // Its status word and icon in its own hue, and another item's mark in that hue: a hue on its own tint.
    {outer: card, inner: paint('span.status', 'modified', 'color', 'a')},
    {outer: card, inner: paint('span.icon', 'modified', 'background-color', 'a')},
    {outer: card, inner: paint('span.name', 'modified', 'color', 'b')},
  ]
  const [passing] = await runChecks(accentDriver(own), subject, {checks: ['nested-accents']})
  assert.equal(passing.status, 'pass', passing.details.join('\n'))
  const [failing] = await runChecks(
    accentDriver([
      ...own,
      {outer: card, inner: paint('ins.pill', 'added', 'background-color', 'a')},
      {outer: card, inner: paint('del.pill', 'removed', 'color')},
      {outer: card, inner: paint('span.renamed', 'moved', 'color', 'a')},
    ]),
    subject,
    {checks: ['nested-accents']},
  )
  assert.equal(failing.status, 'fail')
  assert.deepEqual(failing.details, [
    'In the diff: ins.pill (added background-color) is drawn on li.card[data-entity-id="a"] (modified background-color)',
    'In the diff: del.pill (removed color) is drawn on li.card[data-entity-id="a"] (modified background-color)',
    'In the diff: span.renamed (moved color) is drawn on li.card[data-entity-id="a"] (modified background-color)',
  ])
})

test('link-routes reports a link drawn across cards, and skips a renderer that routes none', async () => {
  const routesDriver = measurement => ({
    async load() {
      return {status: 'ready', steps: [], capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff']}}
    },
    async measure(call) {
      return call === 'routes' ? measurement : undefined
    },
    sleep: () => Promise.resolve(),
  })
  const [clear] = await runChecks(routesDriver({count: 3, crossing: []}), subject, {checks: ['link-routes']})
  assert.equal(clear.status, 'pass', clear.details.join('\n'))
  const [crossing] = await runChecks(routesDriver({count: 3, crossing: [{id: 'orders->payments', crosses: ['cache', 'audit']}]}), subject, {
    checks: ['link-routes'],
  })
  assert.equal(crossing.status, 'fail')
  assert.match(crossing.details[0], /^In the diff, no route around the cards exists for orders->payments: it is drawn across cache, audit/u)
  const [none] = await runChecks(routesDriver({count: 0, crossing: []}), subject, {checks: ['link-routes']})
  assert.equal(none.status, 'skip')
  // A probe without the routes call skips, rather than failing the run.
  const [unmeasured] = await runChecks(routesDriver(undefined), subject, {checks: ['link-routes']})
  assert.equal(unmeasured.status, 'skip')
  assert.match(unmeasured.details.join('\n'), /doesn't measure link routes/u)
})

test('link-craft reports links that crowd their arrowheads or the boundaries round cards', async () => {
  const routesDriver = measurement => ({
    async load() {
      return {status: 'ready', steps: [], capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff']}}
    },
    async measure(call) {
      return call === 'routes' ? measurement : undefined
    },
    sleep: () => Promise.resolve(),
  })
  const [clear] = await runChecks(routesDriver({count: 2, crossing: [], craft: []}), subject, {checks: ['link-craft']})
  assert.equal(clear.status, 'pass', clear.details.join('\n'))
  const craft = [
    {id: 'app->contracts', approach: 3.5, crowded: ['providers'], along: [{boundary: 'app', length: 140}]},
    {id: 'ext->model', headings: ['runtime'], through: ['runtime'], corners: ['foundations']},
  ]
  const [crowded] = await runChecks(routesDriver({count: 2, crossing: [], craft}), subject, {checks: ['link-craft']})
  assert.equal(crowded.status, 'fail')
  const lines = crowded.details.filter(line => line.startsWith('In the diff'))
  assert.deepEqual(
    lines.map(line => line.split(':')[0]),
    [
      'In the diff, app->contracts bends 3.5px behind its arrowhead',
      'In the diff, app->contracts crosses the outline of providers less than 8px behind its arrowhead',
      'In the diff, app->contracts runs along the outline of app for 140px (more than 12px)',
      'In the diff, ext->model crosses the outline of foundations within 12px of a corner',
      'In the diff, ext->model crosses the heading of runtime',
      'In the diff, ext->model passes through runtime, which holds neither of its ends',
    ],
  )
  const [none] = await runChecks(routesDriver({count: 0, crossing: []}), subject, {checks: ['link-craft']})
  assert.equal(none.status, 'skip')
  // A probe that measures routes but not how they meet boundaries skips, rather than passing what it never measured.
  const [unmeasured] = await runChecks(routesDriver({count: 2, crossing: []}), subject, {checks: ['link-craft']})
  assert.equal(unmeasured.status, 'skip')
})

test('link-craft reads the routes link-routes measured in the same views, without loading or measuring them again', async () => {
  const counting = () => {
    const calls = {load: 0, routes: 0}
    const driver = {
      async load() {
        calls.load++
        return {status: 'ready', steps: [], capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff', 'animated']}}
      },
      async measure(call) {
        if (call === 'routes') calls.routes++
        return call === 'routes' ? {count: 1, crossing: [], craft: [{id: 'a->b', approach: 2}]} : undefined
      },
      sleep: () => Promise.resolve(),
    }
    return {calls, driver}
  }
  const alone = counting()
  await runChecks(alone.driver, subject, {checks: ['link-routes']})
  const both = counting()
  const [routes, craft] = await runChecks(both.driver, subject, {checks: ['link-routes', 'link-craft']})
  assert.equal(routes.status, 'pass')
  assert.equal(craft.status, 'fail')
  assert.deepEqual(both.calls, alone.calls)
})

test('read-only presents the subject where nothing can be selected, and reports select controls that take focus', async () => {
  const loads = []
  const readOnlyDriver = controls => ({
    async load(_subject, options) {
      loads.push(options)
      return {status: 'ready', steps: [], capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff']}}
    },
    async measure(call) {
      if (call === 'entities') return ['a']
      return call === 'selectControls' ? controls : undefined
    },
    sleep: () => Promise.resolve(),
  })
  const [clear] = await runChecks(readOnlyDriver([]), subject, {checks: ['read-only']})
  assert.equal(clear.status, 'pass', clear.details.join('\n'))
  assert.ok(loads.slice(1).every(options => options.selectable === false))
  const [focusable] = await runChecks(readOnlyDriver(['button.row[data-entity-id="a"] "a"']), subject, {checks: ['read-only']})
  assert.equal(focusable.status, 'fail')
  assert.match(focusable.details[0], /^The control button\.row\[data-entity-id="a"\] "a" takes keyboard focus/u)
})

test('nested-accents measures the animation in animated mode, after the diff', async () => {
  const calls = []
  const driver = {
    async load(_subject, options) {
      calls.push(`load ${options.comparisonMode ?? 'default'} ${options.progress}`)
      return {
        status: 'ready',
        steps: [0.5, 0.75, 1],
        capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff', 'animated']},
      }
    },
    async seek(progress) {
      calls.push(`seek ${progress}`)
      return {status: 'ready', steps: []}
    },
    async measure(call) {
      return call === 'accents' ? [] : undefined
    },
    sleep: () => Promise.resolve(),
  }
  const [result] = await runChecks(driver, subject, {checks: ['nested-accents']})
  assert.equal(result.status, 'pass')
  // The diff is measured first; the animation's first step is loaded in animated mode again, the next sought.
  assert.deepEqual(calls.slice(1), ['load animated 0', 'load diff 1', 'load animated 0.5', 'seek 0.75'])
})

test('a stage request the page never answers fails, naming it, the scenario and what the stage last said', async () => {
  const record = new StageRecord()
  record.scenario = 'graph/npm-express-5'
  const state = {status: 'ready', bundle: 'graph', comparisonMode: 'diff', progress: 1, rendered: 1, height: 1217, errors: []}
  assert.equal(await bounded(record, 'state', Promise.resolve(state), 1000), state)
  await assert.rejects(
    bounded(record, 'measure(settle)', new Promise(noop), 50),
    error =>
      /didn't answer measure\(settle\) for graph\/npm-express-5 within 0\.05 s/u.test(error.message) &&
      /status ready, renderer graph, diff, progress 1, painted 1, asked for 1217px; it last answered state/u.test(error.message),
  )
})

test('an unanswered stage request says what the page and its renderer frame are doing then', async () => {
  const record = new StageRecord()
  await assert.rejects(
    bounded(record, 'seek(0.72)', new Promise(noop), 50, async () => 'the stage page paints'),
    error => /didn't answer seek\(0\.72\) within 0\.05 s: .* Now: the stage page paints\.$/u.test(error.message),
  )
  await assert.rejects(
    bounded(record, 'seek(0.72)', new Promise(noop), 50, async () => {
      throw new Error('page closed')
    }),
    error => /Asking the page what it is doing failed: Error: page closed\.$/u.test(error.message),
  )
  // A request answered while the page is being asked still failed: it timed out first.
  let answer
  const late = new Promise(resolve => {
    answer = resolve
  })
  await assert.rejects(
    bounded(record, 'seek(0.72)', late, 50, async () => {
      answer({status: 'ready', progress: 0.72, errors: []})
      await new Promise(resolve => {
        setTimeout(resolve, 20)
      })
      return 'the stage page paints'
    }),
    error => /didn't answer seek\(0\.72\) within 0\.05 s: .* Now: the stage page paints\.$/u.test(error.message),
  )
})

test('stage liveness tells a progress the renderer never applied from a page that stopped running', async () => {
  // A page whose answers are `host` and `frame`, each a value, or undefined for one that never comes.
  const page = (host, frame) => ({
    evaluate: async () => host ?? new Promise(noop),
    frameLocator: () => ({locator: () => ({evaluate: async () => (frame === undefined ? new Promise(noop) : frame)})}),
  })
  assert.equal(
    await stageLiveness(page({progress: 0.72, rendered: 0.73}, '0.73'), 20),
    "the stage page paints, at progress 0.72, its renderer having acknowledged 0.73; its renderer's frame paints, showing progress 0.73",
  )
  assert.equal(
    await stageLiveness(page(undefined, undefined), 20),
    "the stage page ran no animation frame within 0.02 s; its renderer's frame ran no animation frame within 0.02 s",
  )
  const closed = {
    evaluate: async () => {
      throw new Error('Target page, context or browser has been closed')
    },
    frameLocator: () => ({locator: () => ({evaluate: async () => null})}),
  }
  assert.equal(
    await stageLiveness(closed, 20),
    "the stage page couldn't be asked (Target page, context or browser has been closed); its renderer's frame paints, showing no progress",
  )
})

/** A page that emits Playwright's frame events, in an engine named `engine`. */
function fakePage(engine) {
  const listeners = {frameattached: [], framenavigated: []}
  const main = {name: 'main'}
  return {
    main,
    on: (event, listener) => listeners[event].push(listener),
    mainFrame: () => main,
    context: () => ({browser: () => ({browserType: () => ({name: () => engine})})}),
    emit: (event, frame) => listeners[event].forEach(listener => listener(frame)),
  }
}

test('a WebKit stage page starts over once it has started framesPerStagePage frames since it navigated', async () => {
  const {framesPerStagePage, framesSinceNavigation, stageNeedsFreshPage} = await import('../dist/playwright/frames.js')
  const webkit = fakePage('webkit')
  assert.equal(framesSinceNavigation(webkit), 0)
  for (let index = 0; index < framesPerStagePage - 1; index++) webkit.emit('frameattached', {})
  // A renderer frame navigating (to its opened document) is not the page navigating.
  webkit.emit('framenavigated', {})
  assert.equal(stageNeedsFreshPage(webkit), false)
  webkit.emit('frameattached', {})
  assert.equal(stageNeedsFreshPage(webkit), true)
  webkit.emit('framenavigated', webkit.main)
  assert.equal(framesSinceNavigation(webkit), 0)
  assert.equal(stageNeedsFreshPage(webkit), false)
  // Between check batches, any frame is one too many.
  assert.equal(stageNeedsFreshPage(webkit, 1), false)
  webkit.emit('frameattached', {})
  assert.equal(stageNeedsFreshPage(webkit, 1), true)

  const chromium = fakePage('chromium')
  framesSinceNavigation(chromium)
  for (let index = 0; index < framesPerStagePage * 4; index++) chromium.emit('frameattached', {})
  assert.equal(stageNeedsFreshPage(chromium), false)
})

test('a paint difference names the part only one side draws, when the parts they share agree', async () => {
  const {difference} = await import('../dist/src/checks/comparison/support.js')
  const sample = paint => ({key: 'a', id: 'a', box: [0, 0, 10, 10], opacity: 1, paint, text: 'a', parts: [], categories: {}})
  // measure/paint.ts's 18 properties, then the alpha.
  const part = (tag, background) => `${tag}:rgb(0, 0, 0)|${background}|${Array.from({length: 16}, () => 'none').join('|')}|1.00`
  const card = part('DIV', 'rgb(255, 255, 255)')
  const room = part('SPAN', 'rgb(9, 105, 218)')
  assert.equal(
    difference(sample(card), sample(`${card};${room}`)),
    'its paint changes: it draws 2 painted parts instead of 1, adding span 1 (color: rgb(0, 0, 0), background-color: rgb(9, 105, 218), opacity: 1.00)',
  )
  assert.match(difference(sample(`${card};${room}`), sample(card)), /instead of 2, dropping span 1 \(/u)
  assert.equal(
    difference(sample(card), sample(part('DIV', 'rgb(1, 1, 1)'))),
    'its paint changes (div 0: background-color: rgb(255, 255, 255) → rgb(1, 1, 1))',
  )
})

test('stage-overflow measures each stage width, in the diff and through the animation; phone-overflow only the phone', async () => {
  const overflow = load =>
    load.width === 748
      ? {scrollWidth: 812, clientWidth: 748, offenders: ['div.cards']}
      : {scrollWidth: 300, clientWidth: 300, offenders: []}
  const {driver, loads} = fakeDriver(['diff', 'animated'], {overflow})
  const [stage, phone] = await runChecks(driver, subject, {checks: ['stage-overflow', 'phone-overflow']})
  assert.equal(phone.status, 'pass')
  assert.equal(stage.status, 'fail')
  assert.equal(stage.details.length, 4)
  assert.match(stage.details[0], /^At the diff and 748px, the document is 812px wide for a 748px viewport: div\.cards\.$/u)
  assert.ok(stage.details.every(detail => detail.includes('748px')))
  assert.deepEqual([...new Set(loads.map(load => load.width).filter(width => width !== undefined))], [1280, 748, 390])
  const [narrow] = await runChecks(fakeDriver(['diff'], {overflow}).driver, subject, {checks: ['stage-overflow'], stageWidths: [1000]})
  assert.equal(narrow.status, 'pass')
})

test('stage-overflow measures the held panes of a renderer without an animation; phone-overflow keeps its progresses', async () => {
  const overflow = load =>
    load.pane === 'after' && load.width === 1280
      ? {scrollWidth: 1400, clientWidth: 1280, offenders: ['table.wide']}
      : {scrollWidth: 300, clientWidth: 300, offenders: []}
  const {driver, loads} = fakeDriver(['side-by-side', 'diff'], {overflow})
  const [stage, phone] = await runChecks(driver, subject, {checks: ['stage-overflow', 'phone-overflow']})
  assert.equal(stage.status, 'fail')
  assert.deepEqual(stage.details, ['At the held After pane and 1280px, the document is 1400px wide for a 1280px viewport: table.wide.'])
  assert.ok(loads.some(load => load.pane === 'before' && load.highlighting === 1 && load.comparisonMode === 'side-by-side'))
  assert.equal(phone.status, 'pass')
  assert.ok(!loads.some(load => load.width === 390 && load.pane !== undefined))
})

test('runChecks names the checks when asked for one that does not exist', async () => {
  await assert.rejects(
    runChecks({}, {mode: 'extraction'}, {checks: ['opens-fitted', 'no-such-check']}),
    /No renderer check is named no-such-check; the checks are neutral-endpoints, /u,
  )
})

test('status-text fails a row in view whose status words are drawn out of view', async () => {
  const textDriver = texts => ({
    async load() {
      return {status: 'ready', steps: [], capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff']}}
    },
    async measure(call) {
      return call === 'statusText' ? texts : undefined
    },
    sleep: () => Promise.resolve(),
  })
  // A table whose long cell pushed its Change column past the frame: the row says Added only past the edge.
  const [pushed] = await runChecks(textDriver([{id: 'a', text: 'a Added', outOfView: ['Added']}]), subject, {checks: ['status-text']})
  assert.equal(pushed.status, 'fail')
  assert.match(pushed.details[0], /^In the diff, the added "a" is in view but its status \("Added"\) is drawn out of view/u)
  const [shown] = await runChecks(textDriver([{id: 'a', text: 'a Added'}]), subject, {checks: ['status-text']})
  assert.equal(shown.status, 'pass', shown.details.join('\n'))
  // A renderer's own word for a status counts in a status part it marks; unmarked, a word that isn't English doesn't.
  const [marked] = await runChecks(textDriver([{id: 'a', text: 'a Añadido', marked: ['Añadido']}]), subject, {checks: ['status-text']})
  assert.equal(marked.status, 'pass', marked.details.join('\n'))
  const [unmarked] = await runChecks(textDriver([{id: 'a', text: 'a Añadido'}]), subject, {checks: ['status-text']})
  assert.equal(unmarked.status, 'fail')
})

test('status-text expects status after a step only from what that step changes, not the ends of its relationships', async () => {
  // The scaffold's split scenario (`projections init --renderer custom`), with the steps the default comparator gives
  // it: removing checkout's call to billing touches checkout, whose own change (its owner) comes in step 2.
  const service = (id, data) => ({id, kind: 'service', label: id, ...(data ? {data} : {})})
  const calls = (from, to) => ({id: `calls:${from}->${to}`, kind: 'calls', from: `service:${from}`, to: `service:${to}`})
  const change = (id, collection, status) => ({
    id,
    collection,
    before: status === 'added' ? [] : [id],
    after: status === 'removed' ? [] : [id],
    status,
    correspondence: status === 'modified' ? 'exact' : 'none',
  })
  const split = {
    mode: 'comparison',
    before: {
      protocolVersion: 0,
      schema: 'graph/v0',
      entities: [service('service:checkout', {owner: 'web'}), service('service:billing'), service('service:orders')],
      relationships: [calls('checkout', 'billing'), calls('checkout', 'orders')],
    },
    after: {
      protocolVersion: 0,
      schema: 'graph/v0',
      entities: [service('service:checkout', {owner: 'payments'}), service('service:orders'), service('service:payments')],
      relationships: [calls('checkout', 'orders'), calls('checkout', 'payments')],
    },
    comparison: {
      protocolVersion: 0,
      changes: [
        change('service:billing', 'entities', 'removed'),
        change('service:checkout', 'entities', 'modified'),
        change('service:payments', 'entities', 'added'),
        change('calls:checkout->billing', 'relationships', 'removed'),
        change('calls:checkout->payments', 'relationships', 'added'),
      ],
      steps: [
        {changes: ['service:billing', 'calls:checkout->billing']},
        {changes: ['service:checkout']},
        {changes: ['service:payments', 'calls:checkout->payments']},
      ],
    },
  }
  // A table, as the kit's DataTable draws it: every row always, each stating its status once its own step has played.
  const stepOf = {'service:billing': 0, 'service:checkout': 1, 'service:payments': 2}
  const words = {'service:billing': 'Removed', 'service:checkout': 'Modified', 'service:payments': 'Added'}
  let progress = 0
  const table = {
    async load(_subject, options) {
      progress = options.progress
      return {status: 'ready', steps: [0.25, 0.5, 0.75, 1], capabilities: {changeHighlighting: 'supported', comparisonModes: ['animated']}}
    },
    async seek(next) {
      progress = next
      return {status: 'ready', steps: [0.25, 0.5, 0.75, 1]}
    },
    async measure(call) {
      if (call !== 'statusText') return undefined
      const played = Math.round(progress / 0.25) - 1
      return ['service:billing', 'service:checkout', 'service:orders', 'service:payments'].map(id => ({
        id,
        text: stepOf[id] !== undefined && stepOf[id] <= played ? `${id} ${words[id]}` : id,
      }))
    },
    sleep: () => Promise.resolve(),
  }
  const [result] = await runChecks(table, split, {checks: ['status-text']})
  assert.equal(result.status, 'pass', result.details.join('\n'))
})

test('changes-shown fails a modified item drawn without what changed, and passes by what no one reads', async () => {
  const entity = (id, data, label = id) => ({id, kind: 'job', label, data})
  const modified = id => ({id, collection: 'entities', before: [id], after: [id], status: 'modified', correspondence: 'exact'})
  const changes = {
    mode: 'comparison',
    before: {
      protocolVersion: 0,
      schema: 'graph/v0',
      entities: [
        entity('test', {timeout: 30}),
        entity('lint', {line: 4}),
        entity('pinned', {version: '1.2'}),
        entity('timed', {metrics: {duration: 10, count: 1}}),
        entity('steady', {metrics: {duration: 10, count: 1}}),
        entity('folded', {version: '1.0'}),
        entity('banded', {version: '1.0'}),
      ],
      relationships: [],
    },
    after: {
      protocolVersion: 0,
      schema: 'graph/v0',
      entities: [
        entity('test', {timeout: 60}),
        entity('lint', {line: 9}),
        entity('pinned', {version: '1.3'}),
        entity('timed', {metrics: {duration: 11, count: 2}}),
        entity('steady', {metrics: {duration: 12, count: 3}}),
        entity('folded', {version: '2.0'}),
        entity('banded', {version: '2.0'}),
      ],
      relationships: [],
    },
    comparison: {
      protocolVersion: 0,
      changes: [
        modified('test'),
        // A difference within its tolerance isn't a change a person reads.
        {...modified('lint'), varied: [{path: '/data/line', within: true}]},
        modified('pinned'),
        // A tolerated leaf doesn't excuse another that changed beyond it.
        {...modified('timed'), varied: [{path: '/data/metrics/duration', within: true}]},
        // A judgment on the whole object covers its leaves.
        {...modified('steady'), varied: [{path: '/data/metrics', within: true}]},
        // Drawn only in another item's card (a dependency folded into its dependent), or in a fold of its own.
        modified('folded'),
        modified('banded'),
      ],
      steps: [{changes: ['test', 'lint', 'pinned', 'timed', 'steady', 'folded', 'banded']}],
    },
  }
  const asked = []
  const shownDriver = shown => ({
    async load() {
      return {status: 'ready', steps: [], capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff']}}
    },
    async measure(call, ids) {
      if (call !== 'changedValues') return undefined
      asked.push(ids)
      const through = {folded: ['test'], banded: ['pk-fold:banded']}
      return ids.map(id => ({id, drawn: id !== 'pinned', shown: shown.includes(id), ...(through[id] ? {through: through[id]} : {})}))
    },
    sleep: () => Promise.resolve(),
  })
  const [failing] = await runChecks(shownDriver([]), changes, {checks: ['changes-shown']})
  assert.equal(failing.status, 'fail')
  assert.deepEqual(asked[0], ['test', 'pinned', 'timed', 'folded', 'banded'], 'only what a person reads changed')
  // The undrawn item is diff-changes' to report.
  assert.deepEqual(failing.details, [
    'The modified item "test" doesn\'t show what changed (timeout): mark it with its old and new values (the kit\'s ValueChange, or <del> and <ins>) or the members its list gained and lost (data-projections-changed-value).',
    'The modified item "timed" doesn\'t show what changed (metrics): mark it with its old and new values (the kit\'s ValueChange, or <del> and <ins>) or the members its list gained and lost (data-projections-changed-value).',
    // A fold standing for it alone is it, drawn: its change is the fold's to show.
    'The modified item "banded" doesn\'t show what changed (version): mark it with its old and new values (the kit\'s ValueChange, or <del> and <ins>) or the members its list gained and lost (data-projections-changed-value).',
  ])
  const [passing] = await runChecks(shownDriver(['test', 'timed', 'banded']), changes, {checks: ['changes-shown']})
  assert.equal(passing.status, 'pass', passing.details.join('\n'))
  const [skipped] = await runChecks(shownDriver([]), subject, {checks: ['changes-shown']})
  assert.equal(skipped.status, 'skip')
})

test('change-values fails a changed value drawn as JSON or as a structure past a line, and passes literals and authored text', async () => {
  const signatures = [{parameters: [{name: 'mode', type: {text: 'Mode', union: [{text: '"fast"'}]}}], returns: {text: 'void'}}]
  const revision = data => ({
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [{id: 'run', kind: 'function', label: 'run', data}],
    relationships: [{id: 'calls', kind: 'calls', from: 'run', to: 'run', data: {payload: '{"retry":{"limit":3}}'}}],
  })
  const subjectOf = {
    mode: 'comparison',
    before: revision({signatures, source: '{"name":"web","deps":{"a":1}}'}),
    after: revision({signatures: [], source: '{"name":"api","deps":{"a":1}}'}),
    comparison: {
      protocolVersion: 0,
      changes: [{id: 'run', collection: 'entities', before: ['run'], after: ['run'], status: 'modified', correspondence: 'exact'}],
      steps: [{changes: ['run']}],
    },
  }
  const driver = drawn => ({
    async load() {
      return {status: 'ready', steps: [], capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff']}}
    },
    async measure(call) {
      return call === 'changeValueTexts' ? drawn : undefined
    },
    sleep: () => Promise.resolve(),
  })
  const long = `[${Array.from({length: 20}, (_, index) => `package-${index}`).join(', ')}]`
  const [failing] = await runChecks(
    driver([
      // The api renderer before #823: a contract's signatures as JSON.
      {ids: ['run'], text: `${JSON.stringify(signatures)} → []`},
      {ids: ['run'], text: '{ "mode": { "fast": true } }'},
      {ids: ['run'], text: long},
    ]),
    subjectOf,
    {checks: ['change-values']},
  )
  assert.equal(failing.status, 'fail')
  assert.equal(failing.details.length, 3, failing.details.join('\n'))
  assert.match(failing.details[0], /^A changed value of "run" is drawn as serialized JSON: "\[\{/u)
  assert.match(failing.details[2], /a list or object over 80 characters/u)
  const [passing] = await runChecks(
    driver([
      {ids: ['run'], text: '["web", "api"] → ["web", "api", "db"]'},
      {ids: ['run'], text: '{ cpu: 2, memory: "4Gi" }'},
      {ids: ['run'], text: '[1, "1"]'},
      // A spaced list of lists reads as a literal; a part drawn on another item's card is checked against its own data.
      {ids: ['run'], text: '[[1, 2], [3]]'},
      {ids: [], text: '"1"'},
      {ids: ['calls'], text: '{"retry":{"limit":3}}'},
      {ids: ['run'], text: 'signatures details changed: [0].parameters[0].type.union'},
      // Text the item's data holds as a string is the author's, JSON or not, whole or cut.
      {ids: ['run'], text: '{"name":"web","deps":{"a":1}} → …"api","deps":{"a":1}}'},
    ]),
    subjectOf,
    {checks: ['change-values']},
  )
  assert.equal(passing.status, 'pass', passing.details.join('\n'))
  const [skipped] = await runChecks(driver([]), subjectOf, {checks: ['change-values']})
  assert.equal(skipped.status, 'skip')
})

test('drawn-reported fails a renderer that painted without saying what it draws, whatever it says it draws', async () => {
  const one = {protocolVersion: 0, schema: 'graph/v0', entities: [{id: 'a', kind: 'item', label: 'a'}], relationships: []}
  const comparison = {
    protocolVersion: 0,
    changes: [{id: 'a', collection: 'entities', before: [], after: ['a'], status: 'added', correspondence: 'none'}],
    steps: [{changes: ['a']}],
  }
  const changed = {mode: 'comparison', before: {...one, entities: []}, after: one, comparison}
  const run = async (presented, drawn, comparisonModes = ['diff', 'animated'], sdk = []) => {
    const driver = {
      load: async () => ({status: 'ready', capabilities: {changeHighlighting: 'supported', comparisonModes}, ...(drawn ? {drawn} : {})}),
      seek: async () => ({}),
      measure: async call => (call === 'sdk' ? sdk : []),
      sleep: async () => undefined,
      state: async () => ({}),
    }
    const [result] = await runChecks(driver, presented, {checks: ['drawn-reported']})
    return result
  }
  assert.equal((await run(changed, {items: 3, changes: 1})).status, 'pass')
  const silent = await run(changed, undefined)
  assert.equal(silent.status, 'fail')
  assert.match(silent.details[0], /acknowledged painting without saying what it draws/u)
  // A bundle built with an SDK before renderers said what they draw is the likely cause; rebuilding it is the fix.
  assert.match(
    silent.details[0],
    /built with a renderer SDK before 0\.4\.0, which didn't send it: rebuild the bundle against the current SDK/u,
  )
  assert.equal((await run(changed, undefined, ['animated'])).status, 'fail')
  // A view that aggregates can rightly draw no change for a comparison that has some.
  assert.equal((await run(changed, {items: 3, changes: 0})).status, 'pass')
  // One revision may draw changes it holds, such as a gallery's sample pictures.
  assert.equal((await run({mode: 'extraction', extraction: one}, {items: 1, changes: 1})).status, 'pass')
  assert.equal((await run({mode: 'extraction', extraction: one}, {items: 0, changes: 0})).status, 'pass')
  assert.equal((await run({mode: 'extraction', extraction: one}, undefined)).status, 'fail')
})

test('drawn-reported blames an old SDK only when the bundle was built with one, and otherwise names what went undrawn', async () => {
  // A one-entity scenario of a kind the view doesn't draw, as a renderer scaffold's starter scenarios are.
  const services = {
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [{id: 'service:a', kind: 'service', label: 'a'}],
    relationships: [],
  }
  const failure = async sdk => {
    const driver = {
      load: async () => ({status: 'ready', capabilities: {changeHighlighting: 'supported', comparisonModes: ['animated']}}),
      seek: async () => ({}),
      measure: async call => (call === 'sdk' ? sdk : []),
      sleep: async () => undefined,
      state: async () => ({}),
    }
    const [result] = await runChecks(driver, {mode: 'extraction', extraction: services}, {checks: ['drawn-reported']})
    assert.equal(result.status, 'fail')
    return result.details[0]
  }
  // A bundle built with a current SDK drew nothing for the scenario's entities: that is what the failure says.
  const current = await failure({version: '0.12.1-dev.525968e', sendsDrawn: true})
  assert.doesNotMatch(current, /before 0\.4\.0|rebuild the bundle/u)
  assert.match(current, /built with renderer SDK 0\.12\.1-dev\.525968e/u)
  assert.match(current, /drew nothing for these entities \(kind \x60service\x60\)/u)
  assert.match(current, /Check how the renderer handles these kinds/u)
  // A bundle from before SDKs recorded their version, whose SDK sends `drawn`, isn't blamed either.
  const unrecorded = await failure({version: null, sendsDrawn: true})
  assert.doesNotMatch(unrecorded, /before 0\.4\.0/u)
  assert.match(unrecorded, /drew nothing for these entities \(kind \x60service\x60\)/u)
  // One built with an SDK before 0.4.0 is rebuilt.
  assert.match(
    await failure({version: '0.3.2', sendsDrawn: false}),
    /built with renderer SDK 0\.3\.2, before 0\.4\.0, which didn't send it: rebuild the bundle against the current SDK/u,
  )
  // A version that isn't semver is no version: whether the bundle sends `drawn` decides, and it is never printed.
  const unreadable = await failure({version: 'v0.3.2', sendsDrawn: false})
  assert.match(unreadable, /Most likely its bundle was built with a renderer SDK before 0\.4\.0/u)
  assert.doesNotMatch(unreadable, /v0\.3\.2/u)
  const junk = `0.12.1-${'x'.repeat(200)}`
  const long = await failure({version: junk, sendsDrawn: true})
  assert.match(long, /drew nothing for these entities/u)
  assert.doesNotMatch(long, /x{65}/u)
})

test("the probe reads a bundle's SDK from its meta and its own scripts, never from the probe's", async () => {
  const {rendererSdk} = await import('../dist/src/measure/sdk.js')
  const page = (version, ...scripts) => ({
    querySelector: selector => (version && selector.includes('projections-renderer-sdk') ? {content: version} : null),
    querySelectorAll: () => scripts,
  })
  // The inlined probe posts its own `drawn` (the host's selection, as drawn), which isn't the renderer's.
  const probe = {textContent: "send({type: 'drawn', id})"}
  const oldBundle = {textContent: 'post({type:"rendered",frame:e})'}
  assert.deepEqual(rendererSdk(page(undefined, probe, oldBundle), probe), {version: null, sendsDrawn: false})
  const newer = {textContent: 'post({type:"drawn",...k(e)})'}
  assert.deepEqual(rendererSdk(page(undefined, probe, newer), probe), {version: null, sendsDrawn: true})
  assert.deepEqual(rendererSdk(page(' 0.12.1 ', probe, newer), probe), {version: '0.12.1', sendsDrawn: true})
  // Content that isn't a semver version of at most 64 characters is no version.
  for (const content of ['v0.3.2', 'latest', '0.12', `0.12.1-${'a'.repeat(64)}`]) {
    assert.equal(rendererSdk(page(content, newer), probe).version, null, content)
  }
})

test('extraction-status presents the After alone and names status room it reserves', async () => {
  const roomDriver = room => {
    const loaded = []
    return {
      loaded,
      load: async loadedSubject => {
        loaded.push(loadedSubject.mode)
        return {status: 'ready', capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff']}}
      },
      measure: async call => (call === 'statusRoom' ? room : undefined),
      sleep: () => Promise.resolve(),
    }
  }
  const clean = roomDriver([])
  assert.equal((await runChecks(clean, subject, {checks: ['extraction-status']}))[0].status, 'pass')
  assert.ok(clean.loaded.slice(1).every(mode => mode === 'extraction'))
  const reserved = roomDriver(['li.pk-entity-card[data-entity-id="a"] (1230×18px)', 'li.pk-entity-card[data-entity-id="b"] (1230×18px)'])
  const [failing] = await runChecks(reserved, subject, {checks: ['extraction-status']})
  assert.equal(failing.status, 'fail')
  assert.equal(failing.details.length, 2)
  assert.match(
    failing.details[0],
    /^At full width, in a single extraction, li\.pk-entity-card\[data-entity-id="a"\] .* reserves room for a change status .* \(2 like it\)$/u,
  )
  assert.match(failing.details[1], /^At 390px/u)
})

test('card-insets passes equal insets and names a card with more room at its foot, in the extraction and the diff', async () => {
  const loaded = []
  const insetDriver = (cards, comparisonModes = ['diff']) => ({
    load: async (loadedSubject, {comparisonMode, width}) => {
      loaded.push(`${loadedSubject.mode} ${comparisonMode ?? '-'} ${width ?? 'full'}`)
      return {status: 'ready', capabilities: {changeHighlighting: 'supported', comparisonModes}}
    },
    measure: async call => (call === 'cardInsets' ? cards : undefined),
    sleep: () => Promise.resolve(),
  })
  const even = [{card: 'li.pk-entity-card[data-entity-id="a"]', top: 8, bottom: 8.5}]
  assert.equal((await runChecks(insetDriver(even), subject, {checks: ['card-insets']}))[0].status, 'pass')
  // A comparison's cards are measured alone (its After) and in the diff, where a view's own notes appear.
  assert.deepEqual(loaded.slice(-4), ['extraction - full', 'extraction - 390', 'comparison diff full', 'comparison diff 390'])
  // A renderer without a diff is measured in its extraction alone.
  loaded.length = 0
  assert.equal((await runChecks(insetDriver(even, ['animated']), subject, {checks: ['card-insets']}))[0].status, 'pass')
  assert.ok(loaded.every(entry => !entry.includes('diff')))
  const footed = [
    {card: 'li.pk-entity-card[data-entity-id="a"]', top: 8, bottom: 38},
    {card: 'li.pk-entity-card[data-entity-id="b"]', top: 8, bottom: 38},
  ]
  const [failing] = await runChecks(insetDriver(footed), subject, {checks: ['card-insets']})
  assert.equal(failing.status, 'fail')
  assert.equal(failing.details.length, 4)
  assert.match(
    failing.details[0],
    /^At full width, li\.pk-entity-card\[data-entity-id="a"\]'s content is 8px below its top edge but 38px above its bottom .* \(2 like it\)$/u,
  )
  assert.match(failing.details[2], /^At full width in the diff, /u)
})

test('header-counts holds a counted header to the rows it lists in the diff and each pane, and skips without one', async () => {
  const countDriver = headers => {
    const loaded = []
    return {
      loaded,
      load: async (_, options) => {
        loaded.push(options.pane ?? options.comparisonMode ?? 'extraction')
        return {status: 'ready', capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff', 'side-by-side']}}
      },
      measure: async call => (call === 'headerCounts' ? headers(loaded.at(-1)) : undefined),
      sleep: () => Promise.resolve(),
    }
  }
  const section = (count, listed) => ({element: 'section.pk-group', title: 'Declarations', count, label: String(count), listed})
  const matching = countDriver(() => [section(6, 6)])
  assert.equal((await runChecks(matching, subject, {checks: ['header-counts']}))[0].status, 'pass')
  assert.deepEqual(matching.loaded.slice(1), ['diff', 'before', 'after'])
  // The diff lists both revisions' rows while the header counts After's.
  const [failing] = await runChecks(
    countDriver(where => [section(4, where === 'diff' ? 6 : 4)]),
    subject,
    {checks: ['header-counts']},
  )
  assert.equal(failing.status, 'fail')
  assert.deepEqual(failing.details.length, 1)
  assert.match(failing.details[0], /^In the diff, "Declarations" \(section\.pk-group\) counts 4 but visibly lists 6: /u)
  const [mislabelled] = await runChecks(
    countDriver(() => [{...section(6, 6), label: '4'}]),
    subject,
    {checks: ['header-counts']},
  )
  assert.match(mislabelled.details[0], /declares a count of 6 but its label reads "4"/u)
  assert.equal(
    (
      await runChecks(
        countDriver(() => []),
        subject,
        {checks: ['header-counts']},
      )
    )[0].status,
    'skip',
  )
  // A renderer that counts nothing in the diff isn't loaded again for its panes.
  const none = countDriver(() => [])
  await runChecks(none, subject, {checks: ['header-counts']})
  assert.deepEqual(none.loaded.slice(1), ['diff'])
  // A list cut short reads "1 of 2", of the items it names, each one the documents have, its rows among them.
  const cut = {...section(1, 1), label: '1 of 2', total: 2, source: ['a', 'b'], listedIds: ['a']}
  assert.equal(
    (
      await runChecks(
        countDriver(() => [cut]),
        subject,
        {checks: ['header-counts']},
      )
    )[0].status,
    'pass',
  )
  const [wrong] = await runChecks(
    countDriver(() => [{...cut, label: '1', total: 3, source: ['a', 'b', 'ghost'], listedIds: ['a', 'stray']}]),
    subject,
    {checks: ['header-counts']},
  )
  assert.equal(wrong.status, 'fail')
  const details = wrong.details.join('\n')
  assert.match(details, /neither document has: ghost/u)
  assert.match(details, /not among the items it is cut from: stray/u)
  assert.match(details, /declares a count of "1 of 3" but its label reads "1"/u)
})

test('scope-hidden fails an item drawn beyond the Changes scope that the renderer does not report, and passes once it does', async () => {
  // b is unchanged, between two changes, a lone row a list keeps drawn; the Changes scope here shows only the changes.
  const ids = ['a', 'b', 'c']
  const comparison = {
    mode: 'comparison',
    before: extraction(['b']),
    after: extraction(ids),
    comparison: {
      protocolVersion: 0,
      changes: ['a', 'c'].map(id => ({id, collection: 'entities', before: [], after: [id], status: 'added', correspondence: 'exact'})),
      steps: [{changes: ['a', 'c']}],
    },
  }
  const scopeDriver = reported => {
    const filters = []
    return {
      filters,
      load: async (_, options) => {
        filters.push(options.filter)
        return {status: 'ready', capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff'], changesScope: true}}
      },
      state: async () => ({status: 'ready', ...(reported ? {scopeContext: reported} : {})}),
      measure: async call => (call === 'entities' ? ids : undefined),
      sleep: () => Promise.resolve(),
    }
  }
  const silent = scopeDriver(undefined)
  const [failing] = await runChecks(silent, comparison, {checks: ['scope-hidden']})
  assert.equal(failing.status, 'fail')
  assert.match(failing.details[0], /^In the diff, in the Changes scope, the renderer draws 1 item .* hidden: b\./u)
  assert.equal(silent.filters.at(-1).changesOnly, true)
  assert.equal((await runChecks(scopeDriver(['b']), comparison, {checks: ['scope-hidden']}))[0].status, 'pass')
  assert.equal(
    (await runChecks(scopeDriver(undefined), {mode: 'extraction', extraction: subject.after}, {checks: ['scope-hidden']}))[0].status,
    'skip',
  )
})

test('a measurement the renderer document never answers leaves its check inconclusive, not failed', async () => {
  const {driver} = fakeDriver(['diff'])
  const unanswered = {
    ...driver,
    measure: call => Promise.reject(new ProbeUnanswered(call, 10_000)),
  }
  const events = []
  const [result] = await runChecks(unanswered, subject, {
    checks: ['stage-overflow'],
    onStart: id => events.push(`start ${id}`),
    onLoaded: ms => events.push(`loaded ${typeof ms}`),
  })
  assert.equal(result.status, 'inconclusive')
  assert.match(result.details[0], /didn't answer \S+ within 10 s/u)
  // A copy of the error from another bundle is told by its name.
  const copied = Object.assign(new Error("The check probe didn't answer settle"), {name: 'ProbeUnanswered'})
  const [another] = await runChecks({...driver, measure: () => Promise.reject(copied)}, subject, {checks: ['stage-overflow']})
  assert.equal(another.status, 'inconclusive')
  assert.deepEqual(events, ['loaded number', 'start stage-overflow'])
})

test('neutral-endpoints lists a unit drawn in a form both revisions share as exempt, with its reason, and fails any other', async () => {
  const sample = (paint, unionForm) => ({
    key: 'b',
    id: 'b',
    box: [0, 0, 10, 10],
    opacity: 1,
    paint,
    text: 'b',
    parts: [],
    categories: {},
    ...(unionForm ? {unionForm} : {}),
  })
  // The comparison draws b taller at its endpoints than an unchanged comparison does.
  const endpointDriver = unionForm => {
    let unchanged = false
    return {
      async load(loaded) {
        unchanged = loaded.comparison !== subject.comparison
        return {status: 'ready', steps: [], capabilities: {changeHighlighting: 'supported', comparisonModes: ['animated']}}
      },
      async compare() {
        return {protocolVersion: 0, changes: [], steps: []}
      },
      async measure(call) {
        return call === 'samples' ? [sample(unchanged ? 'rect:short' : 'rect:tall', unionForm)] : undefined
      },
      sleep: () => Promise.resolve(),
    }
  }
  const [exempt] = await runChecks(endpointDriver('rows of both revisions'), subject, {checks: ['neutral-endpoints']})
  assert.equal(exempt.status, 'pass', exempt.details.join('\n'))
  assert.match(exempt.details[0], /^Exempt \(union form: rows of both revisions\) "b" at Before \(progress 0\): /u)
  const [emphasized] = await runChecks(endpointDriver(undefined), subject, {checks: ['neutral-endpoints']})
  assert.equal(emphasized.status, 'fail')
  assert.match(emphasized.details[0], /"b" is emphasized/u)
})

test("a built-in renderer's own craft isn't checked against a definition, unless the run names it", () => {
  // `projections check` of a definition that names a built-in renderer: code-font is the built-in harness's to run.
  assert.ok(!selectedChecks({builtInRenderer: true}).includes('code-font'))
  assert.equal(selectedChecks({builtInRenderer: true}).length, allChecks.length - 1)
  assert.deepEqual(selectedChecks({}), allChecks)
  // The harness names it, and so does `projections check --only code-font`.
  assert.deepEqual(selectedChecks({builtInRenderer: true, checks: ['code-font']}), ['code-font'])
})

test('stage-frame names an edge around the stage, a nested scroller and a tall item revealed past its start', async () => {
  const frameDriver = ({framing = [], scrollers = [], target = null, tall = true, top = 12, selectedFraming = framing}) => {
    const selections = []
    return {
      selections,
      load: async () => ({status: 'ready', capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff']}}),
      measure: async call => {
        if (call === 'stageFrame') return {framing: selections.at(-1) ? selectedFraming : framing, scrollers}
        if (call === 'revealTarget') return target && {id: target, tall}
        if (call === 'revealed') return {top, allowance: 12}
        return undefined
      },
      select: id => void selections.push(id),
      sleep: () => Promise.resolve(),
    }
  }
  const [clean] = await runChecks(frameDriver({}), subject, {checks: ['stage-frame']})
  assert.equal(clean.status, 'pass')
  const framed = frameDriver({
    framing: ['main.view (its border, 0px and 0px from the frame’s sides)'],
    scrollers: ['div.panel (650px tall, scrolling 4000px)'],
  })
  const [boxed] = await runChecks(framed, subject, {checks: ['stage-frame']})
  assert.equal(boxed.status, 'fail')
  assert.match(boxed.details[0], /^At rest, main\.view .* draws an edge along both sides of the frame/u)
  assert.match(boxed.details[1], /^At rest, div\.panel .* scrolls vertically inside the document/u)
  // Revealed from its start: passes, and the selection is cleared again.
  const fits = frameDriver({target: 'grant:a', top: 12})
  assert.equal((await runChecks(fits, subject, {checks: ['stage-frame']}))[0].status, 'pass')
  assert.deepEqual(fits.selections, ['grant:a', null])
  // Centred, with its start above the frame: only its sides would show.
  const [centred] = await runChecks(frameDriver({target: 'grant:a', top: -807}), subject, {checks: ['stage-frame']})
  assert.equal(centred.status, 'fail')
  assert.match(
    centred.details[0],
    /selecting "grant:a" \(taller than the frame\) from the host leaves its start -807px from the frame top/u,
  )
  // A unit that fits is still selected, so a stage-wide ring drawn only on selection fails, wherever it was revealed.
  const ringed = frameDriver({
    target: 'card:a',
    tall: false,
    top: 400,
    selectedFraming: ['body (its outline, 0px and 0px from the frame’s sides)'],
  })
  const [selected] = await runChecks(ringed, subject, {checks: ['stage-frame']})
  assert.equal(selected.status, 'fail')
  assert.equal(selected.details.length, 1)
  assert.match(selected.details[0], /^With "card:a" selected, body .* draws an edge along both sides of the frame/u)
})

test('foot-clear names content under the foot, zooms a fitted drawing in and reveals an item clear of the foot', async () => {
  const line = 594
  const footDriver = ({rest, end = rest, zoomed = [], target = null, revealedBottom = 500, controls = [], action = true}) => {
    const calls = []
    const loads = []
    let scrolled = 'start'
    let zooms = 0
    return {
      calls,
      loads,
      load: async (_subject, options) => {
        loads.push(options)
        scrolled = 'start'
        zooms = 0
        return {status: 'ready', capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff']}}
      },
      state: async () => ({controls}),
      measure: async (call, args) => {
        if (call === 'scrollStage') scrolled = args
        if (call === 'footClear') {
          if (zooms) return zoomed[Math.min(zooms, zoomed.length) - 1]
          return scrolled === 'end' ? end : rest
        }
        if (call === 'footTarget') return target
        if (call === 'revealed') return {top: 300, bottom: revealedBottom, allowance: 12, foot: line}
        return undefined
      },
      select: id => void calls.push(['select', id]),
      ...(action
        ? {
            action: id => {
              calls.push(['action', id])
              zooms++
            },
          }
        : {}),
      sleep: () => Promise.resolve(),
    }
  }
  const at = (bottom, extra = {}) => ({inset: 56, line, lowest: {element: 'div.card', bottom}, ...extra})
  // A document scrolled to its end, ending above the foot: passes, in a fixed frame under the host's band.
  const clear = footDriver({rest: at(900), end: at(594.5)})
  assert.equal((await runChecks(clear, subject, {checks: ['foot-clear']}))[0].status, 'pass')
  assert.deepEqual(
    clear.loads.filter(options => options.tokens).map(({width, height, tokens, comparisonMode}) => [width, height, tokens, comparisonMode]),
    [
      [1280, 650, {'stage-inset-bottom': '56px', 'stage-cover': '0 602 1280 40'}, 'diff'],
      [390, 700, {'stage-inset-bottom': '56px', 'stage-cover': '0 652 390 40'}, 'diff'],
    ],
  )
  // Ending under the foot fails, at both widths, naming what ends there and the fix.
  const [under] = await runChecks(footDriver({rest: at(900), end: at(638)}), subject, {checks: ['foot-clear']})
  assert.equal(under.status, 'fail')
  assert.equal(under.details.length, 2)
  assert.match(
    under.details[0],
    /^At 1280 by 650px, scrolled to its end, div\.card ends 638px from the frame's top, 44px under what the host overlays at its foot \(the 56px below 594px: stage-inset-bottom\); pad the content's end/u,
  )
  // Revealing the item nearest under the foot leaves it under the foot: fails, and the selection is cleared again.
  const hidden = footDriver({rest: at(900), end: at(580), target: {id: 'card:b', bottom: 620}, revealedBottom: 620})
  const [unrevealed] = await runChecks(hidden, subject, {checks: ['foot-clear']})
  assert.equal(unrevealed.status, 'fail')
  assert.match(
    unrevealed.details[0],
    /selecting "card:b" from the host .* leaves it ending 620px from the top, 26px under .*scroll-padding-bottom/u,
  )
  assert.deepEqual(
    hidden.calls.filter(([kind]) => kind === 'select'),
    [
      ['select', 'card:b'],
      ['select', null],
      ['select', 'card:b'],
      ['select', null],
    ],
  )
  // A fitted drawing under the foot fails at its fit.
  const fitted = (bottom, extra = {}) => at(bottom, {fitted: 'div.canvas', zoom: 1, scrolls: false, ...extra})
  const [fit] = await runChecks(footDriver({rest: fitted(610)}), subject, {checks: ['foot-clear']})
  assert.equal(fit.status, 'fail')
  assert.match(fit.details[0], /^At 1280 by 650px, fitted \(div\.canvas\), div\.card ends 610px .*useCoveredPadding/u)
  // Zoomed in through its zoom action until it scrolls, then scrolled to its end, its last row ends under the foot.
  const zoomControls = [{id: 'zoom-in', type: 'action'}]
  const zooming = footDriver({
    rest: fitted(560),
    zoomed: [fitted(560, {zoom: 1.2}), fitted(640, {zoom: 1.44, scrolls: true})],
    controls: zoomControls,
  })
  const [zoomed] = await runChecks(zooming, subject, {checks: ['foot-clear']})
  assert.equal(zoomed.status, 'fail')
  assert.match(zoomed.details[0], /^At 1280 by 650px, zoomed in \(zoom 1\.44\) and scrolled to its end, div\.card ends 640px/u)
  assert.equal(zooming.calls.filter(([kind]) => kind === 'action').length, 4)
  // Without a zoom action (or a driver that can act), only the fit is measured, and that is said.
  const [unzoomed] = await runChecks(footDriver({rest: fitted(560), action: false, controls: zoomControls}), subject, {
    checks: ['foot-clear'],
  })
  assert.equal(unzoomed.status, 'pass')
  assert.match(unzoomed.details[0], /wasn't zoomed in until it scrolls/u)
  // A selected item that is no longer drawn isn't revealed: fails rather than passing for want of a measurement.
  const dropped = footDriver({rest: at(900), end: at(580), target: {id: 'card:b', bottom: 620}, revealedBottom: null})
  const [gone] = await runChecks(dropped, subject, {checks: ['foot-clear']})
  assert.equal(gone.status, 'fail')
  assert.match(gone.details[0], /selecting "card:b" from the host leaves nothing drawn for it/u)
  // A frame whose document never got the band it was sent (a driver that drops `tokens`) fails, measuring nothing.
  const [unsent] = await runChecks(footDriver({rest: at(560, {inset: 0, line: 650})}), subject, {checks: ['foot-clear']})
  assert.equal(unsent.status, 'fail')
  assert.match(unsent.details[0], /was sent a stage-inset-bottom of 56px but its document reads 0px/u)
  // Nothing drawn: skipped.
  const [empty] = await runChecks(footDriver({rest: {inset: 56, line}}), subject, {checks: ['foot-clear']})
  assert.equal(empty.status, 'skip')
})

test('ring probes measure each state and settle once after clearing the final selection', async () => {
  const {driver} = fakeDriver(['diff'], {drawn: ['a'], capabilities: {hover: true}})
  const calls = []
  const measure = driver.measure
  let hovered
  driver.hover = id => {
    hovered = id
    calls.push(['hover', id])
  }
  driver.select = id => calls.push(['select', id])
  driver.sleep = delay
  driver.measure = async (call, args) => {
    if (call === 'hovered') return [hovered]
    if (['ringNeutral', 'rings', 'ringFocus', 'settle'].includes(call)) calls.push([call, args])
    return measure(call, args)
  }

  const [result] = await runChecks(driver, subject, {checks: ['rings']})
  assert.equal(result.status, 'pass')
  assert.deepEqual(calls, [
    ['ringNeutral', 'a'],
    ['hover', 'a'],
    ['rings', {id: 'a', state: 'hover'}],
    ['hover', null],
    ['ringFocus', 'a'],
    ['ringNeutral', 'a'],
    ['select', 'a'],
    // The selection has arrived and been drawn (`hostSelected`), so the probe needn't settle for it again.
    ['rings', {id: 'a', state: 'selected', arrived: true}],
    ['select', null],
    ['settle', undefined],
  ])
})

test('a route is read from its path data: square runs and standard quarter turns pass, diagonals, swoops and odd radii fail', async () => {
  const {routeShapeOf} = await import('../dist/src/measure/route-shape.js')
  // A quarter circle's cubic handles reach 0.5523 of its radius.
  const k = 20 * 0.5523
  const quarter = (x, y) => `C${x},${y + k} ${x + 20 - k},${y + 20} ${x + 20},${y + 20}`
  // Down, a standard turn right, across, a standard turn down, down into the head: the kit's S.
  const square = `M0,0 L0,30 ${quarter(0, 30)} L80,50 C${80 + k},50 100,${70 - k} 100,70 L100,120`
  assert.equal(routeShapeOf('square', square), undefined)
  // Two meeting quarter turns of half a short offset (6 across): allowed, each uses up the leg between them.
  const h = 3 * 0.5523
  const small = `M0,0 L0,40 C0,${40 + h} ${3 - h},43 3,43 C${3 + h},43 6,${46 - h} 6,46 L6,100`
  assert.equal(routeShapeOf('small', small), undefined)
  // A diagonal straight, a tall S of one cubic (a swoop) and a lone small turn between long runs all fail.
  assert.deepEqual(routeShapeOf('diagonal', 'M0,0 L0,20 L40,80 L40,100')?.diagonal, [72.1])
  assert.equal(routeShapeOf('swoop', 'M0,0 C0,60 80,40 80,100')?.curves?.length, 1)
  const t = 8 * 0.5523
  const tight = `M0,0 L0,40 C0,${40 + t} ${8 - t},48 8,48 L80,48 C${80 + k},48 100,${68 - k} 100,68 L100,120`
  assert.deepEqual(routeShapeOf('tight', tight)?.radii, [8])
  assert.equal(routeShapeOf('kink', 'M0,0 L0,40 L60,40 L60,100')?.kinks, 2)
})

test('link-shape reads the tangents either side of every join, so a turn entered or left across its tangent is a kink', async () => {
  const {routeShapeOf} = await import('../dist/src/measure/route-shape.js')
  const turn = 'C40,11.05 48.95,20 60,20'
  assert.equal(routeShapeOf('smooth', `M40,-40 V0 ${turn} H90`), undefined)
  assert.equal(routeShapeOf('entry-kink', `M0,0 H40 ${turn} H90`)?.kinks, 1)
  assert.equal(routeShapeOf('exit-kink', `M40,-40 V0 ${turn} V60`)?.kinks, 1)
  assert.equal(routeShapeOf('opposed', `M40,40 V0 ${turn} H90`)?.kinks, 1)
  // A last turn collapsed to nothing (a 7-unit last leg with a 12-unit lead-in asked for, before the kit gave it room).
  const shortLead =
    'M20.37,29.85 C20.37,28.94 20.37,28.04 20.37,27.13 C20.37,16.08 11.42,7.13 0.37,7.13 C0.37,7.13 0.37,7.13 0.37,7.13 C0.37,4.8 0.37,2.46 0.37,0.13'
  assert.equal(routeShapeOf('short-lead', shortLead)?.kinks, 1)
})

test('brief S shapes the kit draws pass link-shape, however their path data rounds them', async () => {
  const {routeShapeOf} = await import('../dist/src/measure/route-shape.js')
  // Room for 6 along: bends of about 3 joined by a slant less than a tenth of a unit across, so it reads as square.
  const nearlySquareSlant =
    'M0,0 C0,10 0,20 0,30 C0,31.44 1.01,32.68 2.42,32.96 C2.54,32.99 2.67,33.01 2.79,33.04 C4.2,33.32 5.21,34.56 5.21,36 C5.21,49.33 5.21,62.67 5.21,76'
  assert.equal(routeShapeOf('nearly-square-slant', nearlySquareSlant), undefined)
  // Bends of 88° a sliver apart: rounded, they read as two quarter turns of 3 that meet across it.
  const sliver =
    'M0,0 C0,10 0,20 0,30 C0,31.62 1.28,32.94 2.9,33 C2.92,33 2.94,33 2.96,33 C4.58,33.06 5.86,34.38 5.86,36 C5.86,49.33 5.86,62.67 5.86,76'
  assert.equal(routeShapeOf('sliver', sliver), undefined)
  // A quarter-unit shift: rounded to hundredths, its bends are short straight pieces.
  const unseenJog =
    'M0,0 C0,10 0,20 0,30 C0,30.53 0.02,31.06 0.06,31.58 C0.1,32.11 0.15,32.63 0.19,33.15 C0.23,33.67 0.25,34.2 0.25,34.73 C0.25,48.07 0.25,61.4 0.25,74.73'
  assert.equal(routeShapeOf('unseen-jog', unseenJog), undefined)
  // A jog of a pixel and a half drawn as straight pieces is seen: diagonal, with a kink at each end.
  const seen = routeShapeOf('seen-jog', 'M0,0 L0,30 L0.75,31 L1.5,32 L1.5,100')
  assert.deepEqual([seen?.diagonal, seen?.kinks], [[2.5], 2])
})

test('link-shape reads a turn cut into pieces, as a morph aligns two routes, as the one turn it draws', async () => {
  const {routeShapeOf} = await import('../dist/src/measure/route-shape.js')
  const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
  // A cubic cut at `t` (de Casteljau): the curve it draws is unchanged.
  const cut = ([p0, p1, p2, p3], t) => {
    const [a, b, c] = [lerp(p0, p1, t), lerp(p1, p2, t), lerp(p2, p3, t)]
    const [d, e] = [lerp(a, b, t), lerp(b, c, t)]
    const f = lerp(d, e, t)
    return [
      [p0, a, d, f],
      [f, e, c, p3],
    ]
  }
  const cubic = ([, c1, c2, end]) => `C${[c1, c2, end].map(point => point.map(value => value.toFixed(2)).join(',')).join(' ')}`
  const k = 20 * 0.5523
  const quarter = [
    [0, 30],
    [0, 30 + k],
    [20 - k, 50],
    [20, 50],
  ]
  const [head, rest] = cut(quarter, 0.3)
  const [middle, tail] = cut(rest, 0.5)
  const pieces = [head, middle, tail].map(cubic).join(' ')
  assert.equal(routeShapeOf('cut-turn', `M0,0 L0,30 ${pieces} L80,50`), undefined)
  // A sliver cut off either end, which rounding to hundredths flattens into a straight piece, is still part of the turn.
  for (const t of [0.05, 0.95]) {
    const [first, second] = cut(quarter, t)
    assert.equal(routeShapeOf(`sliver-${t}`, `M0,0 L0,30 ${cubic(first)} ${cubic(second)} L80,50`), undefined, `cut at ${t}`)
  }
  // Cut pieces of a curve that isn't one arc stay as they are: a swoop is still a swoop.
  const [a, b] = cut(
    [
      [0, 0],
      [0, 60],
      [80, 40],
      [80, 100],
    ],
    0.5,
  )
  assert.ok(routeShapeOf('cut-swoop', `M0,0 ${cubic(a)} ${cubic(b)}`)?.curves?.length)
})

test('link-shape refuses what it cannot read and what only looks like a turn or an unseen jog', async () => {
  const {routeShapeOf, pathCubics} = await import('../dist/src/measure/route-shape.js')
  // A loop whose ends meet draws a curve: it is read, never dropped as drawing nothing.
  assert.ok(routeShapeOf('loop', 'M0,0 L0,30 C100,30 100,100 0,30 L0,130'))
  // An arc is a command the reader doesn't take: the path isn't read, rather than its numbers read as a line's.
  assert.equal(pathCubics('M0,0 L0,30 A20,20 0 0 0 20,50 L80,50'), undefined)
  assert.equal(routeShapeOf('arc', 'M0,0 L0,30 A20,20 0 0 0 20,50 L80,50'), undefined)
  // A cubic whose first handle turns back has a quarter circle's handle lengths, but is no quarter turn.
  assert.ok(routeShapeOf('reversed', 'M0,40 V0 C0,-11.05 8.95,20 20,20 H80')?.curves?.length)
  // A bulge 75 units out and back between two runs the same way is seen, though its ends are in line.
  const bulge = routeShapeOf('bulge', 'M0,0 L0,30 C100,30 100,50 0,50 L0,100')
  assert.ok(bulge && (bulge.curves?.length || bulge.kinks), JSON.stringify(bulge))
})

test('a small shift drawn as a brief S passes link-shape; stretched into a long swoop, it fails', async () => {
  const {routeShapeOf} = await import('../dist/src/measure/route-shape.js')
  // A brief S as the kit draws one (`briefSpline`): down, a bend of 20 turning 30°, a straight slant, a bend back down.
  const briefPath = slant => {
    const angle = Math.PI / 6
    const handle = (4 / 3) * Math.tan(angle / 4) * 20
    const [sin, cos] = [Math.sin(angle), Math.cos(angle)]
    const [bx, by] = [20 * (1 - cos), 40 + 20 * sin]
    const [cx, cy] = [bx + slant * sin, by + slant * cos]
    const [dx, dy] = [cx + 20 * (1 - cos), cy + 20 * sin]
    const f = value => value.toFixed(2)
    return (
      `M0,0 L0,40 C0,${f(40 + handle)} ${f(bx - handle * sin)},${f(by - handle * cos)} ${f(bx)},${f(by)}` +
      ` L${f(cx)},${f(cy)} C${f(cx + handle * sin)},${f(cy + handle * cos)} ${f(dx)},${f(dy - handle)} ${f(dx)},${f(dy)} L${f(dx)},200`
    )
  }
  assert.equal(routeShapeOf('brief', briefPath(4)), undefined)
  assert.equal(routeShapeOf('brief-exit-kink', briefPath(4).replace(/ L[^ ]+,200$/u, ' h40'))?.kinks, 1)
  // A slant read whatever its angle is still held to a brief S's length.
  const swoop = routeShapeOf('swoop', briefPath(60))
  assert.equal(swoop?.swoops?.length, 1)
  assert.ok(swoop.swoops[0].extent > 40, JSON.stringify(swoop))
})

test('link-shape advises on links that are not straight runs joined by standard turns, and skips a renderer that routes none', async () => {
  const routesDriver = measurement => ({
    async load() {
      return {status: 'ready', steps: [], capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff']}}
    },
    async measure(call) {
      return call === 'routes' ? measurement : undefined
    },
    sleep: () => Promise.resolve(),
  })
  const [clear] = await runChecks(routesDriver({count: 2, crossing: [], shape: []}), subject, {checks: ['link-shape']})
  assert.equal(clear.status, 'pass', clear.details.join('\n'))
  const shape = [{id: 'api->db', diagonal: [72.1], curves: [{degrees: 140, radius: 36}], radii: [8], kinks: 1}]
  const [bent] = await runChecks(routesDriver({count: 2, crossing: [], shape}), subject, {checks: ['link-shape']})
  // Advice, not a failure: the built-in renderers' harness holds them to it (`heldAdvice` in checks.spec.ts).
  assert.equal(bent.status, 'advice')
  assert.match(bent.details.join('\n'), /api->db runs diagonally \(72\.1px\)/u)
  assert.match(bent.details.join('\n'), /curves 140° at a radius of 36px/u)
  assert.match(bent.details.join('\n'), /turns at a radius of 8px: turn at 20px/u)
  const [none] = await runChecks(routesDriver({count: 0, crossing: []}), subject, {checks: ['link-shape']})
  assert.equal(none.status, 'skip')
})

/** The rings check on `drawn` items, recording its selections and when the host's selection is waited for and measured. */
async function ringsCalls(hostSelected, selectedRing = () => []) {
  const {driver} = fakeDriver(['diff'], {drawn: ['a', 'b']})
  const calls = []
  const measure = driver.measure
  driver.select = id => calls.push(`select ${id}`)
  driver.sleep = delay
  driver.measure = (call, args) => {
    if (call === 'hostSelected') return hostSelected(args, calls)
    if (call === 'rings' && args.state === 'selected') {
      calls.push(`rings ${args.id}`)
      return Promise.resolve(selectedRing(args.id))
    }
    return measure.call(driver, call, args)
  }
  const [result] = await runChecks(driver, subject, {checks: ['rings']})
  return {result, calls: calls.filter(call => call !== 'select null')}
}

test('rings measures a selection only once the host has sent it and the renderer has drawn it', async () => {
  // The selection reaches the renderer on its own channel, after the probe's frames when the machine is busy: measured
  // before it arrives, the item shows no ring yet, or the SDK's pulse (a drop shadow) only starts once it is measured.
  const {calls} = await ringsCalls(async (id, recorded) => {
    await delay(5)
    recorded.push(`drawn ${id}`)
  })
  assert.deepEqual(calls.slice(0, 6), ['select a', 'drawn a', 'rings a', 'select b', 'drawn b', 'rings b'])
})

test('rings measures a selection the renderer never draws once it has waited long enough, and fails it', async () => {
  // A renderer that says what it shows selected but never draws the host's selection: the wait gives up, and the
  // missing ring is the check's to report, not a probe call left unanswered.
  const missing = id => [`"${id}" shows no selected ring`]
  const {result, calls} = await ringsCalls(() => never, missing)
  assert.deepEqual(calls.slice(0, 4), ['select a', 'rings a', 'select b', 'rings b'])
  assert.equal(result.status, 'fail')
  assert.deepEqual(result.details.slice(0, 2), ['Selection: "a" shows no selected ring.', 'Selection: "b" shows no selected ring.'])
})
