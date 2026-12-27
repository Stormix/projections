import {expect, test, type Page} from '@playwright/test'
import {build} from 'vite'
import {fileURLToPath} from 'node:url'
import {defaultThemeTokens} from '@githubnext/projections-renderer-sdk/protocol'
import type {PaneMark} from '../../testing/src/types.js'
import {paneMarkFailures} from '../../testing/src/checks/comparison/panes.js'
import type {TableMode} from './data-table-page.js'

/**
 * A renderer that draws its items with the kit's `DataTable` in a `Group`, as the kit's guide composes them, passes the
 * label-centring and frame-edges checks by construction: a cell's text, a code column's identifiers and the pills a
 * changed value or a rename shows are centred on their capitals, a row's status and pills are on whole pixels however
 * tall the row, and the group's edge is drawn as the check allows, in
 * every comparison mode, measured by the checks' own probe, with folds in the table and around a card grid beside it.
 */
const kit = fileURLToPath(new URL('../', import.meta.url))
const probeScript = fileURLToPath(new URL('../../testing/dist/probe.js', import.meta.url))

let page: Promise<string> | undefined
/** The data table page: the kit's styles and the default light theme's tokens, and `data-table-page.ts` bundled. */
function tablePage() {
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
        lib: {entry: 'browser/data-table-page.ts', formats: ['iife'], name: 'dataTablePage', fileName: () => 'table.js'},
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

/** A layout unit, the finest step an engine lays boxes out in (WebKit and Blink: 1/64 CSS px). */
const layoutUnit = 1 / 64

/** The tallest holder the centred-pixels check measures a centred box in, CSS px (its `wholePixelLargest`). */
const centredRoom = 48

/**
 * How far, in levels of a color channel, a hairline's pixel where it crosses a row's rule may be from its pixel inside the
 * row: what smoothing leaves at a fractional device pixel ratio (2.625), far less than a crossing without the hairline
 * differs (229 against 238).
 */
const hairlineSmoothing = 4

const modes: TableMode[] = [
  {diff: true, progress: 1, emphasis: 1},
  {diff: false, progress: 1, emphasis: 1},
  {diff: false, progress: 0.25, emphasis: 0.5},
  {diff: false, progress: 1, emphasis: 0},
  // Folds: a fold's band in the table draws the frame's edge as its rows do, and cards between folds in a group are
  // set in from its edge.
  {diff: true, progress: 1, emphasis: 1, folded: true},
  // Rows that wrap, as tall as their lines, whose height needn't be whole or even: the status and a changed version's
  // pills beside a summary on two lines still land on whole pixels.
  {diff: true, progress: 1, emphasis: 1, long: true},
  {diff: false, progress: 1, emphasis: 1, long: true},
  // Rows in groups, under the Changes scope: each group's heading once, and its own fold.
  {diff: true, progress: 1, emphasis: 1, folded: true, grouped: true},
  {diff: false, progress: 0.25, emphasis: 0.5, grouped: true},
  // Columns whose content wraps within them (`wrap`), a changed value's pills wrapping there: plain text and a list.
  {diff: true, progress: 1, emphasis: 1, listed: true},
  {diff: false, progress: 1, emphasis: 1, listed: true},
  // A first column whose content wraps within it: its plain text, one line or more, is centred on its capitals.
  {diff: true, progress: 1, emphasis: 1, headed: true},
  {diff: false, progress: 1, emphasis: 0, headed: true},
  // An extraction, no Change column, in a Group and on its own.
  {diff: false, progress: 1, emphasis: 0, extraction: true},
  {diff: false, progress: 1, emphasis: 0, extraction: true, bare: true},
  // A first column that draws its names itself (`render`) as plain text, code or words: still the cell's own text, a
  // label, in an extraction and in every comparison mode, a renamed row's pills included (mealie trial F-ed7600325012).
  {diff: false, progress: 1, emphasis: 0, extraction: true, bare: true, rendered: 'code'},
  {diff: false, progress: 1, emphasis: 0, extraction: true, bare: true, rendered: 'text'},
  {diff: true, progress: 1, emphasis: 1, rendered: 'code'},
  {diff: false, progress: 0.25, emphasis: 0.5, rendered: 'code'},
  {diff: false, progress: 1, emphasis: 0, rendered: 'text'},
  // A first column that draws each name in an element of its own (`render`): its text is still centred on its
  // capitals, in an extraction and in every comparison mode.
  {diff: false, progress: 1, emphasis: 0, extraction: true, bare: true, rendered: 'element'},
  {diff: true, progress: 1, emphasis: 1, rendered: 'element'},
  {diff: false, progress: 0.25, emphasis: 0.5, rendered: 'element'},
  {diff: false, progress: 1, emphasis: 0, rendered: 'element'},
  // Each row's change at the end of its heading rather than in a Change column: its icon on whole pixels beside the
  // heading's text, centred on its capitals, plain or drawn by `render`.
  {diff: true, progress: 1, emphasis: 1, headingStatus: true},
  {diff: false, progress: 0.25, emphasis: 0.5, headingStatus: true},
  {diff: false, progress: 1, emphasis: 0, headingStatus: true},
  {diff: true, progress: 1, emphasis: 1, headingStatus: true, long: true},
  {diff: true, progress: 1, emphasis: 1, headingStatus: true, rendered: 'element'},
  {diff: false, progress: 0.25, emphasis: 0.5, headingStatus: true, rendered: 'element'},
  // Columns that share one width, centred, one with a divider at its leading edge and one tinted: in every
  // mode, with the Change column or the status in the heading, and in an extraction.
  {diff: true, progress: 1, emphasis: 1, columnar: true},
  {diff: false, progress: 0.25, emphasis: 0.5, columnar: true},
  {diff: false, progress: 1, emphasis: 0, columnar: true},
  {diff: true, progress: 1, emphasis: 1, columnar: true, headingStatus: true},
  {diff: false, progress: 1, emphasis: 0, extraction: true, columnar: true},
  {diff: false, progress: 1, emphasis: 0, extraction: true, bare: true, columnar: true},
  // A summary drawn by `render` that one version lacks: nothing on one side, text on the other, still a label.
  {diff: false, progress: 1, emphasis: 0, rendered: 'text', long: true},
  // Headings longer than their values, wrapping so the table fits its frame.
  {diff: true, progress: 1, emphasis: 1, wide: true, bare: true},
]

/**
 * Whether a mode draws a changed cell's pills in a row short enough to be centred (`centredRoom`): any that shows a
 * change, but one of columns that wrap (`listed`), whose every changed row holds a list wrapped onto lines of its own,
 * as tall as its lines, so none is centred (the probe's `pixels` still measures it), or nine columns narrowed to the
 * frame (`wide`), whose changed rows' code wraps between its words.
 */
function centresPills(mode: TableMode): boolean {
  if (mode.listed || mode.wide) return false
  return mode.diff || mode.emphasis > 0
}

/** Whether the probe's answer is one of `paneMarks`'s items. */
const isPaneMark = (value: unknown): value is PaneMark => typeof value === 'object' && value !== null && 'banded' in value

/** What the checks' probe answers to `call` on a top-level page, its own parent. */
const probeOn = (target: Page, call: string) =>
  target.evaluate(
    name =>
      new Promise<unknown>((resolve, reject) => {
        const channel = new MessageChannel()
        channel.port1.addEventListener('message', ({data}: MessageEvent<{id: number; result?: unknown; error?: string}>) => {
          if (data.id !== 1) return
          if (data.error) reject(new Error(data.error))
          else resolve(data.result)
        })
        channel.port1.start()
        window.postMessage({projectionsProbe: 0, type: 'connect'}, '*', [channel.port2])
        channel.port1.postMessage({id: 1, call: name})
      }),
    call,
  )

test('a DataTable in a Group, and Tags, centre their labels on their capitals, set them in from their regions, and edges are drawn over corners', async ({
  page: target,
}) => {
  test.setTimeout(120_000)
  await target.setContent(await tablePage())
  await target.addScriptTag({path: probeScript})
  for (const mode of modes) {
    await target.evaluate(shown => globalThis.showTable(shown), mode)
    await expect(target.locator('[data-entity-id="engine"]')).toBeVisible()
    if (mode.diff || mode.emphasis > 0) await expect(target.locator('.pk-change-pill').first()).toBeVisible()
    await target.evaluate(() => document.fonts.ready)
    // The probe answers its parent: a top-level page is its own.
    const probe = (call: string) =>
      target.evaluate(
        name =>
          new Promise<unknown>((resolve, reject) => {
            const channel = new MessageChannel()
            channel.port1.addEventListener('message', ({data}: MessageEvent<{id: number; result?: unknown; error?: string}>) => {
              if (data.id !== 1) return
              if (data.error) reject(new Error(data.error))
              else resolve(data.result)
            })
            channel.port1.start()
            window.postMessage({projectionsProbe: 0, type: 'connect'}, '*', [channel.port2])
            channel.port1.postMessage({id: 1, call: name})
          }),
        call,
      )
    expect(await probe('labels'), JSON.stringify(mode)).toEqual([])
    // A changed value's pill in a column that wraps keeps room between its edge and its lines (region-insets).
    expect(await probe('insets'), JSON.stringify(mode)).toEqual([])
    expect(await probe('frames'), JSON.stringify(mode)).toEqual([])
    expect(await probe('pixels'), JSON.stringify(mode)).toEqual([])
    // No status word is cut off: a row's status of several words (Renamed and modified) widens its Change column.
    const words = await probe('statusText')
    const cut = Array.isArray(words) ? words.filter(entry => typeof entry === 'object' && entry !== null && 'outOfView' in entry) : words
    expect(cut, JSON.stringify(mode)).toEqual([])
    // Each row's status (centred on whole pixels, `pk-pixel-centred`), in the Change column or at the end of its heading,
    // is a whole number of pixels from its holder's top, at most a pixel above its centre: the gap below it is as large,
    // and less than two pixels larger.
    const statuses = await target.locator(':is(.pk-change-status, .pk-table-glyph).pk-pixel-centred').evaluateAll(each =>
      each.map(status => {
        const [box, cell] = [status.getBoundingClientRect(), (status.parentElement ?? status).getBoundingClientRect()]
        return {above: box.top - cell.top, below: cell.bottom - box.bottom}
      }),
    )
    // An extraction says no change.
    expect(statuses.length > 0, JSON.stringify(mode)).toBe(!mode.extraction)
    // A table says its rows' changes in its Change column, or, with `statusPlacement: 'heading'`, in no column.
    const changeColumn = (await target.locator('.pk-table-status').count()) > 0
    expect(changeColumn, JSON.stringify(mode)).toBe(!mode.extraction && !mode.headingStatus)
    for (const {above, below} of statuses) {
      expect(Math.abs(above - Math.round(above)), JSON.stringify(mode)).toBeLessThan(0.02)
      expect(below - above, JSON.stringify(mode)).toBeGreaterThanOrEqual(-0.02)
      expect(below - above, JSON.stringify(mode)).toBeLessThan(2)
    }
    // So is every pill a changed cell centres in its row, a whole number of pixels below the row's inner top, in a row of
    // one line or one a wrapped summary makes taller: its arrow, in another font, never carries it off them. Rows as
    // tall as the centred-pixels check measures in (`centredRoom`): a change wrapped onto lines of its own fills its
    // cell, as tall as its lines, and isn't centred.
    const pills = await target.locator('.pk-table-row .pk-change-pill').evaluateAll((each, room) => {
      return each.flatMap(pill => {
        const row = pill.closest('.pk-table-row')
        if (!row || getComputedStyle(pill).visibility === 'hidden' || row.getBoundingClientRect().height > room) return []
        const inner = row.getBoundingClientRect().top + Number.parseFloat(getComputedStyle(row).borderTopWidth)
        return [{row: row.getAttribute('data-entity-id'), above: pill.getBoundingClientRect().top - inner}]
      })
    }, centredRoom)
    if (centresPills(mode)) expect(pills.length, JSON.stringify(mode)).toBeGreaterThan(0)
    for (const {row, above} of pills) {
      expect(Math.abs(above - Math.round(above)), `${row} ${above}px ${JSON.stringify(mode)}`).toBeLessThan(0.02)
    }
  }
})

test('headings longer than their values wrap, so the table fits its frame and a still image shows every column and status, frozen or not', async ({
  page: target,
}) => {
  // At the full width a still image is checked at; a phone's frame may scroll sideways, as a wide table does, by design.
  await target.setViewportSize({width: 1280, height: 800})
  await target.setContent(await tablePage())
  await target.addScriptTag({path: probeScript})
  // The hono trial's nine-column table: pinned, the Change column covered the last columns (diff-clipping); unpinned, it
  // was out of view (status-text).
  for (const [frozen, sortable] of [
    [true, false],
    [false, false],
    [true, true],
  ] satisfies [boolean, boolean][]) {
    const mode: TableMode = {diff: true, progress: 1, emphasis: 1, wide: true, bare: true, frozen, sortable}
    await target.evaluate(shown => globalThis.showTable(shown), mode)
    await expect(target.locator('[data-entity-id="engine"]')).toBeVisible()
    await target.evaluate(() => document.fonts.ready)
    const fits = await target
      .locator('.pk-table-scroll')
      .first()
      .evaluate(scroll => scroll.scrollWidth <= scroll.clientWidth)
    expect(fits, JSON.stringify(mode)).toBe(true)
    // Some heading wraps onto a second line.
    const tallest = await target.locator('.pk-table-head > .pk-table-heading .pk-table-text').evaluateAll(texts =>
      Math.max(
        ...texts.map(text => {
          const range = document.createRange()
          range.selectNodeContents(text)
          return new Set([...range.getClientRects()].map(line => Math.round(line.top))).size
        }),
      ),
    )
    expect(tallest, JSON.stringify(mode)).toBeGreaterThan(1)
    // A wrapped heading's lines start where its column's cells do, in a button that sorts too: each line at its text's
    // start edge, not centred.
    const ragged = await target.locator('.pk-table-head > .pk-table-heading[data-align="start"] .pk-table-text').evaluateAll(texts =>
      texts.flatMap(text => {
        const range = document.createRange()
        range.selectNodeContents(text)
        const start = text.getBoundingClientRect().left
        return [...range.getClientRects()].filter(line => Math.abs(line.left - start) > 1).map(() => text.textContent)
      }),
    )
    expect(ragged, JSON.stringify(mode)).toEqual([])
    expect(await probeOn(target, 'covered'), JSON.stringify(mode)).toEqual([])
    expect(await probeOn(target, 'clipping'), JSON.stringify(mode)).toEqual([])
    // No row's status is out of view (`outOfView`).
    const statuses = await probeOn(target, 'statusText')
    expect(Array.isArray(statuses), JSON.stringify(mode)).toBe(true)
    const hidden = Array.isArray(statuses)
      ? statuses.filter(entry => typeof entry === 'object' && entry !== null && 'outOfView' in entry)
      : []
    expect(hidden, JSON.stringify(mode)).toEqual([])
    expect(await probeOn(target, 'labels'), JSON.stringify(mode)).toEqual([])
  }
})

test('headings wrap onto three lines by default, then end in an ellipsis, whole in their tooltip; `null` lifts the limit and a column may set its own', async ({
  page: target,
}) => {
  await target.setViewportSize({width: 1280, height: 800})
  await target.setContent(await tablePage())
  await target.addScriptTag({path: probeScript})
  const long = 'Connection info for the request it handles (getConnInfo)'
  /** The long heading as drawn: its lines shown, whether more are hidden, and its tooltip. */
  const drawn = () =>
    target
      .locator('.pk-table-head > .pk-table-heading')
      .filter({hasText: long})
      .evaluate(cell => {
        const text = cell.querySelector('.pk-table-text')
        const clamp = cell.querySelector('.pk-line-limit')
        const line = Number.parseFloat(getComputedStyle(text ?? cell).lineHeight)
        const shown = clamp ? clamp.clientHeight : (text?.scrollHeight ?? 0)
        return {
          lines: Math.round(shown / line),
          hidden: clamp ? clamp.scrollHeight > clamp.clientHeight + 1 : false,
          title: (clamp ?? text)?.getAttribute('title') ?? null,
          titled: cell.closest('.pk-table-head')?.querySelectorAll('.pk-table-text[title], .pk-line-limit[title]').length ?? 0,
          // A cut heading's lines aren't trimmed to its capitals, which would cut its letters at the clamp.
          trimmed: clamp ? getComputedStyle(clamp).getPropertyValue('text-box-trim') : 'n/a',
        }
      })
  for (const [limits, expected] of [
    // The default: three lines, the rest hidden behind an ellipsis, the whole heading its tooltip (and only it titled).
    [{}, {lines: 3, hidden: true, title: long, titled: 1, trimmed: 'none'}],
    // No limit: every line shown, as long as it takes, and no tooltip.
    // (Five lines in this fixture's table, whose Change column widens for `Renamed and modified`.)
    [{headingLines: null}, {lines: 5, hidden: false, title: null, titled: 0, trimmed: 'n/a'}],
    // The column's own limit over the table's: one line for it, the others still three.
    [
      {headingLines: null, columnLines: 1},
      {lines: 1, hidden: true, title: long, titled: 1, trimmed: 'none'},
    ],
    [{columnLines: null}, {lines: 5, hidden: false, title: null, titled: 0, trimmed: 'n/a'}],
  ] satisfies [Partial<TableMode>, {lines: number; hidden: boolean; title: string | null; titled: number; trimmed: string}][]) {
    const mode: TableMode = {diff: true, progress: 1, emphasis: 1, wide: true, bare: true, sortable: true, ...limits}
    await target.evaluate(shown => globalThis.showTable(shown), mode)
    await target.evaluate(() => document.fonts.ready)
    await expect.poll(drawn, JSON.stringify(mode)).toEqual(expected)
    // In every case the table fits its frame, and nothing it hides is cut short of an ellipsis or pressed on a line.
    expect(await probeOn(target, 'covered'), JSON.stringify(mode)).toEqual([])
    expect(await probeOn(target, 'clipping'), JSON.stringify(mode)).toEqual([])
    expect(await probeOn(target, 'insets'), JSON.stringify(mode)).toEqual([])
    expect(await probeOn(target, 'labels'), JSON.stringify(mode)).toEqual([])
  }
})

test('a status of two words stays on one line in a Change column that widens for it, as tall and wide with highlighting on and off', async ({
  page: target,
}) => {
  await target.setContent(await tablePage())
  // The Exporter → Emitter row is renamed and modified: one icon and one string, wider than the reserved width.
  const row = target.locator('[data-entity-id="export"]')
  const measured = async (emphasis: number) => {
    await target.evaluate(shown => globalThis.showTable(shown), {diff: false, progress: 1, emphasis} satisfies TableMode)
    await target.evaluate(() => document.fonts.ready)
    return row.evaluate(element => {
      const label = element.querySelector('.pk-table-status .pk-status-part .pk-label')
      const range = document.createRange()
      if (label) range.selectNodeContents(label)
      const tops = label ? [...range.getClientRects()].map(box => Math.round(box.top)) : []
      const column = element.querySelector('.pk-table-status')?.getBoundingClientRect().width ?? 0
      return {height: element.getBoundingClientRect().height, lines: new Set(tops).size, column}
    })
  }
  const [marked, unmarked] = [await measured(1), await measured(0)]
  expect(marked.lines).toBe(1)
  expect(unmarked.height).toBeCloseTo(marked.height, 2)
  expect(unmarked.column).toBeCloseTo(marked.column, 2)
})

test('text cut to its lines is cut again when the block it lays out in narrows, and whole again when it widens', async ({page: target}) => {
  await target.setContent(await tablePage())
  await target.evaluate(() => globalThis.showLineLimit())
  const text = target.locator('#limited > span')
  const resize = (width: number) =>
    target.locator('#limited').evaluate((box, to) => {
      if (box instanceof HTMLElement) box.style.width = `${to}px`
    }, width)
  await expect(text).not.toHaveAttribute('title')
  await resize(160)
  await expect(text).toHaveClass(/pk-line-limit/u)
  await expect(text).toHaveAttribute('title', /^A paragraph of words/u)
  await resize(600)
  await expect(text).not.toHaveAttribute('title')
})

test("each held pane's rows pass pane-marks: a modified row around its changed cells keeps its hue on its edge, with no band to share it", async ({
  page: target,
}) => {
  // A renderer of the kit's DataTable alone, its status in the Change column (react-router trial F-c575fa3f4556),
  // whose changed summary wraps, so its row is as tall as a card.
  await target.setContent(await tablePage())
  await target.addScriptTag({path: probeScript})
  for (const pane of ['before', 'after'] as const) {
    // As a host holds a pane: at its endpoint, highlighted.
    const mode: TableMode = {diff: false, progress: pane === 'before' ? 0 : 1, emphasis: 1, long: true}
    await target.evaluate(shown => globalThis.showTable(shown), mode)
    await expect(target.locator('[data-entity-id="linter"] .pk-change-pill').first()).toBeVisible()
    await target.evaluate(() => document.fonts.ready)
    const found = await probeOn(target, 'paneMarks')
    const marks = Array.isArray(found) ? found.filter(isPaneMark) : []
    const linter = marks.filter(mark => mark.id === 'linter')
    expect(linter, pane).toHaveLength(1)
    expect(linter[0], pane).toMatchObject({
      card: true,
      shown: ['Modified'],
      edge: ['modified'],
      band: [],
      banded: false,
    })
    expect(marks.flatMap(mark => paneMarkFailures(mark, pane))).toEqual([])
    // A card whose words sit on a band of its own still carries the edge's hue there.
    for (const mark of linter) expect(paneMarkFailures({...mark, banded: true}, pane)).toHaveLength(1)
  }
})

test("region-insets measures a row's lines against its own, a marked row's too", async ({page: target}) => {
  await target.setContent('<!doctype html><html><body></body></html>')
  await target.addScriptTag({path: probeScript})
  await target.evaluate(() => {
    const row = (mark: string) =>
      `<div role="row" ${mark} style="width:160px;background:#fff;border-top:1px solid #000;border-bottom:1px solid #000;line-height:16px;font:13px/16px sans-serif">words that wrap onto several lines with nothing between them and the lines</div>`
    document.body.innerHTML = `${row('id="plain"')}${row('id="marked" data-change="modified"')}`
  })
  // Both rows, the plain one and the marked one, are reported, each closer to a line than the 2px it keeps.
  const found: unknown = await probeOn(target, 'insets')
  const gaps = (Array.isArray(found) ? found : []).map((entry: unknown) =>
    typeof entry === 'object' && entry !== null && 'gap' in entry ? Number(entry.gap) : Number.NaN,
  )
  expect(gaps).toHaveLength(2)
  for (const gap of gaps) expect(gap).toBeLessThan(2)
})

test("a value drawn by `render` that one version lacks is still the cell's own text: wrapped, on whole line heights in its row", async ({
  page: target,
}) => {
  await target.setContent(await tablePage())
  // The Docs row's summary: nothing for Before's version, two lines for After's, unmarked (emphasis 0).
  for (const progress of [1, 0.5]) {
    const mode: TableMode = {diff: false, progress, emphasis: 0, rendered: 'text', long: true}
    await target.evaluate(shown => globalThis.showTable(shown), mode)
    await target.evaluate(() => document.fonts.ready)
    const text = target.locator('[data-entity-id="docs"] > .pk-table-cell').nth(3).locator('.pk-table-text').first()
    await expect(text).toContainText('Builds the reference pages')
    const lines = await text.evaluate(element => {
      const height = element.getBoundingClientRect().height
      const line = Number.parseFloat(getComputedStyle(element).lineHeight)
      return height / line
    })
    // A label is padded back to whole line heights, one for each line it wraps onto (two or more). Text trimmed to its
    // capitals alone is shorter by a fraction of a line, its first and last lines without their room.
    expect(lines, JSON.stringify(mode)).toBeGreaterThan(1.95)
    expect(Math.abs(lines - Math.round(lines)), JSON.stringify(mode)).toBeLessThan(0.05)
  }
})

test('a long value, changed or one identifier with no spaces, wraps within its column, in the diff and while it changes', async ({
  page: target,
}) => {
  await target.setContent(await tablePage())
  for (const mode of [
    {diff: true, progress: 1, emphasis: 1, long: true},
    {diff: false, progress: 0.25, emphasis: 0.5, long: true},
  ] satisfies TableMode[]) {
    await target.evaluate(shown => globalThis.showTable(shown), mode)
    for (const id of ['linter', 'factory']) {
      const cell = target.locator(`[data-entity-id="${id}"] > .pk-table-cell`).nth(3)
      await expect(cell).toBeVisible()
      const measured = await cell.evaluate(element => {
        const box = element.getBoundingClientRect()
        const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize)
        // The table's own limit (`--pk-table-fit-max`), in rem.
        const fit = Number.parseFloat(getComputedStyle(element.closest('.pk-table') ?? element).getPropertyValue('--pk-table-fit-max'))
        const parts = [...element.querySelectorAll('.pk-change-pill, .pk-table-reserve')].map(part => part.getBoundingClientRect())
        return {width: box.width, limit: fit * rem, outside: parts.filter(part => part.right > box.right + 0.5).length}
      })
      // Its column grows to the table's limit, the cell's padding beside it, and no further: its values wrap inside it.
      expect(measured.width, JSON.stringify(mode)).toBeLessThan(measured.limit + 40)
      expect(measured.outside, JSON.stringify(mode)).toBe(0)
    }
  }
})

