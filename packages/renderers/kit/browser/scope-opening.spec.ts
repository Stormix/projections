import {
  expect,
  test,
  type Browser,
  type Page,
  type PlaywrightTestOptions,
  type PlaywrightWorkerArgs,
  type PlaywrightWorkerOptions,
} from '@playwright/test'
import {build} from 'vite'
import {fileURLToPath} from 'node:url'
import {defaultThemeTokens} from '@githubnext/projections-renderer-sdk/protocol'
import {viewChangeAnimationId} from '@githubnext/projections-renderer-sdk/presentation'
import {openingRevealDepth} from '../src/constants.js'

/**
 * A renderer of one kit `DataTable`, or of groups of cards, asked by its host to focus on a changed row far down the page
 * (`RendererFocus`), opens on it (`useOpeningReveal`) and glides across a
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

/**
 * How long the switch's frames are read for at least, ms: longer than the glide, where each frame paints quickly. They
 * are read on until it ends (`glideOver`): where frames are slow to paint (Linux WebKit, rendering in software), the
 * glide, clocked by its frames, lasts longer.
 */
const readMs = 1200
/** Pixels the row may move in one frame whatever its path, for rounding and a glide's fastest frames. */
const teleport = 24
/** Most of its whole path the row may move in one frame: further, it jumped. */
const stepShare = 0.25
/** The frame heights the opening is placed for on first load, and again as the frame resizes, CSS px. */
const short = 300
const tall = 400
/** How many times a test draws the page again as it is, as frames of playback do. */
const redraws = 5
/** How large the thin stage is drawn. */
const thinScale = 0.5
/** How many steps a glide held still is drawn at, from its start to its end. */
const scrubSteps = 100
/** A frame too narrow for the table's columns all to fit their content, so they share its width, CSS px. */
const narrowFrame = 640
/**
 * A frame tall enough to show the whole of a trailing page's table in All, wide or not, and the bottom of the rewrap
 * page's in Changes, as it starts to grow, CSS px.
 */
const wholeTable = 3000
/** Gives every table box a fractional height, as a font's line height or a zoom can: `offsetHeight` rounds it. */
const fractionalTable = '.pk .pk-table-scroll { padding-bottom: 0.4px; }'
/** Scrollbars that take room, as on Windows and Linux, rather than overlaying the page. */
const classicScrollbars = '::-webkit-scrollbar { width: 12px; height: 12px; } ::-webkit-scrollbar-thumb { background: gray; }'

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

/**
 * Switches the page drawn to the other scope and reads every frame of the glide: each row drawn (opaque at all) where
 * the frame shows it that the table's box cuts, at its scrollbar where one takes room; a row both views draw also where
 * it isn't the one painted at its middle (a row the switch restores fades in where rows still gliding pass over it). A
 * wide table is scrolled across first. Rows that `rewrap` taller glide over one another (each starts where its
 * shorter self was), so only where the box cuts them is read. Also whether the box ever scrolls down or across, and
 * the last row's height before and after.
 */
