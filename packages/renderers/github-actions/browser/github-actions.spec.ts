import {readFileSync} from 'node:fs'
import {expect, test, type Page} from '@playwright/test'
import type {Extraction} from '@githubnext/projections-schemas'
import type {RendererFocus} from '@githubnext/projections-renderer-sdk/protocol'
import {openStage} from '@githubnext/projections-renderer-testing/playwright'
import {compare, harnessInspector, openRenderer, type RendererHandle} from '@githubnext/projections-renderer-harness/playwright'

const isExtraction = (value: unknown): value is Extraction =>
  typeof value === 'object' && value !== null && 'entities' in value && 'relationships' in value

/** The extractor's golden extraction of a fixture. */
function fixture(name: string): Extraction {
  const url = new URL(`../../../extractors/github-actions-jobs/tests/fixtures/${name}.expected.json`, import.meta.url)
  const value: unknown = JSON.parse(readFileSync(url, 'utf8'))
  if (!isExtraction(value)) throw new Error(`${name} is not an extraction`)
  return value
}

async function open(page: Page, before: Extraction, after: Extraction, mode: 'diff' | 'before' | 'after' | 'one', focus?: RendererFocus) {
  if (mode === 'one') return openRenderer(page, {renderer: 'github-actions', extraction: after})
  const comparison = await compare(before, after)
  return openRenderer(page, {
    renderer: 'github-actions',
    before,
    after,
    comparison,
    ...(focus ? {focus} : {}),
    ...(mode === 'diff'
      ? {comparisonMode: 'diff' as const}
      : {comparisonMode: 'side-by-side' as const, progress: mode === 'before' ? 0 : 1}),
  })
}

/** Every card's box: none overlaps another, and every arrow is drawn. */
async function layout(renderer: RendererHandle) {
  const read = await renderer.frame.locator('.gha-canvas').evaluate(canvas => ({
    cards: [...canvas.querySelectorAll<HTMLElement>('.gha-node')].map(node => {
      const box = node.getBoundingClientRect()
      return {
        id: node.dataset.ghaNode ?? '',
        top: box.top,
        bottom: box.bottom,
        left: box.left,
        right: box.right,
        hidden: getComputedStyle(node).visibility === 'hidden',
      }
    }),
    arrows: canvas.querySelectorAll('.gha-arrow').length,
  }))
  for (const [index, card] of read.cards.entries()) {
    expect(card.hidden, `${card.id} is placed`).toBe(false)
    for (const other of read.cards.slice(index + 1)) {
      const apart =
        card.right <= other.left + 0.5 || other.right <= card.left + 0.5 || card.bottom <= other.top + 0.5 || other.bottom <= card.top + 0.5
      expect(apart, `${card.id} overlaps ${other.id}`).toBe(true)
    }
  }
  return read
}

test('one revision draws the start, every job and the matrix as a grid of named runs', async ({page}) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const extraction = fixture('matrix/after')
  const renderer = await open(page, extraction, extraction, 'one')
  const read = await layout(renderer)
  expect(read.cards.map(card => card.id).toSorted()).toEqual(['job:analyze', 'job:build', 'trigger:on'])
  expect(read.arrows).toBe(2)
  const runs = renderer.frame.locator('[data-entity-id="job:build"] .pk-matrix-cell')
  await expect(runs).toHaveCount(6)
  await expect(runs.first()).toHaveAttribute('title', 'Build on windows-latest for 10.0 TransparentCompiler')
  await expect(renderer.frame.locator('[data-entity-id="trigger:on"]')).toContainText('nightly')
  expect(errors).toEqual([])
})

