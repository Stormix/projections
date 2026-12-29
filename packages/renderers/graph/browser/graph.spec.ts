import {expect, test} from '@playwright/test'
import type {Extraction} from '@githubnext/projections-schemas'
import {harnessInspector, openRenderer} from '@githubnext/projections-renderer-harness/playwright'
import {checkFailures, checkScenario, openStage, openWorkbench} from '@githubnext/projections-renderer-testing/playwright'
import {featureFlags, fileReflow, layeredWaves, massRemoval, wideFanOut} from '../../kit/browser/fixtures.js'
import {scrubSuite, selectionSuite} from '../../kit/browser/suite.js'
import {paneStatusSuite, statusSuite} from '../../kit/browser/status.js'

scrubSuite([
  fileReflow('graph'),
  fileReflow('graph-horizontal'),
  layeredWaves('graph'),
  featureFlags(),
  wideFanOut(),
  wideFanOut('graph-horizontal'),
  massRemoval(),
])
selectionSuite(fileReflow('graph'), 'file:src/api.ts')
statusSuite(fileReflow('graph'))
statusSuite(layeredWaves('graph'))
paneStatusSuite({...featureFlags(), name: 'feature flags, reversed', before: featureFlags().after, after: featureFlags().before})

test('one bundle serves both orientations, chosen by the definition renderer name', async ({page}) => {
  const {before, after} = fileReflow()
  for (const [name, orientation] of [
    ['graph', 'vertical'],
    ['graph-horizontal', 'horizontal'],
  ] as const) {
    const renderer = await openRenderer(page, {renderer: name, before, after, progress: 1})
    await expect(renderer.frame.locator('svg.graph')).toHaveAttribute('data-orientation', orientation)
  }
})

test('feature flags: level rows, each team straight over its flag, and passkeys takes its two owners well apart', async ({page}) => {
  const {before, after} = featureFlags()
  for (const request of [{extraction: after}, {before, after, progress: 1}]) {
    const renderer = await openRenderer(page, {renderer: 'graph', ...request})
    await expect(renderer.frame.locator('.graph-node')).toHaveCount(6)
    // In the drawing's own units, so the measure is the same at any zoom.
    const drawn = await renderer.frame.locator('svg.graph').evaluate(svg => {
      const scale = (svg as SVGSVGElement).getScreenCTM()!.a
      const origin = svg.getBoundingClientRect()
      const cards = Object.fromEntries(
        [...svg.querySelectorAll<SVGGElement>('.graph-node[data-entity-id]')].map(node => {
          const rect = node.querySelector('.node-surface')!.getBoundingClientRect()
          return [node.dataset.entityId!, {top: (rect.top - origin.top) / scale, x: (rect.left + rect.width / 2 - origin.left) / scale}]
        }),
      )
      const links = Object.fromEntries(
        [...svg.querySelectorAll<SVGGElement>('.graph-link[data-entity-id]')].map(link => {
          const box = link.querySelector<SVGPathElement>('path.graph-edge')!.getBBox()
          const [x, y] = link.dataset.end!.split(',').map(Number)
          return [link.dataset.entityId!, {width: box.width, tip: {x: x!, y: y!}}]
        }),
      )
      return {cards, links}
    })
    for (const row of [
      ['team:design', 'team:payments', 'team:identity'],
      ['flag:dark-mode', 'flag:checkout-v2', 'flag:passkeys'],
    ]) {
      for (const id of row) {
        expect(Math.abs(drawn.cards[id]!.top - drawn.cards[row[0]!]!.top), `${id} level with ${row[0]}`).toBeLessThan(0.5)
      }
    }
    for (const [team, flag] of [
      ['design', 'dark-mode'],
      ['payments', 'checkout-v2'],
      ['identity', 'passkeys'],
    ] as const) {
      expect(Math.abs(drawn.cards[`team:${team}`]!.x - drawn.cards[`flag:${flag}`]!.x), `${team} over ${flag}`).toBeLessThan(0.5)
      expect(drawn.links[`owns:${team}:${flag}`]!.width, `${team} → ${flag} runs straight`).toBeLessThan(0.5)
    }
    const [shared, own] = [drawn.links['owns:payments:passkeys']!.tip, drawn.links['owns:identity:passkeys']!.tip]
    expect(Math.abs(shared.y - own.y)).toBeLessThan(0.5)
    expect(own.x - shared.x, 'arrowheads into passkeys stand well apart').toBeGreaterThan(34)
  }
})