async function switchAndReadRows(page: Page, options: {wide: boolean; scoped: boolean; rewrap: boolean}) {
  return page.evaluate(
    async ({ms, wide, scoped, rewrap}) => {
      const failures: {id: string; top: number; bottom: number; clipTop: number; clipBottom: number; painted: boolean}[] = []
      const scroll = document.querySelector('.pk-table-scroll')
      if (!scroll) throw new Error('The table has no scroll box')
      if (wide) scroll.scrollLeft = 100
      const left = scroll.scrollLeft
      const previous = new Set([...scroll.querySelectorAll('[data-entity-id]')].map(row => row.getAttribute('data-entity-id')))
      const lastHeight = () => scroll.querySelector('[data-entity-id="option:39"]')?.getBoundingClientRect().height ?? Number.NaN
      const lastBefore = lastHeight()
      let samples = 0
      let verticalScroll = false
      let movedAcross = false
      let reading = true
      const record = () => {
        const box = scroll.getBoundingClientRect()
        const clip = {top: box.top, bottom: box.top + scroll.clientTop + scroll.clientHeight, left: box.left, right: box.right}
        verticalScroll ||= scroll.scrollTop !== 0
        movedAcross ||= scroll.scrollLeft !== left
        for (const row of scroll.querySelectorAll('[data-entity-id]')) {
          const restored = !previous.has(row.getAttribute('data-entity-id'))
          const drawn = row.getBoundingClientRect()
          if (drawn.top < 0 || drawn.bottom > innerHeight || drawn.height === 0 || Number(getComputedStyle(row).opacity) < 0.01) continue
          const visibleLeft = Math.max(drawn.left, clip.left, 0)
          const visibleRight = Math.min(drawn.right, clip.right, innerWidth)
          if (visibleRight <= visibleLeft) continue
          const x = (visibleLeft + visibleRight) / 2
          const atPoint = document.elementFromPoint(x, (drawn.top + drawn.bottom) / 2)
          const painted = restored || rewrap || (!!atPoint && row.contains(atPoint))
          samples++
          if (drawn.top < clip.top - 1 || drawn.bottom > clip.bottom + 1 || !painted) {
            failures.push({
              id: row.getAttribute('data-entity-id') ?? '',
              top: drawn.top,
              bottom: drawn.bottom,
              clipTop: clip.top,
              clipBottom: clip.bottom,
              painted,
            })
          }
        }
        if (reading) requestAnimationFrame(record)
      }
      record()
      globalThis.scopeOpening.switchTo(!scoped)
      await globalThis.scopeOpening.glideOver(ms)
      reading = false
      return {failures, samples, verticalScroll, movedAcross, left, lastBefore, lastAfter: lastHeight()}
    },
    {ms: readMs, ...options},
  )
}

// `trailing` folds every row after its one shown row: on a switch to All, those rows fade in as the box grows over them.
// `rewrap` restores a row with a long name on a switch to All, in a frame too narrow for every column to fit, so the
// rows both scopes draw wrap onto more lines and grow taller as they glide.
for (const drawn of ['table', 'wide', 'trailing', 'rewrap'] as const) {
  for (const fromChanges of [false, true]) {
    test(`rows gliding ${fromChanges ? 'to All' : 'to Changes'} remain visible in the ${drawn} table`, async ({page, isMobile}) => {
      // A phone's frame is narrower than the columns already: the table scrolls across rather than rewrapping.
      test.skip(drawn === 'rewrap' && isMobile, "a phone's table scrolls across instead of rewrapping")
      // Rows are read only where the frame shows them: the trailing table's last rows arrive far down it, and the
      // rewrap table's rows are cut at its bottom.
      const viewport = page.viewportSize()
      if (drawn === 'trailing' && viewport) await page.setViewportSize({...viewport, height: wholeTable})
      if (drawn === 'rewrap' && viewport) {
        await page.setViewportSize({width: Math.min(viewport.width, narrowFrame), height: wholeTable})
      }
      await page.setContent(await openingPage())
      await page.evaluate(({kind, scoped}) => globalThis.scopeOpening.show(scoped, true, kind), {kind: drawn, scoped: fromChanges})
      await settled(page)
      const result = await switchAndReadRows(page, {wide: drawn === 'wide', scoped: fromChanges, rewrap: drawn === 'rewrap'})
      if (drawn === 'wide') expect(result.left, 'the wide table was scrolled across').toBeGreaterThan(0)
      if (drawn === 'rewrap' && fromChanges) expect(result.lastAfter, 'the last row wraps taller in All').toBeGreaterThan(result.lastBefore)
      expect(result.samples, 'rows were inspected during the switch').toBeGreaterThan(0)
      expect(result.failures, 'a visible row is never clipped by the table scroll box').toEqual([])
      expect(result.verticalScroll, 'the table never scrolls down').toBe(false)
      expect(result.movedAcross, 'the table keeps its horizontal scroll position').toBe(false)
    })
  }
}

test('content after a shrinking table stays below its moving rows', async ({page}) => {
  await page.setContent(await openingPage())
  await page.evaluate(() => globalThis.scopeOpening.show(false, true, 'table', true))
  await settled(page)
  const gaps = await page.evaluate(async ms => {
    const scroll = document.querySelector('.pk-table-scroll')
    const tail = document.querySelector('[data-entity-id="test:tail"]')
    if (!scroll || !tail) throw new Error('The table or its following content is missing')
    const result: number[] = []
    let reading = true
    const record = () => {
      result.push(tail.getBoundingClientRect().top - scroll.getBoundingClientRect().bottom)
      if (reading) requestAnimationFrame(record)
    }
    record()
    globalThis.scopeOpening.switchTo(true)
    await globalThis.scopeOpening.glideOver(ms)
    reading = false
    return result
  }, readMs)
  expect(gaps.length).toBeGreaterThan(2)
  expect(Math.min(...gaps), 'the following content never overlaps the table').toBeGreaterThanOrEqual(-1)
  expect(Math.max(...gaps), 'the following content never separates from the table').toBeLessThanOrEqual(1)
})

