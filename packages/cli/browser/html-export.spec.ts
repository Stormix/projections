// `projections compare --html`: one file that presents a comparison with its real renderer and full interaction,
// opened from disk with every network request refused, as someone the file was sent to would open it.
import {chromium, test, expect, type Page, type Request} from '@playwright/test'
import {execFileSync, spawnSync} from 'node:child_process'
import {mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {gunzipSync, gzipSync} from 'node:zlib'
import {join, resolve} from 'node:path'
import {pathToFileURL} from 'node:url'

const cli = process.env.PROJECTIONS_CLI ?? 'projections'
const fixtures = resolve(import.meta.dirname, '../../renderers/graph/fixtures')
let root: string
let page: string
let artifact: string
let stderr: string
/** The longest an exported page holds its load event (`loadHoldMs` in the Inspector's constants). */
const loadHoldMs = 30_000

test.beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'projections-html-export-'))
  // A repository that defines the projection with a built-in renderer; the comparison is of two saved extractions,
  // so nothing runs.
  const repository = join(root, 'repo')
  mkdirSync(join(repository, '.github/projections/deps'), {recursive: true})
  writeFileSync(
    join(repository, '.github/projections/deps/projection.json'),
    JSON.stringify({id: 'deps', title: 'Dependencies', extractor: {command: ['node', 'extract.mjs']}, renderer: 'dependencies'}),
  )
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Export', '-c', 'user.email=export@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
      cwd: repository,
      stdio: 'pipe',
    })
  git('init', '-q', '--initial-branch=main')
  git('commit', '-q', '--allow-empty', '-m', 'Start')
  page = join(root, 'change.html')
  artifact = join(root, 'change.artifact.html')
  const compared = spawnSync(
    cli,
    [
      'compare',
      '--before-extraction',
      join(fixtures, 'npm-workspace-v1.json'),
      '--after-extraction',
      join(fixtures, 'npm-workspace-v2.json'),
      '-p',
      'deps',
      '--json',
      '--html',
      page,
      '--pr-artifact',
      artifact,
    ],
    {cwd: repository, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024},
  )
  if (compared.status !== 0) throw new Error(`projections compare --html failed: ${compared.stderr}`)
  stderr = compared.stderr
  // The JSON document still comes on stdout.
  expect(JSON.parse(compared.stdout)).toMatchObject({format: 'projections.comparison'})
})

test.afterAll(() => {
  rmSync(root, {recursive: true, force: true, maxRetries: 10, retryDelay: 200})
})

test('an exported comparison opens from disk with no network, and hovers, selects and plays', async ({context}) => {
  // Says where it wrote the page, and how large it is.
  expect(stderr).toContain(`Wrote ${page} (`)
  const html = readFileSync(page, 'utf8')
  expect(html).toContain('<title>Dependencies · Comparison</title>')
  // It carries the licenses of everything it bundles: Projections' own in the open, the rest gzipped beside it.
  expect(html).toMatch(/^<!doctype html>\n<!--\nMade with Projections [^\n]*\n[\s\S]*MIT License[\s\S]*?-->/u)
  const notices = /<script type="application\/gzip" id="projections-notices">([^<]+)<\/script>/u.exec(html)?.[1]
  expect(gunzipSync(Buffer.from(notices ?? '', 'base64')).toString('utf8')).toContain('===== react ')
  // Every request that isn't the file itself fails, so the page works only if it needs nothing else.
  const fetched: string[] = []
  const record = (request: Request) => {
    if (!/^(?:file|data|blob|about):/u.test(request.url())) fetched.push(request.url())
  }
  context.on('request', record)
  await context.route(/^https?:/u, route => route.abort('blockedbyclient'))
  await context.setOffline(true)
  const tab = await context.newPage()
  const errors: string[] = []
  tab.on('pageerror', error => errors.push(error.message))
  await tab.goto(pathToFileURL(page).href)

  // The real renderer draws the comparison in its sandboxed frame.
  const frames = tab.locator('iframe.ph-frame')
  await expect(frames.first()).toHaveAttribute('sandbox', 'allow-scripts', {timeout: 30_000})
  const frame = frames.first().contentFrame()
  const packages = frame.locator('[data-entity-id^="package:"]')
  await expect(packages.first()).toBeVisible({timeout: 30_000})

  // The scope switch shows everything, then the changes again.
  const scope = tab.getByRole('radiogroup', {name: 'Scope'})
  await scope.getByRole('radio', {name: /^All/u}).click()
  await expect(scope.getByRole('radio', {name: /^All/u})).toBeChecked()

  // Hovering an item rings it, and clicking selects it.
  const item = packages.first()
  await item.hover()
  await expect(item).toHaveAttribute('data-projections-hovered', /.*/u)
  await item.click()
  await expect(item).toHaveAttribute('aria-pressed', 'true')

  // Animated, the transition's slider moves the renderer's frame: Home draws the before revision.
  await tab.getByRole('radiogroup', {name: 'Comparison mode'}).first().getByRole('radio', {name: 'Animated', exact: true}).click()
  await expect(tab.locator('.ph[data-rendered-progress="1"]')).toBeVisible({timeout: 15_000})
  await expect(async () => {
    await tab.getByRole('group', {name: 'Comparison playback'}).getByRole('slider', {name: 'Transition'}).press('Home')
    await expect(tab.locator('.ph[data-progress="0"][data-rendered-progress="0"]')).toBeVisible({timeout: 2000})
  }).toPass()

  expect(fetched).toEqual([])
  expect(errors).toEqual([])
})

