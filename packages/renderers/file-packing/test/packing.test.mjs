import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createNativeEngine} from '@githubnext/projections-engine/native'
import {
  categoryPalette,
  comparisonModel,
  extractionModel,
  fileCategory,
  paletteLegend,
  scheduleSteps,
} from '@githubnext/projections-renderer-kit'
import {languageColor, languageNamed} from '@githubnext/projections-renderer-sdk/languages'
import {defaultThemeTokens} from '@githubnext/projections-renderer-sdk/protocol'
import {
  categoryOf,
  excluded,
  flagsOf,
  formatDelta,
  formatSize,
  isNoSizeChange,
  legendTitle,
  weightOf,
} from '../node_modules/.cache/test/files.js'
import {changeWords, listWords, packingDocument, packingPalette, withHolders} from '../node_modules/.cache/test/document.js'
import {fillInset, flagDots, gapRing, ringRoom, visibleFill} from '../node_modules/.cache/test/ring.js'
import {packSnapshot} from '../node_modules/.cache/test/pack/packing.js'
import {createPackingTransition, diffPacking} from '../node_modules/.cache/test/transition.js'
import {sideSnapshot} from '../node_modules/.cache/test/snapshots.js'
import {depthControl, folderControls} from '../node_modules/.cache/test/controls.js'
import {liesWithin, loneIconSize, placeLabels, statusWidth, statusWords} from '../node_modules/.cache/test/labels.js'
import {changeText, circleChanges, distinctNumbers, widestText} from '../node_modules/.cache/test/changes.js'

const engine = createNativeEngine()
const fixture = name => JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), 'utf8'))
const settings = {weight: entity => weightOf(entity, 'bytes'), category: entity => categoryOf(entity, 'files').key, maxDepth: 12}
const area = {width: 1200, height: 720}

async function sample() {
  const before = fixture('sample-before'),
    after = fixture('sample-after')
  const model = comparisonModel(before, after, await engine.compare(before, after))
  return {before, after, model, schedule: scheduleSteps(model)}
}

/** Visible circles that partly overlap: neither apart nor nested. */
function overlaps(circles, tolerance = 1) {
  const found = []
  for (let i = 0; i < circles.length; i++) {
    for (let j = i + 1; j < circles.length; j++) {
      const a = circles[i],
        b = circles[j]
      const distance = Math.hypot(a.x - b.x, a.y - b.y)
      const nested = distance + Math.min(a.r, b.r) <= Math.max(a.r, b.r) + tolerance
      if (!nested && distance < a.r + b.r - tolerance) found.push(`${a.id} / ${b.id}`)
    }
  }
  return found
}

test('extensions, categories and sizes are read the way repository-map writes them', () => {
  assert.equal(fileCategory('src/view.TSX').key, 'TypeScript', 'TSX is presented as TypeScript')
  assert.equal(fileCategory('docs/Makefile').key, 'Makefile')
  assert.equal(fileCategory('assets/logo.PNG').key, '.png')
  assert.deepEqual(fileCategory('LICENSE.unknownext'), {key: '.unknownext', label: '.unknownext'})
  assert.deepEqual(fileCategory('bin/run'), {key: 'none', label: 'No extension'})
  assert.equal(weightOf({id: 'a', kind: 'file', label: 'a', data: {size: 120, lines: 4}}, 'bytes'), 120)
  assert.equal(weightOf({id: 'a', kind: 'file', label: 'a', data: {size: 120, lines: 4}}, 'lines'), 4)
  assert.equal(weightOf({id: 'b', kind: 'file', label: 'b', data: {size: 9}}, 'lines'), 0, 'a binary file has no lines')
  assert.equal(weightOf({id: 'c', kind: 'module', label: 'c', data: {value: 7}}, 'bytes'), 7)
  assert.equal(formatSize(512, 'bytes'), '512 B')
  assert.equal(formatSize(1536, 'bytes'), '1.5 KB')
  assert.equal(formatSize(3 * 1024 * 1024, 'bytes'), '3 MB')
  assert.equal(formatSize(1, 'lines'), '1 line')
  assert.equal(formatDelta(-340, 'bytes'), '−340 B')
  assert.equal(formatDelta(2048, 'bytes'), '+2 KB')
  assert.equal(formatDelta(0.49, 'bytes'), 'no size change', 'under half a byte rounds to no bytes')
  assert.ok(isNoSizeChange(-0.49))
  assert.ok(!isNoSizeChange(0.5), 'half a byte is a change')
  assert.ok(!isNoSizeChange(-0.5))
  const rules = {dependencies: true, lockfiles: true, hidden: new Set(['docs'])}
  assert.ok(excluded('web/node_modules/react/index.js', rules))
  assert.ok(excluded('rust/Cargo.lock', rules))
  assert.ok(excluded('docs/guide.md', rules))
  assert.ok(!excluded('src/build.ts', rules), 'only whole path segments name build output')
})

test('languages take their Linguist colors; data and docs take distinct palette slots; gray is only for the rest', () => {
  const files = [
    ['src/app.ts', 900],
    ['src/view.tsx', 300],
    ['package-lock.json', 600],
    ['README.md', 50],
    ['config.yml', 40],
    ['notes.weird', 10],
  ]
  const categories = files.map(([path, weight]) => ({category: fileCategory(path), weight}))
  const palette = categoryPalette(categories, 'light')
  assert.deepEqual(
    palette.ranked.map(entry => entry.category.key),
    ['TypeScript', 'JSON', 'Markdown', 'YAML', '.weird'],
    'TSX joins TypeScript; JSON outweighs Markdown',
  )
  const typescript = languageColor(languageNamed('TypeScript'), 'light')
  assert.deepEqual(palette.entry('TypeScript').swatch, {color: typescript}, 'TypeScript takes its calibrated Linguist blue')
  assert.equal(palette.paintOf('TypeScript'), typescript)
  for (const key of ['JSON', 'Markdown', 'YAML', '.weird']) assert.ok(palette.entry(key).slot > 0, `${key} has a palette color, not gray`)
  assert.equal(new Set(palette.ranked.map(entry => entry.paint)).size, 5)
  assert.deepEqual(categoryPalette(categories.toReversed(), 'light').ranked, palette.ranked, 'order never matters')
  const dark = categoryPalette(categories, 'dark')
  for (const entry of palette.ranked) {
    assert.equal(dark.entry(entry.category.key).slot, entry.slot, `${entry.category.key} keeps its slot in dark`)
  }
  const many = categoryPalette(
    Array.from({length: 20}, (_, index) => ({category: fileCategory(`x.e${index}`), weight: 100 - index})),
    'light',
  )
  assert.equal(many.ranked.filter(entry => entry.slot === 0).length, 4, 'past sixteen types the rest share the neutral color')
  const legend = paletteLegend(many, legendTitle('files', 'bytes'))
  assert.equal(legend.items.at(-1).label, '6 other types')
  assert.equal(legend.title, 'Languages and file types, sized by bytes')
  assert.deepEqual(paletteLegend(palette, 'x').items[0], {label: 'TypeScript', color: typescript, shape: 'circle'})
})

