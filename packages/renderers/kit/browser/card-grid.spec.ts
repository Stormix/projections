import {expect, test, type Page} from '@playwright/test'
import {build} from 'vite'
import {fileURLToPath} from 'node:url'
import {defaultThemeTokens} from '@githubnext/projections-renderer-sdk/protocol'
import type {GridMode} from './card-grid-page.js'

/**
 * A `CardGrid` folds a dozen or more of its cards removed together into one card in their removed style, and a run of a
 * dozen or more unchanged ones into a band across it; each presents its cards to the host and opens them in place.
 */
const kit = fileURLToPath(new URL('../', import.meta.url))

let page: Promise<string> | undefined
/** The card grid page: the kit's styles and the default light theme's tokens, and `card-grid-page.ts` bundled. */
function gridPage() {
  page ??= (async () => {
    const built = await build({
      root: kit,
      configFile: false,
      logLevel: 'warn',
      define: {'process.env.NODE_ENV': '"production"'},
      build: {
        write: false,
        minify: true,
        cssCodeSplit: false,
        lib: {entry: 'browser/card-grid-page.ts', formats: ['iife'], name: 'cardGridPage', fileName: () => 'grid.js'},
      },
    })
    const chunks = (Array.isArray(built) ? built : [built]).flatMap(result => ('output' in result ? result.output : []))
    const script = chunks.flatMap(chunk => (chunk.type === 'chunk' ? [chunk.code] : [])).join('\n')
    const css = chunks
      .flatMap(chunk => (chunk.type === 'asset' && chunk.fileName.endsWith('.css') ? [String(chunk.source)] : []))
      .join('\n')
    const variables = Object.entries(defaultThemeTokens('light'))
      .map(([name, value]) => `--projections-${name}: ${value};`)
      .join('\n')
    return `<!doctype html><html><head><style>:root{${variables}} ${css}</style></head><body><div id="root"></div><script>${script.replaceAll('</script', '<\\/script')}</script></body></html>`
  })()
  return page
}

const legacy = Array.from({length: 14}, (_, index) => `legacy-${String(index + 1).padStart(2, '0')}`)

for (const mode of [
  {diff: true, emphasis: 1, rows: 'removed'},
  {diff: false, emphasis: 1, rows: 'removed'},
] satisfies GridMode[]) {
  test(`a card grid folds 14 removed jobs into one card that opens in place (${mode.diff ? 'diff' : 'transition'})`, async ({
    page: target,
  }) => {
    await target.setContent(await gridPage())
    await target.evaluate(shown => globalThis.showGrid(shown), mode)
    const fold = target.locator('.pk-mass-fold')
    await expect(fold).toHaveCount(1)
    await expect(fold).toHaveText(/job \(14\) removed/u)
    await expect(fold).toHaveAttribute('data-fold', 'closed')
    // Closed, the fold presents every job it folds, so the host's selection of one finds it, and they take no room.
    // Its jobs and what is drawn in them, their relationships.
    expect(JSON.parse((await fold.getAttribute('data-entity-aliases')) ?? '[]')).toEqual(legacy.flatMap(id => [id, `${id}:needs`]))
    await expect(target.locator('.pk-entity-card[data-entity-id^="legacy-"]:visible')).toHaveCount(0)
    await expect(target.locator('[data-entity-id="build"]')).toBeVisible()
    // It is drawn in the removed style its jobs share.
    if (mode.diff) await expect(fold).toHaveAttribute('data-change', 'removed')
    else await expect(fold).toHaveAttribute('data-status', 'removed')
    // Opening it draws the jobs after it, and selects nothing; the fold stays, as the way to fold them again.
    await fold.getByRole('button').click()
    await expect(target.locator('.pk-entity-card[data-entity-id^="legacy-"]:visible')).toHaveCount(14)
    await expect(fold).toHaveText(/Hide removed job \(14\)/u)
    await expect(fold.getByRole('button')).toHaveAttribute('aria-expanded', 'true')
    expect(await fold.getAttribute('data-entity-aliases')).toBeNull()
    expect(await target.evaluate(() => globalThis.selected)).toEqual([])
    await fold.getByRole('button').click()
    await expect(target.locator('.pk-entity-card[data-entity-id^="legacy-"]:visible')).toHaveCount(0)
  })
}