test('a table whose columns all fit still fills its frame, its Change column at the right edge', async ({page: target}) => {
  await target.setContent(await tablePage())
  await target.addScriptTag({path: probeScript})
  for (const mode of [
    {diff: true, progress: 1, emphasis: 1, fit: true},
    {diff: false, progress: 0.25, emphasis: 0.5, fit: true, folded: true},
  ] satisfies TableMode[]) {
    await target.evaluate(shown => globalThis.showTable(shown), mode)
    await expect(target.locator('[data-entity-id="engine"]')).toBeVisible()
    const edges = await target
      .locator('.pk-table-frame')
      .first()
      .evaluate(frame => {
        const right = (element: Element | null) => element?.getBoundingClientRect().right ?? 0
        const table = frame.querySelector('.pk-table')
        return {
          frame: right(frame),
          rows: [...(table?.querySelectorAll(':scope > .pk-table-row') ?? [])].map(right),
          statuses: [...(table?.querySelectorAll('.pk-table-status') ?? [])].map(right),
          // The first column keeps the width its content asks for: the spare width is past the last column.
          first: (table?.querySelector('[data-entity-id="engine"] > .pk-table-cell')?.getBoundingClientRect().width ?? 0) < 200,
        }
      })
    // The rows end at the frame's edge; the Change column inside a row's right line.
    for (const right of edges.rows) expect(Math.abs(right - edges.frame), JSON.stringify(mode)).toBeLessThan(0.5)
    for (const right of edges.statuses) expect(edges.frame - right, JSON.stringify(mode)).toBeLessThan(1.5)
    expect(edges.statuses.length, JSON.stringify(mode)).toBeGreaterThan(1)
    expect(edges.first, JSON.stringify(mode)).toBe(true)
    expect(await probeOn(target, 'frames'), JSON.stringify(mode)).toEqual([])
  }
})