test('a packing is deterministic, fills its area, nests files in folders and sizes them by weight', () => {
  const after = fixture('sample-after')
  const model = extractionModel(after)
  const first = packSnapshot(sideSnapshot(model, 'after'), settings, area)
  const second = packSnapshot(sideSnapshot(model, 'after'), settings, area)
  assert.deepEqual([...first.placements], [...second.placements])
  assert.equal(first.root, 'directory:.', 'the single root is not a circle')
  assert.ok(!first.placements.has('directory:.'))
  const circles = [...first.placements].map(([id, placement]) => ({id, ...placement}))
  assert.deepEqual(overlaps(circles), [])
  for (const circle of circles) {
    assert.ok(circle.x - circle.r >= -0.5 && circle.x + circle.r <= area.width + 0.5, `${circle.id} stays inside the width`)
    assert.ok(circle.y - circle.r >= -0.5 && circle.y + circle.r <= area.height + 0.5, `${circle.id} stays inside the height`)
    if (circle.parent) {
      const parent = first.placements.get(circle.parent)
      assert.ok(Math.hypot(circle.x - parent.x, circle.y - parent.y) + circle.r <= parent.r + 0.5, `${circle.id} is inside its folder`)
    }
  }
  const fill = Math.max(first.bounds.width / (area.width - 16), first.bounds.height / (area.height - 16))
  assert.ok(fill > 0.99 && fill < 1.01, 'the packing fills the area along its tighter side')
  const r = id => first.placements.get(id).r
  assert.ok(Math.abs((r('file:src/api/client.ts') / r('file:src/api/types.ts')) ** 2 - 4930 / 1780) < 1e-6, 'area follows bytes')
})

test('the depth limit collapses deeper folders into one circle of their heaviest type', () => {
  const model = extractionModel(fixture('sample-after'))
  const packing = packSnapshot(sideSnapshot(model, 'after'), {...settings, maxDepth: 1}, area)
  const src = packing.placements.get('directory:src')
  assert.equal(src.filled, true)
  assert.equal(src.category, 'TypeScript', 'TypeScript (with TSX) outweighs CSS in src')
  assert.ok(!packing.placements.has('file:src/main.ts'))
  assert.equal(src.value, 4930 + 1780 + 640 + 4120 + 1490 + 1320 + 2290 + 3010 + 2050 + 2760 + 3120 + 1940 + 3650 + 1290)
})

test('a sibling keeps its place when another file in its folder changes', () => {
  const after = fixture('sample-after')
  const grown = structuredClone(after)
  grown.entities.find(entity => entity.id === 'file:src/components/Filters.tsx').data.size *= 3
  const place = extraction => {
    const packing = packSnapshot(sideSnapshot(extractionModel(extraction), 'after'), settings, area)
    const folder = packing.placements.get('directory:src/components')
    const child = packing.placements.get('file:src/components/Button.tsx')
    return Math.atan2(child.y - folder.y, child.x - folder.x)
  }
  const turn = Math.abs(place(after) - place(grown))
  assert.ok(Math.min(turn, 2 * Math.PI - turn) < Math.PI / 3, 'Button.tsx stays on the same side of its folder')
})

test('the before endpoint is that revision packed alone, and the after endpoint continues from it', async () => {
  const {model, schedule, before, after} = await sample()
  const transition = createPackingTransition(model, schedule, settings, area)
  const alone = packSnapshot(sideSnapshot(model, 'before'), settings, area)
  const first = transition.frame(0)
  assert.equal(first.length, before.entities.length - 1, 'every entity but the background root is a circle')
  for (const circle of first) {
    const expected = alone.placements.get(circle.id)
    assert.ok(Math.abs(circle.x - expected.x) < 1e-9 && Math.abs(circle.y - expected.y) < 1e-9 && Math.abs(circle.r - expected.r) < 1e-9)
    assert.equal(circle.opacity, 1)
  }
  const last = transition.frame(1)
  assert.deepEqual(
    last.map(circle => circle.id).toSorted(),
    after.entities
      .map(entity => entity.id)
      .filter(id => id !== 'directory:.')
      .toSorted(),
  )
  assert.deepEqual(overlaps(last), [])
  // Continuing from the before packing keeps unchanged files closer to where they were than packing the after revision alone.
  const cold = packSnapshot(sideSnapshot(model, 'after'), settings, area)
  const drift = placements =>
    model.entities
      .filter(row => row.status === 'unchanged' && row.before && placements.has(row.id) && alone.placements.has(row.id))
      .reduce((sum, row) => {
        const a = alone.placements.get(row.id),
          b = placements.get(row.id)
        return sum + Math.hypot(a.x - b.x, a.y - b.y)
      }, 0)
  assert.ok(drift(transition.last.placements) < drift(cold.placements), 'unchanged files move less')
})

test('removals fade before their room closes, additions get room before they fade in, and nothing collides', async () => {
  const {model, schedule} = await sample()
  const transition = createPackingTransition(model, schedule, settings, area)
  const at = (progress, id) => transition.frame(progress).find(circle => circle.id === id)
  const removal = schedule.find(step => step.kind === 'remove')
  const addition = schedule.find(step => step.entities.includes('file:src/components/Filters.tsx'))
  const removed = 'file:src/vendor/moment.js',
    added = 'file:src/components/Filters.tsx'
  const start = at(0, removed)
  let faded = false
  for (let index = 0; index <= 400; index++) {
    const progress = removal.time - removal.radius + (index / 400) * 2 * removal.radius
    const circle = at(progress, removed)
    if (!circle) {
      faded = true
      continue
    }
    if (circle.opacity > 0.01) {
      assert.ok(!faded, 'a removal never reappears')
      assert.ok(Math.abs(circle.r - start.r) < 1e-6, 'a removal keeps its size while it fades')
    }
  }
  assert.ok(faded)
  const end = at(1, added)
  let shown = false
  for (let index = 0; index <= 400; index++) {
    const progress = addition.time - addition.radius + (index / 400) * 2 * addition.radius
    const circle = at(progress, added)
    if (circle && circle.opacity > 0.01) {
      shown = true
      assert.ok(Math.abs(circle.r - end.r) < 1e-6, 'an addition fades in only once its room is open')
    }
  }
  assert.ok(shown)
  for (let index = 0; index <= 500; index++) {
    const progress = index / 500
    const visible = transition.frame(progress).filter(circle => circle.opacity > 0.01)
    assert.deepEqual(overlaps(visible), [], `no circles collide at ${progress}`)
  }
})