test('an exported page holds its load event until its view has drawn, so what captures it once loaded sees the projection', async ({
  page: tab,
}) => {
  await tab.addInitScript(() => {
    addEventListener('load', () => {
      Reflect.set(globalThis, 'statusAtLoad', document.querySelector('.ph')?.getAttribute('data-renderer-status') ?? 'none')
    })
  })
  await tab.goto(pathToFileURL(page).href)
  expect(await tab.evaluate(() => String(Reflect.get(globalThis, 'statusAtLoad')))).toBe('ready')
  // The frame that held it is gone: the renderer's frames are all there is.
  await expect(tab.locator('iframe:not(.ph-frame)')).toHaveCount(0)
})

test("Chrome's one-shot headless capture of an exported page sees the drawn view, not its startup", ({browserName}) => {
  test.skip(browserName !== 'chromium', "A capture by Chrome's own command line")
  // As `chrome --headless --dump-dom` (or `--screenshot`) is run on a file: it captures once the page has loaded. It
  // keeps away from the system keychain, as Playwright's own launches do.
  const profile = mkdtempSync(join(tmpdir(), 'projections-html-capture-'))
  try {
    const flags = [
      '--headless',
      '--no-sandbox',
      '--disable-gpu',
      '--use-mock-keychain',
      '--password-store=basic',
      `--user-data-dir=${profile}`,
      '--dump-dom',
    ]
    const captured = spawnSync(chromium.executablePath(), [...flags, pathToFileURL(page).href], {
      encoding: 'utf8',
      timeout: 60_000,
      maxBuffer: 64 * 1024 * 1024,
    })
    expect(captured.stdout).toMatch(/data-renderer-status="ready"/u)
    expect(captured.stdout).not.toContain('data-projections-stage="failed"')
  } finally {
    rmSync(profile, {recursive: true, force: true, maxRetries: 10, retryDelay: 200})
  }
})

test('an exported page that cannot read its data lets its load event go at once', async ({page: tab}) => {
  const broken = join(root, 'broken.html')
  writeFileSync(broken, readFileSync(page, 'utf8').replace('"format":"projections.html-export"', '"format":"projections.not-an-export"'))
  const started = Date.now()
  await tab.goto(pathToFileURL(broken).href)
  await expect(tab.locator('#root')).toContainText('The exported page holds no projection it can read')
  expect(Date.now() - started).toBeLessThan(loadHoldMs / 2)
})

test("selecting an item or a relationship in an exported page opens the view's detail card", async ({page: tab}) => {
  await tab.goto(pathToFileURL(page).href)
  const frame = tab.locator('iframe.ph-frame').first().contentFrame()
  const card = tab.locator('[data-detail-card]')
  // The card is the selection's one details surface: nothing else details it beside the view.
  const surfaces = tab.locator('[data-detail-card], [data-detail-panel], aside[aria-label="Details"]')

  // An item: the card is about it, with no docked Details panel to take its place.
  const item = frame.locator('[data-entity-id^="package:"][role="button"]').first()
  await expect(item).toBeVisible({timeout: 30_000})
  const itemId = await item.getAttribute('data-entity-id')
  expect(itemId).toMatch(/^package:/u)
  await item.click()
  await expect(card).toHaveAttribute('data-detail-card', itemId ?? '')
  await expect(card.getByRole('heading', {level: 3})).toBeVisible()
  await expect(surfaces).toHaveCount(1)
  await card.getByRole('button', {name: 'Close details'}).click()
  await expect(card).toHaveCount(0)

  // A relationship, clicked on its line where nothing covers it: the card is about it and lists its endpoints.
  const graph = frame.locator('svg.graph')
  const target = await graph.evaluate((svg: SVGSVGElement) => {
    const bounds = svg.getBoundingClientRect()
    for (const path of svg.querySelectorAll<SVGPathElement>('.edge-hit[role="button"]')) {
      const id = path.closest('.graph-link')?.getAttribute('data-entity-id')
      const matrix = path.getScreenCTM()
      if (!id || !matrix) continue
      const middle = path.getPointAtLength(path.getTotalLength() / 2)
      const at = new DOMPoint(middle.x, middle.y).matrixTransform(matrix)
      if (path.ownerDocument.elementFromPoint(at.x, at.y) !== path) continue
      return {id, x: at.x - bounds.left, y: at.y - bounds.top}
    }
    return undefined
  })
  if (!target) throw new Error('no relationship has its middle uncovered')
  // Pressed where the line is: the graph is what Playwright sees there, and the line inside it takes the click.
  await graph.click({position: {x: target.x, y: target.y}})
  await expect(card).toHaveAttribute('data-detail-card', target.id)
  await expect(card.getByRole('button', {name: /^From: /u})).toBeVisible()
})

