import {expect, test, type Frame, type Page} from '@playwright/test'
import {openStage} from '@githubnext/projections-renderer-testing/playwright'
import type {StageSubject} from '@githubnext/projections-renderer-testing'
import {harnessInspector} from '@githubnext/projections-renderer-harness/playwright'

declare global {
  /** Every view a graph frame committed: its zoom over the fit, its drawing's width and its stage's. */
  var graphViews: {zoom: number; drawn: number; stage: number; left: number; top: number; label: string | null}[] | undefined
}

/** Records, in every renderer frame, each view its graph commits, however briefly it's shown. */
async function recordGraphViews(page: Page): Promise<void> {
  await page.addInitScript(() => {
    if (globalThis.window === globalThis.top) return
    globalThis.graphViews = []
    const record = () => {
      const scroller = document.querySelector<HTMLElement>('.graph-scroll')
      const drawing = scroller?.querySelector<SVGSVGElement>('svg.graph')
      if (!scroller || !drawing || !Number(drawing.dataset.scale)) return
      globalThis.graphViews!.push({
        zoom: Number(scroller.dataset.zoom),
        drawn: Number.parseFloat(drawing.style.width),
        stage: scroller.clientWidth,
        left: scroller.scrollLeft,
        top: scroller.scrollTop,
        label: drawing.getAttribute('aria-label'),
      })
    }
    new MutationObserver(record).observe(document, {subtree: true, attributes: true, attributeFilter: ['data-zoom', 'style', 'aria-label']})
  })
}

/** What a host's Changes scope shows: the changes and the items their relationships join (see `changeContext`). */
function changesScope(subject: StageSubject): string[] {
  if (subject.mode !== 'comparison') throw new Error('a comparison has a Changes scope')
  const relationships = new Map([...subject.before.relationships, ...subject.after.relationships].map(row => [row.id, row]))
  const shown = new Set<string>()
  for (const change of subject.comparison.changes) {
    if (change.status === 'unchanged') continue
    for (const id of [...change.before, ...change.after]) {
      shown.add(id)
      const relationship = change.collection === 'relationships' ? relationships.get(id) : undefined
      if (relationship) shown.add(relationship.from).add(relationship.to)
    }
  }
  return [...shown]
}

async function rendererFrame(page: Page): Promise<Frame> {
  const frame = await (await page.locator('#stage-frame iframe').elementHandle()).contentFrame()
  if (!frame) throw new Error('no renderer frame')
  return frame
}

/** An item the comparison adds: in the whole graph and in its Changes scope alike. */
function addedItem(subject: StageSubject): string {
  if (subject.mode !== 'comparison') throw new Error('a comparison adds items')
  const added = subject.comparison.changes.find(change => change.status === 'added' && change.collection === 'entities')
  if (!added) throw new Error('the comparison adds no item')
  return added.after[0]!
}

/**
 * A host draws every item before it chooses its scope, then sends the Changes scope, which the graph lays out again in
 * the background. Until that layout arrives the graph draws the old one, and keeps the view it opened: the scope never
 * moves the view on its own (only a focus the host asks for does), and dropping a focus it opened on (one item, from
 * the host) jumped back to the whole graph's fit until the focus was framed again. The stage is narrow enough that the old layout opens fitted
 * below full size (and above the text floor), so the changes alone, or one item, would fill it larger.
 */
for (const focused of [false, true]) {
  test(`a graph keeps its opening view${focused ? ' on a focused item' : ''} while the Changes scope is laid out`, async ({page}, info) => {
    test.skip(info.project.name !== 'chromium-desktop', 'One host timing case, in desktop Chromium.')
    await recordGraphViews(page)
    const inspector = harnessInspector()
    const scenario = 'graph/platform-worker'
    const load = {scenario, comparisonMode: 'diff', width: 520} as const
    const plain = await openStage(page, inspector, load)
    const stage = focused ? await openStage(page, inspector, {...load, focus: {id: addedItem(plain.subject)}}) : plain
    const frame = await rendererFrame(page)
    const drawing = frame.locator('svg.graph')
    await expect(drawing).toBeVisible()
    const everything = (await drawing.getAttribute('aria-label'))!
    const opened = (await frame.evaluate(() => globalThis.graphViews!.splice(0))).at(-1)!
    if (focused) expect(opened.zoom, 'the focus opens zoomed in on its item').toBeGreaterThan(1)
    else expect(opened.drawn, 'the whole graph opens fitted').toBeLessThanOrEqual(opened.stage + 1)
    await stage.filter({query: '', changesOnly: true, ids: null, scope: changesScope(stage.subject)})
    await expect(drawing).not.toHaveAttribute('aria-label', everything)
    await stage.seek(1)
    const views = await frame.evaluate(() => globalThis.graphViews!.splice(0))
    for (const view of views) {
      if (view.label === everything) {
        expect({zoom: view.zoom, left: view.left, top: view.top}, 'the old layout keeps its opening view').toEqual({
          zoom: opened.zoom,
          left: opened.left,
          top: opened.top,
        })
      }
      if (!focused) expect(view.drawn, `${view.label} at zoom ${view.zoom}`).toBeLessThanOrEqual(view.stage + 1)
    }
  })
}