test('extractions render every entity with no comparison language', async ({page}) => {
  const {after} = fileReflow()
  const renderer = await openRenderer(page, {renderer: 'graph', extraction: after})
  await expect(renderer.frame.locator('.graph-node')).toHaveCount(after.entities.length)
  await expect(renderer.frame.locator('.node-emphasis, .node-status, .pk-svg-status')).toHaveCount(0)
  expect((await renderer.state()).steps).toEqual([])
})

test('zoom is a set of host-drawn actions; Ctrl-wheel zoom stays a canvas gesture', async ({page}) => {
  const {before, after} = fileReflow()
  const renderer = await openRenderer(page, {renderer: 'graph', before, after, progress: 1})
  expect((await renderer.state()).controls.map(control => [control.id, control.type])).toEqual([
    ['zoom-out', 'action'],
    ['zoom-fit', 'action'],
    ['zoom-in', 'action'],
    // Card facts: every graph can show the `icon` field's icons and color its cards by kind; badges and relationship
    // colors need data fields and kinds.
    ['icon', 'choice'],
    ['colorBy', 'choice'],
  ])
  const scroller = renderer.frame.locator('.graph-scroll')
  await expect(renderer.frame.locator('.zoom-controls, .graph-footer button[aria-label^="Zoom"]')).toHaveCount(0)
  // The view opens fitted, or on a phone at the 8 px text floor (the test below).
  const zoom = async () => Number(await scroller.getAttribute('data-zoom'))
  await expect.poll(zoom).toBeGreaterThanOrEqual(1)
  const opening = await zoom()
  const step = (value: number) => Math.round(value * 1.5 * 1e6) / 1e6
  const width = () => renderer.frame.locator('svg.graph').evaluate(element => element.getBoundingClientRect().width)
  const opened = await width()
  await renderer.action('zoom-in')
  await expect.poll(zoom).toBeCloseTo(step(opening), 5)
  expect(await width()).toBeGreaterThan(opened * 1.4)
  const zoomed = await zoom()
  await renderer.action('zoom-in')
  await expect.poll(zoom).toBeGreaterThan(zoomed)
  const furthest = await zoom()
  await renderer.action('zoom-out')
  // Stepping back returns exactly, unless the step in stopped at the most a zoom may be.
  if (Math.abs(furthest - step(zoomed)) < 1e-5) await expect.poll(zoom).toBeCloseTo(zoomed, 5)
  else await expect.poll(zoom).toBeLessThan(furthest)
  await renderer.action('zoom-fit')
  await expect(scroller).toHaveAttribute('data-zoom', '1')
  await renderer.action('zoom-out')
  await expect(scroller).toHaveAttribute('data-zoom', '1')
  // An undeclared action is ignored by the host.
  await renderer.action('explode')
  await scroller.dispatchEvent('wheel', {deltaY: -400, ctrlKey: true})
  await expect.poll(async () => Number(await scroller.getAttribute('data-zoom'))).toBeGreaterThan(2)
})

test('a graph too small to read fitted opens at the 8 px text floor, keeps one framing while scrubbing, and Fit shows it all', async ({
  page,
}) => {
  const {before, after} = fileReflow('graph-horizontal')
  // A phone-sized pane: fitting the wide horizontal layout would draw its text at about 4 px.
  const renderer = await openRenderer(page, {
    renderer: 'graph-horizontal',
    before,
    after,
    progress: 0,
    comparisonMode: 'animated',
    width: 390,
    height: 700,
  })
  const scroller = renderer.frame.locator('.graph-scroll')
  const framing = () =>
    scroller.evaluate(element => {
      const svg = element.querySelector('svg.graph')!
      let smallest = Infinity
      for (const text of svg.querySelectorAll<SVGTextContentElement>('text, tspan')) {
        const matrix = text.getScreenCTM()
        if (matrix && text.textContent.trim()) {
          smallest = Math.min(smallest, Number.parseFloat(getComputedStyle(text).fontSize) * Math.hypot(matrix.a, matrix.b))
        }
      }
      return {
        zoom: Number(element.getAttribute('data-zoom')),
        scale: svg.getAttribute('data-scale'),
        viewBox: svg.getAttribute('viewBox'),
        scroll: [element.scrollLeft, element.scrollTop],
        overflows: element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 1,
        smallest,
      }
    })
  await expect.poll(async () => (await framing()).zoom).toBeGreaterThan(1)
  const opening = await framing()
  expect(opening.smallest).toBeCloseTo(8, 1)
  expect(opening.overflows).toBe(true)
  // Opens at the top of the content, never part way down it.
  expect(opening.scroll[1]).toBe(0)
  // Both endpoints share the framing: the scale, viewBox and scroll stay put through the transition and back.
  const ramp = Array.from({length: 21}, (_, index) => index / 20)
  for (const values of [ramp, ramp.toReversed(), [0.7, 0.25, 1, 0.45, 0]]) {
    await renderer.scrub(values, async () => {
      const {zoom, scale, viewBox, scroll} = await framing()
      expect({zoom, scale, viewBox, scroll}).toEqual({
        zoom: opening.zoom,
        scale: opening.scale,
        viewBox: opening.viewBox,
        scroll: opening.scroll,
      })
    })
  }
  // Fit to view still shows everything, however small.
  await renderer.action('zoom-fit')
  await expect(scroller).toHaveAttribute('data-zoom', '1')
  await expect.poll(async () => (await framing()).overflows).toBe(false)
  expect((await framing()).smallest).toBeLessThan(8)
})