test('the diff reads a matrix losing a dimension’s values as columns leaving, dashed', async ({page}) => {
  const renderer = await open(page, fixture('matrix/before'), fixture('matrix/after'), 'diff')
  await layout(renderer)
  const build = renderer.frame.locator('[data-entity-id="job:build"]')
  await expect(build.locator('thead .pk-matrix-value[data-change="removed"]')).toHaveCount(4)
  await expect(build.locator('.pk-matrix-cell[data-change="removed"]')).toHaveCount(12)
  await expect(build.locator('.pk-matrix-cell:not([data-change])')).toHaveCount(6)
  const outline = await build
    .locator('.pk-matrix-cell[data-change="removed"]')
    .first()
    .evaluate(cell => getComputedStyle(cell).outlineStyle)
  expect(outline).toBe('dashed')
  // Only removal is dashed: what stays, and an excluded gap, never is.
  const kept = await build
    .locator('.pk-matrix-cell:not([data-change])')
    .first()
    .evaluate(cell => getComputedStyle(cell).outlineStyle)
  expect(kept).not.toBe('dashed')
})

test('a pipeline’s needs are arrows, and its diff marks the jobs and needs that arrive and leave', async ({page}) => {
  const renderer = await open(page, fixture('pipeline/before'), fixture('pipeline/after'), 'diff')
  const read = await layout(renderer)
  expect(read.cards).toHaveLength(10)
  await expect(renderer.frame.locator('[data-entity-id="job:sign"][data-change="added"]')).toHaveCount(1)
  await expect(renderer.frame.locator('.gha-arrow[data-change="removed"]')).toHaveCount(2)
  await expect(renderer.frame.locator('[data-entity-id="job:test"] .pk-matrix-cell[data-vacant]')).toHaveCount(1)
  await expect(renderer.frame.locator('[data-entity-id="job:build"] .gha-expression')).toContainText('fromJSON')
  // A service's new image is a change of its job, read old → new.
  const tests = renderer.frame.locator('[data-entity-id="job:test"]')
  await expect(tests).toHaveAttribute('data-change', 'modified')
  await expect(tests.locator('del')).toContainText(['postgres postgres:15'])
  await expect(tests.locator('ins')).toContainText(['postgres postgres:16'])
})

test('each side-by-side pane draws its own revision', async ({page}) => {
  const before = await open(page, fixture('pipeline/before'), fixture('pipeline/after'), 'before')
  expect((await layout(before)).cards).toHaveLength(8)
  const after = await open(page, fixture('pipeline/before'), fixture('pipeline/after'), 'after')
  expect((await layout(after)).cards).toHaveLength(10)
})

test('a revision without the workflow says the change adds or removes it, not that it declares no jobs', async ({page}) => {
  const absent = fixture('delivery/absent')
  const added = await open(page, absent, fixture('delivery/after'), 'before')
  const before = added.frame.locator('[data-presence]')
  await expect(before.locator('h3')).toHaveText('Workflow not added yet')
  await expect(before.locator('p')).toHaveText("\u2068delivery.yml\u2069 doesn't exist at this revision. This change adds it.")
  await expect(before.locator('code')).toHaveAttribute('title', '.github/workflows/delivery.yml')
  await expect(added.frame.getByText('No jobs')).toHaveCount(0)
  // An absent side takes none of the held pane's change marks.
  await expect(added.frame.locator('[data-change], [data-change-hue]')).toHaveCount(0)
  const removed = await open(page, fixture('delivery/before'), absent, 'after')
  const after = removed.frame.locator('[data-presence]')
  await expect(after.locator('h3')).toHaveText('Workflow removed')
  await expect(after.locator('p')).toHaveText("\u2068delivery.yml\u2069 doesn't exist at this revision. This change removes it.")
  await expect(removed.frame.locator('[data-change], [data-change-hue]')).toHaveCount(0)
  const one = await open(page, absent, absent, 'one')
  await expect(one.frame.locator('[data-presence] h3')).toHaveText('No workflow at this revision')
  await expect(one.frame.locator('[data-presence] p')).toHaveText("\u2068delivery.yml\u2069 doesn't exist at this revision.")
  // The diff draws the workflow arriving: every card, added.
  const diff = await open(page, absent, fixture('delivery/after'), 'diff')
  expect((await layout(diff)).cards.length).toBeGreaterThan(0)
  await expect(diff.frame.locator('[data-presence]')).toHaveCount(0)
})