/**
 * A host that has its scope before the frame is ready sends it right after the documents, so it arrives while the
 * graph lays out every item. That layout is already out of date when it's done: the graph waits for the scope's own
 * rather than first drawing every item, which opened framed on the changes within them, past the stage, and then
 * jumped. Every view it commits is the scope's layout, fitted.
 */
test('a graph whose scope arrives with its documents opens on the scope, never on every item first', async ({page}, info) => {
  test.skip(info.project.name !== 'chromium-desktop', 'One host timing case, in desktop Chromium.')
  await recordGraphViews(page)
  const inspector = harnessInspector()
  const load = {scenario: 'graph/platform-worker', comparisonMode: 'diff', width: 520} as const
  const {subject} = await openStage(page, inspector, load)
  const everything = await (await rendererFrame(page)).locator('svg.graph').getAttribute('aria-label')
  await openStage(page, inspector, {...load, filter: {query: '', changesOnly: true, ids: null, scope: changesScope(subject)}})
  const frame = await rendererFrame(page)
  await expect(frame.locator('svg.graph')).toBeVisible()
  const views = await frame.evaluate(() => globalThis.graphViews!.splice(0))
  expect(views.length, 'the graph was drawn').toBeGreaterThan(0)
  const labels = [...new Set(views.map(view => view.label))]
  expect(labels, 'one layout, the scope’s').toHaveLength(1)
  expect(labels[0], 'the scope, not every item').not.toBe(everything)
  for (const view of views) expect(view.drawn, `${view.label} at zoom ${view.zoom}`).toBeLessThanOrEqual(view.stage + 1)
})

/**
 * A modified card keeps its unchanged links and the cards they reach, as context (the kit's `modifiedNeighbourhood`).
 * That context mustn't push a diff past the narrowest gallery stage at the text floor: three endpoints change style,
 * and their Changes scope (the endpoints, their specifications and the aggregate they reach) opens across a 588px
 * stage, with nothing to scroll sideways, and draws the context it promises.
 */
test('context neighbours keep a Changes scope within its stage: endpoint-access opens across 588px', async ({page}, info) => {
  test.skip(info.project.name !== 'chromium-desktop', 'The stage is a fixed size; one engine measures it.')
  const inspector = harnessInspector()
  const load = {scenario: 'graph/endpoint-access', comparisonMode: 'diff', width: 588, height: 640} as const
  const {subject} = await openStage(page, inspector, load)
  await openStage(page, inspector, {...load, filter: {query: '', changesOnly: true, ids: null, scope: changesScope(subject)}})
  const frame = await rendererFrame(page)
  await expect(frame.locator('svg.graph')).toBeVisible()
  for (const context of ['ItemsPage', 'ItemById', 'Catalog']) await expect(frame.locator('svg.graph')).toContainText(context)
  await expect(frame.locator('svg.graph')).not.toContainText('BasketService')
  await expect
    .poll(
      () =>
        frame.evaluate(() => {
          const scroller = document.querySelector<HTMLElement>('.graph-scroll')
          return scroller ? scroller.scrollWidth - scroller.clientWidth : Number.POSITIVE_INFINITY
        }),
      {message: 'the Changes scope scrolls sideways in a 588px stage'},
    )
    .toBeLessThanOrEqual(1)
})

/**
 * The connection rule's group card: the Gemfile changes only its Ruby version, so no changed link connects it; its two
 * unchanged dependencies are drawn as one card that counts them, which opens in place to draw them and folds again.
 */
test('a neighbour group card opens in place to draw the neighbours it counts, and folds them again', async ({page}, info) => {
  test.skip(info.project.name !== 'chromium-desktop', 'One host interaction, in desktop Chromium.')
  const inspector = harnessInspector()
  const load = {scenario: 'graph/bundler-ruby-update', comparisonMode: 'diff', width: 1280, height: 720} as const
  const {subject} = await openStage(page, inspector, load)
  await openStage(page, inspector, {...load, filter: {query: '', changesOnly: true, ids: null, scope: changesScope(subject)}})
  const frame = await rendererFrame(page)
  // The card is named for what activating it does; its link to the Gemfile opens it too.
  const cards = frame.locator('[data-entity-id^="package:"]')
  await expect(frame.getByRole('button', {name: 'Show 2 unchanged packages', exact: true})).toBeVisible()
  await expect(cards).toHaveCount(0)
  await frame.getByRole('button', {name: 'Show 2 unchanged packages', exact: true}).click()
  await expect(cards).toHaveCount(2)
  // The group is a compact card: one line, well under half an entity card's height.
  const group = frame.getByRole('button', {name: 'Hide 2 unchanged packages', exact: true})
  await expect(group).toHaveClass(/pk-compact/u)
  // The neighbours open out of the group's card, growing from its size to their own.
  const groupHeight = (await group.boundingBox())?.height ?? Number.POSITIVE_INFINITY
  await expect.poll(async () => (await cards.first().boundingBox())?.height ?? 0).toBeGreaterThan(2 * groupHeight)
  await group.click()
  await expect(cards).toHaveCount(0)
})