test('a frame is a pure function of progress, whatever the order of seeks', async () => {
  const {model, schedule} = await sample()
  const transition = createPackingTransition(model, schedule, settings, area)
  const forward = Array.from({length: 51}, (_, index) => JSON.stringify(transition.frame(index / 50)))
  const backward = Array.from({length: 51}, (_, index) => JSON.stringify(transition.frame((50 - index) / 50))).toReversed()
  assert.deepEqual(forward, backward)
})

test('the diff packs both revisions at the after scale, so unchanged files keep their size', async () => {
  const {model} = await sample()
  const {circles, after} = diffPacking(model, settings, area)
  const ids = new Set(circles.map(circle => circle.id))
  assert.ok(ids.has('file:src/vendor/moment.js') && ids.has('file:src/search/rank.ts'), 'removed and added files are both drawn')
  for (const circle of circles.filter(candidate => candidate.row.status === 'unchanged' && candidate.filled)) {
    assert.ok(Math.abs(circle.r - after.placements.get(circle.id).r) < 1e-9, `${circle.id} keeps its size`)
  }
  assert.deepEqual(overlaps(circles), [])
})

test('labels never overlap and controls follow the document', async () => {
  const {model, schedule} = await sample()
  const transition = createPackingTransition(model, schedule, settings, area)
  const circles = transition.frame(1)
  const decorations = placeLabels(circles, new Map(), 7.44, 12)
  assert.ok([...decorations.values()].filter(decoration => decoration.text).length > 5)
  assert.equal(decorations.get('file:src/api/client.ts').text, 'client.ts')
  assert.equal(decorations.get('file:src/api/client.ts').status, 'line', 'a large changed file states its status below its name')
  const {controls, ids} = folderControls(['.github', 'docs', 'my folder', 'my-folder'])
  assert.deepEqual(
    controls.map(control => control.id),
    ['show.github', 'show.docs', 'show.my-folder', 'show.my-folder-2'],
  )
  assert.equal(ids.get('my folder'), 'show.my-folder')
  assert.deepEqual(folderControls(['src']).controls, [], 'one folder needs no control')
  assert.deepEqual({max: depthControl(5).max, default: depthControl(5).default}, {max: 5, default: 5})
})

const settingsMap = async () => {
  const before = fixture('settings-before'),
    after = fixture('settings-after')
  return comparisonModel(before, after, await engine.compare(before, after))
}

/**
 * A modified circle's status line names what changed in it (`circleChanges`), in place of `Modified`: its size in what
 * circles are sized by, else in the other metric; bytes exactly when they'd read the same; a kind and flags by name.
 * Where that doesn't fit, its size's difference alone (`compact`).
 */
test("a modified file's status line names how its size changed, and a settings key its kind and flags", async () => {
  const {model} = await sample()
  const row = id => model.entities.find(candidate => candidate.id === id)
  const wordings = (id, measure, mode = 'files', rows = row) => {
    const {full, compact} = circleChanges(rows(id), {measure, mode, locale: 'en-US', name: key => key})
    return {full: full.map(changeText), compact: compact.map(changeText)}
  }
  assert.deepEqual(wordings('file:README.md', 'lines'), {full: ['61 → 70 lines'], compact: ['+9 lines']})
  assert.deepEqual(wordings('file:README.md', 'bytes'), {full: ['2.1 KB → 2.4 KB'], compact: ['+340 B']})
  const readme = circleChanges(row('file:README.md'), {measure: 'lines', mode: 'files', locale: 'en-US', name: key => key})
  assert.deepEqual(statusWords(row('file:README.md'), readme.full), ['61 → 70 lines'])
  assert.deepEqual(statusWords(row('file:README.md'), []), ['Modified'], 'a status alone where no wording fits')
  assert.deepEqual(wordings('file:src/vendor/moment.js', 'bytes'), {full: [], compact: []}, 'a removed file has its status alone')
  const before = fixture('opensource-before'),
    after = fixture('opensource-after')
  const tree = comparisonModel(before, after, await engine.compare(before, after))
  const inTree = id => tree.entities.find(candidate => candidate.id === id)
  // 32,387 and 32,397 bytes both read 31.6 KB; its line count didn't change, so sized by lines it still says its bytes.
  const exact = {full: ['32,387 → 32,397 B'], compact: ['+10 B']}
  assert.deepEqual(wordings('file:host/browser/host.spec.ts', 'bytes', 'files', inTree), exact)
  assert.deepEqual(wordings('file:host/browser/host.spec.ts', 'lines', 'files', inTree), exact)
  const map = await settingsMap()
  const inSettings = id => map.entities.find(candidate => candidate.id === id)
  // hidden and pre-release before, pre-release after: the kind change says it, and pre-release isn't a flag it lost.
  assert.deepEqual(wordings('setting:client.timeout', 'bytes', 'kind', inSettings), {full: ['hidden → pre-release'], compact: []})
  // Too small for a status line, its tooltip and accessible name say it; a file's say its size change, as before.
  const timeout = circleChanges(inSettings('setting:client.timeout'), {measure: 'bytes', mode: 'kind', locale: 'en-US', name: key => key})
  assert.equal(changeWords({now: '1', change: undefined}, timeout, 'kind'), 'hidden → pre-release')
  assert.equal(changeWords({now: '2.4 KB', change: '+340 B (was 2.1 KB)'}, readme, 'files'), '+340 B (was 2.1 KB)')
  const flagged = {
    status: 'modified',
    before: {id: 'k', kind: 'setting', label: 'k', data: {value: 1, flags: ['hidden']}},
    after: {id: 'k', kind: 'setting', label: 'k', data: {value: 2, flags: ['secret']}},
  }
  assert.deepEqual(
    wordings('k', 'bytes', 'kind', () => flagged),
    {
      full: ['weight 1 → 2', 'hidden removed', 'secret added'],
      compact: ['weight +1'],
    },
  )
  // A tiny weight keeps the digits that tell its values and its difference apart.
  const tiny = {status: 'modified', before: {...flagged.before, data: {value: 0.0001}}, after: {...flagged.after, data: {value: 0.0002}}}
  assert.deepEqual(
    wordings('k', 'bytes', 'kind', () => tiny),
    {full: ['weight 0.0001 → 0.0002'], compact: ['weight +0.0001']},
  )
  // A renamed item says its old and new name, rather than `Modified` alone.
  const renamed = {status: 'modified', before: {id: 'k', kind: 'setting', label: 'old'}, after: {id: 'k', kind: 'setting', label: 'new'}}
  assert.deepEqual(
    wordings('k', 'bytes', 'kind', () => renamed),
    {full: ['name old → new'], compact: []},
  )
  // Sized by lines that didn't change, a file's accessible name says the byte change its status line names.
  const spec = circleChanges(inTree('file:host/browser/host.spec.ts'), {measure: 'lines', mode: 'files', locale: 'en-US', name: key => key})
  assert.equal(changeWords({now: '583', change: undefined}, spec, 'files'), '32,387 → 32,397 B')
  // Sized by bytes whose rounded sizes read the same (`31.6 KB`), it says the exact bytes its status line names too.
  const specBytes = circleChanges(inTree('file:host/browser/host.spec.ts'), {
    measure: 'bytes',
    mode: 'files',
    locale: 'en-US',
    name: key => key,
  })
  assert.equal(changeWords({now: '31.6 KB', change: '+10 B (was 31.6 KB)'}, specBytes, 'files'), '32,387 → 32,397 B')
  // A file whose size and flags both changed keeps its flag change after its size's, as its status line names both.
  const sizeAndFlag = {
    status: 'modified',
    before: {id: 'f', kind: 'file', label: 'f', data: {size: 2100, flags: ['generated']}},
    after: {id: 'f', kind: 'file', label: 'f', data: {size: 2440}},
  }
  const both = circleChanges(sizeAndFlag, {measure: 'bytes', mode: 'files', locale: 'en-US', name: key => key})
  assert.equal(changeWords({now: '2.4 KB', change: '+340 B (was 2.1 KB)'}, both, 'files'), '+340 B (was 2.1 KB), generated removed')
})