test('every card keeps its surface whatever its change, in light and dark', async ({page}) => {
  const states = new Set<string>()
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({colorScheme: scheme})
    for (const [before, after] of [
      ['matrix/before', 'matrix/after'],
      ['pipeline/before', 'pipeline/after'],
      // Reversed, its added cards are removed ones.
      ['pipeline/after', 'pipeline/before'],
    ] as const) {
      const renderer = await open(page, fixture(before), fixture(after), 'diff')
      const cards = await renderer.frame.locator('.gha-node > .pk-entity-card').evaluateAll(nodes =>
        nodes.map(node => ({
          id: node.getAttribute('data-entity-id'),
          change: node.getAttribute('data-change') ?? 'unchanged',
          background: getComputedStyle(node).backgroundColor,
        })),
      )
      const surfaces = new Set(cards.map(card => card.background))
      // One surface under every card (a change layers its tint over it), and an opaque one: the stage never shows through.
      expect([...surfaces], `${scheme} ${before}: ${JSON.stringify(cards)}`).toHaveLength(1)
      expect([...surfaces][0]).not.toMatch(/rgba\(.*, 0\)|transparent/u)
      for (const card of cards) states.add(card.change)
      // Only a changed card reserves its status footer in the diff.
      await expect(renderer.frame.locator('.gha-node > .pk-entity-card:not([data-change]) > .pk-change-footer')).toHaveCount(0)
    }
  }
  expect([...states].toSorted(), 'the fixtures cover every change state').toEqual(['added', 'modified', 'removed', 'unchanged'])
})

test('the diff draws a need rewired between other jobs as its old link leaving and its new one arriving', async ({page}) => {
  const after = fixture('pipeline/after')
  const before = structuredClone(after)
  // A need from a job nothing precedes, reaching another job before: rewiring it can't close a cycle.
  const preceded = new Set(before.relationships.map(item => item.to))
  const need = before.relationships.find(item => !preceded.has(item.from))
  if (!need) throw new Error('the pipeline has a first job')
  const other = before.entities.find(item => item.kind === 'job' && ![need.from, need.to].includes(item.id))
  if (!other) throw new Error('the pipeline has another job')
  need.to = other.id
  const renderer = await open(page, before, after, 'diff')
  await layout(renderer)
  const parts = renderer.frame.locator(`.gha-arrow[data-entity-id="${need.id}"]`)
  await expect(parts).toHaveCount(2)
  await expect(parts.and(renderer.frame.locator('[data-change="removed"]'))).toHaveCount(1)
  await expect(parts.and(renderer.frame.locator('[data-change="added"]'))).toHaveCount(1)
})

test('a view opens on the job the host asks it to focus', async ({page}) => {
  await page.setViewportSize({width: 420, height: 480})
  const extraction = fixture('pipeline/after')
  const plain = await openRenderer(page, {renderer: 'github-actions', extraction})
  // The card farthest along the way the workflow runs: right of the others, or below them.
  const across = (await plain.frame.locator('.gha-scroll').getAttribute('data-orientation')) === 'horizontal'
  const last = await plain.frame.locator('.gha-node').evaluateAll(
    (nodes, horizontal) =>
      nodes
        .map(node => ({
          id: node.querySelector('[data-entity-id]')?.getAttribute('data-entity-id') ?? '',
          along: horizontal ? node.getBoundingClientRect().left : node.getBoundingClientRect().top,
        }))
        .reduce((far, item) => (item.along > far.along ? item : far)),
    across,
  )
  const visible = async (renderer: RendererHandle) =>
    renderer.frame.locator('.gha-scroll').evaluate((scroller, id) => {
      const card = scroller.querySelector(`[data-entity-id="${id}"]`)?.getBoundingClientRect()
      const view = scroller.getBoundingClientRect()
      return card !== undefined && card.bottom > view.top && card.top < view.bottom && card.right > view.left && card.left < view.right
    }, last.id)
  expect(await visible(plain), `${last.id} starts past the opening view`).toBe(false)
  const focused = await openRenderer(page, {renderer: 'github-actions', extraction, focus: {id: last.id}})
  expect(await visible(focused), `${last.id} is in the opening view`).toBe(true)
})