/**
 * The most a typical pull request artifact page may weigh: one comparison drawn by the graph renderer, the largest
 * built-in one. GitHub shows nothing until it has the whole page, so a page that grows past this opens later for every
 * reader; it was 2.8 MB when this was set with two still images, and 4.5 MB before its script, stills and fonts shrank.
 */
const typicalPageBytes = 3_000_000

test('a typical pull request artifact page stays within its size budget, holding no picture of its own', () => {
  expect(readFileSync(artifact, 'utf8')).not.toMatch(/data:image\/png;base64,/u)
  expect(statSync(artifact).size).toBeLessThanOrEqual(typicalPageBytes)
})

/** What a pull request artifact page's loading indicator says while it loads (the CLI's `LOADING_LABEL`). */
const loadingLabel = 'Loading projection…'

/** GitHub's policy for an `embedded_html` artifact's preview frame, as measured from its response. */
const previewPolicy =
  "object-src 'none'; style-src 'unsafe-inline'; default-src 'none'; base-uri 'none'; child-src 'none'; media-src 'none'; form-action 'none'; frame-src 'none'; img-src data: blob:; manifest-src 'none'; worker-src 'none'; connect-src 'none'; font-src data:; script-src 'unsafe-inline'; sandbox allow-scripts"

/**
 * Opens `html` in `tab` as GitHub's preview does: in a document of its own under the preview's policy, the page's HTML
 * set as the body's once that document has loaded, then a DOMContentLoaded of its own.
 */
async function openInPreview(tab: Page, html: string): Promise<void> {
  const preview = `<!doctype html><html><head><meta charset="utf-8"></head><body><script>
    addEventListener('load', () => {
      document.body.innerHTML = ${JSON.stringify(html).replaceAll('<', '\\u003c')}
      document.dispatchEvent(new Event('DOMContentLoaded'))
    })
  </script></body></html>`
  await tab.route('http://preview.test/', route =>
    route.fulfill({contentType: 'text/html; charset=utf-8', headers: {'content-security-policy': previewPolicy}, body: preview}),
  )
  await tab.goto('http://preview.test/')
}

test("a pull request artifact page starts its viewer when GitHub's preview inserts it as HTML, where its scripts don't run", async ({
  page: tab,
}) => {
  await openInPreview(tab, readFileSync(artifact, 'utf8'))
  const frames = tab.locator('iframe.ph-frame')
  await expect(frames.first()).toHaveAttribute('srcdoc', /.+/u, {timeout: 30_000})
  await expect(frames.first().contentFrame().locator('[data-entity-id^="package:"]').first()).toBeVisible({timeout: 30_000})
})