test('content after a table whose rows rewrap taller stays below the box that holds them', async ({page, isMobile}) => {
  test.skip(isMobile, "a phone's table scrolls across instead of rewrapping")
  const viewport = page.viewportSize()
  if (viewport) await page.setViewportSize({width: Math.min(viewport.width, narrowFrame), height: wholeTable})
  await page.setContent(await openingPage())
  await page.evaluate(() => globalThis.scopeOpening.show(true, true, 'rewrap', true))
  await settled(page)
  const frames = await page.evaluate(async ms => {
    const scroll = document.querySelector('.pk-table-scroll')
    const tail = document.querySelector('[data-entity-id="test:tail"]')
    const last = document.querySelector('[data-entity-id="option:39"]')
    if (!scroll || !tail || !last) throw new Error('The table, its last row or following content is missing')
    const before = last.getBoundingClientRect().height
    const gaps: number[] = []
    let reading = true
    const record = () => {
      gaps.push(tail.getBoundingClientRect().top - scroll.getBoundingClientRect().bottom)
      if (reading) requestAnimationFrame(record)
    }
    globalThis.scopeOpening.switchTo(false)
    record()
    await globalThis.scopeOpening.glideOver(ms)
    reading = false
    return {gaps, before, after: last.getBoundingClientRect().height}
  }, readMs)
  expect(frames.after, 'the last row wraps taller in All').toBeGreaterThan(frames.before)
  expect(frames.gaps.length).toBeGreaterThan(2)
  expect(Math.min(...frames.gaps), 'the following content never overlaps the table').toBeGreaterThanOrEqual(-1)
  expect(Math.max(...frames.gaps), 'the following content never separates from the table').toBeLessThanOrEqual(1)
})

for (const low of [false, true]) {
  test(`blocks beside a table whose rows rewrap taller stay where they are, though they follow it in the document${low ? ' and start below it' : ''}`, async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, "a phone's frame has no room for the column beside the table")
    const viewport = page.viewportSize()
    if (viewport) await page.setViewportSize({...viewport, height: wholeTable})
    await page.setContent(await openingPage())
    await page.evaluate(lower => globalThis.scopeOpening.show(true, true, lower ? 'rewrapBesideLow' : 'rewrapBeside'), low)
    await settled(page)
    const moved = await page.evaluate(async ms => {
      const blocks = [...document.querySelectorAll('[data-entity-id^="test:beside:"]')]
      const tops = blocks.map(block => block.getBoundingClientRect().top)
      let most = 0
      let reading = true
      const record = () => {
        blocks.forEach((block, index) => {
          most = Math.max(most, Math.abs(block.getBoundingClientRect().top - (tops[index] ?? 0)))
        })
        if (reading) requestAnimationFrame(record)
      }
      globalThis.scopeOpening.switchTo(false)
      record()
      await globalThis.scopeOpening.glideOver(ms)
      reading = false
      return most
    }, readMs)
    expect(moved, 'no block beside the table moves').toBeLessThanOrEqual(1)
  })
}