test('a wide workflow’s diff asked for its changes opens on its changed jobs, each column’s changes first', async ({page}) => {
  await page.setViewportSize({width: 1280, height: 800})
  const renderer = await open(page, fixture('wide/before'), fixture('wide/after'), 'diff', {on: 'changes'})
  await layout(renderer)
  const changed = ['job:docs', 'job:types-legacy', 'job:unit']
  const seen = await renderer.frame.locator('.gha-scroll').evaluate((scroller, ids) => {
    const view = scroller.getBoundingClientRect()
    return ids.filter(id => {
      const card = scroller.querySelector(`[data-entity-id="${id}"]`)?.getBoundingClientRect()
      return card !== undefined && card.left >= view.left && card.right <= view.right && card.top >= view.top && card.bottom <= view.bottom
    })
  }, changed)
  expect(seen.toSorted(), 'every changed job is wholly in the opening view').toEqual(changed)
})

test('a matrix listed by include wraps its runs rather than widening its card', async ({page}) => {
  const renderer = await open(page, fixture('release/before'), fixture('release/after'), 'diff')
  await layout(renderer)
  const width = await renderer.frame.locator('[data-entity-id="job:build-release"]').evaluate(card => card.getBoundingClientRect().width)
  expect(width, 'the card is about as wide as its facts, not its 16 runs side by side').toBeLessThan(900)
  await expect(renderer.frame.locator('[data-entity-id="job:build-release"] .gha-run')).toHaveCount(16)
})

/** An arrow's shaft as its first and last points. */
async function shaft(renderer: RendererHandle, id: string) {
  const d = await renderer.frame.locator(`.gha-arrow[data-entity-id="${id}"] .gha-arrow-shaft`).getAttribute('d')
  const numbers = [...(d ?? '').matchAll(/-?\d+(?:\.\d+)?/gu)].map(match => Number(match[0]))
  return {
    start: {x: numbers[0] ?? Number.NaN, y: numbers[1] ?? Number.NaN},
    end: {x: numbers.at(-2) ?? Number.NaN, y: numbers.at(-1) ?? Number.NaN},
  }
}

test('a trigger with one arrow sits in line with the job it starts, its arrow straight along the way it runs', async ({page}) => {
  // The matrix workflow with only its wide build job: the triggers card's single arrow reaches it.
  const extraction = structuredClone(fixture('matrix/after'))
  extraction.entities = extraction.entities.filter(item => item.id !== 'job:analyze')
  extraction.relationships = extraction.relationships.filter(item => item.to !== 'job:analyze' && item.from !== 'job:analyze')
  const [arrow] = extraction.relationships
  if (extraction.relationships.length !== 1 || !arrow) throw new Error('one arrow, from the triggers card')
  const renderer = await open(page, extraction, extraction, 'one')
  await layout(renderer)
  const {start, end} = await shaft(renderer, arrow.id)
  // Left to right on a desktop, and top to bottom where only that fits across (a phone).
  if ((await renderer.frame.locator('.gha-scroll').getAttribute('data-orientation')) === 'horizontal') {
    expect(Math.abs(start.y - end.y), `${JSON.stringify({start, end})} runs straight across`).toBeLessThan(0.5)
    expect(end.x, 'and to the right').toBeGreaterThan(start.x)
  } else {
    expect(Math.abs(start.x - end.x), `${JSON.stringify({start, end})} runs straight down`).toBeLessThan(0.5)
    expect(end.y, 'and down').toBeGreaterThan(start.y)
  }
})