test('a held pane draws the flag its side has as its value, with no sign', async () => {
  const {changePiece} = await import('../node_modules/.cache/test/status.js')
  const modified = {status: 'modified', glyph: '', icon: 'diff-modified', label: 'Modified'}
  const gained = {type: 'flag', flag: 'Secret', gained: true}
  assert.deepEqual(
    changePiece('s', modified, gained, undefined).map(piece => [piece.part.status, piece.icon]),
    [['added', true]],
    'the diff draws its change icon before it',
  )
  assert.deepEqual(
    changePiece('s', modified, gained, 'after').map(piece => [piece.part.status, piece.icon]),
    [['modified', false]],
  )
  assert.deepEqual(changePiece('s', modified, gained, 'before'), [], 'Before never had it')
})

test('distinctNumbers keeps the digits that tell values apart, and a non-zero one non-zero', () => {
  assert.deepEqual(distinctNumbers([1, 2], 'en-US'), ['1', '2'])
  assert.deepEqual(distinctNumbers([0.0001, 0.0002], 'en-US'), ['0.0001', '0.0002'])
  assert.deepEqual(distinctNumbers([0.0001], 'en-US'), ['0.0001'])
  assert.deepEqual(distinctNumbers([0, 0.00004], 'en-US'), ['0', '0.00004'])
  // In a locale with its own digits too: neither reads as its zero, and they differ.
  const [low, high] = distinctNumbers([0.0001, 0.0002], 'ar-EG')
  assert.notEqual(low, high)
  assert.ok(![low, high].includes((0).toLocaleString('ar-EG')), `${low} and ${high} aren't zero`)
})

test('a status line is measured at its widest: a difference a held pane draws as its side value', () => {
  const values = {type: 'value', before: '1,000,000,000', after: '1,000,000,001', unit: 'B'}
  const delta = {type: 'delta', delta: '+1 B', values}
  assert.equal(widestText(delta), '1,000,000,000 B')
  const row = {id: 'f', status: 'modified', before: {id: 'f', kind: 'file', label: 'f'}, after: {id: 'f', kind: 'file', label: 'f'}}
  assert.deepEqual(statusWords(row, [delta]), ['1,000,000,000 B'])
})

test('a status line is measured with the gap drawn between its changes, a flag after its change icon', async () => {
  const {statusAdvance, statusIcon, statusPartGap} = await import('../node_modules/.cache/test/constants.js')
  const row = {id: 's', status: 'modified', before: {id: 's', kind: 'setting', label: 's'}, after: {id: 's', kind: 'setting', label: 's'}}
  const changes = [
    {type: 'flag', flag: 'Secret', gained: true},
    {type: 'flag', flag: 'Beta', gained: false},
  ]
  // Each flag's name after its icon (no sign), and the gap `StatusLine` draws between the two.
  const icon = 12 * (statusIcon.size + statusIcon.gap)
  assert.equal(statusWidth(row, 12, changes), 'SecretBeta'.length * 12 * statusAdvance + 2 * icon + statusPartGap)
  // A value's change states itself: no icon.
  const value = [{type: 'value', before: '61', after: '70', unit: 'lines'}]
  assert.equal(statusWidth(row, 12, value), changeText(value[0]).length * 12 * statusAdvance)
  // One icon and one string (decision 0076): a renamed and modified file's parts joined, or its rename before what changed.
  const moved = {...row, status: 'modified', renamed: true, before: {...row.before, label: 'old'}, after: {...row.after, label: 'new'}}
  assert.deepEqual(statusWords(moved, []), ['Renamed and modified'])
  assert.deepEqual(statusWords(moved, value), ['Renamed', '61 → 70 lines'])
  assert.equal(statusWidth(moved, 12, []), 'Renamed and modified'.length * 12 * statusAdvance + 12 * (statusIcon.size + statusIcon.gap))
})

/**
 * A modified file names its change as fully as its circle fits: old → new on a large one, its size's difference on a
 * smaller one, and its icon, below its name, where neither fits; never `Modified` alone.
 */
test('a modified file takes the most complete wording that fits, else its icon below its name', () => {
  const row = {id: 'f', status: 'modified', before: {id: 'f', kind: 'file', label: 'f'}, after: {id: 'f', kind: 'file', label: 'f'}}
  const circle = r => ({id: 'f', row, x: 0, y: 0, r, value: 1, depth: 1, filled: true, local: 1, opacity: 1})
  const changes = () => ({
    full: [{type: 'value', before: '12.1 KB', after: '12.4 KB'}],
    compact: [{type: 'delta', delta: '+12,340 B', values: {type: 'value', before: '12.1 KB', after: '12.4 KB'}}],
  })
  const placed = r => placeLabels([circle(r)], new Map([['f', 'README.md']]), 7.44, 12, changes).get('f')
  assert.deepEqual([placed(90).status, placed(90).wording], ['line', 'full'])
  assert.deepEqual([placed(42).status, placed(42).wording], ['line', 'compact'])
  // Where neither wording fits, its icon alone.
  const tight = placed(31)
  assert.equal(tight.status, 'glyph')
  assert.ok(tight.statusY > tight.labelY, `the icon sits below the lifted name (${tight.statusY}, ${tight.labelY})`)
})