test('a card grid folds 14 removed jobs under the Changes scope too, as its docs say', async ({page: target}) => {
  // Only a band of unchanged cards gives way to the Changes scope, which shows them as context; a mass fold stays.
  await target.setContent(await gridPage())
  await target.evaluate(shown => globalThis.showGrid(shown), {diff: true, emphasis: 1, rows: 'removed', scoped: true} satisfies GridMode)
  await expect(target.locator('.pk-mass-fold')).toHaveText(/job \(14\) removed/u)
  await expect(target.locator('.pk-entity-card[data-entity-id^="legacy-"]:visible')).toHaveCount(0)
})

for (const width of [1280, 390]) {
  test(`a card grid's fold card is inset as far above its status band as below its top (${width}px)`, async ({page: target}) => {
    // Measured as the `card-insets` check measures every kit card in the diff.
    await target.setViewportSize({width, height: 900})
    await target.setContent(await gridPage())
    await target.evaluate(shown => globalThis.showGrid(shown), {diff: true, emphasis: 1, rows: 'removed'} satisfies GridMode)
    await expect(target.locator('.pk-mass-fold')).toHaveCount(1)
    const insets = await target.evaluate(() => globalThis.cardInsets())
    const fold = insets.find(({card}) => card.includes('data-entity-id="pk-mass:'))
    expect(fold, 'the fold card is measured').toBeDefined()
    expect(Math.abs((fold?.top ?? 0) - (fold?.bottom ?? 0)), `${fold?.top}px above, ${fold?.bottom}px below`).toBeLessThanOrEqual(2)
  })
}

for (const scoped of [false, true]) {
  test(`a card grid's fold card draws no control in a still image, only its count (${scoped ? 'Changes scope' : 'All'})`, async ({
    page: target,
  }) => {
    // What the `still-controls` check looks for: nothing a person could only press, a pointer cursor included.
    await target.setContent(await gridPage())
    await target.evaluate(shown => globalThis.showGrid(shown), {
      diff: true,
      emphasis: 1,
      rows: 'removed',
      scoped,
      still: true,
    } satisfies GridMode)
    const fold = target.locator('.pk-mass-fold')
    await expect(fold).toHaveText(/job \(14\) removed/u)
    await expect(fold.getByRole('button')).toHaveCount(0)
    expect(await target.evaluate(() => globalThis.stillControls())).toEqual([])
  })
}

test('a card grid folds a run of 14 unchanged jobs into a band across it, but not under the Changes scope', async ({page: target}) => {
  // No noun is declared for `job`: the band counts the kind as written, never a plural derived from it.
  await target.setContent(await gridPage())
  await target.evaluate(shown => globalThis.showGrid(shown), {diff: true, emphasis: 1, rows: 'unchanged'} satisfies GridMode)
  const band = target.locator('.pk-grid-band')
  await expect(band).toHaveCount(1)
  await expect(band).toHaveText(/job \(14\) unchanged/u)
  await expect(band).toHaveAttribute('data-fold', 'closed')
  expect(JSON.parse((await band.getAttribute('data-entity-aliases')) ?? '[]')).toHaveLength(28)
  await expect(target.locator('.pk-entity-card[data-entity-id^="step-"]:visible')).toHaveCount(0)
  await expect(target.locator('[data-entity-id="deploy"]')).toBeVisible()
  // The band spans the grid's columns.
  const spans = await band.evaluate(element => {
    const grid = element.parentElement ?? element
    const style = getComputedStyle(grid)
    const content = grid.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight)
    return Math.abs(element.getBoundingClientRect().width - content)
  })
  expect(spans).toBeLessThan(1)
  await band.getByRole('button').click()
  await expect(target.locator('.pk-entity-card[data-entity-id^="step-"]:visible')).toHaveCount(14)
  await expect(band).toHaveText(/Hide unchanged job \(14\)/u)
  // The Changes scope shows its unchanged cards as context: no band.
  await target.evaluate(shown => globalThis.showGrid(shown), {diff: true, emphasis: 1, rows: 'unchanged', scoped: true} satisfies GridMode)
  await expect(target.locator('.pk-grid-band')).toHaveCount(0)
  await expect(target.locator('.pk-entity-card[data-entity-id^="step-"]:visible')).toHaveCount(14)
})