test('a column of value lists that wrap keeps the table to its frame, every column in view', async ({page: target}) => {
  await target.setContent(await tablePage())
  await target.addScriptTag({path: probeScript})
  for (const width of [1280, 600, 390]) {
    await target.setViewportSize({width, height: 900})
    for (const mode of [
      {diff: true, progress: 1, emphasis: 1, listed: true},
      {diff: false, progress: 0.25, emphasis: 0.5, listed: true},
    ] satisfies TableMode[]) {
      await target.evaluate(shown => globalThis.showTable(shown), mode)
      await expect(target.locator('[data-entity-id="engine"]')).toBeVisible()
      const measured = await target
        .locator('.pk-table-frame')
        .first()
        .evaluate(frame => {
          const scroll = frame.querySelector('.pk-table-scroll')
          if (!scroll) throw new Error('The table has no scroll box')
          const lists = [...frame.querySelectorAll('.pk-table-cell[data-wrap] .pk-value-list')].map(list => {
            const tops = new Set([...list.querySelectorAll('.pk-value-item')].map(item => Math.round(item.getBoundingClientRect().top)))
            return tops.size
          })
          const statuses = [...frame.querySelectorAll('.pk-table-status')].map(status => status.getBoundingClientRect().right)
          // A wrapped list ends inside its row, and every cell is at least as wide as its heading's first word.
          const spills = [...frame.querySelectorAll('.pk-table-cell[data-wrap] .pk-value-list')].filter(list => {
            const row = list.closest('.pk-table-row')
            return row !== null && list.getBoundingClientRect().bottom > row.getBoundingClientRect().bottom + 0.5
          }).length
          // Each item of a list in a changed value's pill is inside the pill, and each pill inside its cell.
          const outside = [...frame.querySelectorAll('.pk-table-cell[data-wrap] .pk-change-pill')].flatMap(pill => {
            const box = pill.getBoundingClientRect()
            const cell = pill.closest('.pk-table-cell')?.getBoundingClientRect()
            const items = [...pill.querySelectorAll('.pk-value-item')].filter(
              item => item.getBoundingClientRect().bottom > box.bottom + 0.5,
            )
            return [...items, ...(cell && box.right > cell.right + 0.5 ? [pill] : [])]
          }).length
          // A plain value that wraps is a label trimmed to its capitals (centred as any cell's text is), and its lines,
          // with the room the label is given back, end inside its row.
          const padded = [
            ...frame.querySelectorAll('.pk-table-row:not(.pk-table-head) > .pk-table-cell[data-wrap] .pk-table-text.pk-label'),
          ].filter(text => {
            const row = text.closest('.pk-table-row')
            const trimmed = getComputedStyle(text).getPropertyValue('text-box-trim')
            const below = row !== null && text.getBoundingClientRect().bottom > row.getBoundingClientRect().bottom + 0.5
            return below || (CSS.supports('text-box: trim-both cap alphabetic') && (!trimmed || trimmed === 'none'))
          }).length
          const crushed = [...frame.querySelectorAll('.pk-table-head > .pk-table-cell')].filter(
            cell => cell.scrollWidth > cell.clientWidth + 1,
          ).length
          return {
            overflow: scroll.scrollWidth - scroll.clientWidth,
            lists,
            statuses,
            frame: frame.getBoundingClientRect().right,
            spills,
            crushed,
            outside,
            padded,
          }
        })
      const label = `${width}px ${JSON.stringify(mode)}`
      // Where the frame has room for every column and the list's least width, nothing is past it: the table doesn't scroll
      // sideways, and every Change cell is inside its right edge. A narrower frame scrolls instead, crushing no column.
      if (width > 600) {
        expect(measured.overflow, label).toBeLessThanOrEqual(1)
        for (const right of measured.statuses) expect(measured.frame - right, label).toBeLessThan(1.5)
      }
      expect(measured.crushed, label).toBe(0)
      expect(measured.spills, label).toBe(0)
      expect(measured.outside, label).toBe(0)
      expect(measured.padded, label).toBe(0)
      // Each list wraps onto lines in its cell rather than widening the column.
      for (const lines of measured.lists) expect(lines, label).toBeGreaterThan(1)
      expect(await probeOn(target, 'clipping'), label).toEqual([])
      expect(await probeOn(target, 'textBreaks'), label).toEqual([])
    }
  }
})