test('node names are monospace identifiers that stay inside their cards; kinds stay sans', async ({page}) => {
  const service = (id: string, label: string, kind = 'service') => ({id, kind, label})
  const entities = [
    service('gateway', 'gateway'),
    service('billing', 'legacy-billing-reconciliation-service'),
    service('wide', 'MMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMM'),
    service('file', 'src/integrations/billing/reconcile-ledger.ts', 'file'),
  ]
  const relationships = entities.slice(1).map(entity => ({id: `gateway->${entity.id}`, kind: 'dependency', from: 'gateway', to: entity.id}))
  const before = {protocolVersion: 0 as const, schema: 'graph/v0' as const, entities, relationships}
  const after = {
    ...before,
    entities: entities.map(entity => (entity.id === 'billing' ? {...entity, label: 'billing-reconciliation-service-v2'} : entity)),
  }
  const renderer = await openRenderer(page, {renderer: 'graph', before, after, progress: 0})
  await renderer.scrub([0, 0.25, 0.5, 0.75, 1], async progress => {
    const measured = await renderer.measure<{count: number; proportional: string[]}>('identifiers')
    expect(measured.count, `node names are marked at ${progress}`).toBeGreaterThanOrEqual(entities.length)
    expect(measured.proportional).toEqual([])
    const fonts = await renderer.frame.locator('svg.graph').evaluate(svg => {
      const family = (selector: string) => [
        ...new Set([...svg.querySelectorAll(selector)].map(element => getComputedStyle(element).fontFamily)),
      ]
      const overflowing = [...svg.querySelectorAll<SVGGElement>('.graph-node:not(.graph-group)')].flatMap(node => {
        const card = node.querySelector('.node-surface')!.getBoundingClientRect()
        return [...node.querySelectorAll('.node-label')]
          .filter(label => {
            const box = label.getBoundingClientRect()
            return box.width > 0 && (box.left < card.left || box.right > card.right - 2)
          })
          .map(label => `${node.dataset.entityId}: ${label.textContent}`)
      })
      return {
        labels: family('.node-label'),
        kinds: family('.node-kind'),
        unmarked: svg.querySelectorAll('.node-label:not([data-projections-identifier])').length,
        overflowing,
      }
    })
    expect(fonts.unmarked).toBe(0)
    expect(fonts.overflowing, `labels overflow their cards at ${progress}`).toEqual([])
    expect(
      fonts.kinds.some(family => fonts.labels.includes(family)),
      'kind lines stay sans',
    ).toBe(false)
  })
})

