import {expect, test, type Page} from '@playwright/test'
import {build} from 'vite'
import {fileURLToPath} from 'node:url'
import type {RevealPage} from './opening-reveal-page.js'

/**
 * A list the host asks to focus on a row (`RendererFocus`: `--entity`, `--focus changes`, an agent's focus) opens on it
 * (`useOpeningReveal`) at the height its frame settles to, not the height it had as it loaded: a frame that starts
 * short (a hugging card's, before its renderer asks for its height) hides a row its final height shows, and the scroll
 * made for it, clamped as the frame grew, left the list opened at its end. Without a focus nothing here runs: a view
 * opens at its start (the renderer checks' `opens-at-start`).
 */
const kit = fileURLToPath(new URL('../', import.meta.url))

let built: Promise<string> | undefined
/** The page: `opening-reveal-page.ts` bundled, in a frame box `#frame` the list fills. */
function revealPage() {
  built ??= (async () => {
    const output = await build({
      root: kit,
      configFile: false,
      logLevel: 'warn',
      define: {'process.env.NODE_ENV': '"production"'},
      build: {
        write: false,
        minify: true,
        lib: {entry: 'browser/opening-reveal-page.ts', formats: ['iife'], name: 'openingRevealPage', fileName: () => 'reveal.js'},
      },
    })
    const chunks = (Array.isArray(output) ? output : [output]).flatMap(result => ('output' in result ? result.output : []))
    const script = chunks.flatMap(chunk => (chunk.type === 'chunk' ? [chunk.code] : [])).join('\n')
    return `<!doctype html><html><body style="margin:0"><div id="frame" style="display:flex;flex-direction:column"><div id="root" style="flex:1;min-height:0"></div></div><script>${script.replaceAll('</script', '<\\/script')}</script></body></html>`
  })()
  return built
}

/** The list's scroll offset once the page has painted a few frames: the reveal waits for one. */
async function settledTop(page: Page): Promise<number> {
  return page.evaluate(async () => {
    for (let frame = 0; frame < 4; frame++) {
      await new Promise(resolve => {
        requestAnimationFrame(resolve)
      })
    }
    return document.getElementById('list')?.scrollTop ?? Number.NaN
  })
}

/** Ten rows 40 px tall, 400 px in all, in a frame that starts `short` px tall and grows to 360, which cuts 40 px off. */
const list = (focus: number, short = 24): RevealPage => ({rows: 10, row: 40, focus, short})
const grown = 360

test.beforeEach(async ({page}) => {
  await page.setContent(await revealPage())
})

test('a list opened on a row its short loading frame hides opens at its top once its frame shows the row', async ({page}) => {
  await page.evaluate(shown => globalThis.openingReveal.show(shown), list(1))
  expect(await settledTop(page), 'the short frame scrolls to the row').toBeGreaterThan(0)
  await page.evaluate(height => globalThis.openingReveal.grow(height), grown)
  expect(await settledTop(page), 'the grown frame shows the row from the top').toBe(0)
})

test('a list opened on a row out of view at its final height opens on it, a fifth of the way down', async ({page}) => {
  await page.evaluate(shown => globalThis.openingReveal.show(shown), list(9))
  await page.evaluate(height => globalThis.openingReveal.grow(height), grown)
  const top = await settledTop(page)
  // Row 9 starts at 360; a fifth of the way down a 360 px view is 72 px, as far as the 40 px the list scrolls.
  expect(top).toBe(40)
})

test('a list the person has scrolled is left where they put it as its frame grows', async ({page}) => {
  await page.evaluate(shown => globalThis.openingReveal.show(shown), list(1))
  await settledTop(page)
  await page.locator('#list').dispatchEvent('wheel')
  await page.locator('#list').evaluate(scroller => {
    scroller.scrollTop = 10
  })
  await page.evaluate(height => globalThis.openingReveal.grow(height), grown)
  expect(await settledTop(page)).toBe(10)
})

