import {expect, test, type Page} from '@playwright/test'
import {openStage} from '@githubnext/projections-renderer-testing/playwright'
import {harnessInspector} from '@githubnext/projections-renderer-harness/playwright'
import {scenarios} from './scenarios.js'

/**
 * The stage's renderer frame lays itself out at its own width at every density these suites draw at: each project's
 * own (Pixel 7's 2.625 included) and the 2× that pixel checks such as corners.spec.ts and frames.spec.ts set. From
 * Chromium 159, a frame in a process of its own lays itself out at its size times the browser's density divided by the
 * emulated one (microsoft/playwright#44446; packages/cli/browser/frame-density.spec.ts shows it), and a check measuring
 * such a frame would measure a drawing at the wrong width. Headless Chromium runs the stage's frame in the Inspector
 * page's process, so no project needs Chromium launched at its density; this fails if that stops being so. Headed
 * Chromium (`--headed`, `--debug`, `--ui`) runs it in a process of its own, so there this fails, and checks at a density
 * other than the display's measure the wrong drawing.
 */
const scenario = scenarios.find(item => item.directory === 'graph')?.key

async function expectFrameAtItsWidth(page: Page) {
  if (!scenario) throw new Error('No graph scenario to present')
  const stage = await openStage(page, harnessInspector(), {scenario})
  const width = await page
    .locator('iframe.ph-frame')
    .first()
    .evaluate(element => element.clientWidth)
  expect(await stage.frame.locator('body').evaluate(() => innerWidth), `the frame is ${width} CSS px wide`).toBe(width)
}

test("at the project's density, the stage's renderer frame lays itself out at its own width", async ({page}) => {
  await expectFrameAtItsWidth(page)
})

test.describe('at 2x', () => {
  test.use({deviceScaleFactor: 2})
  test("the stage's renderer frame lays itself out at its own width", async ({page}) => {
    await expectFrameAtItsWidth(page)
  })
})
