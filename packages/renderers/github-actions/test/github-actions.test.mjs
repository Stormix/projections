import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {createNativeEngine} from '@githubnext/projections-engine/native'
import {
  changesScope,
  comparisonModel,
  extractionModel,
  rendererSummary,
  scopedModel,
  smoothRoute,
  stepEmphasis,
} from '@githubnext/projections-renderer-kit'
import {summaryCountText, summarySentence} from '@githubnext/projections-renderer-sdk/presentation'
import {declaredNouns} from '../node_modules/.cache/test/declared-nouns.js'
import {matrixView} from '../node_modules/.cache/test/grid.js'
import {asText, entries, jobData, mergeOrder} from '../node_modules/.cache/test/model.js'
import {workflowFacts} from '../node_modules/.cache/test/summary.js'
import {JobCard} from '../node_modules/.cache/test/job.js'
import {TriggerCard} from '../node_modules/.cache/test/trigger.js'
import {straighten} from '../node_modules/.cache/test/straighten.js'
import {changesFirst} from '../node_modules/.cache/test/order.js'
import {direction} from '../node_modules/.cache/test/direction.js'
import {changedLinkEnds} from '../node_modules/.cache/test/arrows.js'
import {valueText} from '../node_modules/.cache/test/runs.js'
import {hiddenNeeds} from '../node_modules/.cache/test/scope.js'

const engine = createNativeEngine()
const fixture = name =>
  JSON.parse(readFileSync(new URL(`../../../extractors/github-actions-jobs/tests/fixtures/${name}.expected.json`, import.meta.url), 'utf8'))
const entity = (extraction, id) => extraction.entities.find(item => item.id === id)
const job = (extraction, id) => jobData(entity(extraction, `job:${id}`))
const texts = axis => axis?.values.map(value => `${value.text}:${value.mark}`)

test('lists merge in After order, keeping what only Before had after its neighbour', () => {
  assert.deepEqual(mergeOrder(['a', 'b', 'c'], ['a', 'c', 'd']), ['a', 'b', 'c', 'd'])
  const marked = entries(
    [
      {key: 'push', text: '1'},
      {key: 'schedule', text: '1'},
    ],
    [
      {key: 'push', text: '2'},
      {key: 'pull_request', text: '1'},
    ],
    'diff',
  )
  assert.deepEqual(
    marked.map(entry => `${entry.key}:${entry.mark}`),
    ['push:modified', 'schedule:removed', 'pull_request:added'],
  )
  assert.deepEqual(
    entries([{key: 'a', text: 'old'}], [{key: 'a', text: 'new'}], 'before').map(entry => entry.text),
    ['old'],
  )
})

test('a two-dimensional matrix is a grid of named runs, its runner down the rows', () => {
  const build = job(fixture('matrix/after'), 'build')
  const view = matrixView(build, build, 'after')
  assert.equal(view.kind, 'grid')
  assert.equal(view.rows.key, 'os')
  assert.equal(view.rows.runner, true)
  assert.equal(view.columns.key, 'compiler')
  assert.equal(view.panels.length, 1)
  // Each run's row and column say all that tells it apart: its cell says nothing more.
  assert.deepEqual(
    view.panels[0].rows.map(row => row.cells.map(item => item.cell.label)),
    [
      ['', ''],
      ['', ''],
      ['', ''],
    ],
  )
  assert.equal(view.panels[0].rows[1].cells[0].cell.name, 'Build on macos-15 for 10.0 TransparentCompiler')
  // The runner is the row: no cell repeats it.
  assert.equal(view.panels[0].rows[0].cells[0].cell.runner, undefined)
  assert.deepEqual(
    view.constants.map(entry => `${entry.key}=${entry.text}`),
    ['label=10.0', 'runtime=10.x'],
  )
  assert.deepEqual(
    view.policy.map(entry => entry.text),
    ['fail-fast off'],
  )
  assert.deepEqual(view.count, {after: 6})
})

test('a dimension that drops values reads as columns leaving, in every grid', () => {
  const before = job(fixture('matrix/before'), 'build')
  const after = job(fixture('matrix/after'), 'build')
  const view = matrixView(before, after, 'diff')
  assert.equal(view.rows.key, 'os')
  // runtime had three values, compiler two: runtime goes across, compiler makes a grid each.
  assert.equal(view.columns.key, 'runtime')
  assert.deepEqual(texts(view.columns), ['8.x:removed', '9.x:removed', '10.x:unchanged'])
  assert.equal(view.panels.length, 2)
  const marks = view.panels[0].rows.map(row => row.cells.map(item => item.cell.mark))
  assert.deepEqual(marks, [
    ['removed', 'removed', 'unchanged'],
    ['removed', 'removed', 'unchanged'],
    ['removed', 'removed', 'unchanged'],
  ])
  assert.equal(view.panels[0].rows[0].cells[0].cell.label, '8.0')
  assert.deepEqual(view.count, {before: 18, after: 6})
  // label was a run's own before and every run's now: not new.
  assert.equal(view.constants.find(entry => entry.key === 'label').mark, 'unchanged')
  // Each pane lays out only its own revision, as it would with nothing to compare: After has one runtime, so its
  // grid goes across compilers.
  assert.deepEqual(texts(matrixView(before, after, 'after').columns), ['TransparentCompiler:unchanged', 'BackgroundCompiler:unchanged'])
  assert.equal(matrixView(before, after, 'before').columns.values.length, 3)
})

test('a value every run shared that only some runs keep leaves "Every run"', () => {
  const providers = matrix =>
    jobData({
      id: 'job:test-providers',
      kind: 'job',
      label: 'test-providers',
      data: {runsOn: ['ubuntu-latest'], actions: [], commands: 1, matrix},
    })
  // `provider: [vapor/leaf]` becomes an include-only matrix whose two runs have different providers.
  const before = providers({
    dimensions: [{key: 'provider', values: ['vapor/leaf']}],
    named: [],
    runs: [{added: false, values: {provider: 'vapor/leaf'}}],
  })
  const after = providers({
    dimensions: [],
    named: [],
    runs: [
      {added: true, values: {provider: 'vapor/leaf'}},
      {added: true, values: {provider: 'vapor/valkey'}},
    ],
  })
  const shared = side => matrixView(before, after, side).constants.map(({key, text, mark}) => `${key} ${text} ${mark}`)
  assert.deepEqual(shared('diff'), ['provider vapor/leaf removed'])
  assert.deepEqual(shared('before'), ['provider vapor/leaf removed'])
  assert.deepEqual(shared('after'), [])
  // The other way, the value every run now shares isn't new: one run had it.
  assert.deepEqual(
    matrixView(after, before, 'diff').constants.map(({key, text, mark}) => `${key} ${text} ${mark}`),
    ['provider vapor/leaf unchanged'],
  )
})

