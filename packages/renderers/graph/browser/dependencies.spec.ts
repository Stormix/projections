import {readFileSync} from 'node:fs'
import {expect, test, type FrameLocator} from '@playwright/test'
import {compare, harnessInspector, openRenderer} from '@githubnext/projections-renderer-harness/playwright'
import {openStage} from '@githubnext/projections-renderer-testing/playwright'
import type {Extraction} from '@githubnext/projections-schemas'
import {paneStatusSuite} from '../../kit/browser/status.js'

const fixture = (name: string): Extraction =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), 'utf8')) as Extraction
const before = fixture('npm-workspace-v1')
const after = fixture('npm-workspace-v2')

paneStatusSuite({name: 'npm workspace', renderer: 'dependencies', before, after})

test('dependency graphs lay out left to right, roots first, with transitive packages summarized', async ({page}) => {
  const renderer = await openRenderer(page, {renderer: 'dependencies', extraction: after})
  const frame = renderer.frame
  await expect(frame.locator('svg.graph')).toHaveAttribute('data-orientation', 'horizontal')
  // Workspace members and their direct dependencies are cards; nothing deeper is, until expanded.
  await expect(frame.locator('[data-entity-id="workspace:@shop/api"]')).toBeVisible()
  await expect(frame.locator('[data-entity-id="package:express"]')).toBeVisible()
  await expect(frame.locator('[data-entity-id="package:body-parser"]')).toHaveCount(0)
  // A relationship is named by its ends and kind, then its own label (a version range), never by the range alone.
  await expect(
    frame.getByRole('button', {name: 'Inspect relationship @shop/api → express (dependencies), 5.1.0', exact: true}),
  ).toHaveCount(1)
  const summary = frame.locator('[data-graph-synthetic="transitive:package:express"]')
  // It counts no change, so it is compact: one line saying what it counts (`isCompactSummary`).
  await expect(summary).toContainText(/\d+ transitive packages/u)
  await expect(summary).toHaveClass(/pk-compact/u)
  await expect(summary).toHaveAttribute('aria-label', /^Show \d+ transitive packages of express$/u)
  // Summaries stand for no entity, so hosts never see their IDs.
  await expect(frame.locator('[data-entity-id^="transitive"]')).toHaveCount(0)
  expect((await renderer.state()).steps).toEqual([])
  await expect(frame.locator('.node-emphasis, .pk-svg-status')).toHaveCount(0)
  // The summary is prose; package names and versions are identifiers.
  expect(await summary.locator('.node-compact-label').evaluate(element => getComputedStyle(element).fontFamily)).not.toMatch(/mono/iu)
  expect(
    await frame
      .locator('[data-entity-id="package:express"] .node-detail')
      .evaluate(element => element.textContent + getComputedStyle(element).fontFamily),
  ).toMatch(/^5\.1\.0.*mono/iu)
  // Selecting a summary expands it in place and reports no selection to the host.
  await summary.click()
  await expect(frame.locator('[data-entity-id="package:body-parser"]')).toBeVisible()
  expect((await renderer.state()).selection ?? null).toBeNull()
})

test('an expanded package collapses again from the card in its summary’s place, by pointer or keyboard', async ({page}) => {
  const renderer = await openRenderer(page, {renderer: 'dependencies', extraction: after})
  const frame = renderer.frame
  const card = frame.locator('[data-graph-synthetic="transitive:package:express"]')
  const count = Number(/\d+/u.exec((await card.locator('.node-compact-label').textContent())!)![0])
  await expect(card).toHaveAttribute('aria-label', `Show ${count} transitive packages of express`)
  await expect(card).toHaveAttribute('aria-expanded', 'false')
  await card.focus()
  await page.keyboard.press('Enter')
  // The same card, still focused, now closes the group it opened.
  await expect(frame.locator('[data-entity-id="package:body-parser"]')).toBeVisible()
  await expect(card).toContainText(`${count} transitive packages`)
  await expect(card).toHaveAttribute('aria-label', `Collapse ${count} transitive packages of express`)
  await expect(card).toHaveAttribute('aria-expanded', 'true')
  await expect(card).toBeFocused()
  expect(await card.locator('.node-compact-label').evaluate(element => getComputedStyle(element).fontFamily)).not.toMatch(/mono/iu)
  // A package the collapse hides is no longer selected. The host's selection reaches the renderer in a message of its
  // own: the collapse that follows must see it drawn, or it collapses with nothing selected and the selection then
  // arrives naming the hidden package.
  await renderer.select('package:body-parser')
  await expect(frame.locator('[data-entity-id="package:body-parser"]')).toHaveAttribute('aria-pressed', 'true')
  await card.focus()
  await page.keyboard.press(' ')
  await expect(frame.locator('[data-entity-id="package:body-parser"]')).toHaveCount(0)
  await expect(card).toContainText(`${count} transitive packages`)
  await expect(card).toBeFocused()
  await expect.poll(async () => (await renderer.state()).selection ?? null).toBeNull()
  // And it opens again.
  await card.click()
  await expect(frame.locator('[data-entity-id="package:body-parser"]')).toBeVisible()
  // Every package shown leaves nothing to collapse.
  await renderer.setOptions({transitive: true})
  await expect(frame.locator('[data-graph-synthetic]')).toHaveCount(0)
})

/**
 * A compact summary card opens and folds where it is: the canvas keeps the activated card in place on screen in every
 * frame (`GraphAnchor`) while the packages it counts fade in or out around it, and, saying the same open or closed,
 * it keeps its size.
 */
test('a compact summary card stays where it is on screen in every frame while it opens and folds', async ({page}) => {
  await page.clock.install()
  // A stage of a fixed height, which scrolls, as a host's does: a frame as tall as its drawing grows as the group opens.
  const renderer = await openRenderer(page, {renderer: 'dependencies', extraction: after, height: 650})
  const card = renderer.frame.locator('[data-graph-synthetic="transitive:package:express"]')
  await expect(card).toHaveClass(/pk-compact/u)
  const box = async () => {
    const drawn = await card.boundingBox()
    if (!drawn) throw new Error('the summary card is not drawn')
    return drawn
  }
  const start = await box()
  await page.clock.pauseAt(new Date(Date.now() + 60_000))
  for (const expanded of ['true', 'false']) {
    // Dispatched, so that the test itself doesn't scroll the card into view.
    await card.dispatchEvent('click')
    for (let step = 0; step < 24; step++) {
      await page.clock.runFor(30)
      const now = await box()
      const moved = Math.max(...(['x', 'y', 'width', 'height'] as const).map(side => Math.abs(now[side] - start[side])))
      expect(moved, `${expanded === 'true' ? 'opening' : 'folding'}, ${step * 30} ms`).toBeLessThanOrEqual(1)
    }
    await expect(card).toHaveAttribute('aria-expanded', expanded)
  }
  await page.clock.resume()
})

