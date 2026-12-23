import {expect, expectScenarioToPass, openStage, scenarioKeys, test} from '@githubnext/projections-renderer-testing/playwright'
import {readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {record, renderer, scenarioChecks} from './starter.js'
import {checked, isRecord} from './support.js'

// The package, whose running development server the Inspector prefers to its bundle.
test.use({projections: {fixtures: renderer, renderers: renderer}})

/** The development server's record: where it serves the renderer. */
const hasUrl = (value: unknown): value is {url: string} => isRecord(value) && typeof value.url === 'string'

/** How late the Inspector's check probe arrives in the test of a loaded machine: after the renderer would be ready. */
const lateProbeMs = 1500

for (const key of scenarioKeys(renderer)) {
  test(`starter renderer ${key} from its development server: built-in renderer checks`, async ({page, inspector}) => {
    await expectScenarioToPass(page, inspector, key, scenarioChecks(key))
  })
}

test('a check probe that loads after the renderer could start is there for its measurements', async ({page, inspector}) => {
  // The development page loads the Inspector's probe as a script of its own, which a loaded machine serves late. The
  // renderer waits for it, so the Inspector, which connects once the renderer says it's ready, finds it listening.
  await page.route('**/fixtures/probe.js', async route => {
    await new Promise(resolve => {
      setTimeout(resolve, lateProbeMs)
    })
    await route.continue()
  })
  const stage = await openStage(page, inspector, {scenario: 'renderer/split', progress: 1})
  await stage.measure('settle')
})

test('an edit updates the renderer in place, keeping the host state', async ({page, inspector}) => {
  const stage = await openStage(page, inspector, {scenario: 'renderer/split', progress: 1})
  const {url} = checked(JSON.parse(readFileSync(record, 'utf8')), hasUrl, record)
  expect(page.frames().some(frame => frame.url().startsWith(url))).toBe(true)
  const label = stage.frame.locator('[data-entity-id="service:payments"] .pk-entity-card-label')
  await stage.select('service:payments')
  await expect(label).toHaveText('Payments')
  const view = join(renderer, 'src/view.tsx')
  const source = readFileSync(view, 'utf8')
  try {
    writeFileSync(view, source.replace('label={entity.label}', 'label={entity.label.toUpperCase()}'))
    await expect(label).toHaveText('PAYMENTS')
    // Remounted with the host's progress and selection, in the same frame.
    await expect(stage.frame.locator('[data-entity-id="service:payments"].selected')).toHaveCount(1)
    await expect(stage.frame.locator('[data-entity-id="service:billing"]')).toHaveCSS('visibility', 'hidden')
  } finally {
    writeFileSync(view, source)
  }
  await expect(label).toHaveText('Payments')
})