/** Each card's stage of the needs: its longest chain of relationships from the trigger. */
function depths(extraction: Extraction): Map<string, number> {
  const depth = new Map(extraction.entities.map(item => [item.id, 0]))
  // As many passes as there are cards reach the end of the longest chain.
  for (const _ of extraction.entities) {
    for (const link of extraction.relationships) depth.set(link.to, Math.max(depth.get(link.to) ?? 0, (depth.get(link.from) ?? 0) + 1))
  }
  return depth
}

test('jobs run a layer per stage of their needs, left to right where every column fits across, else top to bottom', async ({page}) => {
  // The 22 jobs fit a desktop stage across left to right; the long pipeline only top to bottom.
  for (const [name, way] of [
    ['many/after', 'horizontal'],
    ['pipeline/after', 'vertical'],
  ] as const) {
    const extraction = fixture(name)
    const renderer = await open(page, extraction, extraction, 'one')
    await expect(renderer.frame.locator('.gha-scroll'), name).toHaveAttribute('data-orientation', way)
    const {cards} = await layout(renderer)
    const horizontal = way === 'horizontal'
    const depth = depths(extraction)
    const starts = new Map<number, number[]>()
    for (const card of cards) {
      const stage = depth.get(card.id) ?? -1
      starts.set(stage, [...(starts.get(stage) ?? []), horizontal ? card.left : card.top])
    }
    const stages = [...starts.keys()].toSorted((a, b) => a - b)
    expect(stages, `${name}: every card has a stage`).not.toContain(-1)
    for (const [index, stage] of stages.entries()) {
      const layer = starts.get(stage) ?? []
      // A column's cards line up on its left, and a row's on its top, where their arrows arrive.
      expect(Math.max(...layer) - Math.min(...layer), `${name}: stage ${stage} is one layer`).toBeLessThan(1)
      const next = starts.get(stages[index + 1] ?? Number.NaN)
      if (next) expect(next[0], `${name}: stage ${stage + 1} is after stage ${stage}`).toBeGreaterThan(Math.max(...layer))
    }
    for (const link of extraction.relationships) {
      const {start, end} = await shaft(renderer, link.id)
      if (horizontal) expect(end.x, `${name}: ${link.id} points right`).toBeGreaterThan(start.x)
      else expect(end.y, `${name}: ${link.id} points down`).toBeGreaterThan(start.y)
    }
  }
})

test('a workflow turns top to bottom on a stage too narrow for its columns at a readable size, and back', async ({page}) => {
  test.skip(test.info().project.name !== 'chromium-desktop', 'The stage is a fixed size; one engine measures it.')
  const opened = await openStage(page, harnessInspector(), {scenario: 'github-actions/delivery', width: 1056, height: 520})
  const scroller = opened.frame.locator('.gha-scroll')
  const sideways = () => scroller.evaluate(element => element.scrollWidth - element.clientWidth)
  await expect(scroller).toHaveAttribute('data-orientation', 'horizontal')
  // As narrow as a gallery's stage at a 1440 px window: left to right would open at the floor, its trigger cut off.
  await opened.setWidth(748)
  await expect(scroller).toHaveAttribute('data-orientation', 'vertical')
  expect(await sideways(), 'every card fits across').toBeLessThanOrEqual(1)
  await opened.setWidth(1056)
  await expect(scroller).toHaveAttribute('data-orientation', 'horizontal')
  expect(await sideways(), 'every column fits across').toBeLessThanOrEqual(1)
})