test('an icon alone shrinking to clear its dots tries the least size itself', () => {
  // 13 px labels: the least size, 10/12 of 13, isn't a whole number of quarter steps below the full one.
  const least = (13 * 10) / 12
  const clearOnlyAtLeast = half => half * 2 <= least + 1e-9
  assert.equal(loneIconSize(30, 0, {full: 13, least}, clearOnlyAtLeast), least)
  assert.equal(
    loneIconSize(30, 0, {full: 13, least}, () => false),
    undefined,
    'none where even the least size collides',
  )
})

test("an icon alone never covers its file's flag dots", () => {
  const leaf = (flags, r) => {
    const entity = label => ({id: 'f', kind: 'setting', label, data: {value: 1, flags}})
    return {
      id: 'f',
      row: {id: 'f', status: 'modified', renamed: true, before: entity('old'), after: entity('new')},
      x: 0,
      y: 0,
      r,
      value: 1,
      depth: 2,
      filled: true,
      local: 1,
      opacity: 1,
    }
  }
  const font = 12
  let moved = 0
  for (let r = 20; r <= 60; r++) {
    const plain = placeLabels([leaf([], r)], new Map(), 7.44, font).get('f')
    const flagged = placeLabels([leaf(['secret'], r)], new Map(), 7.44, font).get('f')
    if (flagged.status === 'glyph') {
      const half = flagged.iconSize / 2
      for (const dot of flagDots(r, 1, ringRoom(r))) {
        const dx = Math.max(0, Math.abs(dot.x) - half),
          dy = Math.max(0, Math.abs(dot.y - flagged.statusY) - half)
        assert.ok(Math.hypot(dx, dy) >= dot.r, `r=${r}: its icon clears the dot`)
      }
    }
    // Moved off the dot: shrunk, or not drawn.
    if (plain.status === 'glyph' && (flagged.status !== 'glyph' || flagged.iconSize < plain.iconSize)) moved++
  }
  assert.ok(moved > 0, 'some icon would have covered a dot')
})

test("an icon alone lies on a file's uncovered fill or isn't drawn, and a folder's status keeps off what it holds", () => {
  const entity = (id, kind) => ({id, kind, label: id})
  const added = (id, kind) => ({id, status: 'added', after: entity(id, kind)})
  const file = (r, x = 0, y = 0, id = 'f') => ({
    id,
    row: added(id, 'file'),
    x,
    y,
    r,
    value: 1,
    depth: 2,
    filled: true,
    local: 1,
    opacity: 1,
  })
  // An unnamed file's icon, centred: the whole 12 px icon where the fill its ring and gap leave holds it, shrunk to fit
  // down to 10 px (the kit's smallest icon) where it doesn't, and none below that, where the ring alone says it changed.
  // Below the radius a file is named from (`nameRadius`, 20), where its icon is all it shows.
  let shrunk = 0
  for (let r = 5; r < 20; r += 0.25) {
    const decoration = placeLabels([file(r)], new Map(), 7.44, 12).get('f')
    const fill = visibleFill(r, {folder: false, changed: true})
    const least = liesWithin(fill, 0, {width: 5, height: 5})
    assert.equal(decoration.status, least ? 'glyph' : undefined, `r=${r}`)
    if (!least) continue
    assert.equal(decoration.statusY, 0, `r=${r}: centred`)
    const half = decoration.iconSize / 2
    assert.ok(decoration.iconSize >= 10 && decoration.iconSize <= 12, `r=${r}: ${decoration.iconSize}`)
    assert.ok(liesWithin(fill + 1e-9, 0, {width: half, height: half}), `r=${r}: on its fill`)
    assert.deepEqual(decoration.statusHalf, {width: half, height: half}, `r=${r}: its painted box`)
    if (liesWithin(fill, 0, {width: 6, height: 6})) assert.equal(decoration.iconSize, 12, `r=${r}: whole where it fits`)
    else shrunk++
  }
  assert.ok(shrunk > 0, 'some icons shrink to fit')
  // A new folder whose bottom holds a file: its status goes nowhere over it.
  const folder = {id: 'd', row: added('d', 'group'), x: 0, y: 0, r: 30, value: 2, depth: 1, filled: false, local: 1, opacity: 1}
  const inside = file(9, 0, 18, 'low')
  const decoration = placeLabels([folder, inside], new Map(), 7.44, 12).get('d')
  assert.equal(decoration.status, undefined, 'its glyph would cross the file at its bottom')
  assert.equal(
    placeLabels([folder, file(9, 0, -18, 'high')], new Map(), 7.44, 12).get('d').status,
    'glyph',
    'with its bottom clear, it shows',
  )
})

test("kinds take the definition's colors as theme tokens, and the rest the most distinct free slots", async () => {
  const model = await settingsMap()
  const doc = packingDocument(model)
  assert.equal(doc.mode, 'kind')
  assert.equal(doc.flags, true, 'the settings map carries flags')
  const kinds = {secret: {color: 'danger'}, 'pre-release': {color: 'warning'}, setting: {color: 'neutral'}}
  const palette = packingPalette(model, undefined, doc, 'bytes', 'light', kinds)
  assert.deepEqual(palette.entry('secret').swatch, {token: 'chart-11'}, 'danger is the red categorical hue')
  assert.deepEqual(palette.entry('pre-release').swatch, {token: 'chart-15'}, 'warning is the amber categorical hue')
  assert.deepEqual(palette.entry('setting').swatch, {token: 'color-border-emphasis'}, 'neutral is the neutral token')
  const slots = palette.ranked.map(entry => entry.slot).filter(Boolean)
  assert.equal(new Set(slots).size, slots.length, 'no two kinds share a slot, so assigned kinds keep clear of pinned ones')
  const legend = paletteLegend(palette, legendTitle(doc.mode, 'bytes', doc.flags))
  assert.equal(legend.title, 'Kinds, with flags as dots, sized by weight')
  assert.ok(
    legend.items.some(item => item.label === 'setting'),
    'a kind pinned to the neutral color keeps its own legend item',
  )

  // Without definition colors, no two kinds are near each other (the hidden and not-patchable greens of ordered slots).
  const free = packingPalette(model, undefined, doc, 'bytes', 'light')
  const tokens = defaultThemeTokens('light')
  const kindSlots = ['setting', 'hidden', 'secret', 'pre-release', 'not-patchable'].map(key => free.entry(key).slot)
  assert.equal(new Set(kindSlots).size, 5)
  const lab = hex => {
    const linear = [1, 3, 5]
      .map(index => Number.parseInt(hex.slice(index, index + 2), 16) / 255)
      .map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    const [l, m, s2] = [
      0.4122214708 * linear[0] + 0.5363325363 * linear[1] + 0.0514459929 * linear[2],
      0.2119034982 * linear[0] + 0.6806995451 * linear[1] + 0.1073969566 * linear[2],
      0.0883024619 * linear[0] + 0.2817188376 * linear[1] + 0.6299787005 * linear[2],
    ].map(Math.cbrt)
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s2,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s2,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s2,
    ]
  }
  let closest = Infinity
  for (const a of kindSlots) {
    for (const b of kindSlots) {
      if (a < b) closest = Math.min(closest, Math.hypot(...lab(tokens[`chart-${a}`]).map((v, i) => v - lab(tokens[`chart-${b}`])[i])))
    }
  }
  assert.ok(closest > 0.09, `the closest two kinds are ${closest.toFixed(3)} apart`)
})