test("grouped rows: each group's heading once above its rows, sorted within it, its unchanged rows folded on their own", async ({
  page: target,
}) => {
  await target.setContent(await tablePage())
  await target.addScriptTag({path: probeScript})
  await target.evaluate(() => globalThis.showTable({diff: true, progress: 1, emphasis: 1, folded: true, grouped: true}))
  const order = await target.locator('.pk-table > .pk-table-row:not(.pk-table-head)').evaluateAll(rows =>
    rows.map(row => {
      if (row.classList.contains('pk-table-group')) return `# ${row.textContent.trim()}`
      if (row.classList.contains('pk-table-fold')) return `fold ${row.textContent.trim()}`
      return row.getAttribute('data-entity-id')
    }),
  )
  // The E group: three changed rows shown, its two unchanged ones folded; the L group: its change, its unchanged
  // ones folded apart from the E group's.
  expect(order).toEqual([
    '# Starting with E',
    'engine',
    'export',
    'events',
    'fold 2 unchanged packages',
    '# Starting with L',
    'fold 2 unchanged packages',
    'linker',
  ])
  // A heading is no item and holds no change mark; the frame's checks pass with it.
  await expect(target.locator('.pk-table-group[data-entity-id], .pk-table-group [data-change]')).toHaveCount(0)
  // Each heading spans every column, the Change column among them, for assistive technology as it does on screen.
  const columns = await target.locator('.pk-table-head > [role="columnheader"]').count()
  for (const span of await target
    .locator('.pk-table-group > [role="rowheader"]')
    .evaluateAll(cells => cells.map(cell => cell.getAttribute('aria-colspan')))) {
    expect(span).toBe(String(columns))
  }
  expect(await probeOn(target, 'frames')).toEqual([])
  // No change hue is painted in or around a heading.
  const accents = JSON.stringify(await probeOn(target, 'accents'))
  expect(accents).not.toContain('pk-table-group')
  expect(await probeOn(target, 'clipping')).toEqual([])
})