test('a mixed label keeps each run in its font in every comparison mode, Diff included', async ({page}) => {
  const task = (id: string, label: string, labelParts?: {text: string; format: 'text' | 'code'}[]) => ({
    id,
    kind: 'task',
    label,
    ...(labelParts ? {labelParts} : {}),
  })
  const nightly = task('task:nightly', 'Nightly backup', [{text: 'Nightly backup', format: 'text'}])
  const cleanup = task('task:user-cleanup', 'Run user.id cleanup', [
    {text: 'Run ', format: 'text'},
    {text: 'user.id', format: 'code'},
    {text: ' cleanup', format: 'text'},
  ])
  const graph = (entities: ReturnType<typeof task>[]) => ({
    protocolVersion: 0 as const,
    schema: 'graph/v0' as const,
    entities,
    relationships: [],
  })
  const [before, after] = [graph([nightly]), graph([nightly, cleanup])]
  const runs = new Map<string, string[]>()
  for (const comparisonMode of ['animated', 'diff'] as const) {
    const renderer = await openRenderer(page, {renderer: 'graph', before, after, comparisonMode, progress: 1})
    const drawn = await renderer.frame
      .locator('.graph-node[data-entity-id="task:user-cleanup"] .node-label [data-projections-label-run]')
      .evaluateAll(spans => spans.map(run => ({text: run.textContent, font: getComputedStyle(run).fontFamily})))
    // Each run as drawn, its font named by the code run's: `code` in the code run's font, `text` in another.
    const code = drawn.find(run => run.text === 'user.id')?.font
    runs.set(
      comparisonMode,
      drawn.map(run => `${run.font === code ? 'code' : 'text'}:${run.text}`),
    )
    expect(new Set(drawn.map(run => run.font)).size, comparisonMode).toBe(2)
  }
  expect(runs.get('animated')).toEqual(['text:Run ', 'code:user.id', 'text: cleanup'])
  expect(runs.get('diff')).toEqual(runs.get('animated'))
})

test('a wide fan-out wraps into a block whose relationships enter and leave its tray as one', async ({page}) => {
  const {before, after} = wideFanOut()
  for (const request of [{extraction: after}, {before, after, progress: 1}, {before, after, comparisonMode: 'diff' as const}]) {
    // A custom projection declares its words for its kinds, which the trays count in.
    const projection = {id: 'tools', title: 'Tools', kinds: {tool: {noun: {singular: 'tool', plural: 'tools'}}}}
    const renderer = await openRenderer(page, {renderer: 'graph', projection, ...request})
    // In screen pixels: whether a card is in a tray is the same at any zoom.
    const drawn = await renderer.frame.locator('svg.graph').evaluate(svg => {
      const box = (element: Element | null) => {
        const rect = element?.getBoundingClientRect() ?? new DOMRect(Number.NaN, Number.NaN)
        return {left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom}
      }
      const blocks = [...svg.querySelectorAll<SVGGElement>('.graph-block')].map(block => ({
        caption: block.querySelector('.graph-block-caption')?.firstChild?.textContent ?? '',
        counts: [...block.querySelectorAll('.graph-block-change')].map(count => count.textContent),
        icons: [...block.querySelectorAll('.graph-block-change-icon [data-icon]')].map(icon => icon.getAttribute('data-icon')),
        tray: box(block.querySelector('.graph-block-tray')),
      }))
      const cards = [...svg.querySelectorAll<SVGGElement>('.graph-node[data-entity-id]')].map(node => ({
        id: node.dataset.entityId ?? '',
        box: box(node.querySelector('.node-surface')),
      }))
      const links = [...svg.querySelectorAll<SVGGElement>('.graph-link[data-entity-id]')].map(link => ({
        id: link.dataset.entityId ?? '',
        toBlock: link.dataset.toBlock,
        fromBlock: link.dataset.fromBlock,
        d: link.querySelector('path.graph-edge')?.getAttribute('d'),
      }))
      return {blocks, cards, links}
    })
    // The arrivals and the six remaining issue tools: one block each.
    expect(drawn.blocks.map(block => block.caption).toSorted()).toEqual(['6 tools', '8 tools'])
    // In the diff, the arrivals' tray counts them after the added icon, never a text glyph; at an endpoint, nothing is.
    const counted = drawn.blocks.find(block => block.caption.startsWith('8'))
    if ('comparisonMode' in request) expect([counted?.icons, counted?.counts]).toEqual([['added'], ['8']])
    else expect(counted?.icons).toEqual([])
    const tray = drawn.blocks.find(block => block.caption.startsWith('8'))?.tray
    const arrivals = drawn.cards.filter(card => card.id.startsWith('tool:') && card.id.includes('automation'))
    expect(arrivals).toHaveLength(8)
    for (const {id, box} of arrivals) {
      expect(
        tray && box.left >= tray.left && box.right <= tray.right && box.top >= tray.top && box.bottom <= tray.bottom,
        `${id} in its tray`,
      ).toBe(true)
    }
    // Wrapped: in more than one line.
    expect(new Set(arrivals.map(card => Math.round(card.box.top))).size).toBeGreaterThan(1)
    // Every arrival's relationships share one route into the tray and one out of it.
    const into = drawn.links.filter(link => link.id.startsWith('toolset:copilot_automations->'))
    const out = drawn.links.filter(link => link.id.includes('automation') && link.id.endsWith('->scope:repo'))
    expect(into).toHaveLength(8)
    expect(out).toHaveLength(8)
    expect(new Set(into.map(link => link.d)).size).toBe(1)
    expect(new Set(out.map(link => link.d)).size).toBe(1)
    expect(into.every(link => link.toBlock !== undefined) && out.every(link => link.fromBlock !== undefined)).toBe(true)
  }
})