test('flags are the attributes besides a kind, drawn as dots inside the circle and named in words', () => {
  assert.deepEqual(flagsOf({id: 'k', kind: 'secret', label: 'k', data: {flags: ['secret', 'hidden', 'hidden', 3, 'pre-release']}}), [
    'hidden',
    'pre-release',
  ])
  assert.deepEqual(flagsOf({id: 'k', kind: 'setting', label: 'k', data: {}}), [])
  assert.deepEqual(flagDots(4, 2), [], 'tiny circles carry no dots; their accessible name does')
  for (const r of [6, 8, 14, 40]) {
    const dots = flagDots(r, 3)
    assert.ok(dots.length >= (r >= 14 ? 3 : 1), `as many dots as fit at r ${r}`)
    for (const dot of dots) assert.ok(Math.hypot(dot.x, dot.y) + dot.r <= r - 1.5 + 1e-9, `a dot stays inside the change ring at r ${r}`)
    for (let index = 1; index < dots.length; index++) assert.ok(dots[index].x - dots[index - 1].x >= 2 * dots[index].r, 'dots never touch')
  }
  assert.equal(flagDots(20, 9).length, 4, 'at most four dots')
  // A changed file's dots keep to its fill inside the ring and gap, and a circle large enough for dots keeps them.
  for (const dot of flagDots(9, 2, 3.6)) assert.ok(Math.hypot(Math.abs(dot.x) + dot.r, dot.y + dot.r) <= 9 - 3.6, 'inside the fill')
  assert.ok(flagDots(9, 2, 3.6).length > 0, 'a changed circle keeps its dots')
  assert.equal(listWords(['hidden']), 'hidden')
  assert.equal(listWords(['hidden', 'secret', 'pre-release']), 'hidden, secret and pre-release')
})

test("a folder whose top is taken by its parent's name is named along its bottom, and a long name is abbreviated", () => {
  const row = (id, label) => ({id, status: 'unchanged', before: {id, kind: 'group', label}, after: {id, kind: 'group', label}})
  const circle = (id, label, x, y, r, depth) => ({id, row: row(id, label), x, y, r, depth, filled: false, local: 1, opacity: 1, value: 1})
  const parent = circle('providers', 'providers', 0, 0, 200, 1)
  // The child's top touches the parent's: its name there would overlap "providers".
  const child = circle('atlas', 'atlas', 0, -150, 50, 2)
  const decorations = placeLabels([parent, child], new Map(), 7.44, 12)
  assert.deepEqual([decorations.get('providers').text, decorations.get('providers').arc], ['providers', 'top'])
  assert.deepEqual([decorations.get('atlas').text, decorations.get('atlas').arc], ['atlas', 'bottom'])
  // With its bottom taken too (a sibling's name runs along the sibling's top), it is named inside, abbreviated.
  const sibling = circle('ember', 'ember', 0, -40, 60, 2)
  const wedged = placeLabels([parent, child, sibling], new Map(), 7.44, 12).get('atlas')
  assert.equal(wedged.arc, 'inside')
  assert.ok(wedged.text.startsWith('atl') && wedged.labelY < 0, `named inside its top edge (${wedged.text} at ${wedged.labelY})`)
  // A phone's smaller folder, too small for those lines to hold an abbreviation: named inside where one fits.
  const small = circle('borealis', 'borealis', 0, -172.5, 27.5, 2)
  const below = circle('glacier', 'glacier', 0, -90, 55, 2)
  const phone = placeLabels([parent, small, below], new Map(), 7.44, 12).get('borealis')
  assert.equal(phone.arc, 'inside')
  assert.ok(phone.text?.startsWith('bor') && phone.text.length >= 4, `named inside (${phone.text} at ${phone.labelY})`)
  const long = circle('long', 'aVeryLongProviderNameIndeed', 0, 0, 40, 1)
  const named = placeLabels([long], new Map(), 7.44, 12).get('long')
  assert.ok(named.text.endsWith('…') && named.text.length >= 4, `a long name is abbreviated (${named.text})`)
  assert.equal(placeLabels([circle('tiny', 'tiny', 0, 0, 20, 1)], new Map(), 7.44, 12).get('tiny').text, undefined)
})

test('folders with an emphasized change inside them, at any depth, hold changes: their ring is drawn neutral', () => {
  const drawn = (id, parent, changed, emphasis = 1) => ({id, circle: {parent}, changed, emphasis, holdsChanges: false})
  const holding = items =>
    withHolders(items)
      .filter(item => item.holdsChanges)
      .map(item => item.id)
  assert.deepEqual(
    holding([
      drawn('src', undefined, true),
      drawn('src/api', 'src', false),
      drawn('src/api/a.ts', 'src/api', true),
      drawn('docs', undefined, true),
    ]),
    ['src', 'src/api'],
  )
  // A change not emphasized yet leaves its folders plain.
  assert.deepEqual(holding([drawn('src', undefined, true), drawn('src/a.ts', 'src', true, 0)]), [])
})