test("a cell that wraps keeps its lines' room from the row's lines, in the diff and while it changes", async ({page: target}) => {
  await target.setContent(await tablePage())
  for (const mode of [
    {diff: true, progress: 1, emphasis: 1, long: true},
    {diff: false, progress: 0.25, emphasis: 0.5, long: true},
  ] satisfies TableMode[]) {
    await target.evaluate(shown => globalThis.showTable(shown), mode)
    await target.evaluate(() => document.fonts.ready)
    // The added row's summary and the unchanged row's long identifier, each on two lines: from the top of the first
    // line's box and the bottom of the last's to the row's edges.
    const room = await target.locator('[data-entity-id="formatter"], [data-entity-id="factory"]').evaluateAll(rows =>
      rows.map(row => {
        const text = row.querySelectorAll('.pk-table-text')[3]
        const range = document.createRange()
        if (text) range.selectNodeContents(text)
        const lines = [...range.getClientRects()]
        const box = row.getBoundingClientRect()
        return {
          lines: new Set(lines.map(line => Math.round(line.top))).size,
          above: (lines[0]?.top ?? 0) - box.top,
          below: box.bottom - (lines.at(-1)?.bottom ?? 0),
        }
      }),
    )
    expect(room, JSON.stringify(mode)).toHaveLength(2)
    for (const {lines, above, below} of room) {
      expect(lines, JSON.stringify(mode)).toBeGreaterThan(1)
      expect(above, JSON.stringify(mode)).toBeGreaterThanOrEqual(2)
      expect(below, JSON.stringify(mode)).toBeGreaterThanOrEqual(2)
    }
  }
})

test('a long changed value keeps every row in place whether it is marked or not, and as it switches version', async ({page: target}) => {
  await target.setContent(await tablePage())
  const rows = async (mode: TableMode) => {
    await target.evaluate(shown => globalThis.showTable(shown), mode)
    await expect(target.locator('[data-entity-id="linter"]')).toBeVisible()
    return target.locator('.pk-table > .pk-table-row').evaluateAll(each =>
      each.map(row => {
        const box = row.getBoundingClientRect()
        return [row.getAttribute('data-entity-id'), box.top, box.height, box.width].join(' ')
      }),
    )
  }
  for (const progress of [0.25, 0.75]) {
    const marked = await rows({diff: false, progress, emphasis: 1, long: true})
    expect(await rows({diff: false, progress, emphasis: 0, long: true}), `at ${progress}`).toEqual(marked)
  }
  // Each version is reserved in its own font, so the switch from Before to After moves nothing.
  expect(await rows({diff: false, progress: 0.6, emphasis: 0, long: true})).toEqual(
    await rows({diff: false, progress: 0.4, emphasis: 0, long: true}),
  )
})

test("a fold keeps the frame's left edge when a table with a frozen column scrolls sideways", async ({page: target}, info) => {
  test.skip(!info.project.name.endsWith('desktop'), "A phone's wide layout viewport doesn't scroll this table the same way.")
  await target.setViewportSize({width: 600, height: 500})
  await target.setContent(await tablePage())
  await target.evaluate(() => globalThis.showTable({diff: true, progress: 1, emphasis: 1, folded: true}))
  // Wider than its frame, scrolled past its first column.
  await target.addStyleTag({content: '.pk .pk-table.pk-table { min-width: 1200px }'})
  await target
    .locator('.pk-table-scroll')
    .first()
    .evaluate(scroll => {
      scroll.scrollLeft = 200
    })
  const box = async (selector: string) => {
    const found = await target.locator(selector).first().boundingBox()
    if (!found) throw new Error(`${selector} isn't shown`)
    return found
  }
  const frame = await box('.pk-table-scroll')
  const fold = await box('.pk-table-fold')
  // The heading draws the frame's edge in its own neutral color, as a fold does.
  const row = await box('.pk-table > .pk-table-head')
  // A strip across the frame's left edge, at the device's scale: the darkest pixel in it beside the fold, and beside
  // the heading, are the edge's, however a fractional scale spreads it.
  const clip = {x: Math.floor(frame.x) - 1, y: Math.floor(frame.y), width: 3, height: Math.ceil(frame.height)}
  const picture = await target.screenshot({clip, animations: 'disabled', scale: 'device'})
  const [beside, besideRow] = await target.evaluate(
    async ({url, ys}) => {
      const image = new Image()
      image.src = url
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.width
      canvas.height = image.height
      const context = canvas.getContext('2d')
      if (!context) throw new Error('No 2D canvas')
      context.drawImage(image, 0, 0)
      const scale = image.height / ys.height
      return ys.at.map(y => {
        const pixels = context.getImageData(0, Math.round(y * scale), image.width, 1).data
        let darkest = 255
        for (let index = 0; index < pixels.length; index += 4) {
          darkest = Math.min(darkest, ((pixels[index] ?? 255) + (pixels[index + 1] ?? 255) + (pixels[index + 2] ?? 255)) / 3)
        }
        return darkest
      })
    },
    {
      url: `data:image/png;base64,${picture.toString('base64')}`,
      ys: {height: clip.height, at: [fold.y + fold.height / 2 - clip.y, row.y + row.height / 2 - clip.y]},
    },
  )
  expect(Math.abs((beside ?? 255) - (besideRow ?? 0))).toBeLessThan(24)
})

test('a fitted column narrower than its content wraps its code between words, nothing past its cell or under the Change column', async ({
  page: target,
}) => {
  await target.setContent(await tablePage())
  await target.addScriptTag({path: probeScript})
  // The forem trial's settings at its image's width (1280px), and narrower while the fitted columns can still wrap.
  for (const width of [1280, 1100]) {
    await target.setViewportSize({width, height: 900})
    for (const mode of [
      {diff: true, progress: 1, emphasis: 1, settings: true},
      {diff: false, progress: 1, emphasis: 0, settings: true},
    ] satisfies TableMode[]) {
      await target.evaluate(shown => globalThis.showTable(shown), mode)
      // Each cell's text, as its lines draw it: the characters past the cell's right edge, which its overflow hides.
      const past = await target.locator('.pk-table').evaluate(table =>
        [...table.querySelectorAll('.pk-table-row:not(.pk-table-head) > .pk-table-cell')].flatMap(cell => {
          const right = cell.getBoundingClientRect().right
          const range = document.createRange()
          range.selectNodeContents(cell)
          return [...range.getClientRects()].some(rect => rect.width > 0 && rect.right > right + 0.5) ? [cell.textContent] : []
        }),
      )
      const label = `${width}px ${JSON.stringify(mode)}`
      expect(past, label).toEqual([])
      // Nothing runs under the Change column pinned at the frame's right edge (the renderer checks' `covered`): the table
      // fits its frame.
      expect(await probeOn(target, 'covered'), label).toEqual([])
      const overflow = await target.locator('.pk-table-scroll').evaluate(scroll => scroll.scrollWidth - scroll.clientWidth)
      expect(overflow, label).toBeLessThanOrEqual(1)
      expect(await probeOn(target, 'clipping'), label).toEqual([])
    }
  }
})

test('a first column that fits beside a column that wraps wraps its long code too, so the table fits its frame', async ({page: target}) => {
  // The jellyfin trial's endpoints beside a column that wraps: the first column, fitted, kept each route on one line,
  // wider than the frame, so the Change column pinned at its right edge covered the wrapping column (diff-clipping).
  await target.setViewportSize({width: 1280, height: 900})
  await target.setContent(await tablePage())
  await target.addScriptTag({path: probeScript})
  for (const mode of [
    {diff: true, progress: 1, emphasis: 1, routed: true},
    {diff: false, progress: 0.25, emphasis: 0.5, routed: true},
    {diff: false, progress: 1, emphasis: 0, routed: true},
    {diff: true, progress: 1, emphasis: 1, routed: true, headingStatus: true},
  ] satisfies TableMode[]) {
    const label = JSON.stringify(mode)
    await target.evaluate(shown => globalThis.showTable(shown), mode)
    await expect(target.locator('[data-entity-id="engine"]')).toBeVisible()
    await target.evaluate(() => document.fonts.ready)
    const overflow = await target.locator('.pk-table-scroll').evaluate(scroll => scroll.scrollWidth - scroll.clientWidth)
    expect(overflow, label).toBeLessThanOrEqual(1)
    // Each route wraps onto lines of its own in its cell, inside the cell's edges.
    const routes = await target.locator('.pk-table-row[data-entity-id] > .pk-table-first').evaluateAll(cells =>
      cells.map(cell => {
        const range = document.createRange()
        range.selectNodeContents(cell.querySelector('.pk-value-change, .pk-table-reserve, .pk-table-text') ?? cell)
        const rects = [...range.getClientRects()].filter(rect => rect.width > 0)
        const right = cell.getBoundingClientRect().right
        return {
          lines: new Set(rects.map(rect => Math.round(rect.top))).size,
          past: rects.some(rect => rect.right > right + 0.5),
        }
      }),
    )
    expect(routes.length, label).toBeGreaterThan(0)
    for (const route of routes) expect(route, label).toMatchObject({past: false})
    expect(Math.min(...routes.map(route => route.lines)), label).toBeGreaterThan(1)
    expect(await probeOn(target, 'covered'), label).toEqual([])
    expect(await probeOn(target, 'clipping'), label).toEqual([])
    expect(await probeOn(target, 'insets'), label).toEqual([])
    expect(await probeOn(target, 'labels'), label).toEqual([])
  }
})