test('a pull request artifact page shows its loading indicator from its first paint, with no script, until the renderer has drawn', async ({
  browser,
}) => {
  // Before any script runs, the indicator is there in the page's HTML.
  const scriptless = await browser.newContext({javaScriptEnabled: false})
  const first = await scriptless.newPage()
  await first.goto(pathToFileURL(artifact).href)
  const indicator = first.getByRole('status').filter({hasText: loadingLabel})
  await expect(indicator).toBeVisible()
  await expect(first.locator('.projections-loading-spinner')).toBeVisible()
  await expect(first.locator('.projections-loading-hourglass')).toBeHidden()
  await expect(first.getByText('This is taking longer than usual.')).toBeHidden()
  await scriptless.close()

  // Each frame while the page starts: whether the indicator shows, where it is, and whether the renderer has drawn.
  const context = await browser.newContext()
  const tab = await context.newPage()
  await tab.addInitScript(() => {
    const seen: string[] = []
    Reflect.set(globalThis, 'loadingFrames', seen)
    const sample = () => {
      const layer = document.querySelector('.projections-loading')
      // The label: the spinner's own box turns with it.
      const label = layer?.querySelector('.projections-loading-label')?.getBoundingClientRect()
      const shown = layer !== null && getComputedStyle(layer).visibility === 'visible' && getComputedStyle(layer).opacity === '1'
      const drawn = document.querySelector('.ph')?.getAttribute('data-renderer-status') === 'ready'
      seen.push(
        `${shown ? 'shown' : 'none'} ${label && shown ? `${Math.round(label.left)},${Math.round(label.top)}` : '-'} ${drawn ? 'drawn' : 'loading'}`,
      )
      if (seen.length < 5000) requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  })
  await tab.goto(pathToFileURL(artifact).href)
  await expect(tab.locator('iframe.ph-frame').first().contentFrame().locator('[data-entity-id^="package:"]').first()).toBeVisible({
    timeout: 30_000,
  })
  // Gone once the renderer has drawn, taken out of the page.
  await expect(tab.locator('.projections-loading')).toHaveCount(0)
  const frames = await tab.evaluate(() => {
    const seen: unknown = Reflect.get(globalThis, 'loadingFrames')
    return Array.isArray(seen) ? seen.filter((frame): frame is string => typeof frame === 'string') : []
  })
  // It shows from the first frame the page paints until the renderer has drawn, and never moves.
  expect(frames[0]).toMatch(/^shown /u)
  const shown = frames.filter(frame => frame.startsWith('shown'))
  expect(new Set(shown.map(frame => frame.split(' ')[1])).size).toBe(1)
  expect(frames.findIndex(frame => frame.startsWith('none'))).toBeGreaterThanOrEqual(frames.findIndex(frame => frame.endsWith('drawn')))
  // The view loading again (another comparison mode's frames) never brings it back.
  await tab.getByRole('radiogroup', {name: 'Comparison mode'}).getByRole('radio', {name: 'Side by side'}).click()
  await expect(tab.locator('iframe.ph-frame')).toHaveCount(2)
  await expect(tab.locator('.projections-loading')).toHaveCount(0)
  await context.close()
})

/** The view's toolbar band, CSS px: what a reader sees of the page's chrome above its stage. */
const toolbarBand = 41

/** One frame of a page in GitHub's preview: its loading indicator's opacity and top, and the toolbar a reader sees. */
interface PreviewFrame {
  opacity: number
  top: number
  toolbar: string | null
}

function previewFrame(frame: unknown): frame is PreviewFrame {
  return typeof frame === 'object' && frame !== null && 'opacity' in frame && 'top' in frame && 'toolbar' in frame
}

test("in GitHub's preview, a pull request artifact page goes from its loading indicator to the drawn view in one fade, its toolbar never changing in sight", async ({
  browser,
}) => {
  const html = readFileSync(artifact, 'utf8')
  for (const colorScheme of ['light', 'dark'] as const) {
    for (const viewport of [
      {width: 1066, height: 620},
      {width: 390, height: 700},
    ]) {
      const context = await browser.newContext({colorScheme, viewport})
      const tab = await context.newPage()
      // Each frame once the page is in: how opaque the indicator is and where its top is, and the toolbar's controls
      // as a reader can see them (none while an opaque indicator covers them).
      await tab.addInitScript(band => {
        const seen: {opacity: number; top: number; toolbar: string | null}[] = []
        Reflect.set(globalThis, 'previewFrames', seen)
        const toolbar = () =>
          [...document.querySelectorAll<HTMLElement>('button, [role="radio"], [role="button"]')]
            .filter(control => {
              const box = control.getBoundingClientRect()
              return box.width > 0 && box.height > 0 && box.bottom <= band && control.closest('.projections-loading') === null
            })
            .map(
              control =>
                `${control.getAttribute('aria-label') ?? control.textContent.trim()}@${Math.round(control.getBoundingClientRect().left)}`,
            )
            .join(' | ')
        const sample = () => {
          const layer = document.querySelector<HTMLElement>('.projections-loading')
          if (layer !== null || document.querySelector('.ph') !== null) {
            const style = layer === null ? undefined : getComputedStyle(layer)
            const opacity = style?.visibility === 'visible' ? Number(style.opacity) : 0
            const top = layer?.getBoundingClientRect().top ?? Number.POSITIVE_INFINITY
            seen.push({opacity, top, toolbar: opacity === 1 && top <= 0 ? null : toolbar()})
          }
          if (seen.length < 5000) requestAnimationFrame(sample)
        }
        requestAnimationFrame(sample)
      }, toolbarBand)
      await openInPreview(tab, html)
      await expect(tab.locator('iframe.ph-frame').first().contentFrame().locator('[data-entity-id^="package:"]').first()).toBeVisible({
        timeout: 30_000,
      })
      await expect(tab.locator('.projections-loading')).toHaveCount(0)
      const frames = (
        await tab.evaluate(() => {
          const seen: unknown = Reflect.get(globalThis, 'previewFrames')
          return Array.isArray(seen) ? Array.from<unknown>(seen) : []
        })
      ).filter(previewFrame)
      // The toolbar as the drawn view has it, the indicator gone.
      const settled = frames.at(-1)?.toolbar ?? ''
      const at = `${colorScheme} ${viewport.width}px`
      expect(settled, at).not.toBe('')
      // From the first frame the page paints, the indicator covers the whole frame, toolbar included.
      expect(frames[0], at).toMatchObject({opacity: 1, top: 0})
      // It then fades once, never coming back, ...
      const opacities = frames.map(frame => frame.opacity)
      expect(
        opacities.every((opacity, index) => index === 0 || opacity <= (opacities[index - 1] ?? 1)),
        `${at}: ${opacities.join(' ')}`,
      ).toBe(true)
      // ... and whatever of the toolbar shows through it is the toolbar as the drawn view has it.
      const changed = frames.filter(frame => frame.toolbar !== null && frame.toolbar !== settled).map(frame => frame.toolbar)
      expect(changed, `${at}: settled on ${settled}`).toEqual([])
      await context.close()
    }
  }
})

test('a pull request artifact page shows a still indicator under reduced motion', async ({browser}) => {
  const context = await browser.newContext({javaScriptEnabled: false, reducedMotion: 'reduce'})
  const tab = await context.newPage()
  await tab.goto(pathToFileURL(artifact).href)
  await expect(tab.getByRole('status').filter({hasText: loadingLabel})).toBeVisible()
  await expect(tab.locator('.projections-loading-hourglass')).toBeVisible()
  await expect(tab.locator('.projections-loading-spinner')).toBeHidden()
  await context.close()
})

test("a pull request artifact page that can't start says why in place of its loading indicator", async ({page: tab}) => {
  const broken = join(root, 'broken.artifact.html')
  writeFileSync(
    broken,
    readFileSync(artifact, 'utf8').replace('"format":"projections.html-export"', '"format":"projections.not-an-export"'),
  )
  await tab.goto(pathToFileURL(broken).href)
  const failure = tab.getByRole('alert')
  await expect(failure).toContainText("This projection couldn't load.")
  await expect(failure).toContainText('The exported page holds no projection it can read')
  await expect(tab.getByText(loadingLabel)).toBeHidden()
  // The reason is the indicator's, not loose text in the page.
  await expect(tab.locator('#root')).toHaveText('')
})

test("a pull request artifact page presents the comparison from disk in GitHub's policy, its details docked beside the view", async ({
  page: tab,
}) => {
  const errors: string[] = []
  tab.on('pageerror', error => errors.push(error.message))
  await tab.goto(pathToFileURL(artifact).href)
  // Its renderer frame is a srcdoc document, which GitHub's frame-src 'none' allows, and keeps its sandbox.
  const frames = tab.locator('iframe.ph-frame')
  await expect(frames.first()).toHaveAttribute('sandbox', 'allow-scripts', {timeout: 30_000})
  await expect(frames.first()).toHaveAttribute('srcdoc', /.+/u)
  const renderer = frames.first().contentFrame()
  await expect(renderer.locator('[data-entity-id^="package:"]').first()).toBeVisible({timeout: 30_000})
  // The loading indicator has gone with the renderer's first drawing, and the fallback with the page's start.
  await expect(tab.locator('.projections-loading')).toHaveCount(0)
  await expect(tab.locator('.projections-fallback')).toHaveCount(0)
  await tab.getByRole('radiogroup', {name: 'Scope'}).getByRole('radio', {name: /^All/u}).click()
  const panel = tab.locator('[data-detail-panel]')
  const surfaces = tab.locator('[data-detail-card], [data-detail-panel], aside[aria-label="Details"]')

  // A modified item: one details surface, the docked panel, its header level with the toolbar; only what changed.
  await renderer.locator('[data-entity-id="package:express"][role="button"]').first().click()
  await expect(panel).toHaveAttribute('data-detail-panel', 'package:express')
  await expect(surfaces).toHaveCount(1)
  await expect(panel.locator('[data-change="modified"]').first()).toBeVisible()
  await expect(panel.getByRole('heading', {name: 'Changed'})).toBeVisible()
  await expect(panel.getByRole('heading', {name: 'Properties'})).toHaveCount(0)
  const toolbar = await tab.locator('.ph-toolbar').first().boundingBox()
  const header = await panel.locator('header').boundingBox()
  expect(header && header.y + header.height).toBe(toolbar && toolbar.y + toolbar.height)

  // An unchanged one says so once, then shows its properties.
  await renderer.locator('[data-entity-id="workspace:@shop/web"][role="button"]').first().click()
  await expect(panel).toHaveAttribute('data-detail-panel', 'workspace:@shop/web')
  await expect(panel.getByText('No changes in this comparison.')).toBeVisible()
  await expect(panel.getByRole('heading', {name: 'Properties'})).toBeVisible()
  await expect(surfaces).toHaveCount(1)

  // Closing it clears the selection, and the view takes the room back.
  await panel.getByRole('button', {name: 'Close details'}).click()
  await expect(surfaces).toHaveCount(0)
  expect(errors).toEqual([])
})

test('which saved files were compared is never a band, on the exported page or a pull request artifact', async ({page: tab}) => {
  const saved = /npm-workspace-v[12]\.json/u
  for (const file of [page, artifact]) {
    await tab.goto(pathToFileURL(file).href)
    // Once the renderer has drawn, every band the view has is up.
    const drawn = tab.locator('iframe.ph-frame').first().contentFrame().locator('[data-entity-id^="package:"]')
    await expect(drawn.first()).toBeVisible({timeout: 30_000})
    // A notice that needs attention keeps its band (these old fixtures' attribution note), and it doesn't name the files.
    const band = tab.locator('[data-band="notices"]')
    await expect(band).toContainText('saved before Projections recorded what produced them')
    await expect(band).not.toContainText(saved)
    await expect(tab.getByText(saved)).toHaveCount(0)
  }
})

test('a pull request artifact page whose scripts never run says so and shows its change list, after a moment', async ({browser}) => {
  const context = await browser.newContext({javaScriptEnabled: false})
  const tab = await context.newPage()
  await tab.goto(pathToFileURL(artifact).href)
  const fallback = tab.locator('.projections-fallback')
  // Not at once: a page whose scripts run never shows it, and its loading indicator shows meanwhile.
  await expect(fallback).toBeHidden()
  await expect(tab.getByRole('status').filter({hasText: loadingLabel})).toBeVisible()
  await expect(fallback).toBeVisible({timeout: 5000})
  await expect(fallback).toContainText('This projection needs JavaScript to draw.')
  await expect(fallback.locator('pre')).toContainText('change')
  await expect(fallback.locator('img')).toHaveCount(0)
  // The indicator gives way to it, so nothing spins for ever.
  await expect(tab.getByText(loadingLabel)).toBeHidden()
  await context.close()
})

/** `json` parsed, when it is an object. */
function object(json: string): Record<string, unknown> {
  const value: unknown = JSON.parse(json)
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError('Not a JSON object')
  return Object.fromEntries(Object.entries(value))
}

/** The page's export data with its document changed by `edit`: the page as someone who altered its comparison would publish it. */
function withDocument(html: string, edit: (document: Record<string, unknown>) => void): string {
  const element = /(<script type="application\/json" id="projections-export">)([^<]+)(<\/script>)/u
  const [, open = '', text = '', close = ''] = element.exec(html) ?? []
  const data = object(text)
  if (typeof data.document !== 'string') throw new TypeError('The page holds no document')
  const document = object(gunzipSync(Buffer.from(data.document, 'base64')).toString('utf8'))
  edit(document)
  data.document = gzipSync(JSON.stringify(document)).toString('base64')
  return html.replace(element, () => `${open}${JSON.stringify(data).replaceAll('<', '\\u003c')}${close}`)
}

/** What the page's About this projection says of the comparator, and where the comparison was made. */
async function comparatorSentence(tab: Page): Promise<string> {
  await expect(tab.locator('iframe.ph-frame').first().contentFrame().locator('[data-entity-id^="package:"]').first()).toBeVisible({
    timeout: 30_000,
  })
  await tab.getByRole('button', {name: 'About this projection'}).click()
  const line = tab.getByRole('dialog').getByText(/^Compared /u)
  await expect(line).toBeVisible()
  return (await line.textContent()) ?? ''
}

test('a pull request artifact says its comparison was made with the page, and the --html page that it was made in the browser', async ({
  page: tab,
}) => {
  await tab.goto(pathToFileURL(artifact).href)
  expect(await comparatorSentence(tab)).toMatch(
    /^Compared when this page was made, with the default comparator \(sha256:[0-9a-f]+…\), and checked here against both extractions\.$/u,
  )
  await tab.goto(pathToFileURL(page).href)
  expect(await comparatorSentence(tab)).toMatch(/^Compared in this browser with the default comparator \(sha256:[0-9a-f]+…\)\.$/u)
})

test('a pull request artifact holds no comparator and names none but the one its comparison records', () => {
  const data = /<script type="application\/json" id="projections-export">([^<]+)<\/script>/u.exec(readFileSync(artifact, 'utf8'))?.[1]
  const {engine} = object(data ?? '{}')
  expect(Object.keys(typeof engine === 'object' && engine !== null ? engine : {})).toEqual(['script'])
})

test('a pull request artifact of a comparison its definition never made is refused', async ({page: tab}) => {
  // The definition uses the default comparator; the comparison says a built-in comparator made it.
  const altered = join(root, 'altered.artifact.html')
  writeFileSync(
    altered,
    withDocument(readFileSync(artifact, 'utf8'), document => {
      document.comparator = {id: 'api-compatibility', digest: `sha256:${'0'.repeat(64)}`}
    }),
  )
  await tab.goto(pathToFileURL(altered).href)
  await expect(tab.locator('.pi-error')).toContainText(
    'The comparison names api-compatibility, but its definition uses the default comparator',
    {timeout: 30_000},
  )
  await expect(tab.locator('iframe.ph-frame')).toHaveCount(0)
  // The loading indicator gives way to the refusal rather than covering it.
  await expect(tab.locator('.projections-loading')).toHaveCount(0)
  await expect(tab.locator('.pi-error')).toBeVisible()
})

test.describe('a pull request artifact of a projection with a custom comparator', () => {
  let custom: string

  test.beforeAll(() => {
    // The same projection, with a comparator file that its definition names; both sides are raw extractor output, which
    // the working tree's definition normalizes, so they carry it.
    const repository = join(root, 'custom')
    mkdirSync(join(repository, '.github/projections/deps'), {recursive: true})
    mkdirSync(join(repository, 'tools'), {recursive: true})
    writeFileSync(
      join(repository, 'tools/deps.comparator.yaml'),
      'format: projections.comparator\nversion: 0\ndescription: Dependencies, compared as the default comparator compares them.\n',
    )
    writeFileSync(
      join(repository, '.github/projections/deps/projection.json'),
      JSON.stringify({
        id: 'deps',
        title: 'Dependencies',
        extractor: {command: ['node', 'extract.mjs']},
        renderer: 'dependencies',
        comparator: 'tools/deps.comparator.yaml',
      }),
    )
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=Export', '-c', 'user.email=export@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
        cwd: repository,
        stdio: 'pipe',
      })
    git('init', '-q', '--initial-branch=main')
    git('commit', '-q', '--allow-empty', '-m', 'Start')
    custom = join(root, 'custom.artifact.html')
    const compared = spawnSync(
      cli,
      [
        'compare',
        '--before-extraction',
        join(fixtures, 'npm-workspace-v1.json'),
        '--after-extraction',
        join(fixtures, 'npm-workspace-v2.json'),
        '-p',
        'deps',
        '--json',
        '--pr-artifact',
        custom,
      ],
      {cwd: repository, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024},
    )
    if (compared.status !== 0) throw new Error(`projections compare --pr-artifact failed: ${compared.stderr}`)
    expect(JSON.parse(compared.stdout)).toMatchObject({comparator: {id: 'tools/deps.comparator.yaml'}})
  })

  test('it presents the comparison its comparator file made, and says which comparator made it', async ({page: tab}) => {
    await tab.goto(pathToFileURL(custom).href)
    expect(await comparatorSentence(tab)).toMatch(
      /^Compared when this page was made, with the custom comparator tools\/deps\.comparator\.yaml \(sha256:[0-9a-f]+…\), and checked here against both extractions\.$/u,
    )
    await expect(tab.locator('.ph-comparator')).toHaveAttribute('data-comparator', 'tools/deps.comparator.yaml')
  })

  test('it refuses a comparison that names another comparator than its definition does', async ({page: tab}) => {
    const altered = join(root, 'custom-altered.artifact.html')
    writeFileSync(
      altered,
      withDocument(readFileSync(custom, 'utf8'), document => {
        // The default comparator's: what the page would have named had it substituted one.
        document.comparator = {id: 'default', digest: `sha256:${'0'.repeat(64)}`}
      }),
    )
    await tab.goto(pathToFileURL(altered).href)
    await expect(tab.locator('.pi-error')).toContainText(
      'The comparison names default, but its definition uses the comparator tools/deps.comparator.yaml',
      {timeout: 30_000},
    )
    await expect(tab.locator('iframe.ph-frame')).toHaveCount(0)
  })
})