/**
 * A compact summary card that fades out stays compact: collapsing express leaves out body-parser and its summary, which
 * fade from the view they were in, where that summary counted no change. Judged by the view it leaves, it once drew as
 * a full card in its compact layout, its label running out of its surface.
 */
test('a compact summary card stays compact, its label inside it, while it fades out', async ({page}) => {
  await page.clock.install()
  const renderer = await openRenderer(page, {renderer: 'dependencies', extraction: after, height: 650})
  const frame = renderer.frame
  const express = frame.locator('[data-graph-synthetic="transitive:package:express"]')
  await express.dispatchEvent('click')
  const card = frame.locator('[data-graph-synthetic="transitive:package:body-parser"]')
  await expect(card).toHaveClass(/pk-compact/u)
  await page.clock.pauseAt(new Date(Date.now() + 60_000))
  await express.dispatchEvent('click')
  let seen = 0
  for (let step = 0; step < 24; step++) {
    await page.clock.runFor(30)
    if (!(await card.count())) break
    seen++
    const fit = await card.evaluate(node => {
      const surface = node.querySelector('rect.node-surface')?.getBoundingClientRect()
      const label = node.querySelector('text')?.getBoundingClientRect()
      return {
        compact: node.classList.contains('pk-compact'),
        inside: Boolean(
          surface &&
          label &&
          label.left >= surface.left - 1 &&
          label.right <= surface.right + 1 &&
          label.top >= surface.top - 1 &&
          label.bottom <= surface.bottom + 1,
        ),
      }
    })
    expect(fit, `${step * 30} ms`).toEqual({compact: true, inside: true})
  }
  expect(seen, 'the summary was drawn while it faded').toBeGreaterThan(0)
  await page.clock.resume()
  await expect(card).toHaveCount(0)
})

test('the "All packages" control shows every transitive package', async ({page}) => {
  const renderer = await openRenderer(page, {renderer: 'dependencies', extraction: after})
  const state = await renderer.state()
  expect(state.controls.map(control => control.id)).toEqual(['zoom-out', 'zoom-fit', 'zoom-in', 'transitive', 'paths'])
  await renderer.setOptions({transitive: true})
  await expect(renderer.frame.locator('svg.graph .graph-node[data-entity-id]')).toHaveCount(after.entities.length)
  await expect(renderer.frame.locator('[data-graph-synthetic]')).toHaveCount(0)
})

test('direct changes are cards, the packages they bring are on their cards, and version bumps name the part that moved', async ({page}) => {
  const renderer = await openRenderer(page, {renderer: 'dependencies', before, after, progress: 0})
  const frame = renderer.frame
  for (const id of ['package:express', 'package:lodash', 'package:react']) {
    await expect(frame.locator(`[data-entity-id="${id}"]`)).toHaveCount(1)
  }
  // body-parser is transitive and moves with Express 5: express's card presents it.
  await expect(frame.locator('[data-entity-id="package:body-parser"]')).toHaveCount(0)
  await expect(frame.locator('[data-entity-id="package:express"]')).toHaveAttribute('data-entity-aliases', /package:body-parser/u)
  await renderer.seek(1)
  await expect(frame.locator('[data-entity-id="package:zod"]')).toHaveCount(1)
  await expect(frame.locator('[data-entity-id="package:lodash"]')).toHaveCount(0)
  // Endpoints are neutral: no emphasis or status at either end.
  for (const progress of [0, 1]) {
    await renderer.seek(progress)
    await expect(frame.locator('.node-emphasis, .pk-svg-status')).toHaveCount(0)
  }
  const {steps} = await renderer.state()
  let upgraded = false
  for (const end of steps) {
    await renderer.seek(end, {highlighting: 1})
    const status = frame.locator('[data-entity-id="package:express"] .pk-svg-status')
    const text = (await status.allTextContents()).join(' ')
    if (text.includes('Major upgrade') && (await status.locator('[data-icon="upgraded"]').count())) upgraded = true
  }
  expect(upgraded, 'express states its major upgrade as icon and word').toBe(true)
  await expect(frame.locator('[data-entity-id="package:express"]')).toHaveAttribute('aria-label', /Modified, Major upgrade/u)
})