test("a cell drawn with BreakableText is the cell's own text: wrapped, its lines keep their room from the row's edges", async ({
  page: target,
}) => {
  // A long code value a column draws with `render: item => <BreakableText text={...} />`, as the guide suggests, is the
  // text a cell sets its own value in (`wrapping`). Drawn as rendered content, not a label, its lines were trimmed to the
  // capitals but not given their room back, so a value wrapped onto two lines started 0.2px above the row's inner top
  // edge (region-insets), at full width and at a phone's.
  await target.setContent(await tablePage())
  await target.addScriptTag({path: probeScript})
  for (const width of [1280, 390]) {
    await target.setViewportSize({width, height: 900})
    for (const mode of [
      {diff: true, progress: 1, emphasis: 1, breakable: true},
      {diff: false, progress: 0.25, emphasis: 0.5, breakable: true},
      {diff: false, progress: 1, emphasis: 0, breakable: true},
      {diff: false, progress: 1, emphasis: 0, breakable: true, extraction: true},
    ] satisfies TableMode[]) {
      const label = `${width}px ${JSON.stringify(mode)}`
      await target.evaluate(shown => globalThis.showTable(shown), mode)
      await expect(target.locator('[data-entity-id="edges"]')).toBeVisible()
      await target.evaluate(() => document.fonts.ready)
      expect(await probeOn(target, 'insets'), label).toEqual([])
      // The unchanged row's homepage wraps, a label in its cell.
      const homepage = await target
        .locator('[data-entity-id="edges"] > .pk-table-cell:nth-child(4) .pk-table-text')
        .first()
        .evaluate(text => {
          const range = document.createRange()
          range.selectNodeContents(text)
          return {
            lines: new Set([...range.getClientRects()].filter(rect => rect.width > 0).map(rect => Math.round(rect.top))).size,
            label: text.classList.contains('pk-label'),
          }
        })
      expect(homepage, label).toMatchObject({label: true})
      expect(homepage.lines, label).toBeGreaterThan(1)
      expect(await probeOn(target, 'labels'), label).toEqual([])
      expect(await probeOn(target, 'clipping'), label).toEqual([])
    }
  }
})

test('a first column that wraps wraps a long change too, each pill inside its cell', async ({page: target}) => {
  await target.setContent(await tablePage())
  for (const width of [1280, 390]) {
    await target.setViewportSize({width, height: 900})
    await target.evaluate(() => globalThis.showTable({diff: true, progress: 1, emphasis: 1, headed: true}))
    const change = target.locator('.pk-table-first .pk-value-change').first()
    await expect(change).toBeVisible()
    const measured = await change.evaluate(element => {
      const cell = element.closest('.pk-table-cell')?.getBoundingClientRect()
      const pills = [...element.querySelectorAll('.pk-change-pill')].map(pill => pill.getBoundingClientRect())
      return {
        wraps: getComputedStyle(element).flexWrap,
        outside: pills.filter(pill => cell !== undefined && pill.right > cell.right + 0.5).length,
        lines: new Set(pills.map(pill => Math.round(pill.top))).size,
      }
    })
    expect(measured, `${width}px`).toMatchObject({wraps: 'wrap', outside: 0})
    // Too long for one line beside each other at the column's least width: the new value takes a line of its own.
    if (width === 390) expect(measured.lines, `${width}px`).toBe(2)
  }
})

test("a row's status at the end of its heading: its icon at the cell's end, its room the same on every row, drawn or not", async ({
  page: target,
}) => {
  await target.setContent(await tablePage())
  await target.addScriptTag({path: probeScript})
  const measure = () =>
    target.evaluate(() => {
      const box = (element: Element | null) => {
        const rect = element?.getBoundingClientRect()
        return rect ? {left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width} : undefined
      }
      return {
        statusCells: document.querySelectorAll('.pk-table-status').length,
        rows: [...document.querySelectorAll<HTMLElement>('.pk-table-row[data-entity-id]')].map(row => {
          const cell = row.querySelector('.pk-table-first')
          const glyph = cell?.querySelector('.pk-table-glyph')
          const padding = cell ? Number.parseFloat(getComputedStyle(cell).paddingRight) : 0
          return {
            id: row.dataset.entityId,
            height: row.getBoundingClientRect().height,
            cell: box(cell ?? null),
            glyph: box(glyph ?? null),
            padding,
            inButton: glyph?.closest('.pk-table-select') !== null,
            icon: glyph?.querySelector('[data-icon]')?.getAttribute('data-icon') ?? null,
          }
        }),
      }
    })
  const shown = async (mode: TableMode) => {
    await target.evaluate(table => globalThis.showTable(table), mode)
    await target.evaluate(() => document.fonts.ready)
    return measure()
  }
  const on = await shown({diff: true, progress: 1, emphasis: 1, headingStatus: true})
  expect(on.statusCells).toBe(0)
  for (const row of on.rows) {
    // At the cell's end, inside the button that selects the row, an even square.
    const {cell, glyph} = row
    if (!cell || !glyph) throw new Error(`${row.id} has no heading icon`)
    expect(row.inButton, row.id).toBe(true)
    expect(Math.abs(cell.right - row.padding - glyph.right), row.id).toBeLessThan(0.5)
    expect(Math.abs(glyph.width / 2 - Math.round(glyph.width / 2)), row.id).toBeLessThan(0.02)
  }
  expect(Object.fromEntries(on.rows.map(row => [row.id, row.icon]))).toEqual({
    engine: 'modified',
    export: 'modified',
    events: 'added',
    edges: null,
  })
  // The words: what assistive technology hears and the status-text check reads.
  const texts: unknown = await probeOn(target, 'statusText')
  const textOf = (id: string): string =>
    JSON.stringify(
      Array.isArray(texts)
        ? texts.find((text: unknown) => typeof text === 'object' && text !== null && 'id' in text && text.id === id)
        : null,
    )
  expect(textOf('events')).toMatch(/\bAdded\b/u)
  expect(textOf('engine')).toMatch(/\bModified\b/u)
  // An end-aligned heading ends its content against the icon, both at the cell's end.
  await target.evaluate(table => globalThis.showTable(table), {
    diff: false,
    progress: 1,
    emphasis: 0,
    headingStatus: true,
    endFirst: true,
  } satisfies TableMode)
  const gaps = await target.locator('.pk-table-row[data-entity-id] > .pk-table-first').evaluateAll(cells =>
    cells.map(cell => {
      const text = cell.querySelector('.pk-table-text')?.getBoundingClientRect()
      const glyph = cell.querySelector('.pk-table-glyph')?.getBoundingClientRect()
      return text && glyph ? glyph.left - text.right : Number.NaN
    }),
  )
  for (const gap of gaps) {
    expect(gap).toBeGreaterThan(0)
    expect(gap).toBeLessThan(16)
  }
  // With highlighting off nothing moves: every row and its icon's room stay where they were.
  const off = await shown({diff: true, progress: 1, emphasis: 0, headingStatus: true})
  expect(off.rows.map(row => [row.height, row.glyph])).toEqual(on.rows.map(row => [row.height, row.glyph]))
  expect(off.rows.every(row => row.icon === null)).toBe(true)
})