test('a fold shows from the first of its cards that is present, whichever comes first in the grid', async ({page: target}) => {
  await target.setContent(await gridPage())
  await target.evaluate(shown => globalThis.showGrid(shown), {
    diff: false,
    emphasis: 1,
    rows: 'removed',
    staggered: true,
  } satisfies GridMode)
  const fold = target.locator('.pk-mass-fold')
  await expect(fold).toBeVisible()
  expect(await fold.evaluate(element => getComputedStyle(element).opacity)).toBe('0.5')
})

test('an unchanged card that draws a change breaks a run of unchanged cards', async ({page: target}) => {
  await target.setContent(await gridPage())
  await target.evaluate(shown => globalThis.showGrid(shown), {diff: true, emphasis: 1, rows: 'unchanged', touched: true} satisfies GridMode)
  await expect(target.locator('[data-entity-id="step-07:needs"]')).toBeVisible()
  // Six and seven unchanged steps either side: too few to fold.
  await expect(target.locator('.pk-grid-band')).toHaveCount(0)
})

/** Each drawn item's text, by `data-entity-id`, as the renderer checks compare an endpoint with an unchanged comparison. */
const drawnTexts = (target: Page): Promise<Record<string, string>> =>
  target.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll('[data-entity-id]')]
        .filter(element => element.getClientRects().length > 0)
        .map(element => [element.getAttribute('data-entity-id') ?? '', element.textContent]),
    ),
  )

test('a card holding a change never folds, and a band of fewer cards is no band of the unchanged comparison', async ({page: target}) => {
  await target.setContent(await gridPage())
  // An unchanged comparison folds every unchanged step into one band.
  await target.evaluate(shown => globalThis.showGrid(shown), {diff: false, emphasis: 0, rows: 'unchanged'} satisfies GridMode)
  await expect(target.locator('.pk-grid-band')).toHaveText(/job \(14\) unchanged/u)
  const unchanged = await drawnTexts(target)
  // At an endpoint, the steps that hold changes stand out of the band, marked or not.
  for (const holding of ['marked', 'quiet'] as const) {
    await target.evaluate(shown => globalThis.showGrid(shown), {diff: false, emphasis: 0, rows: 'unchanged', holding} satisfies GridMode)
    await expect(target.locator('.pk-grid-band'), holding).toHaveText(/job \(12\) unchanged/u)
    await expect(target.locator('[data-entity-id="step-13"]'), holding).toBeVisible()
    await expect(target.locator('[data-entity-id="step-14"]'), holding).toBeVisible()
    // What both draw reads alike: the band of twelve isn't the band of fourteen.
    const shown = await drawnTexts(target)
    const differ = Object.keys(shown).filter(id => id in unchanged && shown[id] !== unchanged[id])
    expect(differ, holding).toEqual([])
  }
})

test('a band beside an added card is no band of the After unchanged comparison', async ({page: target}) => {
  await target.setContent(await gridPage())
  // The After side alone folds the added job in with the steps: a band of fifteen.
  await target.evaluate(shown => globalThis.showGrid(shown), {diff: false, emphasis: 0, rows: 'after'} satisfies GridMode)
  await expect(target.locator('.pk-grid-band')).toHaveText(/job \(15\) unchanged/u)
  const unchanged = await drawnTexts(target)
  // At the After endpoint the added job stands beside a band of fourteen, which reads as no item of the fifteen's.
  await target.evaluate(shown => globalThis.showGrid(shown), {diff: false, emphasis: 0, rows: 'unchanged'} satisfies GridMode)
  await expect(target.locator('.pk-grid-band')).toHaveText(/job \(14\) unchanged/u)
  const shown = await drawnTexts(target)
  expect(Object.keys(shown).filter(id => id in unchanged && shown[id] !== unchanged[id])).toEqual([])
})