test('content after a half-size table whose rows rewrap taller keeps to the gap the glide eases', async ({page, isMobile}) => {
  test.skip(isMobile, "a phone's table scrolls across instead of rewrapping")
  const viewport = page.viewportSize()
  if (viewport) await page.setViewportSize({width: Math.min(viewport.width, narrowFrame), height: wholeTable})
  await page.setContent(await openingPage())
  await page.evaluate(() => globalThis.scopeOpening.show(true, true, 'rewrapScaled', true))
  await settled(page)
  const read = await page.evaluate(async ms => {
    const scroll = document.querySelector('.pk-table-scroll')
    const tail = document.querySelector('[data-entity-id="test:tail"]')
    const row = document.querySelector('[data-entity-id="option:20"]')
    if (!scroll || !tail || !row) throw new Error('The table, its row or following content is missing')
    const result: {row: number; gap: number}[] = []
    const before = tail.getBoundingClientRect().top - scroll.getBoundingClientRect().bottom
    let reading = true
    const record = () => {
      const box = scroll.getBoundingClientRect()
      result.push({row: row.getBoundingClientRect().top - box.top, gap: tail.getBoundingClientRect().top - box.bottom})
      if (reading) requestAnimationFrame(record)
    }
    globalThis.scopeOpening.switchTo(false)
    record()
    await globalThis.scopeOpening.glideOver(ms)
    reading = false
    return {before, frames: result}
  }, readMs)
  // The box and what follows it each ease from where they were to where they go, as a row well above its bottom does in the box, so
  // the gap between them is as far through its change as the row is through its own, whatever room a rewrapped row
  // takes, which moves both alike.
  const {before, frames} = read
  const [first, last] = [frames[0], frames.at(-1)]
  if (!first || !last) throw new Error('No frames were read')
  expect(Math.abs(first.gap - before), 'the glide starts with the gap there was').toBeLessThanOrEqual(1)
  expect(Math.abs(first.row - last.row), 'the row moves in the box').toBeGreaterThan(teleport)
  const off = frames.map(frame => {
    const rest = (frame.row - last.row) / (first.row - last.row)
    return Math.abs(frame.gap - (last.gap + (first.gap - last.gap) * rest))
  })
  expect(Math.max(...off), 'the gap keeps pace with the glide').toBeLessThanOrEqual(2)
})

test('a table whose height stays the same grows its box while a shared row glides taller from lower down', async ({page}) => {
  await page.setContent(await openingPage())
  // The same total height before and after: a row folds away above `c`, which takes its room and wraps taller.
  await page.evaluate(() =>
    globalThis.plainTable.show([
      ['a', 240],
      ['b', 30],
      ['c', 30],
    ]),
  )
  const result = await page.evaluate(
    ({steps, id}) => {
      const scroll = document.querySelector('.pk-table-scroll')
      const tail = document.querySelector('[data-entity-id="test:tail"]')
      if (!scroll || !tail) throw new Error('The plain table is missing')
      const clock = globalThis.requestAnimationFrame
      globalThis.requestAnimationFrame = () => 0
      const before = scroll.getBoundingClientRect().height
      globalThis.plainTable.switchTo([
        ['a', 240],
        ['c', 60],
      ])
      globalThis.requestAnimationFrame = clock
      const glide = document.getAnimations().filter(animation => animation.id === id)
      const duration = Math.max(...glide.map(animation => Number(animation.effect?.getComputedTiming().duration)))
      const cut: number[] = []
      const gaps: number[] = []
      for (let step = 0; step <= steps; step++) {
        for (const animation of glide) animation.currentTime = (step / steps) * duration
        const box = scroll.getBoundingClientRect()
        const row = document.querySelector('[data-entity-id="c"]')?.getBoundingClientRect()
        if (row && row.bottom > box.bottom + 1) cut.push(step / steps)
        gaps.push(tail.getBoundingClientRect().top - box.bottom)
      }
      for (const animation of glide) animation.finish()
      return {before, after: scroll.getBoundingClientRect().height, cut, gaps}
    },
    {steps: scrubSteps, id: viewChangeAnimationId},
  )
  expect(result.after, 'the table keeps its height').toBeCloseTo(result.before, 0)
  expect(result.cut, 'the shared row is never past the box').toEqual([])
  expect(Math.min(...result.gaps), 'the following content never overlaps the table').toBeGreaterThanOrEqual(-1)
  expect(Math.max(...result.gaps), 'the following content never separates from the table').toBeLessThanOrEqual(1)
})

test('a shrinking table in a padded group keeps its gliding rows in view', async ({page}) => {
  const viewport = page.viewportSize()
  if (viewport) await page.setViewportSize({...viewport, height: wholeTable})
  await page.setContent(await openingPage())
  await page.evaluate(() => globalThis.scopeOpening.show(false, true, 'grouped', true))
  await settled(page)
  const result = await switchAndReadRows(page, {wide: false, scoped: false, rewrap: false})
  expect(result.samples, 'rows were inspected during the switch').toBeGreaterThan(0)
  expect(result.failures, 'no gliding row is clipped by the box or the group around it').toEqual([])
})