test("columns that share a width are as wide as each other, centred columns centre their values, and a column's tint and divider are its own", async ({
  page: target,
}) => {
  await target.setContent(await tablePage())
  const measure = () =>
    target.evaluate(() => {
      const column = (index: number) =>
        [...document.querySelectorAll('.pk-table-row')].map(row => {
          const cell = row.children.item(index)
          if (!cell) throw new Error('A row is missing a cell')
          const box = cell.getBoundingClientRect()
          const content = cell.querySelector('.pk-table-text, .pk-change-pill, .pk-value-change, .pk-label')?.getBoundingClientRect()
          const style = getComputedStyle(cell)
          return {
            id: row.getAttribute('data-entity-id'),
            width: box.width,
            offCentre: content ? content.left + content.width / 2 - (box.left + box.width / 2) : 0,
            background: style.backgroundImage,
            // A column's own lines are drawn over its cell, by its `::before` (table-columns.css).
            shadow: getComputedStyle(cell, '::before').boxShadow,
          }
        })
      return {version: column(1), files: column(2)}
    })
  for (const mode of [
    {diff: true, progress: 1, emphasis: 1, columnar: true},
    {diff: false, progress: 1, emphasis: 0, columnar: true, headingStatus: true},
  ] satisfies TableMode[]) {
    await target.evaluate(shown => globalThis.showTable(shown), mode)
    await target.evaluate(() => document.fonts.ready)
    const {version, files} = await measure()
    // One width, though "Version" is a longer heading than "Files" and versions longer than counts: one track each (a
    // row's right edge is drawn inside its last track, so its cells there are that much narrower).
    const tracks = await target.locator('.pk-table').evaluate(table => getComputedStyle(table).gridTemplateColumns.split(' '))
    // WebKit splits the shared width in whole layout units (1/64 px), so the tracks may differ by one.
    expect(Math.abs(Number.parseFloat(tracks[1] ?? '') - Number.parseFloat(tracks[2] ?? '')), JSON.stringify(mode)).toBeLessThan(
      layoutUnit * 2,
    )
    for (const [index, cell] of version.entries()) {
      expect(Math.abs(cell.width - (files[index]?.width ?? 0)), JSON.stringify(mode)).toBeLessThan(1.02)
    }
    // Centred, headings and values, a changed value's pills included.
    for (const cell of [...version, ...files]) expect(Math.abs(cell.offCentre), `${cell.id} ${JSON.stringify(mode)}`).toBeLessThan(1)
    // The divider in every row, its heading's included, a line twice the rules' weight inside its leading edge; none in the files column, whose
    // cells draw only the frame's right edge where they reach it. The tint only under the files column's body cells.
    const leading = (shadow: string) => ` ${shadow}`.includes(' 2px 0px 0px 0px inset')
    expect(version.every(cell => leading(cell.shadow))).toBe(true)
    expect(files.some(cell => leading(cell.shadow))).toBe(false)
    // The tinted column is edged by a hairline at its start, its heading's cell included.
    expect(files.every(cell => ` ${cell.shadow}`.includes(' 1px 0px 0px 0px inset'))).toBe(true)
    expect(files.filter(cell => cell.id !== null).every(cell => cell.background !== 'none')).toBe(true)
    expect(version.filter(cell => cell.id !== null).every(cell => cell.background === 'none')).toBe(true)
  }
  // A centred first column with the status in its heading centres its content in the cell, the icon at the end.
  await target.evaluate(shown => globalThis.showTable(shown), {
    diff: false,
    progress: 1,
    emphasis: 1,
    headingStatus: true,
    centerFirst: true,
  } satisfies TableMode)
  const offsets = await target.locator('.pk-table-row[data-entity-id] > .pk-table-first').evaluateAll(cells =>
    cells.map(cell => {
      const box = cell.getBoundingClientRect()
      const padding = Number.parseFloat(getComputedStyle(cell).paddingLeft)
      const text = cell.querySelector('.pk-table-text, .pk-change-pill')?.getBoundingClientRect()
      const glyph = cell.querySelector('.pk-table-glyph')?.getBoundingClientRect()
      return {
        offCentre: text ? text.left + text.width / 2 - (box.left + box.width / 2) : Number.NaN,
        glyphAtEnd: glyph ? box.right - padding - glyph.right : Number.NaN,
      }
    }),
  )
  for (const {offCentre, glyphAtEnd} of offsets) {
    expect(Math.abs(offCentre)).toBeLessThan(1)
    expect(Math.abs(glyphAtEnd)).toBeLessThan(0.5)
  }
  // The tint is one band down the column, whatever each row's own surface: in every row neutral at rest (unchanged,
  // striped or not, or neutral around its changed cells) the tinted cell is painted darker than the plain one beside it
  // (the light theme's band is darker than its rows), never lighter on one row and darker on the next. A row in a
  // change's hue takes no tint: its two cells are painted alike.
  for (const mode of [
    {diff: true, progress: 1, emphasis: 1, columnar: true},
    {diff: true, progress: 1, emphasis: 0, columnar: true},
  ] satisfies TableMode[]) {
    await target.evaluate(shown => globalThis.showTable(shown), mode)
    await target.evaluate(() => document.fonts.ready)
    const points = await target.evaluate(() =>
      [...document.querySelectorAll('.pk-table-row[data-entity-id]')].map(row => {
        const at = (index: number) => {
          const box = row.children.item(index)?.getBoundingClientRect()
          // Inside the cell, clear of its divider and of its centred text.
          return box ? {x: Math.round(box.left + 6), y: Math.round(box.top + box.height / 2)} : {x: 0, y: 0}
        }
        return {id: row.getAttribute('data-entity-id') ?? '', plain: at(1), tinted: at(2)}
      }),
    )
    const shot = await target.screenshot({fullPage: true, scale: 'css'})
    const lightness = await target.evaluate(
      async ([url, sampled]) => {
        const image = new Image()
        image.src = url
        await image.decode()
        const canvas = document.createElement('canvas')
        canvas.width = image.naturalWidth
        canvas.height = image.naturalHeight
        const context = canvas.getContext('2d', {willReadFrequently: true})
        if (!context) throw new Error('No canvas')
        context.drawImage(image, 0, 0)
        const read = ({x, y}: {x: number; y: number}) => {
          const [r = 0, g = 0, b = 0] = context.getImageData(x, y, 1, 1).data
          return r + g + b
        }
        return sampled.map(point => ({id: point.id, plain: read(point.plain), tinted: read(point.tinted)}))
      },
      [`data:image/png;base64,${shot.toString('base64')}`, points] as const,
    )
    for (const {id, plain, tinted} of lightness) {
      const hued = mode.emphasis > 0 && id === 'events'
      if (hued) expect(tinted, `${id} ${JSON.stringify(mode)}`).toBe(plain)
      else expect(tinted, `${id} ${JSON.stringify(mode)}`).toBeLessThan(plain)
    }
  }
})

test("a centered column of short marks holds a mark's pill whole, its text centered in the cell, at any width", async ({page: target}) => {
  // A centered cell's pill reaches into the cell's padding on both sides, so the cell's content is narrower than the pill
  // by both reaches; a change held to one reach drew a mark that appeared (none to `yes`) 8px past its pill's edge.
  await target.setContent(await tablePage())
  await target.addScriptTag({path: probeScript})
  for (const width of [1280, 390]) {
    await target.setViewportSize({width, height: 720})
    for (const mode of [
      {diff: true, progress: 1, emphasis: 1, marked: true},
      {diff: false, progress: 0.25, emphasis: 0.5, marked: true},
      {diff: false, progress: 1, emphasis: 1, marked: true},
      {diff: false, progress: 1, emphasis: 0, marked: true},
    ] satisfies TableMode[]) {
      const label = `${width}px ${JSON.stringify(mode)}`
      await target.evaluate(shown => globalThis.showTable(shown), mode)
      await target.evaluate(() => document.fonts.ready)
      expect(await probeOn(target, 'clipping'), label).toEqual([])
      const marks = await target.locator('.pk-table-row[data-entity-id] > .pk-table-cell[data-align="center"]').evaluateAll(cells =>
        cells.map(cell => {
          const box = cell.getBoundingClientRect()
          const pill = cell.querySelector('.pk-change-pill')
          const text = cell.querySelector('.pk-change-pill, .pk-table-text')?.getBoundingClientRect()
          return {
            id: cell.parentElement?.getAttribute('data-entity-id'),
            overflow: pill ? pill.scrollWidth - pill.clientWidth : 0,
            offCenter: text ? text.left + text.width / 2 - (box.left + box.width / 2) : 0,
          }
        }),
      )
      expect(marks.length, label).toBeGreaterThan(0)
      for (const mark of marks) {
        expect(mark.overflow, `${mark.id} ${label}`).toBeLessThanOrEqual(0)
        expect(Math.abs(mark.offCenter), `${mark.id} ${label}`).toBeLessThan(1)
      }
    }
  }
})

test('columns that share a width stay as wide as each other in a frame too narrow for the table, which scrolls instead', async ({
  page: target,
}) => {
  await target.setContent(await tablePage())
  for (const mode of [
    {diff: false, progress: 1, emphasis: 0, columnar: true, bare: true, frameWidth: 240},
    {diff: true, progress: 1, emphasis: 1, columnar: true, bare: true, frameWidth: 240},
  ] satisfies TableMode[]) {
    await target.evaluate(shown => globalThis.showTable(shown), mode)
    await target.evaluate(() => document.fonts.ready)
    const {tracks, scrolls} = await target.locator('.pk-table').evaluate(table => ({
      tracks: getComputedStyle(table)
        .gridTemplateColumns.split(' ')
        .map(track => Number.parseFloat(track)),
      scrolls: (table.parentElement?.scrollWidth ?? 0) > (table.parentElement?.clientWidth ?? 0),
    }))
    // The table is wider than its frame: it scrolls, and its two shared columns are one width.
    expect(scrolls, JSON.stringify(mode)).toBe(true)
    expect(Math.abs((tracks[1] ?? 0) - (tracks[2] ?? Number.NaN)), JSON.stringify({mode, tracks})).toBeLessThan(0.5)
  }
  // Given room again, they share it: the least width they were held to is gone.
  await target.evaluate(shown => globalThis.showTable(shown), {
    diff: false,
    progress: 1,
    emphasis: 0,
    columnar: true,
    bare: true,
  } satisfies TableMode)
  const wide = await target.locator('.pk-table').evaluate(table => getComputedStyle(table).gridTemplateColumns.split(' '))
  expect(Math.abs(Number.parseFloat(wide[1] ?? '') - Number.parseFloat(wide[2] ?? ''))).toBeLessThan(layoutUnit * 2)
})

