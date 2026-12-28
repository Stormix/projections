import {mkdirSync} from 'node:fs'
import {expect, test} from '@playwright/test'
import {openStage} from '@githubnext/projections-renderer-testing/playwright'
import {harnessInspector} from '@githubnext/projections-renderer-harness/playwright'
import {scenarios} from './scenarios.js'
import {settled} from './settled.js'

/**
 * Diff mode: one static union of both revisions in each renderer's own form,
 * every change marked in place (`data-change`), with no summary line of its
 * own (the host's summary bar counts the changes and states the renderer's
 * domain facts), in light and dark at the project's width and at 390px without
 * sideways overflow. Set `PROJECTIONS_DIFF_SCREENSHOTS` to a directory to save
 * a screenshot of each at 1440 and 390 pixels.
 */
const renderers = new Set(['graph', 'database', 'dependency-injection', 'code-statistics', 'runtime-policy', 'api', 'agentic-workflows'])
const shots = process.env.PROJECTIONS_DIFF_SCREENSHOTS
/** A comparison per renderer name whose diff is worth a picture; the first of each package otherwise. */
const pictured = new Set([
  'graph/service-platform',
  'graph/ci-pipeline',
  'graph/platform-worker',
  'graph/terraform-database-replacement',
  'graph/bicep-private-endpoint',
  'graph/npm-express-5',
  'database/prisma-shop',
  'dependency-injection/orders',
  'code-statistics/gateway',
  'code-statistics/languages',
  'runtime-policy/token-guard',
  'runtime-policy/token-guard-default',
  'api/parser-options',
  'agentic-workflows/docs-bot',
])
/** Comparisons with no changes, which have nothing to mark: they pin how an empty view opens (`checks.spec.ts`). */
const unchanged = new Set(['graph/empty-comparison'])

// One test per scenario, so each has a scenario's budget and the shards share the renderers with the most scenarios: a
// test per renderer walked all 34 graph scenarios in both color modes and outgrew `test.slow()` on CI's Linux WebKit.
for (const {key} of scenarios.filter(item => renderers.has(item.directory) && !unchanged.has(item.key))) {
  test(`${key}: diff mode marks every change in its own form`, async ({page}, info) => {
    const inspector = harnessInspector()
    const mobile = info.project.name.endsWith('mobile')
    for (const colorMode of ['light', 'dark'] as const) {
      const stage = await openStage(page, inspector, {scenario: key, comparisonMode: 'diff', colorMode})
      const state = await stage.state()
      if (state.comparisonMode !== 'diff') continue
      expect(state.capabilities?.comparisonModes, key).toContain('diff')
      await stage.measure('settle')
      const marks = await stage.frame.locator('[data-entity-id][data-change], [data-change] [data-entity-id]').count()
      // Every renderer leaves its summary to the host's summary bar: kind counts with their changes, and its domain facts.
      const summary = await stage.frame.locator('.pk-diff-summary, .graph-summary, .api-compatibility-counts').count()
      expect(summary, `${key}: no summary row; the host's summary bar counts the changes`).toBe(0)
      await expect.poll(async () => ((await stage.state()).summary ?? []).length, `${key}: a summary for the host`).toBeGreaterThan(0)
      expect(marks, `${key}: changes are marked in place`).toBeGreaterThan(0)
      const overflow = await stage.frame.locator('html').evaluate(root => root.scrollWidth - root.clientWidth)
      expect(overflow, `${key} (${colorMode}): no sideways overflow`).toBeLessThanOrEqual(1)
      if (shots && pictured.has(key) && info.project.name.startsWith('chromium')) {
        mkdirSync(shots, {recursive: true})
        const width = mobile ? 390 : 1440
        await page.setViewportSize({width, height: mobile ? 844 : 900})
        // The frame takes the new width and the renderer refits before the picture.
        await settled(async () => {
          await stage.measure('settle')
          return stage.frame.locator('body').evaluate(body => [innerWidth, body.scrollWidth, body.scrollHeight])
        })
        await stage.frame.locator('body').screenshot({path: `${shots}/${key.replace('/', '-')}-${colorMode}-${width}.png`})
      }
    }
  })
}

/**
 * A hash the kit's hash rule cuts: an opaque hash (a digest, a commit) too long
 * for any line of its card, shown as any bracket or quote it opens with, its
 * first 12 digits (the kit's `hashShownLength`) and an ellipsis, with the whole
 * hash in its tooltip. It is the one cut a graph diff draws, as the
 * wrap-before-cut check allows it (the renderer testing package's `hashCut`).
 */
const hashCut = String.raw`^[^\p{L}\p{N}]*[0-9a-f]{12}…$`

/**
 * Graph-based diffs show their data whole and open fitted: no text is cut
 * off with an ellipsis (but a hash the hash rule cuts, `hashCut`) or runs past
 * its card, and the opening view holds
 * every card, so nothing needs scrolling to be seen, unless fitting would draw
 * text below the 8 px opening floor (`openingFloorPx`): then it opens at that
 * floor, never smaller, on the top row's first card, and pans sideways only
 * (the frame takes the content's height). At 1440, 1000 and 390 pixels wide.
 *
 * One test per width and scenario, each in the default budget: a test per width
 * walked every graph and dependency-injection scenario and outgrew even
 * `test.slow()` on CI's Linux WebKit as scenarios were added. A scenario slow
 * enough to miss the budget alone now fails by name.
 */