test('a muted language fill keeps its accent label at AA contrast, for every language and palette color in both themes and at every mute', async () => {
  const {languages} = await import('../../sdk/vendor/linguist/languages.js')
  const {mutedPaint} = await import('../node_modules/.cache/test/accent.js')
  const {contrast} = await import('../node_modules/.cache/test/ink.js')
  const {mutedShare} = await import('../node_modules/.cache/test/constants.js')
  for (const [mode, column] of [
    ['light', 4],
    ['dark', 5],
  ]) {
    const tokens = defaultThemeTokens(mode)
    const paints = [
      ...languages.map(row => row[column]).filter(Boolean),
      ...Array.from({length: 16}, (_, index) => `var(--projections-chart-${index + 1})`),
      undefined,
    ]
    for (const share of [mutedShare, 0.25, 0.55]) {
      for (const paint of paints) {
        const muted = mutedPaint(paint, tokens, share)
        assert.ok(muted, `${mode} ${paint} resolves`)
        assert.ok(contrast(muted.ink.color, muted.fill) >= 4.5, `${mode} ${share} ${paint}: ${muted.ink.color} on ${muted.fill}`)
      }
    }
  }
})

test("a status lies on its circle's fill only when its whole box does, so a glyph spilling past a small circle keeps its hue", () => {
  const glyph = {width: 6, height: 7.8}
  assert.equal(liesWithin(20, 0, glyph), true)
  assert.equal(liesWithin(7, 0, glyph), false)
  assert.equal(liesWithin(20, 14, glyph), false, 'near the edge, its corners leave the circle')
  // A changed file's ring and gap cover its edge: the glyph must lie on the fill they leave, not the whole circle.
  const file = {folder: false, changed: true}
  assert.equal(visibleFill(10, {folder: false, changed: false}), 10)
  assert.equal(visibleFill(10, file), 6)
  assert.equal(visibleFill(7, file), 3, 'a small circle loses at least the ring and its underlay')
  assert.equal(liesWithin(10, 0, glyph), true)
  assert.equal(liesWithin(visibleFill(10, file), 0, glyph), false, 'at radius 10 the glyph crosses the gap and ring')
  assert.equal(liesWithin(visibleFill(20, file), 0, glyph), true)
  assert.equal(
    liesWithin(visibleFill(7, file), 0, {width: 3.2, height: 3.2}),
    false,
    'at radius 7 a glyph is measured on the 3 px of fill left',
  )
})

test("a small changed file's ring keeps its width and at least a pixel of ground parts it from the fill", () => {
  const file = {folder: false, changed: true}
  for (const r of [5, 7, 10, 20]) {
    const gap = gapRing(r, fillInset(r, file))
    assert.ok(gap, `r=${r} draws a gap`)
    // The gap runs from the ring's inner edge (3 px in) to where the fill shows, at least 1 px wide.
    assert.equal(gap.r + gap.width / 2, r - 3, `r=${r}: the gap starts where the ring ends`)
    assert.ok(gap.width >= 1, `r=${r}: gap ${gap.width}`)
    assert.equal(gap.r - gap.width / 2, visibleFill(r, file), `r=${r}: the gap ends where the fill shows`)
  }
  assert.deepEqual(gapRing(5, fillInset(5, file)), {r: 1.5, width: 1})
  assert.equal(visibleFill(5, file), 1)
  // Smaller than ring and underlay, the gap covers what fill the ring leaves; none where the ring covers it all.
  assert.deepEqual(gapRing(3.5, fillInset(3.5, file)), {r: 0.25, width: 0.5})
  assert.equal(gapRing(3, fillInset(3, file)), undefined)
  assert.equal(gapRing(10, 0), undefined, 'an unchanged file has no gap')
})

test('a scope switch moves and resizes each circle both packings draw, and fades in what only the new one draws', async () => {
  const {morphPacking} = await import('../node_modules/.cache/test/scope-morph.js')
  const circle = (id, x, y, r) => ({id, x, y, r, opacity: 1, depth: 1, filled: true, value: r, local: 1})
  // A 500 px stage: the old view takes in 500 units of the plane, the new one 1,000, drawn half as large.
  const view = (width, scale) => ({x: 0, y: 0, width, height: width, scale})
  const from = {circles: [circle('src', 100, 100, 50)], view: view(500, 1)}
  const to = {circles: [circle('src', 200, 300, 100), circle('docs', 400, 400, 20)], view: view(1000, 0.5)}
  const half = morphPacking(from, to, 0.5)
  const src = half.circles.find(item => item.id === 'src')
  assert.deepEqual([src.x, src.y, src.r], [150, 200, 75])
  assert.ok(half.circles.find(item => item.id === 'docs').opacity < 1)
  // 750 units in view, drawn 500 px wide.
  assert.ok(Math.abs(half.view.scale - 2 / 3) < 1e-9, `scale ${half.view.scale}`)
  assert.equal(morphPacking(from, to, 1).circles.find(item => item.id === 'docs').opacity, 1)
})

test('across a scope switch, every circle stays inside its folder and moves on smoothly', async () => {
  const {morphPacking} = await import('../node_modules/.cache/test/scope-morph.js')
  const circle = (id, x, y, r, parent) => ({
    id,
    x,
    y,
    r,
    opacity: 1,
    depth: parent ? 2 : 1,
    filled: !parent,
    value: r,
    local: 1,
    ...(parent ? {parent} : {}),
  })
  const view = {x: 0, y: 0, width: 500, height: 500, scale: 1}
  // A folder moves and grows from radius 50 to 100; a file in it moves across it, and a new one arrives 80 from its
  // centre, where at 0.8 of the way it would stand outside the folder if drawn where it goes.
  const from = {circles: [circle('src', 200, 200, 50), circle('a', 170, 200, 20, 'src')], view}
  const to = {circles: [circle('src', 260, 200, 100), circle('a', 300, 200, 20, 'src'), circle('c', 340, 200, 20, 'src')], view}
  let last
  for (let step = 0; step <= 20; step++) {
    const {circles} = morphPacking(from, to, step / 20)
    const byId = new Map(circles.map(item => [item.id, item]))
    const folder = byId.get('src')
    for (const item of circles.filter(each => each.parent === 'src')) {
      const out = Math.hypot(item.x - folder.x, item.y - folder.y) + item.r - folder.r
      assert.ok(out <= 1e-9, `${item.id} is inside its folder at ${step / 20}: ${out} out`)
    }
    // No circle moves more than a twentieth of its way, and a little, from one step to the next.
    if (last) {
      for (const item of circles) {
        assert.ok(Math.hypot(item.x - last.get(item.id).x, item.y - last.get(item.id).y) <= 10, `${item.id} jumps at ${step / 20}`)
      }
    }
    last = byId
  }
  assert.deepEqual(
    ['x', 'y', 'r'].map(key => morphPacking(from, to, 1).circles.find(item => item.id === 'c')[key]),
    [340, 200, 20],
  )
})