test("a tinted first column keeps the frame's left edge, as an untinted one draws it", async ({page: target}) => {
  await target.setContent(await tablePage())
  const firstShadow = async (mode: TableMode) => {
    await target.evaluate(shown => globalThis.showTable(shown), mode)
    return target
      .locator('.pk-table-row[data-entity-id="edges"] > .pk-table-cell')
      .first()
      .evaluate(cell => [getComputedStyle(cell).boxShadow, getComputedStyle(cell, '::before').boxShadow])
  }
  for (const frozen of [false, true]) {
    const [plain = ''] = await firstShadow({diff: false, progress: 1, emphasis: 0, frozen})
    const tinted = await firstShadow({diff: false, progress: 1, emphasis: 0, frozen, tintFirst: true})
    const edge = plain.split(', rgb')[0] ?? ''
    expect(edge, `frozen ${frozen}`).toContain('1px 0px 0px 0px inset')
    // Drawn by the cell, or by the layer over it that draws a tinted column's lines.
    expect(
      tinted.some(shadow => shadow.startsWith(edge)),
      `frozen ${frozen}: ${tinted.join(' | ')}`,
    ).toBe(true)
  }
})

// A tinted column at the frame's right edge draws that edge over its tint. Where the status is in the heading cell, the
// rows draw no right line of their own (their last cell draws the frame's edge), so the column takes no room past them:
// none to scroll, and the edge painted beside every row, as an untinted last column paints it. In a group, the heading
// meets the group's band, so neither end of it is rounded.
test("a tinted last column keeps the frame's right edge where the status is in the heading cell, and a group's heading meets its band square", async ({
  page: target,
}) => {
  await target.setContent(await tablePage())
  const rightEdge = async (mode: TableMode) => {
    await target.evaluate(shown => globalThis.showTable(shown), mode)
    await target.evaluate(() => document.fonts.ready)
    const {scroll, points} = await target.evaluate(() => {
      const box = document.querySelector('.pk-table-scroll')
      if (!box) throw new Error('No table')
      const right = box.getBoundingClientRect().right
      const rows = [...document.querySelectorAll('.pk-table > .pk-table-row:not(.pk-table-head)')]
      return {
        scroll: box.scrollWidth - box.clientWidth,
        points: rows.map(row => {
          const {top, height} = row.getBoundingClientRect()
          return {x: right - 0.5, y: top + height / 2, id: row.getAttribute('data-entity-id') ?? 'fold'}
        }),
      }
    })
    const png = (await target.screenshot({fullPage: true, scale: 'css'})).toString('base64')
    const pixels = await target.evaluate(
      async shot => {
        const bytes = Uint8Array.from(atob(shot.png), character => character.charCodeAt(0))
        const bitmap = await createImageBitmap(new Blob([bytes], {type: 'image/png'}))
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
        const context = canvas.getContext('2d')
        if (!context) throw new Error('No canvas')
        context.drawImage(bitmap, 0, 0)
        return shot.points.map(({x, y}) => Array.from(context.getImageData(Math.floor(x), Math.floor(y), 1, 1).data.slice(0, 3)).join(','))
      },
      {png, points},
    )
    return {scroll, edges: points.map(({id}, index) => `${id}: ${pixels[index]}`)}
  }
  for (const frozen of [false, true]) {
    const base = {diff: true, progress: 1, emphasis: 1, headingStatus: true, frozen}
    const plain = await rightEdge(base)
    const tinted = await rightEdge({...base, tintLast: true})
    expect(tinted.scroll, `frozen ${frozen}: the table scrolls past its frame`).toBe(0)
    expect(tinted.edges, `frozen ${frozen}`).toEqual(plain.edges)
    // In a group, the heading meets the group's header band square at both ends, tinted or not.
    for (const [tint, mode] of [
      ['untinted', base],
      ['tinted', {...base, tintLast: true}],
    ] as const) {
      await target.evaluate(shown => globalThis.showTable(shown), mode)
      const corners = await target.locator('.pk-table-head > .pk-table-cell').evaluateAll(cells =>
        [cells.at(0), cells.at(-1)].map(cell => {
          if (!cell) return ''
          const style = getComputedStyle(cell)
          return `${style.borderTopLeftRadius} ${style.borderTopRightRadius}`
        }),
      )
      expect(corners, `frozen ${frozen}, ${tint}`).toEqual(['0px 0px', '0px 0px'])
    }
  }
})

test("where lines cross, the one that stands out more is drawn on top: a column's lines over the rules between rows, the heading's rule, the frame's edge and a change's hue over them", async ({
  page: target,
}) => {
  await target.setContent(await tablePage())
  await target.evaluate(shown => globalThis.showTable(shown), {diff: true, progress: 1, emphasis: 1, columnar: true} satisfies TableMode)
  await target.evaluate(() => document.fonts.ready)
  // The layer that draws the tinted column's lines reaches over its row's rules in a neutral row; it stops at the
  // heading's rule, at a changed row's hued rules and at the frame's bottom edge.
  const reach = await target.locator('.pk-table-row').evaluateAll(rows =>
    rows.map(row => {
      const lines = getComputedStyle(row.children.item(2) ?? row, '::before')
      return {
        id: row.getAttribute('data-entity-id'),
        top: lines.top,
        bottom: lines.bottom,
        last: row === row.parentElement?.lastElementChild,
      }
    }),
  )
  const of = (id: string | null) => reach.find(row => row.id === id)
  // The unchanged row (the last): over the rule above it, not the frame's bottom edge below it.
  expect(of('edges')).toMatchObject({top: '-1px', bottom: '0px', last: true})
  // The heading: within its own rules.
  expect(of(null)).toMatchObject({top: '0px', bottom: '0px'})
  // An added row: within its green rules, which are drawn over the lines of the rows beside it.
  expect(of('events')).toMatchObject({top: '0px', bottom: '0px'})
  // Painted: at an endpoint, where the rule between two unchanged-looking rows meets the tinted column's start, the
  // hairline's color shows, not the rule's, so the hairline runs unbroken.
  await target.evaluate(shown => globalThis.showTable(shown), {diff: false, progress: 1, emphasis: 0, columnar: true} satisfies TableMode)
  // Sampled in device pixels, mid-line: an engine paints a box's edge on the device pixel nearest its laid-out edge, so
  // a cell starting at 596.77 CSS px draws its hairline from device pixel 597 at a ratio of 1 (1790 at 3), a whole CSS
  // pixel wide. The floor of its CSS left is the cell before it, a CSS-scale shot blends a line split across pixels, and
  // at a fractional ratio (2.625) a line's first and last device pixels are partly covered; its middle one isn't.
  const point = await target.locator('.pk-table-row[data-entity-id="export"]').evaluate(row => {
    const cell = row.children.item(2)?.getBoundingClientRect()
    const box = row.getBoundingClientRect()
    const ratio = window.devicePixelRatio
    // The device pixel at the middle of a one-CSS-pixel line that starts at `at`.
    const device = (at: number) => Math.floor((at + 1 / 2) * ratio)
    return cell ? {x: device(cell.left), crossing: device(box.top), inside: Math.floor((cell.top + cell.height / 2) * ratio)} : undefined
  })
  if (!point) throw new Error('No tinted cell')
  const shot = await target.screenshot({fullPage: true, scale: 'device'})
  const [crossing, inside] = await target.evaluate(
    async ([url, at]) => {
      const image = new Image()
      image.src = url
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      const context = canvas.getContext('2d', {willReadFrequently: true})
      if (!context) throw new Error('No canvas')
      context.drawImage(image, 0, 0)
      const read = (y: number) => [...context.getImageData(at.x, y, 1, 1).data].slice(0, 3)
      return [read(at.crossing), read(at.inside)]
    },
    [`data:image/png;base64,${shot.toString('base64')}`, point] as const,
  )
  // The same color within a few levels a channel (`hairlineSmoothing`): the hairline is drawn over the rule.
  const furthest = Math.max(...crossing.map((channel, index) => Math.abs(channel - (inside[index] ?? channel))))
  expect(furthest, `${crossing.join(',')} at the crossing, ${inside.join(',')} inside`).toBeLessThanOrEqual(hairlineSmoothing)
})