test('16 reports removed together fold into one card that presents them to the host and opens in place', async ({page}) => {
  const fold = 'pk-mass:removed:report:report:chargebacks'
  for (const comparisonMode of ['animated', 'diff'] as const) {
    const renderer = await openStage(page, harnessInspector(), {scenario: 'graph/mass-removal', comparisonMode, progress: 0})
    const card = renderer.frame.locator(`.graph-node[data-entity-id="${fold}"]`)
    await expect(card).toHaveCount(1)
    await expect(card).toHaveAttribute('aria-label', 'Show 16 reports removed')
    await expect(card).toHaveAttribute('aria-expanded', 'false')
    await expect(renderer.frame.locator('.graph-node[data-entity-id^="report:"]')).toHaveCount(0)
    const aliases: unknown = JSON.parse((await card.getAttribute('data-entity-aliases')) ?? '[]')
    expect(aliases).toEqual(expect.arrayContaining(['report:refunds', 'report:refunds->postgres', 'reporting->report:refunds']))
    // The host's selection and hover of a folded report find the card.
    await renderer.select('report:refunds')
    await expect(card).toHaveClass(/\bselected\b/u)
    await expect(card).toHaveAttribute('data-projections-ring-selected', /.*/u)
    await renderer.select(null)
    await renderer.hover('report:refunds')
    await expect(card).toHaveAttribute('data-projections-ring-hover', /.*/u)
    await renderer.hover(null)
    // Activating it opens the reports in place and selects nothing; again folds them.
    await card.click()
    await expect(renderer.frame.locator('.graph-node[data-entity-id^="report:"]')).toHaveCount(16)
    await expect(card).toHaveAttribute('aria-expanded', 'true')
    expect((await renderer.state()).selections).toEqual([])
    await card.click()
    await expect(renderer.frame.locator('.graph-node[data-entity-id^="report:"]')).toHaveCount(0)
  }
  // `--entity` on a folded report opens on its card.
  const focused = await openStage(page, harnessInspector(), {scenario: 'graph/mass-removal', progress: 0, focus: {id: 'report:refunds'}})
  await expect(focused.frame.locator(`.graph-node[data-entity-id="${fold}"]`)).toBeInViewport()
})

/** The Inspector workbench's size for reading a card as a person scrubs it. */
const workbenchViewport = {width: 1280, height: 800}

test('a number that changes by less than its rounding keeps one form at every frame, and changes once, never drawn twice', async ({
  page,
}) => {
  test.slow()
  const scenario = 'graph/size-within-rounding'
  // 2,893 → 2,890 files: the card writes 2.893K and 2.89K, at its endpoints too, a form taken over both revisions,
  // which it says, so the endpoint check lists it as exempt rather than failing it.
  const results = await checkScenario(page, harnessInspector(), scenario, {checks: ['neutral-endpoints']})
  expect(checkFailures(results)).toEqual([])
  expect(results[0]?.details.join('\n')).toMatch(/Exempt \(union form: its number is written as precisely[^)]*\) "fixtures"/u)
  // Scrubbed on the Inspector's slider, holds included, at every 1% both ways: 2.893K, then 2.89K, one at a time.
  await page.setViewportSize(workbenchViewport)
  await openWorkbench(page, harnessInspector(), {scenario})
  await page.getByRole('radio', {name: 'Animated'}).click()
  const slider = page.getByRole('slider', {name: 'Transition'})
  const detail = page.locator('.ph-frame-host iframe').first().contentFrame().locator('.graph-node[data-entity-id="fixtures"] .node-detail')
  const drawn = () =>
    detail.evaluateAll(texts => texts.filter(text => Number(text.getAttribute('opacity') ?? 1) > 0).map(text => text.textContent))
  const view = page.locator('.ph').first()
  /** Moves the slider and waits until the renderer has painted the progress the host asked of it there, holds included. */
  const scrubTo = async (percent: number) => {
    await slider.fill(String(percent))
    await expect
      .poll(
        () =>
          view.evaluate(element => {
            const read = (name: string) => Number(element.getAttribute(name))
            const rendered = element.getAttribute('data-rendered-progress') ?? ''
            return {
              position: Math.round(read('data-position') * 100),
              painted: rendered !== '' && Number(rendered) === read('data-progress'),
            }
          }),
        `${percent}%`,
      )
      .toEqual({position: percent, painted: true})
  }
  for (const [percent, value] of [
    [0, '2.893K'],
    [100, '2.89K'],
  ] as const) {
    await scrubTo(percent)
    await expect.poll(drawn, `${percent}%`).toEqual([value])
  }
  const percents = [...Array.from({length: 101}, (_, at) => at), ...Array.from({length: 101}, (_, at) => 100 - at)]
  for (const percent of percents) {
    await scrubTo(percent)
    const shown = await drawn()
    expect(shown.length, `${percent}%: ${shown.join(', ')}`).toBeLessThanOrEqual(1)
    expect(
      shown.every(text => text === '2.893K' || text === '2.89K'),
      `${percent}%: ${shown.join(', ')}`,
    ).toBe(true)
  }
})