test('a list grown past its focused row, then shrunk before it is placed again, opens on the row', async ({page}) => {
  await page.evaluate(shown => globalThis.openingReveal.show(shown), list(9))
  await settledTop(page)
  // Grown so every row shows, which clamps the scroll to nothing, then shrunk again before the next placement.
  await page.evaluate(() => {
    globalThis.openingReveal.grow(600)
    document.getElementById('list')?.getBoundingClientRect()
    globalThis.openingReveal.grow(360)
  })
  expect(await settledTop(page)).toBe(40)
})

test('a list its host has scrolled to mirror another pane is left where the host put it as its frame grows', async ({page}) => {
  await page.evaluate(shown => globalThis.openingReveal.show(shown), list(1))
  await settledTop(page)
  await page.evaluate(() => {
    document.getElementById('list')?.scrollTo({top: 30})
    globalThis.openingReveal.send({type: 'scroll', x: 0, y: 30, key: 'list'})
  })
  await page.evaluate(height => globalThis.openingReveal.grow(height), grown)
  expect(await settledTop(page)).toBe(30)
})

test("a key that scrolls, pressed on the page, is the person moving the list; one that doesn't scroll is not", async ({page}) => {
  await page.evaluate(shown => globalThis.openingReveal.show(shown), list(1))
  await settledTop(page)
  await page.locator('body').dispatchEvent('keydown', {key: 'Shift'})
  await page.evaluate(height => globalThis.openingReveal.grow(height), grown)
  expect(await settledTop(page), 'Shift scrolls nothing: the list is still placed').toBe(0)
  await page.locator('body').dispatchEvent('keydown', {key: 'PageDown'})
  await page.locator('#list').evaluate(scroller => {
    scroller.scrollTop = 20
  })
  await page.evaluate(() => globalThis.openingReveal.grow(300))
  expect(await settledTop(page), 'PageDown on the body is the person scrolling').toBe(20)
})

test('a list already scrolled as it opens ends where it would have, resized straight to its height', async ({page}) => {
  // Scrolled 30 px as it opens, focused on a row the 24 px frame hides; grown so every row shows, then shrunk.
  const shown = {...list(1), short: 24, start: 30}
  await page.evaluate(opened => globalThis.openingReveal.show(opened), shown)
  await settledTop(page)
  await page.evaluate(() => globalThis.openingReveal.grow(600))
  await settledTop(page)
  await page.evaluate(height => globalThis.openingReveal.grow(height), grown)
  const throughTaller = await settledTop(page)
  await page.setContent(await revealPage())
  await page.evaluate(opened => globalThis.openingReveal.show(opened), shown)
  await settledTop(page)
  await page.evaluate(height => globalThis.openingReveal.grow(height), grown)
  expect(throughTaller).toBe(await settledTop(page))
})

test('a control the person tabs to stays in view as the frame grows: focus ends the opening', async ({page}) => {
  // Opened on row 1 in the 24 px frame; the last row's field is tabbed to, which scrolls it into view.
  await page.evaluate(shown => globalThis.openingReveal.show(shown), {...list(1), control: 9})
  await settledTop(page)
  await page.keyboard.press('Tab')
  await expect(page.locator('#control')).toBeFocused()
  await page.evaluate(height => globalThis.openingReveal.grow(height), grown)
  // Placed again, the list would open at its top, the field below its 360 px; it stays scrolled down to the field instead
  // (where each engine scrolls a focused field into view differs by a few pixels).
  expect(await settledTop(page), 'the opening is not placed again').toBeGreaterThan(0)
  const shown = await page.locator('#control').evaluate(control => {
    const box = control.getBoundingClientRect()
    const scroller = control.closest('#list')?.getBoundingClientRect()
    return scroller !== undefined && box.top >= scroller.top && box.bottom <= scroller.bottom
  })
  expect(shown, 'the focused control is in view').toBe(true)
})
