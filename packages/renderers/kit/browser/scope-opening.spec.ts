import {expect, test, type Page} from '@playwright/test'
import {build} from 'vite'
import {fileURLToPath} from 'node:url'
import {defaultThemeTokens} from '@githubnext/projections-renderer-sdk/protocol'
import {openingRevealDepth} from '../src/constants.js'

/**
 * A renderer of one kit `DataTable`, or of groups of cards, opens on a changed row far down the page (`useOpeningReveal`) and glides across a
 * switch between Changes and All (`useScopeGlide`). The opening placed the view again whenever the page resized until
 * something else moved it, and a switch to Changes shrinks the page: mid-glide, it scrolled the table's own box (which
 * scrolls across, so down too) to the row the glide still drew where it was, and the row jumped to its new place in one
 * frame. A table too wide for its frame, whose box scrolls across from the start, is the box the opening scrolls first
 * however the glide draws its rows. A page of groups drawing only the scope's cards grows above the focused card on a
 * switch to All, and the opening scrolled the page itself to hold the card a fifth of the way down, mid-glide, so the
 * cards above it jumped. A switch the person sees ends the opening; a scope the host replays before the first paint
 * doesn't.
 */
const kit = fileURLToPath(new URL('../', import.meta.url))

/** How long the switch's frames are read for, ms: longer than the glide. */
const readMs = 1200
/** Pixels the row may move in one frame whatever its path, for rounding and a glide's fastest frames. */
const teleport = 24
/** Most of its whole path the row may move in one frame: further, it jumped. */
const stepShare = 0.25
/** The frame heights the opening is placed for on first load, and again as the frame resizes, CSS px. */
const short = 300
const tall = 400

let built: Promise<string> | undefined
/** The page: the kit's styles and the default light theme's tokens, and `scope-opening-page.ts` bundled. */
function openingPage() {
  built ??= (async () => {
    const output = await build({
      root: kit,
      configFile: false,
      logLevel: 'warn',
      define: {'process.env.NODE_ENV': '"production"'},
      build: {
        write: false,
        minify: true,
        cssCodeSplit: false,
        lib: {entry: 'browser/scope-opening-page.ts', formats: ['iife'], name: 'scopeOpeningPage', fileName: () => 'opening.js'},
      },
    })
    const chunks = (Array.isArray(output) ? output : [output]).flatMap(result => ('output' in result ? result.output : []))
    const script = chunks.flatMap(chunk => (chunk.type === 'chunk' ? [chunk.code] : [])).join('\n')
    const css = chunks
      .flatMap(chunk => (chunk.type === 'asset' && chunk.fileName.endsWith('.css') ? [String(chunk.source)] : []))
      .join('\n')
    const variables = Object.entries(defaultThemeTokens('light'))
      .map(([name, value]) => `--projections-${name}: ${value};`)
      .join('\n')
    return `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{${variables}} ${css}</style></head><body style="margin:0"><div id="root"></div><script>${script.replaceAll('</script', '<\\/script')}</script></body></html>`
  })()
  return built
}

/** Resolves once the page has painted a few frames: the opening waits for one, and places the view after it. */
async function settled(page: Page): Promise<void> {
  await page.evaluate(async () => {
    for (let frame = 0; frame < 4; frame++) {
      await new Promise(resolve => {
        requestAnimationFrame(resolve)
      })
    }
  })
}

/** Where the focused row's top is drawn in the viewport, CSS px. */
const rowTop = (page: Page) =>
  page.evaluate(() => document.querySelector('[data-entity-id="option:30"]')?.getBoundingClientRect().top ?? Number.NaN)

for (const drawn of ['table', 'wide'] as const) {
  const wide = drawn === 'wide'
  const kind = wide ? 'a table wide enough to scroll across' : 'a table'
  const focused = wide ? 'option:36' : 'option:30'
  test(`switching All to Changes glides the focused changed row of ${kind} from where it was, never jumping in one frame`, async ({
    page,
  }) => {
    await page.setContent(await openingPage())
    await page.evaluate(table => globalThis.scopeOpening.show(false, true, table), drawn)
    if (wide) {
      expect(
        await page.evaluate(() => {
          const box = document.querySelector('.pk-table-scroll')
          return box ? box.scrollWidth > box.clientWidth : false
        }),
        "the table's box scrolls across",
      ).toBe(true)
    }
    await settled(page)
    expect(await page.evaluate(() => document.scrollingElement?.scrollTop), 'the page opens scrolled down to the row').toBeGreaterThan(0)
    // Every frame from the one before the switch until the glide is long over: where the row is, and how far the table's
    // own box is scrolled down.
    const frames = await page.evaluate(
      async ({ms, id}) => {
        const read: {top: number; table: number; width: number; scale: number}[] = []
        let reading = true
        const record = () => {
          const row = document.querySelector(`[data-entity-id="${id}"]`)
          const table = document.querySelector('.pk-table-scroll')
          read.push({
            top: row?.getBoundingClientRect().top ?? Number.NaN,
            table: table?.scrollTop ?? Number.NaN,
            width: document.scrollingElement?.scrollWidth ?? Number.NaN,
            scale: window.visualViewport?.scale ?? Number.NaN,
          })
          if (reading) requestAnimationFrame(record)
        }
        record()
        globalThis.scopeOpening.switchTo(true)
        await new Promise(resolve => {
          setTimeout(resolve, ms)
        })
        reading = false
        return read
      },
      {ms: readMs, id: focused},
    )
    expect(
      frames.map(frame => frame.table),
      "the table's box never scrolls down",
    ).toEqual(frames.map(() => 0))
    if (wide) {
      expect(Number.isFinite(frames[0]?.width), 'the document width is measurable').toBe(true)
      expect(Number.isFinite(frames[0]?.scale), 'the viewport scale is measurable').toBe(true)
      expect(
        frames.map(frame => frame.width),
        'the page never gets wider than the viewport',
      ).toEqual(frames.map(() => frames[0]?.width))
      expect(
        frames.map(frame => frame.scale),
        'the viewport never zooms out',
      ).toEqual(frames.map(() => frames[0]?.scale))
    }
    const steps = frames.slice(1).map((frame, index) => Math.abs(frame.top - (frames[index]?.top ?? frame.top)))
    const path = steps.reduce((sum, step) => sum + step, 0)
    const most = Math.max(teleport, path * stepShare)
    expect(Math.max(...steps), `no frame moves the row further than ${Math.round(most)} px`).toBeLessThanOrEqual(most)
  })
}