test('a label cut short carries its whole text, the text its font was chosen by', async ({page}) => {
  // Jellyfin's scheduled tasks: a name in words that ends in code is monospace; one all in words is sans. Each is longer
  // than a card's `titleLines` hold, so it wraps and then is cut, keeping its end (`cutKeepingEnd`).
  const tasks = {
    'task:TmdbRefreshUpcomingEpisodes':
      'Refresh upcoming and missing episodes of every series in every library, then their images and people (The MovieDb)',
    'task:RefreshMediaLibrary':
      'Refresh the media library and every collection in it, then its people, their images and the chapters of every video',
  }
  const extraction: Extraction = {
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: Object.entries(tasks).map(([id, label]) => ({id, kind: 'task', label})),
    relationships: [],
  }
  const renderer = await openRenderer(page, {renderer: 'graph', extraction})
  for (const [id, label] of Object.entries(tasks)) {
    const text = renderer.frame.locator(`.graph-node[data-entity-id="${id}"] text.node-label`)
    await expect(text).toHaveAttribute('data-projections-whole-text', label)
    expect(await text.textContent()).toContain('…')
  }
})

test("identical changes are drawn as the comparison groups them, each group's card with what its members share", async ({page}) => {
  const cards = (renderer: Awaited<ReturnType<typeof openStage>>) => renderer.frame.locator('.graph-node[data-entity-id^="pk-same:"]')
  const jobs = (renderer: Awaited<ReturnType<typeof openStage>>, prefix: string) =>
    renderer.frame.locator(`.graph-node[data-entity-id^="${prefix}"]`)
  // In the Changes scope, the default comparator's group of the twelve jobs that gain the same timeout is one card that
  // counts them and opens in place.
  const changes = {query: '', changesOnly: true, ids: null}
  const grouped = await openStage(page, harnessInspector(), {scenario: 'graph/identical-timeouts', comparisonMode: 'diff'})
  await grouped.filter(changes)
  await expect(cards(grouped)).toHaveCount(1)
  await expect(cards(grouped)).toContainText('12 jobs modified')
  await expect(jobs(grouped, 'job:lint-')).toHaveCount(0)
  // A job that gains another timeout, and two whose timeouts move from different values, stay changes of their own.
  await expect(jobs(grouped, 'job:e2e')).toHaveCount(1)
  await expect(jobs(grouped, 'job:deploy-')).toHaveCount(2)
  await cards(grouped).click()
  await expect(jobs(grouped, 'job:lint-')).toHaveCount(6)

  // A comparator file splits them by what they run: the kit's own rule would draw one card, so two are the comparison's.
  const split = await openStage(page, harnessInspector(), {scenario: 'graph/identical-timeouts-by-task', comparisonMode: 'diff'})
  await split.filter(changes)
  await expect(cards(split)).toHaveCount(2)
  for (const task of ['lint', 'test']) {
    const group = cards(split).filter({hasText: `The ${task} jobs now time out after 15 minutes.`})
    await expect(group).toHaveCount(1)
    await expect(group).toContainText('6 jobs modified')
  }
})