test('tables side by side in one padded group, shrinking to different heights, keep their gliding rows in view', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "a phone's frame has no room for two tables side by side")
  const viewport = page.viewportSize()
  if (viewport) await page.setViewportSize({...viewport, height: wholeTable})
  await page.setContent(await openingPage())
  await page.evaluate(() => globalThis.scopeOpening.show(false, true, 'groupedPair', true))
  await settled(page)
  // The first table's rows: it ends taller than the second, whose clip of the group must not cut them.
  const result = await switchAndReadRows(page, {wide: false, scoped: false, rewrap: false})
  expect(result.samples, 'rows were inspected during the switch').toBeGreaterThan(0)
  expect(result.failures, 'no gliding row is clipped by the box or the group around it').toEqual([])
})

test('a block on a scaled stage under half a pixel tall glides from where it was', async ({page}) => {
  await page.setContent(await openingPage())
  const {was, first} = await page.evaluate(scale => globalThis.thinStage(scale), thinScale)
  expect(first, 'the glide starts the block where it was').toBeCloseTo(was, 0)
})

test("a table's rows lay out at its columns' new widths in the commit that changes them", async ({page, isMobile}) => {
  test.skip(isMobile, "a phone's table scrolls across instead of rewrapping")
  const viewport = page.viewportSize()
  if (viewport) await page.setViewportSize({width: Math.min(viewport.width, narrowFrame), height: wholeTable})
  await page.setContent(await openingPage())
  // Under reduced motion, so nothing glides: nothing animates, and nothing lays the table out but the switch.
  const fresh = await page.evaluate(() => {
    globalThis.scopeOpening.show(false, false, 'rewrap', false, true)
    return document.querySelector('.pk-table-scroll')?.getBoundingClientRect().height ?? Number.NaN
  })
  await page.evaluate(() => globalThis.scopeOpening.show(true, true, 'rewrap', false, true))
  await settled(page)
  // Read in the commit, as a glide would measure it, and again once the page has painted.
  const switched = await page.evaluate(() => {
    globalThis.scopeOpening.switchTo(false)
    return document.querySelector('.pk-table-scroll')?.getBoundingClientRect().height ?? Number.NaN
  })
  await settled(page)
  const later = await page.evaluate(() => document.querySelector('.pk-table-scroll')?.getBoundingClientRect().height ?? Number.NaN)
  expect(switched, 'the table is as tall at once as when drawn in All from the start').toBeCloseTo(fresh, 0)
  expect(later, 'and stays so').toBeCloseTo(fresh, 0)
})

test('a table that has switched scope lays itself out again only when its rows change, not each time it is drawn', async ({page}) => {
  await page.setContent(await openingPage())
  await page.evaluate(() => globalThis.scopeOpening.show(false, false, 'table', false, true))
  await settled(page)
  const laidOut = await page.evaluate(times => {
    const table = document.querySelector('.pk-table')
    if (!table) throw new Error('The table is missing')
    // Each time the table lays itself out again, it sets `contain` on its style and takes it back.
    const observer = new MutationObserver(() => undefined)
    observer.observe(table, {attributes: true, attributeFilter: ['style'], attributeOldValue: true})
    const relaidOut = () => observer.takeRecords().filter(record => record.oldValue?.includes('contain') === true).length
    // A switch of scope changes the rows: once.
    globalThis.scopeOpening.switchTo(true)
    const switched = relaidOut()
    // Drawn again as it is, as each frame of playback draws it: never.
    for (let frame = 0; frame < times; frame++) globalThis.scopeOpening.redraw()
    const redrawn = relaidOut()
    observer.disconnect()
    return {switched, redrawn}
  }, redraws)
  expect(laidOut.switched, 'the switch lays the table out again').toBe(1)
  expect(laidOut.redrawn, 'drawing it again as it is does not').toBe(0)
})