test("a pull request artifact's renderer shares the page script's fonts, and its frame has them as GitHub previews it", async ({
  page: tab,
}) => {
  const html = readFileSync(artifact, 'utf8')
  // The renderer document names the fonts rather than holding a second copy.
  const data = object(/<script type="application\/json" id="projections-export">([^<]+)<\/script>/u.exec(html)?.[1] ?? '{}')
  const renderers = object(JSON.stringify(data.renderers))
  const documents = Object.values(object(JSON.stringify(renderers.documents))).map(packed =>
    gunzipSync(Buffer.from(String(packed), 'base64')).toString('utf8'),
  )
  expect(documents.length).toBeGreaterThan(0)
  for (const document of documents) {
    expect(document).toContain('projections-font:')
    expect(document).not.toContain('data:font/woff2')
  }
  // In GitHub's preview frame, the renderer's frame has them back, and draws with them.
  await openInPreview(tab, html)
  const frame = tab.locator('iframe.ph-frame').first()
  await expect(frame).toHaveAttribute('srcdoc', /data:font\/woff2/u, {timeout: 30_000})
  await expect(frame).not.toHaveAttribute('srcdoc', /projections-font:/u)
  const renderer = frame.contentFrame()
  await expect(renderer.locator('[data-entity-id^="package:"]').first()).toBeVisible({timeout: 30_000})
  // A sandboxed frame keeps its document to itself: ask it, in its own context, which faces it loaded.
  const drawing = await (await frame.elementHandle()).contentFrame()
  if (!drawing) throw new Error('no renderer frame')
  await expect
    .poll(() =>
      drawing.evaluate(() => [...document.fonts].some(face => face.family.includes('Projector Sans') && face.status === 'loaded')),
    )
    .toBe(true)
})