test("the host's scope replayed before the first paint leaves the opening to place the view, again as the frame resizes", async ({
  page,
}) => {
  const width = page.viewportSize()?.width ?? 0
  await page.setViewportSize({width, height: short})
  await page.setContent(await openingPage())
  // Opened in All, the host's Changes scope arriving before anything is painted: no switch anyone saw.
  await page.evaluate(() => globalThis.scopeOpening.show(true, true))
  await settled(page)
  expect(await rowTop(page), 'opened on the row, a fifth of the way down').toBeCloseTo(short * openingRevealDepth, 0)
  await page.setViewportSize({width, height: tall})
  await settled(page)
  expect(await rowTop(page), 'placed again for the taller frame').toBeCloseTo(tall * openingRevealDepth, 0)
})

for (const scale of [1, 0.5]) {
  test(`a departing block outside its narrow positioned root stays visible at scale ${scale}`, async ({page}) => {
    await page.setContent(await openingPage())
    await page.clock.install()
    await page.clock.pauseAt(Date.now())
    const bounds = await page.evaluate(size => {
      const was = globalThis.scopeOpening.showOutsideGhost(size)
      const layer = document.querySelector('[data-projections-glide-ghosts]')
      const ghost = layer?.querySelector('[data-entity-id="outside"]')
      if (!layer || !ghost) throw new Error('The departing block was not drawn')
      const item = ghost.getBoundingClientRect()
      return {itemLeft: item.left, itemRight: item.right, itemTop: item.top, itemBottom: item.bottom, was}
    }, scale)
    expect(bounds.itemLeft).toBeCloseTo(bounds.was.left, 0)
    expect(bounds.itemRight).toBeCloseTo(bounds.was.right, 0)
    expect(bounds.itemTop).toBeCloseTo(bounds.was.top, 0)
    const screenshot = (await page.screenshot({scale: 'css'})).toString('base64')
    const pixel = await page.evaluate(
      async ({png, x, y}) => {
        const image = new Image()
        image.src = `data:image/png;base64,${png}`
        await image.decode()
        const canvas = document.createElement('canvas')
        canvas.width = image.width
        canvas.height = image.height
        const context = canvas.getContext('2d')
        if (!context) throw new Error('Cannot read the screenshot')
        context.drawImage(image, 0, 0)
        return [...context.getImageData(x, y, 1, 1).data]
      },
      {png: screenshot, x: Math.floor(bounds.itemRight - 4), y: Math.floor((bounds.itemTop + bounds.itemBottom) / 2)},
    )
    expect(pixel, 'the part beyond the root is painted').toEqual([255, 0, 255, 255])
  })
}

test('switching Changes to All on a page of groups that grows above the focused changed card never scrolls the page mid-glide', async ({
  page,
}) => {
  await page.setContent(await openingPage())
  await page.evaluate(() => globalThis.scopeOpening.show(true, true, 'cards'))
  await settled(page)
  expect(await page.evaluate(() => document.scrollingElement?.scrollTop), 'the page opens scrolled down to the card').toBeGreaterThan(0)
  const frames = await page.evaluate(async ms => {
    const read: {focused: number; context: number; scroll: number}[] = []
    let reading = true
    const top = (id: string) => document.querySelector(`[data-entity-id="${id}"]`)?.getBoundingClientRect().top ?? Number.NaN
    const record = () => {
      read.push({focused: top('grammar:haskell'), context: top('language:haskell'), scroll: document.scrollingElement?.scrollTop ?? 0})
      if (reading) requestAnimationFrame(record)
    }
    record()
    globalThis.scopeOpening.switchTo(false)
    await new Promise(resolve => {
      setTimeout(resolve, ms)
    })

    reading = false
    return read
  }, readMs)
  expect(
    frames.map(frame => frame.scroll),
    'the page stays scrolled where it was',
  ).toEqual(frames.map(() => frames[0]?.scroll))
  const steps = (top: (frame: (typeof frames)[number]) => number) =>
    frames.slice(1).map((frame, index) => Math.abs(top(frame) - top(frames[index] ?? frame)))
  expect(Math.max(...steps(frame => frame.context)), 'the context card above stays where it was').toBeLessThanOrEqual(teleport)
  const glide = steps(frame => frame.focused)
  const most = Math.max(teleport, glide.reduce((sum, step) => sum + step, 0) * stepShare)
  expect(Math.max(...glide), `no frame moves the focused card further than ${Math.round(most)} px`).toBeLessThanOrEqual(most)
})