test('a table box of fractional height shrinks from exactly where it was, with the content after it', async ({page}) => {
  await page.setContent(await openingPage())
  await page.addStyleTag({content: fractionalTable})
  await page.evaluate(() => globalThis.scopeOpening.show(false, true, 'trailing', true))
  await settled(page)
  const frames = await page.evaluate(async ms => {
    const scroll = document.querySelector('.pk-table-scroll')
    const tail = document.querySelector('[data-entity-id="test:tail"]')
    if (!scroll || !tail) throw new Error('The table or its following content is missing')
    const was = scroll.getBoundingClientRect().height
    const result: {height: number; gap: number}[] = []
    let reading = true
    const record = () => {
      const box = scroll.getBoundingClientRect()
      result.push({height: box.height, gap: tail.getBoundingClientRect().top - box.bottom})
      if (reading) requestAnimationFrame(record)
    }
    globalThis.scopeOpening.switchTo(true)
    record()
    await globalThis.scopeOpening.glideOver(ms)
    reading = false
    return {was, result}
  }, readMs)
  expect(frames.was % 1, 'the box is drawn a fractional height').not.toBe(0)
  expect(frames.result[0]?.height, 'the glide starts the box at its old height').toBeCloseTo(frames.was, 1)
  const gaps = frames.result.map(frame => frame.gap)
  expect(Math.min(...gaps), 'the following content never overlaps the table').toBeGreaterThanOrEqual(-1)
  expect(Math.max(...gaps), 'the following content never separates from the table').toBeLessThanOrEqual(1)
})

/** The fixtures a page of the test's own browser is opened with, as the project's would be. */
type PageFixtures = Pick<PlaywrightWorkerArgs, 'playwright'> &
  Pick<PlaywrightWorkerOptions, 'browserName'> &
  Pick<PlaywrightTestOptions, 'viewport' | 'isMobile' | 'hasTouch' | 'deviceScaleFactor'>

/**
 * Opens the page in a browser whose scrollbars take room, as on Windows and Linux (`classicScrollbars`), `height` tall
 * if given: headless Chromium hides scrollbars, styled ones included, unless launched without that flag.
 */
async function withClassicScrollbars(
  {playwright, browserName, viewport, isMobile, hasTouch, deviceScaleFactor}: PageFixtures,
  height: number | undefined,
  run: (page: Page) => Promise<void>,
): Promise<void> {
  const browser: Browser = await playwright[browserName].launch({ignoreDefaultArgs: ['--hide-scrollbars']})
  try {
    const size = viewport && height !== undefined ? {width: viewport.width, height} : viewport
    const page = await browser.newPage({
      viewport: size,
      isMobile,
      hasTouch,
      ...(deviceScaleFactor === undefined ? {} : {deviceScaleFactor}),
    })
    await page.setContent(await openingPage())
    await page.addStyleTag({content: classicScrollbars})
    await run(page)
  } finally {
    await browser.close()
  }
}

test('a growing table keeps its columns: no vertical scrollbar narrows them mid-glide', async ({
  playwright,
  browserName,
  viewport,
  isMobile,
  hasTouch,
  deviceScaleFactor,
}) => {
  await withClassicScrollbars({playwright, browserName, viewport, isMobile, hasTouch, deviceScaleFactor}, undefined, async page => {
    await page.evaluate(() => globalThis.scopeOpening.show(true, true, 'table'))
    await settled(page)
    const frames = await page.evaluate(async ms => {
      const scroll = document.querySelector('.pk-table-scroll')
      if (!scroll) throw new Error('The table has no scroll box')
      const result: {client: number; rows: number[]}[] = []
      let reading = true
      const record = () => {
        result.push({
          client: scroll.clientWidth,
          rows: [...scroll.querySelectorAll('[data-entity-id]')].map(row => row.getBoundingClientRect().width),
        })
        if (reading) requestAnimationFrame(record)
      }
      globalThis.scopeOpening.switchTo(false)
      record()
      await globalThis.scopeOpening.glideOver(ms)
      reading = false
      return result
    }, readMs)
    const last = frames.at(-1)
    expect(frames.length).toBeGreaterThan(2)
    expect(
      frames.map(frame => frame.client),
      "the box's width inside its scrollbars stays as the new view lays it out",
    ).toEqual(frames.map(() => last?.client))
    expect(new Set(frames.flatMap(frame => frame.rows)).size, 'every row keeps the width it lands at').toBe(1)
  })
})