test('a dimension added makes the old runs a column of their own, and excluded runs leave gaps', () => {
  const before = job(fixture('pipeline/before'), 'test')
  const after = job(fixture('pipeline/after'), 'test')
  const view = matrixView(before, after, 'diff')
  assert.equal(view.rows.key, 'shard')
  assert.deepEqual(texts(view.columns), ['—:removed', '20:added', '22:added'])
  const lastRow = view.panels[0].rows[3].cells.map(item => item.cell)
  assert.equal(lastRow[0].mark, 'removed')
  // shard 4 on node 20 is excluded.
  assert.equal(lastRow[1], null)
  assert.equal(lastRow[2].label, '')
})

test('a matrix only a run can know stays an expression, never guessed', () => {
  const build = job(fixture('pipeline/after'), 'build')
  const view = matrixView(build, build, 'after')
  assert.equal(view.kind, 'unknown')
  assert.equal(view.expression, `target: ${'$'}{{ fromJSON(needs.plan.outputs.targets) }}`)
  assert.deepEqual(view.policy, [])
})

test('cards say what starts the workflow, what each job runs on and uses, and its runs', () => {
  const extraction = fixture('matrix/after')
  const model = extractionModel(extraction)
  const props = {
    init: {mode: 'extraction', extraction},
    model,
    comparing: false,
    diff: false,
    progress: 1,
    emphasis: stepEmphasis([], 1, 0),
    selectedId: null,
    onSelect: () => undefined,
    controls: {},
  }
  const frame = {props, side: 'after', comparing: false, strength: () => 0}
  const row = id => model.entities.find(item => item.id === id)
  const trigger = renderToStaticMarkup(createElement(TriggerCard, {row: row('trigger:on'), frame}))
  // The title wraps only between its words (`BreakableText`), so its markup has break opportunities between them.
  assert.match(trigger, /Build (?:<span class="pk-wbr"><\/span>)?and (?:<span class="pk-wbr"><\/span>)?test/u)
  assert.match(trigger, /not paths/u)
  assert.match(trigger, /nightly/u)
  const build = renderToStaticMarkup(createElement(JobCard, {row: row('job:build'), frame}))
  assert.match(build, /Matrix job/u)
  assert.match(build, /40 min/u)
  assert.match(build, /each run&#x27;s os/u)
  // An action's name and version break only between their words (`BreakableText`): a digest stays one token.
  assert.match(
    build,
    /actions\/(?:<span class="pk-wbr"><\/span>)?setup-(?:<span class="pk-wbr"><\/span>)?dotnet<\/span><span class="gha-quiet"><span class="pk-breakable">@v5<\/span><\/span><span class="gha-quiet"> ×2<\/span>/u,
  )
  assert.match(build, /6 runs/u)
  assert.match(build, /title="Build on macos-15 for 10.0 TransparentCompiler"/u)
  // The name only a run can spell is shown as its pattern, the matrix values as placeholders.
  assert.match(build, /class="pk-slot"[^>]*>os</u)
})

test('the summary counts the runs the matrices start', async () => {
  const before = fixture('matrix/before')
  const after = fixture('matrix/after')
  const model = comparisonModel(before, after, await engine.compare(before, after))
  const [fact] = workflowFacts({model})
  assert.equal(summaryCountText(fact.count, fact.noun), '7 runs')
  assert.deepEqual(fact.ids, ['job:build'])
  // build's matrix is known only when it runs: there is no total to give.
  assert.deepEqual(workflowFacts({model: extractionModel(fixture('pipeline/before'))}), [])
})

/** A synthetic `github-actions-jobs` extraction: the trigger, a job per name and its needs (jobs without any start from the trigger). */
const workflowOf = needs => {
  const evidence = [{kind: 'github-actions-workflow', source: '.github/workflows/ci.yml'}]
  const trigger = {
    id: 'trigger:on',
    kind: 'trigger',
    label: 'pull_request, push',
    confidence: 'authoritative',
    evidence,
    data: {workflow: 'CI', events: [{event: 'pull_request'}, {event: 'push'}]},
  }
  const jobs = Object.keys(needs).map(name => ({id: `job:${name}`, kind: 'job', label: name, confidence: 'authoritative', evidence}))
  const edge = (kind, from, to) => ({
    id: `${kind}:${encodeURIComponent(from)}:${encodeURIComponent(to)}`,
    kind,
    from,
    to,
    confidence: 'authoritative',
    evidence,
  })
  const relationships = Object.entries(needs).flatMap(([name, prerequisites]) =>
    prerequisites.length === 0
      ? [edge('triggers', 'trigger:on', `job:${name}`)]
      : prerequisites.map(prerequisite => edge('precedes', `job:${prerequisite}`, `job:${name}`)),
  )
  return {
    schema: 'dag/v0',
    protocolVersion: 0,
    presence: 'present',
    metadata: {source: 'GitHub Actions workflow declaration', workflow: '.github/workflows/ci.yml'},
    entities: [trigger, ...jobs],
    relationships,
  }
}

test('the summary counts every arrow the picture draws, the trigger’s included', async () => {
  // Two jobs drop their needs and start straight from the trigger: two needs leave, two trigger arrows arrive.
  const before = workflowOf({build: [], 'nix-build': ['build'], 'nix-test': ['build']})
  const after = workflowOf({build: [], 'nix-build': [], 'nix-test': []})
  const comparison = await engine.compare(before, after)
  const {items} = rendererSummary({mode: 'comparison', before, after, comparison}, declaredNouns)
  assert.equal(summarySentence(items), '3 jobs · 3 triggered jobs +2 · 0 needs −2')
  // Every relationship kind is drawn as an arrow, so each one's figure is in the bar.
  const kinds = new Set([...before.relationships, ...after.relationships].map(relationship => relationship.kind))
  const counted = items.filter(item => item.type === 'count' && item.collection === 'relationships').map(item => item.kind)
  assert.deepEqual(counted.toSorted(), [...kinds].toSorted())
})

test('a job that gains a matrix shows every run arriving, and one that loses it every run leaving', () => {
  const build = job(fixture('matrix/after'), 'build')
  const {matrix, ...plain} = build
  assert.ok(matrix)
  const gained = matrixView(plain, build, 'diff')
  assert.deepEqual(
    gained.panels[0].rows.flatMap(row => row.cells.map(item => item.cell.mark)),
    Array.from({length: 6}, () => 'added'),
  )
  assert.deepEqual(gained.count, {after: 6})
  const lost = matrixView(build, plain, 'diff')
  assert.deepEqual(
    lost.panels[0].rows.flatMap(row => row.cells.map(item => item.cell.mark)),
    Array.from({length: 6}, () => 'removed'),
  )
  assert.equal(matrixView(build, plain, 'after'), undefined)
})

test('renamed dimensions never multiply into a vast grid: the runs are listed instead', () => {
  const matrix = prefix => ({
    dimensions: Array.from({length: 8}, (_, at) => ({key: `${prefix}${at}`, values: ['0', '1']})),
    named: [],
    runs: Array.from({length: 256}, (_, n) => ({
      values: Object.fromEntries(Array.from({length: 8}, (__, bit) => [`${prefix}${bit}`, String((n >> bit) & 1)])),
      added: false,
    })),
  })
  const declared = prefix => ({runsOn: [], services: [], actions: [], commands: 0, matrix: matrix(prefix)})
  const started = performance.now()
  const view = matrixView(declared('a'), declared('b'), 'diff')
  assert.ok(performance.now() - started < 2000, 'bounded')
  assert.equal(view.panels.length, 0)
  assert.equal(view.extra.length, 512)
})

test('runs at one place in the grid (a repeated value) are all listed instead', () => {
  const runs = ['20', '20', '22'].map(node => ({values: {node}, added: false}))
  const declared = {
    runsOn: [],
    services: [],
    actions: [],
    commands: 0,
    matrix: {dimensions: [{key: 'node', values: ['20', '20', '22']}], named: [], runs},
  }
  const view = matrixView(declared, declared, 'after')
  assert.equal(view.panels.length, 0)
  assert.equal(view.extra.length, 3)
})

test('a matrix only a run knows keeps both revisions’ expressions', () => {
  const [a, b] = ['a', 'b'].map(name => `$${'{'}{ fromJSON(${name}) }}`)
  const declared = expression => ({runsOn: [], services: [], actions: [], commands: 0, matrix: {dimensions: [], named: [], expression}})
  const view = matrixView(declared(a), declared(b), 'diff')
  assert.equal(view.kind, 'unknown')
  assert.equal(view.before, a)
  assert.equal(view.after, b)
})

test('an include or exclude only a run can match leaves the runs unknown', () => {
  const unresolved = `include: os: $${'{'}{ inputs.os }}`
  const declared = {
    runsOn: [],
    services: [],
    actions: [],
    commands: 0,
    matrix: jobData({data: {matrix: {dimensions: [{key: 'os', values: ['ubuntu-latest']}], unresolved}}}).matrix,
  }
  const view = matrixView(declared, declared, 'after')
  assert.equal(view.kind, 'unknown')
  assert.equal(view.expression, unresolved)
})

/** A diff of the matrix fixture with its push filters replaced, and the frame that draws it. */
async function diffFrame(push, highlighting = 1) {
  const revision = filters => {
    const extraction = structuredClone(fixture('matrix/after'))
    const trigger = entity(extraction, 'trigger:on')
    trigger.data.events = trigger.data.events.map(event => (event.event === 'push' ? {...event, filters} : event))
    return extraction
  }
  const before = revision(push.before)
  const after = revision(push.after)
  const model = comparisonModel(before, after, await engine.compare(before, after))
  const props = {
    model,
    comparing: true,
    diff: true,
    progress: 1,
    highlighting,
    emphasis: () => highlighting,
    selectedId: null,
    onSelect: () => undefined,
    controls: {},
  }
  return {model, frame: {props, side: 'diff', comparing: true, strength: () => highlighting}}
}

test('filters keep every pattern in order: a repeated one can leave, and a reordered list reads as old and new', async () => {
  const {model, frame} = await diffFrame({
    before: [
      {key: 'branches', values: ['main', 'nightly']},
      {key: 'paths', values: ['src/**', '!src/tests/**', 'src/**']},
    ],
    after: [
      {key: 'branches', values: ['nightly', 'main']},
      {key: 'paths', values: ['src/**', '!src/tests/**']},
    ],
  })
  const row = model.entities.find(item => item.id === 'trigger:on')
  const markup = renderToStaticMarkup(createElement(TriggerCard, {row, frame}))
  const marked = tag =>
    [...markup.matchAll(new RegExp(`<${tag} class="pk-value-mark"[^>]*>.*?<code[^>]*>([^<]*)</code>`, 'gu'))].map(match => match[1])
  assert.deepEqual(marked('del'), ['main', 'nightly', 'src/**'])
  assert.deepEqual(marked('ins'), ['nightly', 'main'])
})

test('with highlighting off the diff still marks a change, its hue faded to neutral', async () => {
  const {model, frame} = await diffFrame(
    {before: [{key: 'branches', values: ['main']}], after: [{key: 'branches', values: ['main', 'next']}]},
    0,
  )
  const row = model.entities.find(item => item.id === 'trigger:on')
  const markup = renderToStaticMarkup(createElement(TriggerCard, {row, frame}))
  assert.match(
    markup,
    /<ul class="pk-value-list"[^>]*style="--emphasis:0"><li class="pk-value-item">.*?<ins class="pk-value-mark" data-change="added" data-projections-changed-value="">/u,
  )
})

test('a removed trigger’s filters are removed with it, and an added one’s arrive with it, signed on the event alone', async () => {
  const before = fixture('publish/before')
  const after = fixture('publish/after')
  const model = comparisonModel(before, after, await engine.compare(before, after))
  const props = {
    model,
    comparing: true,
    diff: true,
    progress: 1,
    highlighting: 1,
    emphasis: () => 1,
    selectedId: null,
    onSelect: () => undefined,
    controls: {},
  }
  const frame = {props, side: 'diff', comparing: true, strength: () => 1}
  const markup = renderToStaticMarkup(createElement(TriggerCard, {row: model.entities.find(item => item.id === 'trigger:on'), frame}))
  const marked = tag => [...markup.matchAll(new RegExp(`<${tag} class="pk-value-mark"[^>]*>(.*?)</${tag}>`, 'gu'))].map(match => match[1])
  // A mark's visible text: the runs between its tags, less the words said only to assistive technology.
  const text = html =>
    [...`${html}<`.matchAll(/>([^<]+)</gu)]
      .map(match => match[1])
      .filter(run => !/^(?:Removed|Added): $/u.test(run))
      .join('')
      // Less the word joiner that keeps a sign on its value's line, which draws nothing.
      .replaceAll('\u2060', '')
  assert.deepEqual(marked('del').map(text), ['push', 'paths', 'crates/**', 'Cargo.toml', 'tags', 'v*'])
  assert.deepEqual(marked('ins').map(text), ['release', 'types', 'published'])
  // Only the events carry a sign, their change's icon: their filters are drawn as their content, not as changes of their own.
  assert.deepEqual(
    [...markup.matchAll(/class="pk-icon pk-value-sign" data-icon="(\w+)"/gu)].map(([, icon]) => icon),
    ['removed', 'added'],
  )
  assert.equal(markup.match(/pk-value-sign/gu)?.length, 2)
})

test('a matrix diff says in words which runs and values leave', async () => {
  const before = fixture('matrix/before')
  const after = fixture('matrix/after')
  const model = comparisonModel(before, after, await engine.compare(before, after))
  const props = {
    model,
    comparing: true,
    diff: true,
    progress: 1,
    highlighting: 1,
    emphasis: () => 1,
    selectedId: null,
    onSelect: () => undefined,
    controls: {},
  }
  const frame = {props, side: 'diff', comparing: true, strength: () => 1}
  const markup = renderToStaticMarkup(createElement(JobCard, {row: model.entities.find(item => item.id === 'job:build'), frame}))
  assert.match(
    markup,
    /<th scope="col"><span class="pk-matrix-value pk-region" data-change="removed" data-projections-changed-value=""><span class="pk-matrix-heading" data-projections-identifier="" data-projections-font="code"><span class="sr-only">Removed: <\/span>/u,
  )
  assert.match(
    markup,
    /<span class="pk-matrix-cell pk-region"[^>]* data-change="removed" data-projections-changed-value="">(?:<span class="pk-matrix-content.*?<\/span>)?<span class="sr-only">Removed: /u,
  )
})

/** A point given across then along the layers: the layout runs left to right, so along is `x` and across is `y`. */
const at = (across, along) => ({x: along, y: across})
/** A route of points given as `at` takes them. */
const path = (...points) => points.map(([across, along]) => at(across, along))

/** A laid-out graph: a trigger left of job `a` (the arrow's end at 200, off the trigger's middle), and `b` in its column. */
function jogging(b) {
  const points = new Map([['trigger', at(300, 40)], ['a', at(200, 200)], ...(b ? [['b', at(...b)]] : [])])
  const sizes = new Map([
    ['trigger', {width: 60, height: 120}],
    ['a', {width: 100, height: 300}],
    ['b', {width: 60, height: 120}],
  ])
  const route = path([300, 70], [300, 110], [200, 110], [200, 150])
  const layout = {points, routes: new Map([['t', route]]), shared: new Set(), junctions: [], width: 300, height: 500}
  return {layout, sizes, edges: [{id: 't', from: 'trigger', to: 'a'}]}
}

test('a card with one arrow slides into line with its other end, and the arrow runs straight', () => {
  const {layout, sizes, edges} = jogging()
  const out = straighten(layout, edges, sizes)
  assert.deepEqual(out.points.get('trigger'), at(200, 40))
  assert.deepEqual(
    out.routes.get('t').map(point => point.y),
    [200, 200, 200, 200],
  )
  // Two cards competing for one place: whichever edge comes first in ID order wins, whatever the input order.
  const competing = jogging([420, 40])
  competing.sizes.set('b', {width: 60, height: 120})
  competing.layout.routes.set('s', path([420, 70], [420, 110], [220, 110], [220, 150]))
  const both = [...competing.edges, {id: 's', from: 'b', to: 'c'}]
  competing.sizes.set('c', {width: 10, height: 10})
  competing.layout.points.set('c', at(220, 155))
  const places = [both, both.toReversed()].map(order => {
    const placed = straighten(competing.layout, order, competing.sizes)
    return [placed.points.get('trigger'), placed.points.get('b')]
  })
  assert.deepEqual(places[0], places[1])
  // The layout is shared: the original is untouched.
  assert.deepEqual(layout.points.get('trigger'), at(300, 40))
})

test('a card stays put where sliding would crowd a neighbour in its column or leave the drawing', () => {
  const crowded = jogging([90, 40])
  for (const {layout, sizes, edges} of [crowded, {...jogging(), layout: {...jogging().layout, height: 250}}]) {
    const out = straighten(layout, edges, sizes)
    assert.deepEqual(out.points.get('trigger'), at(300, 40))
    assert.equal(out.routes.get('t'), layout.routes.get('t'))
  }
  // A card that has more than one arrow, or an arrow sharing a junction, isn't moved either.
  const shared = jogging()
  shared.layout.shared.add('t')
  assert.deepEqual(straighten(shared.layout, shared.edges, shared.sizes).points.get('trigger'), at(300, 40))
  // An unrelated arrow running down through where the card would go.
  const crossed = jogging()
  crossed.layout.routes.set('v', path([180, 0], [180, 20], [180, 60], [180, 80]))
  crossed.edges.push({id: 'v', from: 'x', to: 'y'})
  assert.deepEqual(straighten(crossed.layout, crossed.edges, crossed.sizes).points.get('trigger'), at(300, 40))
  // A card between the two ends that the straight arrow would run through.
  const between = jogging([200, 115])
  between.sizes.set('b', {width: 10, height: 40})
  assert.deepEqual(straighten(between.layout, between.edges, between.sizes).points.get('trigger'), at(300, 40))
  // An arrow crossing the straight one between the cards, and one running along it before turning away.
  for (const route of [path([150, 110], [180, 110], [220, 110], [250, 110]), path([200, 80], [200, 110], [230, 120], [260, 140])]) {
    const along = jogging()
    along.layout.routes.set('w', route)
    along.edges.push({id: 'w', from: 'x', to: 'y'})
    assert.deepEqual(straighten(along.layout, along.edges, along.sizes).points.get('trigger'), at(300, 40))
  }
  // An unrelated arrow crossing near the straight one's end, just beyond the card's clearance, also blocks it.
  const unrelated = jogging()
  unrelated.layout.routes.set('w', path([150, 79], [180, 79], [220, 79], [250, 79]))
  unrelated.edges.push({id: 'w', from: 'x', to: 'y'})
  assert.deepEqual(straighten(unrelated.layout, unrelated.edges, unrelated.sizes).points.get('trigger'), at(300, 40))
  // Another arrow meeting the straight one only where both reach job a still lets the trigger slide.
  const meeting = jogging()
  meeting.layout.routes.set('w', path([120, 120], [160, 130], [195, 140], [200, 150]))
  meeting.edges.push({id: 'w', from: 'x', to: 'a'})
  assert.deepEqual(straighten(meeting.layout, meeting.edges, meeting.sizes).points.get('trigger'), at(200, 40))
  const forked = jogging([420, 200])
  forked.edges.push({id: 'u', from: 'trigger', to: 'b'})
  assert.deepEqual(straighten(forked.layout, forked.edges, forked.sizes).points.get('trigger'), at(300, 40))
})

test('the hints keep each layer on one centre line and the layers apart, whatever the jobs’ widths', () => {
  const ids = ['a', 'b', 'c', 'd']
  const rows = ids.map(id => ({id, before: {id}, after: {id}, status: id === 'b' ? 'modified' : 'unchanged'}))
  // Two jobs of different widths in a layer (a column), and a layer one card to the right.
  const points = new Map([
    ['a', {x: 140, y: 100}],
    ['b', {x: 100, y: 300}],
    ['c', {x: 300, y: 100}],
    ['d', {x: 300, y: 300}],
  ])
  const sizes = new Map([
    ['a', {width: 160, height: 80}],
    ['b', {width: 80, height: 80}],
    ['c', {width: 80, height: 80}],
    ['d', {width: 80, height: 80}],
  ])
  const {hints} = changesFirst({points}, rows, sizes)
  assert.equal(hints.get('a').x, hints.get('b').x)
  assert.ok(hints.get('b').y < hints.get('a').y, 'the changed job comes first, at the top')
  assert.equal(hints.get('c').x, hints.get('d').x)
  assert.ok(hints.get('c').x - hints.get('a').x > 100, 'the layers stay apart')
})

test('top to bottom, a card with one arrow slides along its row, and the hints keep each row on one centre line', () => {
  const swap = point => ({x: point.y, y: point.x})
  const {layout, sizes, edges} = jogging()
  const down = {
    ...layout,
    points: new Map([...layout.points].map(([id, point]) => [id, swap(point)])),
    routes: new Map([...layout.routes].map(([id, route]) => [id, route.map(swap)])),
    width: layout.height,
    height: layout.width,
  }
  const turned = new Map([...sizes].map(([id, size]) => [id, {width: size.height, height: size.width}]))
  const out = straighten(down, edges, turned, 'vertical')
  assert.deepEqual(out.points.get('trigger'), {x: 200, y: 40})
  assert.deepEqual(
    out.routes.get('t').map(point => point.x),
    [200, 200, 200, 200],
  )
  // Two jobs of different heights in a row, and a row below: the changed one first, at the left.
  const rows = ['a', 'b', 'c'].map(id => ({id, before: {id}, after: {id}, status: id === 'b' ? 'modified' : 'unchanged'}))
  const points = new Map([
    ['a', {x: 100, y: 140}],
    ['b', {x: 300, y: 100}],
    ['c', {x: 100, y: 300}],
  ])
  const heights = new Map([
    ['a', {width: 80, height: 160}],
    ['b', {width: 80, height: 80}],
    ['c', {width: 80, height: 80}],
  ])
  const {hints} = changesFirst({points}, rows, heights, 'vertical')
  assert.equal(hints.get('a').y, hints.get('b').y)
  assert.ok(hints.get('b').x < hints.get('a').x, 'the changed job comes first, at the left')
  assert.ok(hints.get('c').y - hints.get('a').y > 100, 'the rows stay apart')
})

test('a workflow runs left to right where that fits the stage across at a readable size, else the way that does', () => {
  // The delivery workflow's widths: three columns left to right, or two jobs side by side top to bottom.
  const delivery = {horizontal: 1300, vertical: 650}
  const floor = 2 / 3
  assert.equal(direction(delivery, 1440, 16, floor), 'horizontal', 'a desktop stage holds every column at the floor')
  assert.equal(direction(delivery, 748, 16, floor), 'vertical', 'a narrower stage would open past its edge')
  assert.equal(direction({horizontal: 1300, vertical: 1300}, 748, 16, floor), 'horizontal', 'neither fits: as wide either way')
  // Neither fits a phone: the narrower way pans across the least.
  assert.equal(direction(delivery, 390, 16, floor), 'vertical')
  assert.equal(direction({horizontal: 700, vertical: 3000}, 390, 16, floor), 'horizontal')
  // Text no smaller than the floor at any fit, and a stage not yet measured, keep left to right.
  assert.equal(direction(delivery, 748, 16, 0), 'horizontal')
  assert.equal(direction(delivery, 0, 16, floor), 'horizontal')
  // At the full floor: 1300 units at 2/3 is 866.7 px, plus 32 of padding. A hair less, within the opening's tolerance,
  // could still open at the floor once a short stage fits its height, and scroll sideways.
  assert.equal(direction(delivery, 899, 16, floor), 'horizontal')
  assert.equal(direction(delivery, 894, 16, floor), 'vertical')
})

test('a matrix value that is an object reads as its keys and values, not JSON', () => {
  assert.equal(asText({os: 'ubuntu', otp: '27'}), '{os ubuntu · otp 27}')
  assert.equal(asText({elixir: '1.17', pair: {otp: 27}}), '{elixir 1.17 · pair {otp 27}}')
  // The text is the value's identity in the grid, so values that differ read differently.
  assert.notEqual(asText({node: {version: '20'}}), asText({node: 'version 20'}))
  assert.notEqual(asText({os: 'ubuntu'}), asText('os ubuntu'))
  assert.notEqual(asText({a: 'b · c d'}), asText({a: 'b', c: 'd'}))
  assert.notEqual(asText({'a b': 'c'}), asText({a: 'b c'}))
  assert.notEqual(valueText({os: 'ubuntu'}), valueText('{os ubuntu}'))
  // A list reads as its items, however deep, never as JSON or its shape, so lists that differ read differently.
  assert.equal(asText(['ubuntu', '24.04', 'two words']), '[ubuntu, "24.04", "two words"]')
  assert.notEqual(asText([[1]]), asText([[2]]))
  assert.notEqual(asText([1]), asText(['1']))
  assert.notEqual(asText(['a, b']), asText(['a', 'b']))
  assert.equal(asText([{os: 'ubuntu'}, [1, 2]]), '[{os ubuntu}, [1, 2]]')
  assert.equal(asText('22'), '22')
  assert.equal(asText(22), '22')
})

test('a service reads as the image it runs, each port and each variable, so a new image is a change', () => {
  const service = (image, variable) =>
    jobData({
      id: 'job:e2e',
      kind: 'job',
      label: 'e2e',
      data: {services: ['postgres'], serviceContainers: {postgres: {image, ports: ['5432:5432'], env: [variable]}}},
    })
  const services = data =>
    data.services.flatMap(name => {
      const container = data.serviceContainers[name]
      return [`${name} ${container.image}`, ...container.ports, ...container.env]
    })
  assert.deepEqual(services(service('postgres:15', 'POSTGRES_PASSWORD')), ['postgres postgres:15', '5432:5432', 'POSTGRES_PASSWORD'])
  const card = changed =>
    renderToStaticMarkup(
      createElement(JobCard, {
        row: {id: 'job:e2e', before: changed.before, after: changed.after, status: 'modified'},
        frame: {props: {emphasis: () => 1, progress: 1}, side: 'diff', comparing: true, strength: () => 1},
      }),
    )
  const before = {
    id: 'job:e2e',
    kind: 'job',
    label: 'e2e',
    data: {services: ['postgres'], serviceContainers: {postgres: {image: 'postgres:14'}}},
  }
  const after = {
    id: 'job:e2e',
    kind: 'job',
    label: 'e2e',
    data: {services: ['postgres'], serviceContainers: {postgres: {image: 'postgres:15'}}},
  }
  const markup = card({before, after})
  assert.match(markup, /postgres:14/u)
  assert.match(markup, /postgres:15/u)
})

test('the jobs a changed need joins are read as changed with it', () => {
  const row = status => ({id: status, status, before: status === 'added' ? undefined : {}, after: status === 'removed' ? undefined : {}})
  const link = (from, to, status, part) => ({row: row(status), key: `${from}->${to}`, from, to, ...(part ? {part} : {})})
  const links = [link('build', 'test', 'unchanged'), link('test', 'deploy', 'added'), link('lint', 'build', 'unchanged', 'before')]
  assert.deepEqual([...changedLinkEnds(links, true)].toSorted(), ['build', 'deploy', 'lint', 'test'])
  assert.deepEqual([...changedLinkEnds([link('build', 'test', 'unchanged')], true)], [])
  // One revision draws no changes.
  assert.deepEqual([...changedLinkEnds(links, false)], [])
})

test("a job's continue-on-error is drawn, and a dimension with one value is what every grid run shares", async () => {
  // laravel/framework#61771 (trials#379, F-3b9f5f7fcb43): windows_tests gains `continue-on-error` and an `experimental:
  // [false]` dimension, with an `include` run that is experimental; its runs read as modified with nothing to show why.
  const grid = (experimental, extra) =>
    [8.3, 8.4]
      .flatMap(php =>
        ['prefer-lowest', 'prefer-stable'].map(stability => ({
          added: false,
          values: {php, stability, ...(experimental === undefined ? {} : {experimental})},
        })),
      )
      .concat(extra)
  const included = {added: true, values: {php: 8.6, stability: 'prefer-stable', experimental: true}}
  const windows = (changed, data) => ({
    protocolVersion: 0,
    schema: 'dag/v0',
    entities: [
      {
        id: 'job:windows_tests',
        kind: 'job',
        label: 'windows_tests',
        data: {
          runsOn: ['windows-2025'],
          actions: [],
          commands: 1,
          ...data,
          matrix: {
            dimensions: [
              ...(changed ? [{key: 'experimental', values: [false]}] : []),
              {key: 'php', values: [8.3, 8.4]},
              {key: 'stability', values: ['prefer-lowest', 'prefer-stable']},
            ],
            named: [],
            runs: changed ? grid(false, [included]) : grid(undefined, []),
          },
        },
      },
    ],
    relationships: [],
  })
  const before = windows(false, {}),
    after = windows(true, {continueOnError: ['$', '{{ matrix.experimental }}'].join('')})
  const view = matrixView(jobData(before.entities[0]), jobData(after.entities[0]), 'diff')
  // The one-valued dimension is what the grid's runs share, arriving; the include run says it differs.
  assert.deepEqual(
    view.constants.map(({key, text, mark}) => ({key, text, mark})),
    [{key: 'experimental', text: 'false', mark: 'added'}],
  )
  assert.equal(view.constantsOf, 'grid')
  assert.equal(view.extra[0].label, '8.6 · prefer-stable · experimental true')
  // In one revision, too, the grid's runs say what they share.
  assert.deepEqual(
    matrixView(jobData(after.entities[0]), jobData(after.entities[0]), 'after').constants.map(({key, text}) => `${key} ${text}`),
    ['experimental false'],
  )
  const model = comparisonModel(before, after, await engine.compare(before, after))
  const props = {
    model,
    comparing: true,
    diff: true,
    progress: 1,
    highlighting: 1,
    emphasis: () => 1,
    selectedId: null,
    onSelect: () => undefined,
    controls: {},
  }
  const markup = renderToStaticMarkup(
    createElement(JobCard, {row: model.entities[0], frame: {props, side: 'diff', comparing: true, strength: () => 1}}),
  )
  assert.match(markup, /Continue on error/u)
  assert.match(markup, /matrix\.experimental/u)
  assert.match(markup, /Every grid run/u)
})

test('a run listed beside the grid without a shared key says so, and a grid exclude empties shares what include adds', () => {
  const matrixJob = (dimensions, runs) =>
    jobData({
      id: 'job:test',
      kind: 'job',
      label: 'test',
      data: {runsOn: ['ubuntu'], actions: [], commands: 1, matrix: {dimensions, named: [], runs}},
    })
  // os × experimental: [false], and an include run without `experimental`.
  const missing = matrixJob(
    [
      {key: 'os', values: ['ubuntu', 'windows']},
      {key: 'experimental', values: [false]},
    ],
    [
      {added: false, values: {os: 'ubuntu', experimental: false}},
      {added: false, values: {os: 'windows', experimental: false}},
      {added: true, values: {os: 'macos'}},
    ],
  )
  const view = matrixView(missing, missing, 'after')
  assert.equal(view.constantsOf, 'grid')
  assert.equal(view.extra[0].label, 'macos · experimental —')
  // Every grid combination excluded: what the one included run has is what every run has (os is an axis).
  const sole = matrixJob(
    [
      {key: 'os', values: ['ubuntu', 'windows']},
      {key: 'experimental', values: [false]},
    ],
    [{added: true, values: {os: 'macos', experimental: true}}],
  )
  const alone = matrixView(sole, sole, 'after')
  assert.deepEqual(
    alone.constants.map(({key, text}) => `${key} ${text}`),
    ['experimental true'],
  )
  assert.equal(alone.constantsOf, 'runs')
})

test("the Changes scope draws a job added to an alls-green job's needs, not the whole workflow, and counts the needs it leaves out", async () => {
  // A CI workflow like pydantic's: ten jobs, each started by the trigger, and an alls-green `check` that needs them all.
  const names = Array.from({length: 10}, (_, index) => `test-${index}`)
  const jobEntity = name => ({id: `job:${name}`, kind: 'job', label: name, data: {runsOn: ['ubuntu-latest'], actions: [], commands: 1}})
  const workflow = jobs => ({
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [{id: 'trigger:on', kind: 'trigger', label: 'CI', data: {events: [{event: 'push'}]}}, ...[...jobs, 'check'].map(jobEntity)],
    relationships: [
      ...jobs.map(name => ({id: `triggers:${name}`, kind: 'triggers', from: 'trigger:on', to: `job:${name}`})),
      ...jobs.map(name => ({id: `precedes:${name}:check`, kind: 'precedes', from: `job:${name}`, to: 'job:check'})),
    ],
  })
  const before = workflow(names),
    after = workflow([...names, 'graalpy'])
  const model = comparisonModel(before, after, await engine.compare(before, after))
  const scope = changesScope(model, {query: '', changesOnly: true, ids: null})
  const laidOut = scopedModel(model, scope.shown).model
  // The added job and the ends of its changed needs and start: 3 of 12 cards.
  assert.deepEqual(laidOut.entities.map(row => row.id).toSorted(), ['job:check', 'job:graalpy', 'trigger:on'])
  const shown = new Set(laidOut.entities.map(row => row.id))
  assert.deepEqual([...hiddenNeeds({...scope, all: model}, shown, 'diff')], [['job:check', 10]])
  // A pane counts its own revision's needs; without a scope, nothing is hidden.
  assert.deepEqual([...hiddenNeeds({...scope, all: model}, shown, 'before')], [['job:check', 10]])
  assert.equal(hiddenNeeds(undefined, shown, 'diff').size, 0)
})

test('a scope switch moves each card and arrow both layouts draw, and fades in what only the new one draws', async () => {
  const {morphLayout, layoutTravel, restingLayout} = await import('../node_modules/.cache/test/scope-morph.js')
  const layout = (points, routes) => ({
    points: new Map(Object.entries(points)),
    routes: new Map(Object.entries(routes)),
    sizes: new Map(),
    groups: new Map(),
    blocks: new Map(),
    wraps: new Map(),
    width: 1000,
    height: 600,
  })
  const route = (x1, y1, x2, y2) => [
    {x: x1, y: y1},
    {x: x1 + (x2 - x1) / 3, y: y1},
    {x: x1 + (2 * (x2 - x1)) / 3, y: y2},
    {x: x2, y: y2},
  ]
  const from = restingLayout(layout({trigger: {x: 100, y: 100}, build: {x: 400, y: 100}}, {'trigger>build': route(160, 100, 340, 100)}))
  const to = restingLayout(
    layout({trigger: {x: 100, y: 300}, build: {x: 400, y: 300}, test: {x: 700, y: 300}}, {'trigger>build': route(160, 300, 340, 300)}),
  )
  assert.equal(layoutTravel(from, to), 200)
  const half = morphLayout(from, to, 0.5)
  assert.deepEqual(half.layout.points.get('build'), {x: 400, y: 200}, 'a card both draw is half way')
  assert.deepEqual(half.layout.points.get('test'), {x: 700, y: 300}, 'a card only the new layout draws stands where it goes')
  assert.ok(half.arriving.get('test') < 1, 'and fades in')
  assert.ok(!half.arriving.has('build'))
  const start = half.layout.routes.get('trigger>build')[0]
  assert.ok(start.y > 100 && start.y < 300, 'an arrow both draw moves with its cards')
  assert.equal(morphLayout(from, to, 1).arriving.get('test'), 1)
})

test('a scope switch fades out what only the old layout draws, and grows or shrinks each card and its note with the move', async () => {
  const {morphLayout, restingLayout} = await import('../node_modules/.cache/test/scope-morph.js')
  const layout = (points, routes) => ({
    points: new Map(Object.entries(points)),
    routes: new Map(Object.entries(routes)),
    sizes: new Map(),
    groups: new Map(),
    blocks: new Map(),
    wraps: new Map(),
    width: 1000,
    height: 600,
  })
  const line = [
    {x: 160, y: 100},
    {x: 340, y: 100},
  ]
  const drawing = (nodes, links) => ({nodes: nodes.map(id => ({id})), links})
  const from = restingLayout(
    layout({build: {x: 400, y: 100}, docs: {x: 700, y: 100}}, {'build>docs': line}),
    new Map([
      ['build', {width: 200, height: 90}],
      ['docs', {width: 200, height: 60}],
    ]),
    new Map([['build', 1]]),
    drawing(['build', 'docs'], [{key: 'build>docs', from: 'build', to: 'docs'}]),
  )
  const to = restingLayout(
    layout({build: {x: 400, y: 300}}, {}),
    new Map([['build', {width: 200, height: 78}]]),
    new Map(),
    drawing(['build'], []),
  )
  const early = morphLayout(from, to, 0.25)
  assert.deepEqual(early.layout.points.get('docs'), {x: 700, y: 100}, 'a card only the old layout draws stays where it was')
  assert.ok(early.arriving.get('docs') > 0 && early.arriving.get('docs') < 1, 'fading out')
  assert.ok(early.layout.routes.has('build>docs') && early.arriving.get('build>docs') < 1, 'and so does its arrow')
  assert.deepEqual(
    early.drawing.nodes.map(node => node.id),
    ['build', 'docs'],
    'drawn with its row while it fades',
  )
  assert.equal(early.sizes.get('build').height, 87, 'a card shrinks with the move')
  assert.equal(early.needs.get('build').presence, 0.75, 'and its note shrinks away')
  const late = morphLayout(from, to, 0.75)
  assert.ok(!late.layout.points.has('docs') && !late.drawing.nodes.some(node => node.id === 'docs'), 'gone by the middle')
  assert.equal(late.needs.get('build').presence, 0.25)
})

test('an arrow arriving on a card that grows with the move stays on its face as drawn', async () => {
  const {morphLayout, restingLayout} = await import('../node_modules/.cache/test/scope-morph.js')
  const layout = (points, routes, sizes) => ({
    points: new Map(Object.entries(points)),
    routes: new Map(Object.entries(routes)),
    sizes: new Map(Object.entries(sizes)),
    groups: new Map(),
    blocks: new Map(),
    wraps: new Map(),
    width: 1000,
    height: 600,
  })
  const from = restingLayout(layout({a: {x: 100, y: 100}}, {}, {a: {width: 200, height: 60}}), new Map([['a', {width: 200, height: 60}]]))
  const grown = {a: {width: 200, height: 100}, b: {width: 200, height: 60}}
  const to = restingLayout(
    layout(
      {a: {x: 100, y: 100}, b: {x: 100, y: 400}},
      {
        'a>b': [
          {x: 100, y: 150},
          {x: 100, y: 370},
        ],
      },
      grown,
    ),
    new Map(Object.entries(grown)),
  )
  const frame = morphLayout(from, to, 0.75, new Map([['a>b', {from: 'a', to: 'b'}]]))
  assert.equal(frame.sizes.get('a').height, 90)
  assert.deepEqual(frame.layout.routes.get('a>b')[0], {x: 100, y: 145}, "on the card's bottom as drawn, 45 below its centre")
})

test('an arrow whose card resizes between the layouts is drawn again, carried with its cards, not morphed off them', async () => {
  const {morphLayout, restingLayout} = await import('../node_modules/.cache/test/scope-morph.js')
  const layout = (points, routes, sizes) => ({
    points: new Map(Object.entries(points)),
    routes: new Map(Object.entries(routes)),
    sizes: new Map(Object.entries(sizes)),
    groups: new Map(),
    blocks: new Map(),
    wraps: new Map(),
    width: 1000,
    height: 600,
  })
  const down = (y1, y2) => [
    {x: 100, y: y1},
    {x: 100, y: (y1 + y2) / 2},
    {x: 100, y: y2},
  ]
  // The same faces (build's bottom to test's top), but build grows taller in All, as a card that loses a paragraph would.
  const from = restingLayout(
    layout(
      {build: {x: 100, y: 100}, test: {x: 100, y: 300}},
      {'build>test': down(130, 270)},
      {build: {width: 120, height: 60}, test: {width: 120, height: 60}},
    ),
  )
  const to = restingLayout(
    layout(
      {build: {x: 100, y: 100}, test: {x: 100, y: 300}},
      {'build>test': down(150, 270)},
      {build: {width: 120, height: 100}, test: {width: 120, height: 60}},
    ),
  )
  const half = morphLayout(from, to, 0.5, new Map([['build>test', {from: 'build', to: 'test'}]]))
  // Drawn at its new size at once, build's bottom is at 150: the arrow leaves from there, not from 140 inside it.
  assert.equal(half.layout.routes.get('build>test')[0].y, 150)
  assert.ok(half.arriving.get('build>test') < 1, 'and fades in again')
})

test('an arrow only the new layout draws stays on the cards it joins while they move', async () => {
  const {morphLayout, restingLayout} = await import('../node_modules/.cache/test/scope-morph.js')
  const layout = (points, routes) => ({
    points: new Map(Object.entries(points)),
    routes: new Map(Object.entries(routes)),
    sizes: new Map(),
    groups: new Map(),
    blocks: new Map(),
    wraps: new Map(),
    width: 1000,
    height: 600,
  })
  const from = restingLayout(layout({build: {x: 100, y: 100}, test: {x: 400, y: 100}}, {}))
  const to = restingLayout(
    layout(
      {build: {x: 100, y: 300}, test: {x: 400, y: 300}},
      {
        'build>test': [
          {x: 160, y: 300},
          {x: 250, y: 300},
          {x: 340, y: 300},
        ],
      },
    ),
  )
  const ends = new Map([['build>test', {from: 'build', to: 'test'}]])
  const half = morphLayout(from, to, 0.5, ends)
  const route = half.layout.routes.get('build>test')
  assert.deepEqual(half.layout.points.get('build'), {x: 100, y: 200})
  assert.deepEqual([route[0].y, route.at(-1).y], [200, 200], 'its ends are where its cards are now, not where they are going')
  assert.ok(half.arriving.get('build>test') < 1, 'and it fades in')
})

test('an arrow whose ends change faces as the layout turns is drawn again, fading in on its cards, not slid through them', async () => {
  const {morphLayout, restingLayout} = await import('../node_modules/.cache/test/scope-morph.js')
  const size = {width: 100, height: 40}
  const layout = (points, routes) => ({
    points: new Map(Object.entries(points)),
    routes: new Map(Object.entries(routes)),
    sizes: new Map(Object.keys(points).map(id => [id, size])),
    groups: new Map(),
    blocks: new Map(),
    wraps: new Map(),
    width: 1000,
    height: 600,
  })
  // Left to right, then top to bottom.
  const across = restingLayout(
    layout(
      {build: {x: 100, y: 100}, test: {x: 300, y: 100}},
      {
        'build>test': [
          {x: 150, y: 100},
          {x: 250, y: 100},
        ],
      },
    ),
  )
  const down = restingLayout(
    layout(
      {build: {x: 100, y: 100}, test: {x: 100, y: 300}},
      {
        'build>test': [
          {x: 100, y: 120},
          {x: 100, y: 280},
        ],
      },
    ),
  )
  const half = morphLayout(across, down, 0.5, new Map([['build>test', {from: 'build', to: 'test'}]]))
  assert.ok(half.arriving.get('build>test') < 1, 'drawn again, fading in')
  assert.deepEqual(half.layout.routes.get('build>test')[0], {x: 100, y: 120}, 'from its source, which stays put')
})

test('a move that replaces another mid-fade goes on from how present each arrow was drawn, never flashing it in', async () => {
  const {morphLayout, restingLayout} = await import('../node_modules/.cache/test/scope-morph.js')
  const size = {width: 100, height: 40}
  const layout = (b, route) => ({
    points: new Map([
      ['a', {x: 0, y: 0}],
      ['b', b],
    ]),
    sizes: new Map([
      ['a', size],
      ['b', size],
    ]),
    routes: new Map([['ab', route]]),
  })
  const down = (points, axis = {x: 0, y: 1}) =>
    smoothRoute(
      points.map(([x, y]) => ({x, y})),
      axis,
    )
  const drawn = {
    layout: layout(
      {x: 0, y: 200},
      down([
        [0, 20],
        [0, 180],
      ]),
    ),
    arriving: new Map([['ab', 0.4]]),
  }
  const ends = new Map([['ab', {from: 'a', to: 'b'}]])
  // Its card moves further down: the arrow morphs, rising from 0.4.
  const lower = restingLayout(
    layout(
      {x: 0, y: 260},
      down([
        [0, 20],
        [0, 240],
      ]),
    ),
  )
  assert.ok(Math.abs(morphLayout(drawn, lower, 0.01, ends).arriving.get('ab') - 0.4) < 0.02)
  // Its card moves to the right: the arrow is drawn again, its old course fading out from 0.4.
  const beside = restingLayout(
    layout(
      {x: 200, y: 0},
      down(
        [
          [50, 0],
          [150, 0],
        ],
        {x: 1, y: 0},
      ),
    ),
  )
  assert.ok(Math.abs(morphLayout(drawn, beside, 0.01, ends).arriving.get('ab') - 0.4) < 0.02)
})