test("the Changes scope draws an added dependency with the path to its workspace, not the target's other dependents", async ({page}) => {
  // A monorepo whose renderer starts using linkedom, which an integration forty fixtures use already uses.
  const workspace = (id: string) => ({id, kind: 'workspace-package', label: id, data: {workspaceMember: true}})
  const uses = (from: string, to: string) => ({id: `${from}>${to}`, kind: 'dependencies', label: '^1.0.0', from, to})
  const fixtures = Array.from({length: 40}, (_, index) => `workspace:fixture-${index}`)
  const entities = [
    ...['workspace:root', 'workspace:renderer', 'workspace:mdx', ...fixtures].map(workspace),
    {id: 'package:linkedom', kind: 'external-package', label: 'linkedom'},
  ]
  const relationships = [
    uses('workspace:root', 'workspace:renderer'),
    uses('workspace:root', 'workspace:mdx'),
    uses('workspace:mdx', 'package:linkedom'),
    ...fixtures.map(id => uses(id, 'workspace:mdx')),
  ]
  const graph = (edges: typeof relationships): Extraction => ({protocolVersion: 0, schema: 'graph/v0', entities, relationships: edges})
  const renderer = await openRenderer(page, {
    renderer: 'dependencies',
    before: graph(relationships),
    after: graph([...relationships, uses('workspace:renderer', 'package:linkedom')]),
    filter: {query: '', changesOnly: true, ids: null},
  })
  const cards = renderer.frame.locator('svg.graph .graph-node[data-entity-id]')
  await expect(renderer.frame.locator('svg.graph')).toHaveAttribute('aria-label', 'Graph, 3 entities')
  await expect(cards).toHaveCount(3)
  expect(
    (await cards.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-entity-id') ?? ''))).toSorted((a, b) => a.localeCompare(b)),
  ).toEqual(['package:linkedom', 'workspace:renderer', 'workspace:root'])
})

test("the Changes scope draws a shared package's edge from each dependent it draws, and counts the one it leaves out", async ({page}) => {
  // As a Composer bump of brick/math: the project, its database and its validation components each widen their
  // constraint on math, so each is drawn; a fourth dependent with no change is left out.
  const pkg = (id: string) => ({id: `package:${id}`, kind: 'external-package', label: id, data: {version: '1.0.0'}})
  const requires = (from: string, to: string, constraint: string) => ({
    id: `${from}>${to}`,
    kind: 'dependencies',
    label: constraint,
    from,
    to,
  })
  const [database, validation, other, math] = [pkg('database'), pkg('validation'), pkg('other'), pkg('math')]
  const project = {id: 'workspace:app', kind: 'workspace-package', label: 'app', data: {workspaceMember: true}}
  const graph = (constraint: string): Extraction => ({
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [project, database, validation, other, math],
    relationships: [
      ...[database, validation, other].map(item => requires(project.id, item.id, '^1')),
      ...[project, database, validation].map(item => requires(item.id, math.id, constraint)),
      requires(other.id, math.id, '^0.20'),
    ],
  })
  const renderer = await openRenderer(page, {
    renderer: 'dependencies',
    before: graph('^0.20'),
    after: graph('^0.20 || ^1.0'),
    comparisonMode: 'diff',
    filter: {query: '', changesOnly: true, ids: null},
  })
  const frame = renderer.frame
  await expect(frame.locator('svg.graph .graph-node[data-entity-id]')).toHaveCount(4)
  const from = (id: string) => frame.locator(`.graph-link[data-to="package:math"][data-from="${id}"]`)
  for (const id of ['workspace:app', 'package:database', 'package:validation']) await expect(from(id), id).toHaveCount(1)
  await expect(frame.locator('[data-entity-id="package:math"] [data-projections-context]').first()).toContainText('+1 dependent')
})

test('a version a lockfile drops, then pins again, reads as a change on the diff card', async ({page}) => {
  // Package.resolved loses a package's pin, then a later change pins it again.
  const lockfile = (version?: string): Extraction => ({
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [
      {id: 'workspace:app', kind: 'workspace-package', label: 'app', data: {workspaceMember: true}},
      {id: 'package:swift-issue-reporting', kind: 'external-package', label: 'swift-issue-reporting', data: version ? {version} : {}},
    ],
    relationships: [{id: 'uses', kind: 'dependencies', label: 'from: 1.0.0', from: 'workspace:app', to: 'package:swift-issue-reporting'}],
  })
  const detail = (renderer: {frame: FrameLocator}) =>
    renderer.frame.locator('[data-entity-id="package:swift-issue-reporting"] .node-detail')
  const dropped = await openRenderer(page, {renderer: 'dependencies', before: lockfile('2.1.0'), after: lockfile(), comparisonMode: 'diff'})
  await expect(detail(dropped).locator('.pk-svg-was')).toHaveText('2.1.0')
  await expect(detail(dropped).locator('.pk-svg-now')).toHaveCount(0)
  const pinned = await openRenderer(page, {renderer: 'dependencies', before: lockfile(), after: lockfile('2.1.2'), comparisonMode: 'diff'})
  await expect(detail(pinned).locator('.pk-svg-now')).toHaveText('2.1.2')
  await expect(detail(pinned).locator('.pk-svg-was')).toHaveCount(0)
})

test('a package holding a folded change is drawn neutral and says how many changes it holds', async ({page}) => {
  const stage = await openStage(page, harnessInspector(), {scenario: 'graph/mix-transitive-bump', comparisonMode: 'diff'})
  const card = stage.frame.locator('[data-entity-aliases*="package:plug"]')
  await expect(card).toHaveClass(/pk-holds-changes/u)
  await expect(card.locator('.pk-status-part')).toHaveText(['1 change below'])
  // Said the same way: the card itself is unchanged, and holds one change.
  await expect(card).toHaveAttribute('aria-label', /, Unchanged, 1 change below$/u)
})

test('a package from another source says so first, on its card and in its status, and is never folded', async ({page}) => {
  const stage = await openStage(page, harnessInspector(), {scenario: 'graph/npm-source-change', comparisonMode: 'diff'})
  const card = (name: string) => stage.frame.locator(`[data-entity-id="package:${name}"]`)
  // A same-version host swap to a host no package came from before.
  const kit = card('@acme/ui-kit')
  await expect(kit.locator('.pk-status-part')).toHaveText(['New source host'])
  await expect(kit.locator('.node-field-key')).toHaveText(['Source changed', 'Host new to this workspace'])
  // Its values wrap onto their own lines, as a changed field's do; in words, they are one change.
  await expect(kit.locator('.node-field-value')).toHaveText(['registry.npmjs.org', /^→ npm\.example\.net$/u])
  await expect(kit).toHaveAttribute('aria-label', /New source host.*Source changed registry\.npmjs\.org to npm\.example\.net/u)
  // A bump and a host swap: the source first, then the version's own status, as one string after the version's icon.
  // It fits whole rather than being cut, on as many lines as it takes.
  const clsx = card('clsx').locator('.pk-status-part')
  await expect(clsx).toHaveCount(1)
  expect(
    await clsx
      .locator('text')
      .allTextContents()
      .then(lines => lines.join(' ')),
  ).toBe('New source host and patch upgrade')
  await expect(card('debug')).toHaveAttribute('aria-label', /Source changed registry\.npmjs\.org to Git · ssh:\/\/github\.com/u)
  // Other contents at the same version, under a changed direct dependency, still drawn on its own.
  const ms = card('ms')
  await expect(ms.locator('.pk-status-part')).toHaveText(['Contents changed'])
  await expect(ms.locator('.node-field-key')).toHaveText(['Same version, different contents', 'integrity'])
  // The extraction's raw source and integrity are never listed as fields.
  for (const name of ['@acme/ui-kit', 'clsx', 'debug', 'ms']) await expect(card(name)).not.toContainText('fingerprint')
})

test("a dependency's range update reads in its declared phrase on the card it points to", async ({page}) => {
  // workspace-dependencies' extraction of an npm workspace whose web app moves @tanstack/react-query up a minor version
  // in its manifest and lockfile, and the phrase the extractor records for a dependency's range (`requires`).
  const lockfile = (range: string, resolved: string): Extraction => ({
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [
      {id: 'workspace:@acme/web', kind: 'package', label: '@acme/web', data: {path: 'apps/web', version: '1.0.0', workspaceMember: true}},
      {id: 'package:@tanstack/react-query', kind: 'external-package', label: '@tanstack/react-query', data: {version: resolved}},
    ],
    relationships: [
      {
        id: 'dependency:["@acme/web","dependencies","@tanstack/react-query"]',
        kind: 'dependencies',
        from: 'workspace:@acme/web',
        to: 'package:@tanstack/react-query',
        label: range,
        data: {resolved, type: 'dependencies', version: range},
      },
    ],
  })
  const requires = {version: {phrase: 'requires'}}
  const presented = {id: 'package-dependencies', title: 'Package dependencies', kinds: {dependencies: {fields: requires}}}
  const open = (projection?: typeof presented) =>
    openRenderer(page, {
      renderer: 'dependencies',
      ...(projection ? {projection} : {}),
      before: lockfile('^5.107.2', '5.107.2'),
      after: lockfile('^5.108.5', '5.108.5'),
      comparisonMode: 'diff',
    })
  const card = (renderer: Awaited<ReturnType<typeof open>>) => renderer.frame.locator('[data-entity-id="package:@tanstack/react-query"]')
  const query = card(await open(presented))
  // The card's own detail is its resolved version; the line is the range, led by who requires it, in plain words.
  await expect(query.locator('.node-detail')).toHaveText('5.107.2 → 5.108.5')
  await expect(query.locator('.node-field-key')).toHaveText(['@acme/web requires'])
  await expect(query.locator('.node-field-key .node-note')).toHaveText([/^\s*requires$/u])
  await expect(query.locator('.node-field-value')).toHaveText(['^5.107.2 → ^5.108.5'])
  await expect(query).not.toContainText('←')
  // Without a declared phrase, the field keeps its name after the card it comes from.
  const bare = card(await open())
  await expect(bare.locator('.node-field-key')).toHaveText(['← @acme/web version'])
  await expect(bare.locator('.node-field-value')).toHaveText(['^5.107.2 → ^5.108.5'])
})

test("a project's own change, such as its Ruby version, is a line on its diff card", async ({page}) => {
  const renderer = await openStage(page, harnessInspector(), {scenario: 'graph/bundler-ruby-update', comparisonMode: 'diff'})
  const card = renderer.frame.locator('[data-entity-id="project-root"]')
  await expect(card.locator('.node-field-key')).toHaveText(['ruby'])
  await expect(card.locator('.node-field-value')).toHaveText(['3.4.4p34 → 3.4.13'])
})

test("a Cargo workspace's summary counts its crates as packages while the Changes scope shows only workspace crates", async ({page}) => {
  // cargo-dependencies: every crate is a `package`, its workspace's flagged `workspaceMember`.
  const crate = (name: string, member: boolean) => ({
    id: `cargo:${name}:${member ? 'local' : '1.0.0'}`,
    kind: 'package',
    label: name,
    data: {version: member ? '0.1.0' : '1.0.0', workspaceMember: member},
  })
  const entities = [crate('app', true), crate('core', true), crate('errors', true), crate('serde', false), crate('anyhow', false)]
  const uses = (from: string, to: string) => ({id: `${from}>${to}`, kind: 'depends-on', from: `cargo:${from}`, to: `cargo:${to}`})
  const relationships = [uses('app:local', 'core:local'), uses('core:local', 'serde:1.0.0'), uses('errors:local', 'anyhow:1.0.0')]
  const graph = (edges: typeof relationships): Extraction => ({protocolVersion: 0, schema: 'graph/v0', entities, relationships: edges})
  // core starts using errors: the scope shows only workspace crates.
  const renderer = await openRenderer(page, {
    renderer: 'dependencies',
    before: graph(relationships),
    after: graph([...relationships, uses('core:local', 'errors:local')]),
    filter: {query: '', changesOnly: true, ids: null},
  })
  await expect(renderer.frame.locator('[data-entity-id="cargo:serde:1.0.0"]')).toHaveCount(0)
  await expect
    .poll(async () => (await renderer.state()).summary?.find(item => item.type !== 'fact' && item.kind === 'package')?.noun)
    .toEqual({singular: 'package', plural: 'packages'})
})

test('a fold of removed packages counts them as packages in a workspace whose only member is a package', async ({page}) => {
  // workspace-dependencies: the members are `package`s flagged `workspaceMember`, which the summary bar calls
  // workspaces; installed packages are `external-package`s, which the graph draws as packages.
  const names = Array.from({length: 14}, (_, index) => `lib-${String(index).padStart(2, '0')}`)
  const root = {id: 'workspace-root', kind: 'package', label: 'app', data: {workspaceMember: true, path: '.'}}
  const installed = names.map(name => ({id: `package:${name}@1.0.0`, kind: 'external-package', label: name, data: {version: '1.0.0'}}))
  const uses = names.map(name => ({id: `uses:${name}`, kind: 'dependencies', label: '^1.0.0', from: root.id, to: `package:${name}@1.0.0`}))
  const graph = (entities: Extraction['entities'], relationships: Extraction['relationships']): Extraction => ({
    protocolVersion: 0,
    schema: 'graph/v0',
    entities,
    relationships,
  })
  const renderer = await openRenderer(page, {
    renderer: 'dependencies',
    before: graph([root, ...installed], uses),
    after: graph([root], []),
    comparisonMode: 'diff',
  })
  const fold = renderer.frame.locator('.graph-node[data-entity-id^="pk-mass:removed:package:"]')
  await expect(fold).toHaveAttribute('aria-label', 'Show 14 packages removed')
  await expect
    .poll(async () => (await renderer.state()).summary?.find(item => item.type !== 'fact' && item.kind === 'package')?.noun)
    .toEqual({singular: 'workspace', plural: 'workspaces'})
})

test('a shared package keeps the edge that pulls it in and counts its other dependents; selecting it brings them forward', async ({
  page,
}) => {
  const renderer = await openRenderer(page, {renderer: 'dependencies', before, after, comparisonMode: 'diff'})
  const frame = renderer.frame
  const edgesInto = (id: string) => frame.locator(`.graph-link[data-to="${id}"]`).count()
  // Express 5's packages fold into its card; with every package shown,
  // debug is pulled in by express first, and also used by body-parser, send and finalhandler: one edge, and a count of
  // the dependents whose edges it leaves out.
  await renderer.setOptions({transitive: true})
  const debug = frame.locator('[data-entity-id="package:debug"]')
  // The count describes the view around the card (the SDK's `contextAttribute`): beside its kind, or on a line of its own.
  await expect(debug.locator('[data-projections-context]').first()).toContainText(/\+\d+ dependents?/u)
  const primary = await edgesInto('package:debug')
  // Every dependency draws them all again, and with every edge drawn there is nothing to count.
  await renderer.setOptions({transitive: true, paths: true})
  await expect(debug.locator('[data-projections-context]')).toHaveCount(0)
  await expect.poll(() => edgesInto('package:debug')).toBeGreaterThan(primary)
  await renderer.setOptions({transitive: true, paths: false})
  await expect.poll(() => edgesInto('package:debug')).toBe(primary)
  // Selected, its dependents and dependencies come forward, drawn edge or not; everything else recedes.
  await renderer.select('package:debug')
  await expect(frame.locator('[data-entity-id="package:debug"]')).not.toHaveClass(/receded/u)
  await expect(frame.locator('[data-entity-id="package:body-parser"]')).not.toHaveClass(/receded/u)
  await expect(frame.locator('[data-entity-id="package:react"]')).toHaveClass(/receded/u)
  await expect(
    frame
      .locator('.graph-footer, [role="status"]')
      .filter({hasText: /packages? depends? on debug/u})
      .first(),
  ).toBeAttached()
})

test('a NuGet library with one target framework and long package names opens fitted in a 748px stage', async ({page}) => {
  // The size of a gallery slide: one project, its framework, five direct packages (two of them long dotted IDs) and a
  // transitive one, as a library moving from Polly to Polly.Core reads.
  const library = {before: fixture('nuget-library-before'), after: fixture('nuget-library-after')}
  const name = 'Microsoft.Extensions.DependencyInjection.Abstractions'
  // The stage is the slide's, whatever the device: a phone's page would hide part of it.
  await page.setViewportSize({width: 800, height: 700})
  for (const progress of [0, 1]) {
    const renderer = await openRenderer(page, {renderer: 'dependencies', ...library, progress, width: 748, height: 606})
    await renderer.measure('settle')
    const {canvases} = await renderer.measure<{
      canvases: {zoom: number; scrolls: boolean; outside: string[]; smallestText: number | null}[]
    }>('opening')
    // Fitted, every card in view and nothing to scroll sideways, at a size above the text floor.
    expect(
      canvases.map(({zoom, scrolls, outside}) => ({zoom, scrolls, outside})),
      `at ${progress}`,
    ).toEqual([{zoom: 1, scrolls: false, outside: []}])
    expect(canvases[0]?.smallestText, `at ${progress}`).toBeGreaterThanOrEqual(9)
    const frame = renderer.frame
    // The project and its framework are one card, not two columns: the framework's, named for its project.
    await expect(frame.locator('[data-entity-id^="nuget-project:"]')).toHaveCount(0)
    const project = frame.locator('[data-entity-id="nuget-target:Orders.Storage:net9.0"]')
    await expect(project.locator('.node-label')).toHaveText('Orders.Storage')
    await expect(project.locator('.node-detail')).toHaveText('net9.0')
    // A long dotted package ID wraps whole onto its card instead of being cut short.
    const card = frame.locator(`[data-entity-id="nuget-library:Orders.Storage:net9.0:${name.toLowerCase()}"]`)
    await expect(card.locator('.node-label')).toHaveText(name)
    await expect(card.locator('.node-label tspan')).toHaveCount(3)
    const surface = await card.locator('.node-surface').boundingBox()
    for (const line of await card.locator('.node-label tspan').all()) {
      const box = await line.boundingBox()
      if (!surface || !box) throw new Error('The card is not drawn.')
      expect(box.x + box.width).toBeLessThanOrEqual(surface.x + surface.width)
      expect(box.y + box.height).toBeLessThanOrEqual(surface.y + surface.height)
    }
  }
})

test('a NuGet diff of long dotted package names fits a 588px stage across, its text at the floor or larger', async ({page}) => {
  // The gallery's package-dependencies example in its stage at a 1280px window: three columns of cards (the project,
  // its packages, their folded transitive changes). The diff's cards share the width a long name's two wrapped lines
  // need (`labelLines`), as the other modes' do, not the widest card's, so the drawing fits across at the text floor.
  const workbench = {
    before: fixture('nuget-workbench-before'),
    after: fixture('nuget-workbench-after'),
  }
  await page.setViewportSize({width: 800, height: 700})
  const presentations = [
    {comparisonMode: 'diff', progress: 1},
    {comparisonMode: 'animated', progress: 0},
    {comparisonMode: 'animated', progress: 1},
  ] as const
  for (const {comparisonMode, progress} of presentations) {
    const where = `${comparisonMode} at ${progress}`
    const renderer = await openRenderer(page, {
      renderer: 'dependencies',
      ...workbench,
      comparisonMode,
      progress,
      width: 588,
      height: 640,
    })
    await renderer.measure('settle')
    const {canvases} = await renderer.measure<{
      canvases: {
        zoom: number
        scrolls: boolean
        outside: string[]
        smallestText: number | null
      }[]
    }>('opening')
    expect(
      canvases.map(({zoom, scrolls, outside}) => ({
        zoom,
        scrolls,
        outside,
      })),
      where,
    ).toEqual([{zoom: 1, scrolls: false, outside: []}])
    expect(canvases[0]?.smallestText, where).toBeGreaterThanOrEqual(7.95)
    // The long name still shows whole, wrapped after its dots.
    const label = renderer.frame.locator(
      '[data-entity-id="nuget-library:Workbench.Storage:net9.0:microsoft.extensions.logging.abstractions"] .node-label',
    )
    await expect(label.first()).toBeVisible()
    expect((await label.allTextContents()).join(''), where).toBe('Microsoft.Extensions.Logging.Abstractions')
  }
})

test("the host's selection, hover and filter of a project find it on its framework's card", async ({page}) => {
  const renderer = await openRenderer(page, {
    renderer: 'dependencies',
    before: fixture('nuget-library-before'),
    after: fixture('nuget-library-after'),
  })
  const project = 'nuget-project:Orders.Storage'
  const card = renderer.frame.locator('[data-entity-id="nuget-target:Orders.Storage:net9.0"]')
  const polly = renderer.frame.locator('[data-entity-id="nuget-library:Orders.Storage:net9.0:polly.core"]')
  await expect(card).toHaveAttribute('data-entity-aliases', JSON.stringify([project]))
  await renderer.select(project)
  await expect(card).toHaveClass(/\bselected\b/u)
  await expect(card).toHaveAttribute('data-projections-ring-selected', '')
  await renderer.hover(project)
  await expect(card).toHaveAttribute('data-projections-hovered', '')
  await renderer.filter({query: '', changesOnly: false, ids: [project], scope: null})
  await expect(polly).toHaveAttribute('data-projections-filtered', '')
  await expect(card).not.toHaveAttribute('data-projections-filtered', '')
})

test('a project and its framework, both annotated, badge their card side by side', async ({page}) => {
  await page.goto(harnessInspector().page({scenario: 'graph/nuget-library', annotate: '', mode: 'animated'}))
  await expect(page.locator('.ph')).toHaveAttribute('data-renderer-status', 'ready')
  const frame = page.frameLocator('iframe.ph-frame')
  const badges = ['nuget-project:Orders.Storage', 'nuget-target:Orders.Storage:net9.0'].map(id =>
    frame.locator(`[data-projections-annotation="${id}"]`),
  )
  for (const badge of badges) await expect(badge).toBeVisible()
  const [project, framework] = await Promise.all(badges.map(badge => badge.boundingBox()))
  if (!project || !framework) throw new Error('A badge is not drawn.')
  const overlaps = project.x < framework.x + framework.width && framework.x < project.x + project.width
  expect(overlaps && project.y < framework.y + framework.height && framework.y < project.y + project.height).toBe(false)
})

test('the first paint the renderer acknowledges is drawn at its final fit', async ({page}, info) => {
  test.skip(info.project.name !== 'chromium-desktop', 'Timing of the first acknowledgement, once.')
  // A member with a column of dependencies, taller than the stage measures before the renderer fills its frame:
  // a fit from then must never be acknowledged.
  const members = ['auth', 'billing', 'core', 'db', 'flags', 'mail', 'tokens'].map(name => `workspace:@acme/${name}`)
  const package_ = (id: string) => ({
    id,
    kind: 'package',
    label: id.slice('workspace:'.length),
    data: {version: '1.0.0', workspaceMember: true},
  })
  const graph = (names: string[]): Extraction => ({
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [package_('workspace:@acme/api'), ...names.map(package_)],
    relationships: names.map(to => ({id: `dependency:${to}`, kind: 'dependencies', from: 'workspace:@acme/api', to, label: 'workspace:*'})),
  })
  for (let run = 0; run < 5; run++) {
    await openRenderer(page, {renderer: 'dependencies', before: graph(members.slice(0, 5)), after: graph(members), progress: 0})
    // Read in the renderer document at once: a locator's round trips would give a late refit time to land.
    const document = page.frames().find(frame => frame !== page.mainFrame())!
    const scale = () => document.evaluate(() => globalThis.document.querySelector('svg.graph')?.getAttribute('data-scale'))
    const acknowledged = await scale()
    // Ten painted frames later, a late refit would have landed.
    await document.evaluate(
      () =>
        new Promise<void>(resolve => {
          let frames = 10
          const paint = () => {
            if (--frames > 0) requestAnimationFrame(paint)
            else resolve()
          }
          requestAnimationFrame(paint)
        }),
    )
    expect(await scale(), `run ${run}`).toBe(acknowledged)
  }
})

test('a fitted graph centred in its canvas still starts at the top of the frame', async ({page}) => {
  // A chain is wide and short: fitted to the width, it is centred down the canvas, below the frame's top.
  const names = ['api', 'auth', 'billing', 'core', 'db', 'flags', 'mail'].map(name => `workspace:@acme/${name}`)
  const extraction: Extraction = {
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: names.map(id => ({
      id,
      kind: 'package',
      label: id.slice('workspace:'.length),
      data: {version: '1.0.0', workspaceMember: true},
    })),
    relationships: names
      .slice(1)
      .map((to, index) => ({id: `dependency:${to}`, kind: 'dependencies', from: names[index]!, to, label: 'workspace:*'})),
  }
  const renderer = await openRenderer(page, {renderer: 'dependencies', extraction, height: 650})
  await renderer.measure('settle')
  const graph = await renderer.frame.locator('svg.graph').boundingBox()
  expect(graph!.y, 'the drawing is centred below the top').toBeGreaterThan(8)
  expect((await renderer.measure<{top: number; element: string}>('contentTop')).top).toBeLessThanOrEqual(8)
})

test('in a view where nothing can be selected, hovering or tapping a package draws no ring', async ({page}) => {
  const renderer = await openRenderer(page, {renderer: 'dependencies', before, after, progress: 1, selectable: false})
  const card = renderer.frame.locator('[data-entity-id="package:express"]')
  const ring = () =>
    card.evaluate(node => {
      const edge = node.querySelector('[data-projections-edge]') ?? node
      const style = getComputedStyle(edge)
      return `${style.stroke} ${style.strokeWidth}`
    })
  const resting = await ring()
  await card.hover()
  await renderer.measure('settle')
  expect(await ring()).toBe(resting)
  await card.click()
  await renderer.measure('settle')
  expect(await ring()).toBe(resting)
  // Where something can be selected, the same hover rings it.
  await renderer.setEnvironment({selectable: true})
  await page.mouse.move(0, 0)
  await card.hover()
  await expect.poll(ring).not.toBe(resting)
})

/** A workspace that depends on each of `versions`' packages, at its version. */
const lockfile = (versions: Record<string, string>): Extraction => ({
  protocolVersion: 0,
  schema: 'graph/v0',
  entities: [
    {id: 'workspace:app', kind: 'workspace-package', label: 'app', data: {workspaceMember: true}},
    ...Object.entries(versions).map(([name, version]) => ({
      id: `package:${name}`,
      kind: 'external-package',
      label: name,
      data: {version},
    })),
  ],
  relationships: Object.keys(versions).map(name => ({
    id: `app>${name}`,
    kind: 'dependencies',
    label: '^1.0.0',
    from: 'workspace:app',
    to: `package:${name}`,
  })),
})

interface Glyph {
  text: string
  role: string
  x: number
  y: number
}
/**
 * A card's version as drawn: each glyph's text, its role in a roll (`plain` outside one) and its centre, in CSS
 * pixels from the card's top right corner.
 */
const glyphs = (frame: FrameLocator, id: string) =>
  frame.locator(`[data-entity-id="${id}"]`).evaluate((card): Glyph[] => {
    const surface = card.querySelector('.node-surface')?.getBoundingClientRect()
    const centre = (text: SVGTextContentElement, index: number) => {
      const box = text.getExtentOfChar(index)
      const point = new DOMPoint(box.x + box.width / 2, box.y + box.height / 2).matrixTransform(text.getScreenCTM() ?? undefined)
      return {x: (surface?.right ?? 0) - point.x, y: point.y - (surface?.top ?? 0)}
    }
    // A roll's runs: each character a tspan of its run's text; a `held` one only keeps the run's layout.
    const runs = [...card.querySelectorAll<SVGTextElement>('[data-version-roll] text')]
    if (runs.length) {
      return runs.flatMap(run =>
        [...run.querySelectorAll<SVGTSpanElement>('tspan')].flatMap((span, index) =>
          span.dataset.versionGlyph === 'held'
            ? []
            : [{text: span.textContent, role: span.dataset.versionGlyph ?? '', ...centre(run, index)}],
        ),
      )
    }
    const plain = [...card.querySelectorAll<SVGTextElement>('text.node-detail')].find(text => text.getAttribute('opacity') !== '0')
    if (!plain) return []
    const shown = plain.textContent
    return Array.from({length: shown.length}, (_, index) => ({text: shown.charAt(index), role: 'plain', ...centre(plain, index)}))
  })

test('a changed version rolls part by part as progress moves, the same scrubbed either way, and only crossfades with reduced motion', async ({
  page,
}) => {
  // `tight` gains and loses characters; its card is only as wide as its longer version needs, which the roll never
  // exceeds, as its room opens and closes together.
  const was = lockfile({'react-query': '5.107.2', widening: '1.9.4', tight: '14.2.35'})
  const now = lockfile({'react-query': '5.108.5', widening: '1.10.4', tight: '15.0.0-rc.1'})
  const renderer = await openRenderer(page, {renderer: 'dependencies', before: was, after: now, progress: 0})
  const steps = Array.from({length: 51}, (_, index) => index / 50)
  const scrub = async (progresses: number[]) => {
    const frames: {query: Glyph[]; widening: Glyph[]; tight: Glyph[]}[] = []
    for (const progress of progresses) {
      await renderer.seek(progress)
      frames.push({
        query: await glyphs(renderer.frame, 'package:react-query'),
        widening: await glyphs(renderer.frame, 'package:widening'),
        tight: await glyphs(renderer.frame, 'package:tight'),
      })
    }
    return frames
  }
  const forward = await scrub(steps)
  const backward = (await scrub(steps.toReversed())).toReversed()
  const near = (a: number, b: number, tolerance = 0.5) => Math.abs(a - b) <= tolerance
  const position = (frame: readonly Glyph[]) => frame.map(glyph => `${glyph.text} ${glyph.x.toFixed(2)} ${glyph.y.toFixed(2)}`)
  steps.forEach((progress, index) => {
    for (const card of ['query', 'widening'] as const) {
      expect(position(backward[index]?.[card] ?? []), `${card} at ${progress}, drawn alike both ways`).toEqual(
        position(forward[index]?.[card] ?? []),
      )
    }
  })
  // The query's still glyphs (5, its dots, 1 and 0) never move, mid-roll or not; its changed digits only travel up.
  const queries = forward.map(frame => frame.query)
  const plain = queries[0] ?? []
  expect(plain.map(glyph => glyph.text).join('')).toBe('5.107.2')
  const rolling = queries.filter(frame => frame.some(glyph => glyph.role !== 'plain'))
  expect(rolling.length, 'the query rolls over several frames').toBeGreaterThan(5)
  const rows = new Map<string, number[]>()
  for (const frame of rolling) {
    for (const glyph of frame.filter(item => item.role === 'still')) {
      const at = plain.find(item => item.text === glyph.text && near(item.x, glyph.x))
      expect(at && near(at.y, glyph.y), `${glyph.text} where the plain text draws it`).toBe(true)
    }
    for (const glyph of frame.filter(item => item.role !== 'still')) {
      const key = `${glyph.role} ${glyph.text}`
      rows.set(key, [...(rows.get(key) ?? []), glyph.y])
    }
  }
  const baseline = plain[0]?.y ?? 0
  for (const key of ['leaving 7', 'arriving 8', 'leaving 2', 'arriving 5']) {
    const ys = rows.get(key) ?? []
    expect(ys.length, key).toBeGreaterThan(1)
    expect(
      ys.every((y, index) => index === 0 || y <= (ys[index - 1] ?? y) + 0.01),
      `${key} only travels up`,
    ).toBe(true)
  }
  expect(Math.max(...(rows.get('arriving 8') ?? [])), 'the new digit comes from below').toBeGreaterThan(baseline + 2)
  expect(Math.min(...(rows.get('leaving 7') ?? [])), 'the old digit leaves above').toBeLessThan(baseline - 2)
  // 1.9.4 → 1.10.4: the minor opens a column, so the major slides left, never back, and the patch holds still.
  const widening = forward.map(frame => frame.widening)
  const majors = widening.map(frame => frame[0]?.x ?? 0)
  // Chromium places each character of a run at a 1/64 px layout unit, so a run of six may differ from the plain text by
  // up to six of those; a slide back would be far more.
  const snapping = 6 / 64
  expect(majors.every((x, index) => index === 0 || x >= (majors[index - 1] ?? x) - snapping)).toBe(true)
  const [first = [], last = []] = [widening[0], widening.at(-1)]
  expect(last.map(glyph => glyph.text).join('')).toBe('1.10.4')
  const advance = (first[1]?.x ?? 0) - (first[2]?.x ?? 0)
  expect(near((majors.at(-1) ?? 0) - (majors[0] ?? 0), advance, 1), 'the major moved one character left').toBe(true)
  // The patch's 4: the last character the plain text draws, and the old run's last character mid-roll.
  const patchOf = (frame: readonly Glyph[]) => frame.findLast(glyph => glyph.role === 'plain' || glyph.role === 'still')
  const patch = patchOf(first)
  expect(
    widening.every(frame => {
      const four = patchOf(frame)
      return four?.text === '4' && near(four.x, patch?.x ?? 0) && near(four.y, patch?.y ?? 0)
    }),
  ).toBe(true)
  // `tight` rolls, and its leftmost glyph never reaches past where the longer version's does.
  const tights = forward.map(frame => frame.tight)
  expect(tights.some(frame => frame.some(glyph => glyph.role !== 'plain'))).toBe(true)
  const widest = Math.max(tights[0]?.[0]?.x ?? 0, tights.at(-1)?.[0]?.x ?? 0)
  expect(tights.every(frame => frame.every(glyph => glyph.x <= widest + 0.5))).toBe(true)
  // Reduced motion crossfades in place, as before: no glyph moves.
  const still = await openRenderer(page, {renderer: 'dependencies', before: was, after: now, progress: 0, reducedMotion: true})
  for (const progress of steps) {
    await still.seek(progress)
    await expect(still.frame.locator('[data-version-roll]')).toHaveCount(0)
  }
})

test('a rolled version holds its still digits where the plain text draws them in a host’s own monospace font', async ({page}) => {
  // Courier New advances 0.6 em, not Projector Mono's 0.62, so any move made at a nominal advance would show. `query`
  // only swaps digits; `suffix` opens columns right of its held core, which slides left as they open; `minor` opens one
  // inside it.
  const was = lockfile({query: '5.107.2', suffix: '1.0.0', minor: '1.9.4'})
  const now = lockfile({query: '5.108.5', suffix: '1.0.0-rc.12', minor: '1.10.4'})
  const tokens = {'font-family-mono': "'Courier New', 'DejaVu Sans Mono', monospace"}
  const renderer = await openRenderer(page, {renderer: 'dependencies', before: was, after: now, progress: 0, tokens})
  const ids = ['package:query', 'package:suffix', 'package:minor']
  const drawn = async () => Promise.all(ids.map(id => glyphs(renderer.frame, id)))
  const starts = await drawn()
  await renderer.seek(1)
  const ends = await drawn()
  const coarse = Array.from({length: 49}, (_, index) => (index + 1) / 50)
  const sample = async (progresses: readonly number[]) => {
    const read: {progress: number; cards: Glyph[][]}[] = []
    for (const progress of progresses) {
      await renderer.seek(progress)
      read.push({progress, cards: await drawn()})
    }
    return read
  }
  const scrubbed = await sample(coarse)
  // A move made at the wrong advance shows most as room starts to open, which a coarse scrub steps over: scrub finely
  // from just before each roll starts.
  const start = scrubbed.find(frame => frame.cards.some(card => card.some(glyph => glyph.role === 'still')))?.progress ?? 0
  const fine = await sample(Array.from({length: 60}, (_, index) => start - 0.02 + index / 1000))
  const frames = [...scrubbed, ...fine].toSorted((a, b) => a.progress - b.progress).map(frame => frame.cards)
  expect(
    frames.some(cards => cards.every(card => card.some(glyph => glyph.role === 'still'))),
    'each version rolled',
  ).toBe(true)
  const snapping = 12 / 64
  ids.forEach((id, card) => {
    const plain = [...(starts[card] ?? []), ...(ends[card] ?? [])]
    let previous: number | undefined
    // Through every frame, plain or rolling, the version's first character only slides left (its distance from the right
    // end only grows), never jumping right as room starts to open.
    for (const cards of [starts, ...frames, ends]) {
      const first = (cards[card] ?? []).find(glyph => glyph.role === 'still' || glyph.role === 'plain')
      if (!first) continue
      if (previous !== undefined) {
        expect(first.x, `${id}: its first held character slides one way`).toBeGreaterThanOrEqual(previous - snapping)
      }
      previous = first.x
    }
    // Rolling starts with the held characters where the old plain text draws them, and ends where the new one does.
    const rolled = frames.map(cards => (cards[card] ?? []).filter(glyph => glyph.role === 'still')).filter(held => held.length > 0)
    const near = (held: readonly Glyph[] | undefined, text: readonly Glyph[] | undefined) =>
      (held ?? []).every(glyph => (text ?? []).some(item => item.text === glyph.text && Math.abs(item.x - glyph.x) <= 0.5))
    expect(near(rolled[0], starts[card]), `${id} starts where the old version is drawn`).toBe(true)
    expect(near(rolled.at(-1), ends[card]), `${id} ends where the new version is drawn`).toBe(true)
    // Swapped digits never move sideways: every held query character is where the plain text draws it.
    if (id === 'package:query') {
      for (const cards of frames) {
        for (const glyph of (cards[card] ?? []).filter(item => item.role === 'still')) {
          expect(
            plain.some(item => item.text === glyph.text && Math.abs(item.x - glyph.x) <= 0.5),
            `${glyph.text} held in place`,
          ).toBe(true)
        }
      }
    }
  })
})

test('a version-less package keeps a range two dependents drop in turn until the second drops it, scrubbed either way', async ({page}) => {
  // Without a lockfile, x shows the ranges its dependents declare: p and q both declare `>=1` and drop it one step
  // apart, while r keeps `^2`. The card reads `>=1, ^2` until q's step and `^2` after it; played backward in the same
  // order (`explicit`), undoing p's step first brings `>=1` back.
  const member = (name: string) => ({id: `workspace:${name}`, kind: 'package', label: name, data: {workspaceMember: true}})
  const declare = (from: string, version: string) => ({
    id: `dependency:["${from}","dependencies","x"]`,
    kind: 'dependencies',
    from: `workspace:${from}`,
    to: 'package:x',
    data: {type: 'dependencies', version},
  })
  const graph = (relationships: Extraction['relationships']): Extraction => ({
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [member('p'), member('q'), member('r'), {id: 'package:x', kind: 'external-package', label: 'x'}],
    relationships,
  })
  const declared = graph([declare('p', '>=1'), declare('q', '>=1'), declare('r', '^2')])
  const dropped = graph([declare('r', '^2')])
  const comparison = await compare(declared, dropped)
  const changeOf = (from: string) => {
    const change = comparison.changes.find(item => item.before.includes(declare(from, '').id))
    if (!change) throw new Error(`no change removes ${from}'s declaration`)
    return change.id
  }
  const removals = {p: changeOf('p'), q: changeOf('q')}
  const order = [{changes: [removals.p]}, {changes: [removals.q]}]
  const renderer = await openRenderer(page, {
    renderer: 'dependencies',
    before: declared,
    after: dropped,
    // Played backward in the same order: p's removal is undone first.
    comparison: {...comparison, steps: order, order: {reverse: 'explicit'}, reverseSteps: order},
    progress: 0,
  })
  const shown = async () => (await glyphs(renderer.frame, 'package:x')).map(glyph => glyph.text).join('')
  expect(await shown()).toBe('>=1, ^2')
  // Whether a declaration's edge is drawn, by its change's row.
  const drawn = (id: string) =>
    renderer.frame
      .locator('.graph-link')
      .evaluateAll(
        (links, row) => links.some(link => link.getAttribute('data-entity-id') === row && Number(link.getAttribute('opacity') ?? 1) > 0.5),
        id,
      )
  // The hold after the first step travelled, as the renderer reports its stops: the lowest forward, the highest backward.
  const between = async (direction: 1 | -1) => {
    const stops = (await renderer.state()).steps
    if (stops.length === 0) throw new Error(`no hold between the steps travelling ${direction}`)
    await renderer.seek(direction === 1 ? Math.min(...stops) : Math.max(...stops), {direction})
    return shown()
  }
  expect(await between(1), "after p's removal, q still declares `>=1`").toBe('>=1, ^2')
  expect([await drawn(removals.p), await drawn(removals.q)], "p's edge is gone and q's still drawn").toEqual([false, true])
  await renderer.seek(1)
  expect(await shown()).toBe('^2')
  await renderer.seek(1, {direction: -1})
  expect(await between(-1), "undoing p's removal first brings `>=1` back").toBe('>=1, ^2')
  // Either edge would bring the same range back: it is p's, undone first, and q's is still absent.
  expect([await drawn(removals.p), await drawn(removals.q)], "p's edge is back and q's still absent").toEqual([true, false])
})