test('across a scope switch, a circle only the old packing draws closes in its folder as it fades out', async () => {
  const {morphPacking} = await import('../node_modules/.cache/test/scope-morph.js')
  const circle = (id, x, y, r, parent) => ({
    id,
    x,
    y,
    r,
    opacity: 1,
    depth: parent ? 2 : 1,
    filled: !parent,
    value: r,
    local: 1,
    ...(parent ? {parent} : {}),
  })
  const view = {x: 0, y: 0, width: 500, height: 500, scale: 1}
  // A folder moves and grows from radius 50 to 100; a file in it leaves the new packing.
  const from = {circles: [circle('src', 200, 200, 50), circle('gone', 220, 200, 20, 'src')], view}
  const to = {circles: [circle('src', 300, 200, 100)], view}
  const start = morphPacking(from, to, 0).circles.find(item => item.id === 'gone')
  assert.deepEqual([start.x, start.y, start.r, start.opacity], [220, 200, 20, 1], 'drawn as it was')
  let last = start
  for (let step = 1; step <= 10; step++) {
    const {circles} = morphPacking(from, to, step / 20)
    const folder = circles.find(item => item.id === 'src')
    const gone = circles.find(item => item.id === 'gone')
    if (!gone) break
    assert.ok(gone.opacity <= last.opacity && gone.r <= last.r * 2, `it fades and closes at ${step / 20}`)
    assert.ok(Math.hypot(gone.x - folder.x, gone.y - folder.y) + gone.r <= folder.r + 1e-9, `inside its folder at ${step / 20}`)
    last = gone
  }
  assert.ok(last.opacity < 1)
  assert.equal(
    morphPacking(from, to, 1).circles.find(item => item.id === 'gone'),
    undefined,
    'gone once landed',
  )
})

test("a scope switch's travel is how far a circle moves on screen, its view's origin and scale counted", async () => {
  const {packingTravel} = await import('../node_modules/.cache/test/scope-morph.js')
  const circle = {id: 'src', x: 100, y: 100, r: 50, opacity: 1, depth: 1, filled: true, value: 50, local: 1}
  // Placed alike in both packings, but the view moves 200 units across: it travels 200 px on screen.
  const from = {circles: [circle], view: {x: 0, y: 0, width: 500, height: 500, scale: 1}}
  const to = {circles: [circle], view: {x: 200, y: 0, width: 500, height: 500, scale: 1}}
  assert.equal(packingTravel(from, to), 200)
})

test("a leaving folder's name, which the new scope's document has no arc for, is set along an arc of its own", async () => {
  const {createElement} = await import('react')
  const {renderToStaticMarkup} = await import('react-dom/server')
  const {Circles} = await import('../node_modules/.cache/test/circles.js')
  const circle = {id: 'directory:docs', x: 100, y: 100, r: 40, opacity: 0.5, depth: 1, filled: false, value: 40, local: 1}
  const drawn = {
    circle,
    id: circle.id,
    row: {id: circle.id, status: 'unchanged'},
    r: 40,
    emphasis: 0,
    changed: false,
    paint: undefined,
    folder: true,
    select: () => undefined,
    label: 'docs',
    text: 'docs',
    status: undefined,
    labelY: 0,
    statusY: 0,
    arc: 'top',
    flags: [],
    removedGhost: false,
    ground: 'stage',
    holdsChanges: false,
  }
  const circles = () => createElement(Circles, {drawn: [drawn], selectedId: null, arcIds: new Map()})
  // Two packings in one page.
  const markup = renderToStaticMarkup(createElement('svg', null, circles(), circles()))
  const arcs = [...markup.matchAll(/<path id="([^"]+)"/gu)].map(match => match[1])
  assert.equal(arcs.length, 2, markup)
  for (const arc of arcs) {
    assert.ok(arc && arc !== 'undefined', markup)
    assert.ok(markup.includes(`href="#${arc}"`), 'its name follows that arc')
  }
  assert.notEqual(arcs[0], arcs[1], 'each packing names its own arc')
})

test("a folder's curved name and its status are drawn as a halo under every letter, then the letters", async () => {
  const {createElement} = await import('react')
  const {renderToStaticMarkup} = await import('react-dom/server')
  const {Circles} = await import('../node_modules/.cache/test/circles.js')
  const circle = {id: 'directory:docs', x: 100, y: 100, r: 40, opacity: 1, depth: 1, filled: false, value: 40, local: 1}
  const drawn = {
    circle,
    id: circle.id,
    row: {id: circle.id, status: 'added'},
    r: 40,
    emphasis: 1,
    changed: true,
    paint: undefined,
    folder: true,
    select: () => undefined,
    label: 'docs, added',
    text: 'docs',
    status: 'line',
    labelY: 0,
    statusY: 20,
    arc: 'top',
    flags: [],
    removedGhost: false,
    ground: 'stage',
    holdsChanges: false,
    changes: [],
    ink: 'text',
    muted: undefined,
    statusOnFill: false,
  }
  const markup = renderToStaticMarkup(
    createElement(
      'svg',
      null,
      createElement(Circles, {drawn: [drawn], selectedId: null, arcIds: new Map([[circle.id, 'arc-docs']]), font: 12}),
    ),
  )
  // Along a textPath, `paint-order: stroke` paints each glyph's halo over the letter before it: two passes instead.
  const texts = [...markup.matchAll(/<text\b[^>]*>/gu)].map(match => match[0])
  const name = texts.filter(tag => tag.includes('fp-folder-label'))
  assert.equal(name.length, 2, markup)
  assert.match(name[0], /class="[^"]*\bpk-text-halo\b[^"]*"/u)
  assert.match(name[0], /aria-hidden="true"/u)
  assert.match(name[1], /class="[^"]*\bpk-text-ink\b[^"]*"/u)
  assert.doesNotMatch(name[1], /aria-hidden/u)
  assert.equal(markup.match(/<path id="arc-docs"/gu)?.length, 1, 'one arc')
  assert.equal(markup.match(/href="#arc-docs"/gu)?.length, 2, 'both passes follow it')
  // Its status's words, in the row (`fp-status`) at its foot.
  const row = markup.slice(markup.indexOf('fp-status'))
  const status = [...row.matchAll(/<text\b[^>]*>/gu)].map(match => match[0])
  assert.deepEqual(
    status.map(tag => /\bpk-text-(halo|ink)\b/u.exec(tag)?.[1]),
    ['halo', 'ink'],
    markup,
  )
  const styles = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8')
  assert.doesNotMatch(styles, /paint-order/u, 'no label relies on paint-order')
})