test('both sides of a comparison run the same way, chosen by its diff', async ({page}) => {
  test.skip(test.info().project.name !== 'chromium-desktop', 'The stage is a fixed size; one engine measures it.')
  // Its Before and After cards are a little different in width either side of where 1056 px fits left to right. The
  // diff, each end of a progress, and each held pane of side by side (which draws only its side's values).
  const ways = []
  for (const [comparisonMode, progress, pane] of [
    ['diff', 1, undefined],
    ['animated', 0, undefined],
    ['animated', 1, undefined],
    ['side-by-side', 0, 'before'],
    ['side-by-side', 1, 'after'],
  ] as const) {
    const opened = await openStage(page, harnessInspector(), {
      scenario: 'github-actions/steps',
      width: 1056,
      height: 520,
      comparisonMode,
      progress,
      ...(pane ? {pane} : {}),
    })
    const scroller = opened.frame.locator('.gha-scroll')
    await expect(scroller).toHaveAttribute('data-orientation', /./u)
    ways.push(await scroller.getAttribute('data-orientation'))
    // The diff's cards it measured are gone before it paints.
    await expect(opened.frame.locator('.gha-measure')).toHaveCount(0)
  }
  expect(new Set(ways).size, `the diff, Before, After and the panes run ${ways.join(', ')}`).toBe(1)
})

test('a 22-job workflow opens at a readable size, every column in view, and grows down rather than past the right edge', async ({page}) => {
  await page.setViewportSize({width: 1440, height: 900})
  const before = fixture('many/before'),
    after = fixture('many/after')
  const renderer = await openRenderer(page, {
    renderer: 'github-actions',
    before,
    after,
    comparison: await compare(before, after),
    comparisonMode: 'diff',
    height: 900,
  })
  await layout(renderer)
  const read = await renderer.frame.locator('.gha-scroll').evaluate(scroller => {
    const scale = Number(scroller.querySelector<HTMLElement>('.gha-canvas')?.dataset.scale)
    const sizes = [...scroller.querySelectorAll<HTMLElement>('.gha-node *')]
      .filter(element => [...element.childNodes].some(node => node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim() !== ''))
      .map(element => Number.parseFloat(getComputedStyle(element).fontSize))
    return {
      smallest: Math.min(...sizes) * scale,
      across: scroller.scrollWidth - scroller.clientWidth,
      down: scroller.scrollHeight - scroller.clientHeight,
    }
  })
  expect(read.smallest, 'no text below the 8px floor').toBeGreaterThanOrEqual(7.95)
  expect(read.across, 'every column fits across').toBeLessThanOrEqual(1)
  expect(read.down, 'the stacked jobs scroll down').toBeGreaterThan(0)
})

test('the Changes scope of a job added beside many others draws that job and its trigger, not every job', async ({page}) => {
  // laravel/framework#62610 (trials#379, F-a47a0731627d): databases.yml runs 15 independent database jobs, and adding
  // PostgreSQL 19 drew all 16 cards.
  const job = (name: string) => ({id: `job:${name}`, kind: 'job', label: name, data: {runsOn: ['ubuntu-24.04'], actions: [], commands: 3}})
  const workflow = (names: string[]): Extraction => ({
    protocolVersion: 0,
    schema: 'dag/v0',
    entities: [{id: 'trigger:on', kind: 'trigger', label: 'databases', data: {events: [{event: 'push'}]}}, ...names.map(job)],
    relationships: names.map(name => ({id: `triggers:${name}`, kind: 'triggers', from: 'trigger:on', to: `job:${name}`})),
  })
  const databases = [
    'mysql_57',
    'mysql_8',
    'mysql_9',
    'mariadb_10',
    'mariadb_11',
    'pgsql_14',
    'pgsql_15',
    'pgsql_16',
    'pgsql_17',
    'pgsql_18',
    'mssql_2019',
    'mssql_2022',
    'sqlite',
    'sqlite_wal',
    'mongodb',
  ]
  const renderer = await openRenderer(page, {
    renderer: 'github-actions',
    before: workflow(databases),
    after: workflow([...databases, 'pgsql_19']),
    comparisonMode: 'diff',
    filter: {query: '', changesOnly: true, ids: null},
  })
  const cards = renderer.frame.locator('.gha-node [data-entity-id]')
  await expect(cards).toHaveCount(2)
  expect((await cards.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-entity-id') ?? ''))).toSorted()).toEqual([
    'job:pgsql_19',
    'trigger:on',
  ])
})