const graphDiffs = scenarios.filter(item => item.directory === 'graph' || item.directory === 'dependency-injection')
/**
 * One engine per form factor: Chromium at desktop size, WebKit at phone size.
 * Decided from fixtures, so the skipped projects open no page.
 */
const graphDiffEngine = ({browserName, isMobile}: {browserName: string; isMobile: boolean}) =>
  isMobile ? browserName === 'webkit' : browserName === 'chromium'
for (const width of [1440, 1000, 390]) {
  test.describe(`graph diffs at ${width}px`, () => {
    test.skip(({browserName, isMobile}) => !graphDiffEngine({browserName, isMobile}), 'one engine per form factor')
    for (const {key} of graphDiffs) {
      test(`${key}: data whole, opening fitted or at the text floor`, async ({page}) => {
        const inspector = harnessInspector()
        const stage = await openStage(page, inspector, {scenario: key, comparisonMode: 'diff', width})
        test.skip((await stage.state()).comparisonMode !== 'diff', 'no diff mode')
        await stage.measure('settle')
        const report = await stage.frame.locator('body').evaluate((body, hashCutSource) => {
          const problems: string[] = []
          const svgs = [...document.querySelectorAll<SVGSVGElement>('svg')]
          const cutHash = new RegExp(hashCutSource, 'iu')
          for (const text of document.querySelectorAll<SVGTextElement | HTMLElement>('text, [data-entity-id] *')) {
            if (text.children.length && !(text instanceof SVGTextElement)) continue
            if (text.textContent.includes('…') && !cutHash.test(text.textContent.trim())) {
              problems.push(`"${text.textContent.trim()}" is cut off with an ellipsis`)
            }
            if (
              text instanceof HTMLElement &&
              !text.closest('.pk-hash') &&
              getComputedStyle(text).textOverflow === 'ellipsis' &&
              text.scrollWidth > text.clientWidth + 1
            ) {
              problems.push(`"${text.textContent.trim()}" is clipped`)
            }
          }
          // Card text stays inside its card.
          for (const card of document.querySelectorAll<SVGGElement>('g.graph-node:not(.graph-group)')) {
            const surface = card.querySelector<SVGRectElement>(':scope > rect.node-surface')
            if (!surface) continue
            const box = surface.getBBox()
            for (const text of card.querySelectorAll<SVGTextElement>(':scope > text, :scope > g.node-text > text')) {
              const own = text.getBBox()
              if (own.x < box.x - 1 || own.x + own.width > box.x + box.width + 1 || own.y + own.height > box.y + box.height + 1) {
                problems.push(`"${text.textContent}" runs past its card ${card.dataset.entityId}`)
              }
            }
          }
          // Every card is inside the opening view (the scroll container's visible area), unless it opens at the text floor.
          const scroller = document.querySelector<HTMLElement>('[data-projections-scroll]')
          const outside: string[] = []
          const zoom = Number(scroller?.dataset.zoom ?? 1)
          if (scroller && svgs.length && zoom === 1) {
            const view = scroller.getBoundingClientRect()
            const area = {
              left: view.left + scroller.clientLeft,
              top: view.top + scroller.clientTop,
              right: view.left + scroller.clientLeft + scroller.clientWidth,
              bottom: view.top + scroller.clientTop + scroller.clientHeight,
            }
            for (const card of document.querySelectorAll<SVGElement>('[data-entity-id] > rect, [data-graph-synthetic] > rect')) {
              const box = card.getBoundingClientRect()
              if (
                box.width > 0 &&
                (box.left < area.left - 1 || box.top < area.top - 1 || box.right > area.right + 1 || box.bottom > area.bottom + 1)
              ) {
                outside.push(
                  card.parentElement?.getAttribute('data-entity-id') ?? card.parentElement?.getAttribute('data-graph-synthetic') ?? '?',
                )
              }
            }
          }
          // At the floor: the frame takes the content's height, so the opening view pans only sideways, from the top left.
          const floored =
            scroller && zoom > 1
              ? {
                  downward: scroller.scrollHeight - scroller.clientHeight,
                  top: scroller.scrollTop,
                  sideways: scroller.scrollWidth > scroller.clientWidth + 1,
                }
              : undefined
          return {problems: problems.slice(0, 10), outside: outside.slice(0, 5), floored}
        }, hashCut)
        expect(report.problems, `${key} at ${width}px`).toEqual([])
        expect(report.outside, `${key} at ${width}px: every card in the opening view`).toEqual([])
        if (report.floored) {
          expect(report.floored.sideways, `${key} at ${width}px: opened at the text floor, so it is wider than the frame`).toBe(true)
          expect(report.floored.downward, `${key} at ${width}px: the frame takes the content's height at the floor`).toBeLessThanOrEqual(1)
          expect(report.floored.top, `${key} at ${width}px: opens at the top`).toBe(0)
        }
      })
    }
  })
}