/**
 * Opening the group changes the Changes scope's view and lays it out again; the card the person activated stays where
 * it was on screen in every frame while its members fade in around it (`GraphAnchor`), rather than the drawing
 * jumping to its new centre and drifting back.
 */
test('a neighbour group card stays where it is on screen in every frame while it opens', async ({page}, info) => {
  test.skip(info.project.name !== 'chromium-desktop', 'One host interaction, in desktop Chromium.')
  await page.clock.install()
  const inspector = harnessInspector()
  const load = {scenario: 'graph/bundler-ruby-update', comparisonMode: 'diff', width: 1280, height: 720} as const
  const {subject} = await openStage(page, inspector, load)
  await openStage(page, inspector, {...load, filter: {query: '', changesOnly: true, ids: null, scope: changesScope(subject)}})
  const frame = await rendererFrame(page)
  const group = frame.locator('.graph-node.pk-compact')
  const start = await group.boundingBox()
  await page.clock.pauseAt(new Date(Date.now() + 60_000))
  await group.click()
  for (let step = 0; step < 24; step++) {
    await page.clock.runFor(30)
    const box = await group.boundingBox()
    expect(
      Math.max(Math.abs((box?.x ?? 0) - (start?.x ?? 0)), Math.abs((box?.y ?? 0) - (start?.y ?? 0))),
      `${step * 30} ms`,
    ).toBeLessThanOrEqual(1)
  }
  await page.clock.resume()
  await expect(frame.locator('[data-entity-id^="package:"]')).toHaveCount(2)
})

/**
 * A group card counts its members as the renderer names them: the dependency graph draws npm's `external-package` as a
 * package and a workspace member as a workspace (`namedGroups`), so the group of @shop/api's unchanged dependencies
 * reads in its words, not the extractor's.
 */
test('a group card counts its members as the renderer names them: 2 packages and 1 workspace', async ({page}, info) => {
  test.skip(info.project.name !== 'chromium-desktop', 'One host interaction, in desktop Chromium.')
  const inspector = harnessInspector()
  const load = {scenario: 'graph/npm-workspace-member-version', comparisonMode: 'diff', width: 1280, height: 720} as const
  const {subject} = await openStage(page, inspector, load)
  await openStage(page, inspector, {...load, filter: {query: '', changesOnly: true, ids: null, scope: changesScope(subject)}})
  const frame = await rendererFrame(page)
  const group = frame.locator('.graph-node.pk-compact')
  await expect(group).toHaveCount(1)
  await expect(group).toHaveAttribute('aria-label', 'Show Unchanged: 2 packages and 1 workspace')
  await expect(frame.locator('svg.graph')).not.toContainText('external')
})

/**
 * Folding a group hides its members: one that was selected is no longer, as the host would otherwise keep a selection the
 * graph no longer draws. The anchor, which the fold leaves drawn, stays selected.
 */
test('folding a neighbour group clears a selection it hides, and keeps one it leaves drawn', async ({page}, info) => {
  test.skip(info.project.name !== 'chromium-desktop', 'One host interaction, in desktop Chromium.')
  const inspector = harnessInspector()
  const load = {scenario: 'graph/bundler-ruby-update', comparisonMode: 'diff', width: 1280, height: 720} as const
  const {subject} = await openStage(page, inspector, load)
  const stage = await openStage(page, inspector, {...load, filter: {query: '', changesOnly: true, ids: null, scope: changesScope(subject)}})
  const frame = await rendererFrame(page)
  const show = frame.getByRole('button', {name: 'Show 2 unchanged packages', exact: true})
  const hide = frame.getByRole('button', {name: 'Hide 2 unchanged packages', exact: true})
  const members = frame.locator('[data-entity-id^="package:"]')
  const selection = async () => (await stage.state()).selection ?? null
  await show.dispatchEvent('click')
  await expect(members).toHaveCount(2)
  const member = (await members.first().getAttribute('data-entity-id')) ?? ''
  expect(member).not.toBe('')
  await members.first().dispatchEvent('click')
  await expect.poll(selection).toBe(member)
  await hide.dispatchEvent('click')
  await expect(members).toHaveCount(0)
  await expect.poll(selection, {message: 'the hidden member is no longer selected'}).toBeNull()
  // The anchor stays drawn when its group folds, and stays selected.
  const anchor = (await frame.locator('[data-entity-id]:not([data-entity-id^="package:"])').first().getAttribute('data-entity-id')) ?? ''
  expect(anchor).not.toBe('')
  await show.dispatchEvent('click')
  await expect(members).toHaveCount(2)
  await stage.select(anchor)
  await expect.poll(selection).toBe(anchor)
  await hide.dispatchEvent('click')
  // Its members are gone once the folded model draws, which is when a hidden selection is cleared.
  await expect(members).toHaveCount(0)
  expect(await selection()).toBe(anchor)
})