test('rows restored to a wide table fade in only above its scrollbar', async ({
  playwright,
  browserName,
  viewport,
  isMobile,
  hasTouch,
  deviceScaleFactor,
}) => {
  await withClassicScrollbars({playwright, browserName, viewport, isMobile, hasTouch, deviceScaleFactor}, wholeTable, async page => {
    await page.evaluate(() => globalThis.scopeOpening.show(true, true, 'wideTrailing'))
    await settled(page)
    // The glide held still and drawn at each hundredth of the way, as the view change clock might draw it.
    const result = await page.evaluate(
      ({steps, id}) => {
        const scroll = document.querySelector<HTMLElement>('.pk-table-scroll')
        if (!scroll) throw new Error('The table has no scroll box')
        const scrollbar = scroll.offsetHeight - scroll.clientHeight
        const clock = globalThis.requestAnimationFrame
        globalThis.requestAnimationFrame = () => 0
        globalThis.scopeOpening.switchTo(false)
        globalThis.requestAnimationFrame = clock
        const glide = document.getAnimations().filter(animation => animation.id === id)
        const duration = Math.max(...glide.map(animation => Number(animation.effect?.getComputedTiming().duration)))
        const cut: {at: number; id: string; bottom: number; clipBottom: number; opacity: number}[] = []
        let samples = 0
        for (let step = 0; step <= steps; step++) {
          for (const animation of glide) animation.currentTime = (step / steps) * duration
          const box = scroll.getBoundingClientRect()
          const clipBottom = box.top + scroll.clientTop + scroll.clientHeight
          for (const row of scroll.querySelectorAll('[data-entity-id]')) {
            const opacity = Number(getComputedStyle(row).opacity)
            const drawn = row.getBoundingClientRect()
            if (opacity < 0.01 || drawn.height === 0) continue
            samples++
            if (drawn.bottom > clipBottom + 1) {
              cut.push({at: step / steps, id: row.getAttribute('data-entity-id') ?? '', bottom: drawn.bottom, clipBottom, opacity})
            }
          }
        }
        for (const animation of glide) animation.finish()
        return {scrollbar, samples, cut}
      },
      {steps: scrubSteps, id: viewChangeAnimationId},
    )
    expect(result.scrollbar, "the table's scrollbar takes room").toBeGreaterThan(0)
    expect(result.samples, 'rows were inspected during the switch').toBeGreaterThan(0)
    expect(result.cut, 'a row that shows is never under the scrollbar or past the box').toEqual([])
  })
})

test('reversing a table switch mid-glide keeps rows and following content together', async ({page}) => {
  await page.setContent(await openingPage())
  await page.evaluate(() => globalThis.scopeOpening.show(false, true, 'table', true))
  await settled(page)
  const frames = await page.evaluate(async ms => {
    const scroll = document.querySelector('.pk-table-scroll')
    const tail = document.querySelector('[data-entity-id="test:tail"]')
    const row = document.querySelector('[data-entity-id="option:30"]')
    if (!scroll || !tail || !row) throw new Error('The table, its row or following content is missing')
    const result: {top: number; gap: number}[] = []
    let reading = true
    const record = () => {
      result.push({top: row.getBoundingClientRect().top, gap: tail.getBoundingClientRect().top - scroll.getBoundingClientRect().bottom})
      if (reading) requestAnimationFrame(record)
    }
    record()
    globalThis.scopeOpening.switchTo(true)
    setTimeout(() => globalThis.scopeOpening.switchTo(false), 100)
    await globalThis.scopeOpening.glideOver(ms)
    reading = false
    return result
  }, readMs)
  const gaps = frames.map(frame => frame.gap)
  expect(Math.min(...gaps), 'the following content never overlaps the table').toBeGreaterThanOrEqual(-1)
  expect(Math.max(...gaps), 'the following content never separates from the table').toBeLessThanOrEqual(1)
  const steps = frames.slice(1).map((frame, index) => Math.abs(frame.top - (frames[index]?.top ?? frame.top)))
  const path = steps.reduce((sum, step) => sum + step, 0)
  expect(Math.max(...steps), 'the row does not jump when the switch is reversed').toBeLessThanOrEqual(Math.max(teleport, path * stepShare))
})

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
        await globalThis.scopeOpening.glideOver(ms)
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
    // Ahead of now: the page's clock keeps syncing to real time until the pause lands, and pausing behind it throws.
    await page.clock.pauseAt(new Date(Date.now() + 60_000))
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
    await globalThis.scopeOpening.glideOver(ms)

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