test.describe('an --html page with a theme', () => {
  /** A seed in both color modes, each told apart by its surface and text, with a family every browser has. */
  const seed = {
    light: {background: '#f7f6f3', text: '#2f2e2b', muted: '#75736d', border: '#e4e2dd', accent: '#c96442', sans: 'Georgia, serif'},
    dark: {background: '#1f1e1c', text: '#ecebe7', border: '#3a3935', accent: '#d97757', sans: 'Georgia, serif'},
  }
  let seeded: string

  test.beforeAll(() => {
    seeded = join(root, 'seeded.html')
    const written = spawnSync(
      cli,
      [
        'compare',
        '--before-extraction',
        join(fixtures, 'npm-workspace-v1.json'),
        '--after-extraction',
        join(fixtures, 'npm-workspace-v2.json'),
        '-p',
        'deps',
        '--html',
        seeded,
        '--theme',
        JSON.stringify(seed),
      ],
      {cwd: join(root, 'repo'), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024},
    )
    if (written.status !== 0) throw new Error(`projections compare --html --theme failed: ${written.stderr}`)
  })

  /** The page's surface, its text color and its family, as its chrome draws them, once the renderer has drawn. */
  async function drawn(tab: Page) {
    await expect(tab.locator('iframe.ph-frame').first().contentFrame().locator('[data-entity-id^="package:"]').first()).toBeVisible({
      timeout: 30_000,
    })
    return tab.evaluate(() => {
      const style = getComputedStyle(document.querySelector('.pj-root') ?? document.body)
      return {
        themed: document.documentElement.classList.contains('pi-app-theme'),
        background: style.backgroundColor,
        text: style.getPropertyValue('--pj-foreground').trim(),
        family: style.getPropertyValue('--pj-font-family').trim(),
      }
    })
  }

  /** The renderer frame's own surface: the seed reaches the stage, not only the chrome around it. */
  const stage = (tab: Page) =>
    tab
      .locator('iframe.ph-frame')
      .first()
      .contentFrame()
      .locator('body')
      .evaluate(body => getComputedStyle(body).backgroundColor)

  test("it takes the seed written into it in the reader's color mode, on its chrome and its renderer's stage", async ({page: tab}) => {
    const errors: string[] = []
    tab.on('pageerror', error => errors.push(error.message))
    await tab.emulateMedia({colorScheme: 'dark'})
    await tab.goto(pathToFileURL(seeded).href)
    expect(await drawn(tab)).toEqual({themed: true, background: 'rgb(31, 30, 28)', text: '#ecebe7', family: 'Georgia, serif'})
    await expect.poll(() => stage(tab)).toBe('rgb(31, 30, 28)')
    // The reader's preference still chooses the mode, and the seed colors it too.
    await tab.emulateMedia({colorScheme: 'light'})
    await expect.poll(async () => (await drawn(tab)).background).toBe('rgb(247, 246, 243)')
    expect((await drawn(tab)).text).toBe('#2f2e2b')
    await expect.poll(() => stage(tab)).toBe('rgb(247, 246, 243)')
    expect(errors).toEqual([])
  })

  test("a theme in its URL overrides the written one, mode by mode, and one that isn't valid is ignored", async ({page: tab}) => {
    const linked = {dark: {background: '#000000', text: '#f5f5f5', accent: '#346bf1'}}
    await tab.emulateMedia({colorScheme: 'dark'})
    await tab.goto(`${pathToFileURL(seeded).href}?theme=${encodeURIComponent(JSON.stringify(linked))}`)
    const linkedLook = await drawn(tab)
    expect(linkedLook).toMatchObject({background: 'rgb(0, 0, 0)', text: '#f5f5f5'})
    // The URL's seed replaces the written one in its mode whole: its family is the page's own again.
    expect(linkedLook.family).not.toBe(seed.dark.sans)
    // The mode the URL's seed leaves out keeps the written seed's.
    await tab.emulateMedia({colorScheme: 'light'})
    await expect.poll(async () => (await drawn(tab)).background).toBe('rgb(247, 246, 243)')
    await tab.goto(`${pathToFileURL(seeded).href}?theme=${encodeURIComponent('{"dark": {"background": "url(x)"}}')}`)
    await tab.emulateMedia({colorScheme: 'dark'})
    await expect.poll(async () => (await drawn(tab)).background).toBe('rgb(31, 30, 28)')
    // A built-in theme's name covers both modes: GitHub's dark default background, `bgColor-default`, over the seed's.
    await tab.goto(`${pathToFileURL(seeded).href}?theme=github`)
    await expect.poll(async () => (await drawn(tab)).background).toBe('rgb(13, 17, 23)')
    await tab.emulateMedia({colorScheme: 'light'})
    await expect.poll(async () => (await drawn(tab)).background).toBe('rgb(255, 255, 255)')
  })

  test("a framing page's theme message overrides the seed's color mode and colors, keeping its families", async ({page: tab}) => {
    const embedder = `<!doctype html><html><body style="margin:0">
<iframe id="artifact" sandbox="allow-scripts" src="https://artifact.test/page.html?theme=${encodeURIComponent(JSON.stringify({light: {background: '#eef6ff'}}))}" style="width:1000px;height:700px;border:0"></iframe>
</body></html>`
    await tab.route('https://embedder.test/**', route => route.fulfill({contentType: 'text/html; charset=utf-8', body: embedder}))
    await tab.route(/^https:\/\/artifact\.test\/page\.html/u, route =>
      route.fulfill({contentType: 'text/html; charset=utf-8', body: readFileSync(seeded, 'utf8')}),
    )
    await tab.emulateMedia({colorScheme: 'light'})
    await tab.goto('https://embedder.test/')
    const framed = tab.frameLocator('#artifact')
    await expect(framed.locator('iframe.ph-frame').first().contentFrame().locator('[data-entity-id^="package:"]').first()).toBeVisible({
      timeout: 30_000,
    })
    const frame = tab.frames().find(candidate => candidate.url().startsWith('https://artifact.test/'))
    if (!frame) throw new Error('The artifact frame is missing')
    const look = () =>
      frame.evaluate(() => {
        const style = getComputedStyle(document.querySelector('.pj-root') ?? document.body)
        return {background: style.backgroundColor, seedFamily: style.getPropertyValue('--pj-font-family').trim() === 'Georgia, serif'}
      })
    // The URL's light seed, over the written one.
    await expect.poll(look).toEqual({background: 'rgb(238, 246, 255)', seedFamily: false})
    const send = (message: Record<string, unknown>) =>
      tab.evaluate(
        posted => document.querySelector('iframe')?.contentWindow?.postMessage({protocol: 'projections-embed', version: 1, ...posted}, '*'),
        message,
      )
    await send({type: 'hello'})
    // A color mode alone: the page shows that mode, in the seed's colors for it.
    await send({type: 'theme', colorMode: 'dark'})
    await expect.poll(look).toEqual({background: 'rgb(31, 30, 28)', seedFamily: true})
    // Colors too: they replace the seed's in that mode, and its families stay.
    await send({type: 'theme', colorMode: 'dark', tokens: {'bgColor-default': '#102030', 'fgColor-default': '#e0e8f0'}})
    await expect.poll(look).toEqual({background: 'rgb(16, 32, 48)', seedFamily: true})
  })
})
