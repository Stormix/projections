// The embedding bridge (docs/contracts/embedding-bridge.md): a page on one origin frames an exported page from another
// in a `sandbox="allow-scripts"` iframe, and comments on it over postMessage only: hello → ready and selection,
// annotations drawn as markers, focus, a theme, and anchor statuses with digests.
import {test, expect, type Frame, type Page} from '@playwright/test'
import {execFileSync, spawnSync} from 'node:child_process'
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'

const cli = process.env.PROJECTIONS_CLI ?? 'projections'
const fixtures = resolve(import.meta.dirname, '../../renderers/graph/fixtures')
const demo = resolve(import.meta.dirname, '../../../examples/embedding/embedder.html')
let root: string
const pages: Record<'html' | 'artifact', string> = {html: '', artifact: ''}

test.beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'projections-embedding-'))
  const repository = join(root, 'repo')
  mkdirSync(join(repository, '.github/projections/deps'), {recursive: true})
  writeFileSync(
    join(repository, '.github/projections/deps/projection.json'),
    JSON.stringify({id: 'deps', title: 'Dependencies', extractor: {command: ['node', 'extract.mjs']}, renderer: 'dependencies'}),
  )
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Embed', '-c', 'user.email=embed@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
      cwd: repository,
      stdio: 'pipe',
    })
  git('init', '-q', '--initial-branch=main')
  git('commit', '-q', '--allow-empty', '-m', 'Start')
  const html = join(root, 'change.html')
  const artifact = join(root, 'change.artifact.html')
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
      '--html',
      html,
      '--pr-artifact',
      artifact,
    ],
    {cwd: repository, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024},
  )
  if (compared.status !== 0) throw new Error(`projections compare --html failed: ${compared.stderr}`)
  pages.html = readFileSync(html, 'utf8')
  pages.artifact = readFileSync(artifact, 'utf8')
})

test.afterAll(() => {
  rmSync(root, {recursive: true, force: true, maxRetries: 10, retryDelay: 200})
})

/** A page on its own origin that frames the artifact from another, records what the frame sends and sends for a test. */
const embedder = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0">
<iframe id="artifact" sandbox="allow-scripts" src="https://artifact.test/page.html" style="width:1000px;height:700px;border:0"></iframe>
<script>
  const frame = document.getElementById('artifact')
  window.received = []
  addEventListener('message', event => {
    if (event.source !== frame.contentWindow) return
    window.received.push({origin: event.origin, data: event.data})
  })
</script></body></html>`

interface Received {
  origin: string
  data: {protocol: string; version: number; type: string; [field: string]: unknown}
}

const envelope = (type: string, fields: Record<string, unknown> = {}) => ({protocol: 'projections-embed', version: 1, type, ...fields})

async function serve(tab: Page, artifact: string, embedding = embedder) {
  await tab.route('https://embedder.test/**', route => route.fulfill({contentType: 'text/html; charset=utf-8', body: embedding}))
  await tab.route('https://artifact.test/page.html', route => route.fulfill({contentType: 'text/html; charset=utf-8', body: artifact}))
}

const isReceived = (value: unknown): value is Received[] => Array.isArray(value)

/** Everything the frame sent the embedder so far, in order. */
async function received(tab: Page): Promise<Received[]> {
  const all = await tab.evaluate((): unknown => Reflect.get(globalThis, 'received'))
  return isReceived(all) ? all : []
}

/** Posts `message` to the framed artifact, as the embedder would. */
const send = (tab: Page, message: unknown) =>
  tab.evaluate(posted => document.querySelector('iframe')?.contentWindow?.postMessage(posted, '*'), message)

/** The messages of `type` the frame sent so far. */
async function sent(tab: Page, type: string): Promise<Received['data'][]> {
  return (await received(tab)).filter(({data}) => data.type === type).map(({data}) => data)
}

/** The renderer frame inside the framed artifact. */
function renderer(tab: Page) {
  return tab.frameLocator('#artifact').locator('iframe.ph-frame').first().contentFrame()
}

const artifactFrame = (tab: Page): Frame => {
  const frame = tab.frames().find(candidate => candidate.url() === 'https://artifact.test/page.html')
  if (!frame) throw new Error('The artifact frame is missing')
  return frame
}

for (const kind of ['html', 'artifact'] as const) {
  test(`a sandboxed, cross-origin frame of the ${kind === 'html' ? '--html page' : 'locked-down page (srcdoc frames, an in-document engine)'} speaks the embedding bridge`, async ({
    page: tab,
  }) => {
    const errors: string[] = []
    tab.on('pageerror', error => errors.push(error.message))
    await serve(tab, pages[kind])
    await tab.goto('https://embedder.test/')
    const packages = renderer(tab).locator('[data-entity-id^="package:"]')
    await expect(packages.first()).toBeVisible({timeout: 30_000})

    // Opt-in: the artifact has said nothing, and messages that aren't the protocol's version 1, or come before a hello,
    // change nothing. Messages are taken in order, so once the hello is answered, those before it were read.
    expect(await received(tab)).toEqual([])
    await send(tab, {type: 'hello'})
    await send(tab, envelope('hello', {version: 2}))
    await send(tab, envelope('focus', {anchor: 'deps.entity.after.x'}))

    // hello → ready, then the selection (none yet), posted to this page's origin.
    await send(tab, envelope('hello'))
    await expect.poll(() => sent(tab, 'ready'), {timeout: 15_000}).toHaveLength(1)
    expect((await received(tab))[0]?.data.type).toBe('ready')
    const [ready] = await sent(tab, 'ready')
    expect(ready).toMatchObject({
      protocol: 'projections-embed',
      version: 1,
      capabilities: ['selection', 'annotations', 'focus', 'query', 'theme', 'theme-colors'],
      projection: {id: 'deps', title: 'Dependencies'},
    })
    expect(ready?.revisions).toEqual(expect.any(Object))
    await expect.poll(() => sent(tab, 'selection')).toEqual([expect.objectContaining({anchor: null, label: null, rect: null})])
    // The frame's own origin is opaque; it posts only to the page that said hello.
    expect(new Set((await received(tab)).map(({origin}) => origin))).toEqual(new Set(['null']))

    // Selecting an item reports its anchor, label and where it is drawn.
    await packages.nth(0).click()
    // The rectangle follows once the renderer reports where it draws the item.
    const rect = {x: expect.any(Number), y: expect.any(Number), width: expect.any(Number), height: expect.any(Number)}
    await expect
      .poll(async () => (await sent(tab, 'selection')).at(-1))
      .toMatchObject({anchor: expect.stringMatching(/^deps\.entity\./u), label: expect.any(String), rect})
    const first = (await sent(tab, 'selection')).at(-1)
    const anchor = String(first?.anchor)
    await packages.nth(1).click()
    await expect.poll(async () => (await sent(tab, 'selection')).at(-1)?.anchor).not.toBe(anchor)

    // Annotations are drawn as markers on the item, in their state's tone.
    await send(tab, envelope('annotations', {items: [{anchor, count: 2, state: 'open', label: '2 comments'}]}))
    const marker = renderer(tab).locator('[data-projections-annotation][data-tone="attention"]:not([hidden])').first()
    await expect(marker).toHaveText('2', {timeout: 15_000})

    // focus selects the anchor's item again and says it is there.
    await send(tab, envelope('focus', {anchor, id: 'focus-1'}))
    await expect
      .poll(() => sent(tab, 'anchorStatus'))
      .toContainEqual(expect.objectContaining({id: 'focus-1', items: [{anchor, present: true}]}))
    await expect.poll(async () => (await sent(tab, 'selection')).at(-1)?.anchor).toBe(anchor)

    // Activating the marker tells the embedder which anchors it carries.
    await marker.click()
    await expect.poll(() => sent(tab, 'annotationActivate')).toContainEqual(expect.objectContaining({anchor, anchors: [anchor]}))

    // A theme recolors the artifact from its colors; a value that isn't a color changes nothing.
    await send(tab, envelope('theme', {colorMode: 'dark', tokens: {'bgColor-default': '#123456', 'fgColor-default': '#fafafa'}}))
    const artifact = artifactFrame(tab)
    await expect
      .poll(() => artifact.evaluate(() => document.documentElement.classList.contains('pi-app-theme')), {timeout: 15_000})
      .toBe(true)
    const background = () => artifact.evaluate(() => getComputedStyle(document.querySelector('.pj-root') ?? document.body).backgroundColor)
    await expect.poll(background).toBe('rgb(18, 52, 86)')
    await send(tab, envelope('theme', {colorMode: 'light', tokens: {'bgColor-default': 'url(https://example.invalid/x.png)'}}))

    // anchorStatus says which stored anchors are still there, with the digest to compare a comment's against.
    const gone = anchor.replace(/[^.]+$/u, 'package%3Anowhere')
    await send(tab, envelope('query', {anchors: [anchor, gone, 'other.entity.after.x', 'nonsense'], id: 'query-1'}))
    await expect
      .poll(async () => (await sent(tab, 'anchorStatus')).find(message => message.id === 'query-1'))
      .toEqual(
        expect.objectContaining({
          items: [
            {anchor, present: true, digest: expect.stringMatching(/^sha256:[0-9a-f]{64}$/u)},
            {anchor: gone, present: false, reason: 'item'},
            {anchor: 'other.entity.after.x', present: false, reason: 'projection'},
            {anchor: 'nonsense', present: false, reason: 'invalid'},
          ],
        }),
      )
    // The theme sent before the query, whose value isn't a color, changed nothing.
    expect(await background()).toBe('rgb(18, 52, 86)')
    // colors, keyed as a seed's mode is, recolor it as tokens do.
    await send(tab, envelope('theme', {colorMode: 'dark', colors: {background: '#204060', text: '#fafafa'}}))
    await expect.poll(background).toBe('rgb(32, 64, 96)')
    // A color the browser wouldn't take (no `/` before the alpha) changes nothing, though a lenient reading has numbers.
    await send(tab, envelope('theme', {colorMode: 'dark', colors: {background: 'rgb(12 34 56 1)'}}))
    // The bridge handles messages in order: once the query after it is answered, the theme was handled.
    await send(tab, envelope('query', {anchors: [anchor], id: 'after-malformed'}))
    await expect.poll(async () => (await sent(tab, 'anchorStatus')).some(message => message.id === 'after-malformed')).toBe(true)
    expect(await background()).toBe('rgb(32, 64, 96)')
    expect(errors).toEqual([])
  })
}

/**
 * A shadcn-style dark palette as a host exposes it (Orca's `--orca-*` tokens), in `oklch()`, mapped onto the bridge's
 * token names. The accent is a saturated blue outside sRGB.
 */
const oklchPalette = {
  'bgColor-default': 'oklch(0.145 0 0)',
  'fgColor-default': 'oklch(0.985 0 0)',
  'fgColor-muted': 'oklch(0.708 0 0)',
  'borderColor-default': 'oklch(0.269 0 0)',
  'fgColor-accent': 'oklch(0.488 0.243 264.376)',
  'focus-outlineColor': 'oklch(0.556 0 0)',
}

test('a theme in oklch() recolors the artifact from the sRGB colors the browser resolves, never from the text sent', async ({
  page: tab,
}) => {
  await serve(tab, pages.html)
  await tab.goto('https://embedder.test/')
  await expect(renderer(tab).locator('[data-entity-id^="package:"]').first()).toBeVisible({timeout: 30_000})
  await send(tab, envelope('hello'))
  await expect.poll(() => sent(tab, 'ready'), {timeout: 15_000}).toHaveLength(1)
  await send(tab, envelope('theme', {colorMode: 'dark', tokens: oklchPalette}))
  const artifact = artifactFrame(tab)
  await expect
    .poll(() => artifact.evaluate(() => document.documentElement.classList.contains('pi-app-theme')), {timeout: 15_000})
    .toBe(true)
  const variable = (name: string) =>
    artifact.evaluate(
      property =>
        getComputedStyle(document.querySelector('.pj-root') ?? document.documentElement)
          .getPropertyValue(property)
          .trim(),
      name,
    )
  // oklch(0.145 0 0), oklch(0.985 0 0) and oklch(0.708 0 0) are the neutrals #0a0a0a, #fafafa and #a1a1a1.
  await expect
    .poll(() => artifact.evaluate(() => getComputedStyle(document.querySelector('.pj-root') ?? document.body).backgroundColor))
    .toBe('rgb(10, 10, 10)')
  expect(await variable('--pj-foreground')).toBe('#fafafa')
  expect(await variable('--pj-muted-foreground')).toBe('#a1a1a1')
  const lens = await variable('--pj-lens')
  // Only colors the artifact derived reach a style sheet: the text sent appears in none.
  const styles = await artifact.evaluate(() =>
    [
      document.documentElement.getAttribute('style') ?? '',
      ...[...document.styleSheets].flatMap(sheet => {
        try {
          return [...sheet.cssRules].map(rule => rule.cssText)
        } catch {
          return []
        }
      }),
    ].join('\n'),
  )
  expect(styles).not.toContain('0.145 0 0')
  expect(styles).not.toContain('264.376')

  // The out-of-gamut blue is mapped into sRGB as the browser maps it: the theme derives the same accent from it as from
  // the sRGB color this page's own canvas resolves it to, and another than with no accent at all. Each theme is told
  // apart by its text color (on the same stage, from which the accent is derived too), so the accent is read once drawn.
  const resolved = await tab.evaluate(value => {
    const context = document.createElement('canvas').getContext('2d')
    if (!context) return ''
    context.fillStyle = value
    context.fillRect(0, 0, 1, 1)
    const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data
    return `rgb(${r} ${g} ${b})`
  }, oklchPalette['fgColor-accent'])
  const {'fgColor-accent': _accent, ...withoutAccent} = oklchPalette
  await send(tab, envelope('theme', {colorMode: 'dark', tokens: {...withoutAccent, 'fgColor-default': '#f0f0f0'}}))
  await expect.poll(() => variable('--pj-foreground')).toBe('#f0f0f0')
  const fallback = await variable('--pj-lens')
  await send(tab, envelope('theme', {colorMode: 'dark', tokens: {...oklchPalette, 'fgColor-accent': resolved}}))
  await expect.poll(() => variable('--pj-foreground')).toBe('#fafafa')
  expect(await variable('--pj-lens')).toBe(lens)
  expect(lens).not.toBe(fallback)
})

test('the demo embedder frames an artifact, comments on the selected item and marks it', async ({page: tab}) => {
  await serve(tab, pages.html, readFileSync(demo, 'utf8'))
  await tab.route('https://embedder.test/artifact.html', route =>
    route.fulfill({contentType: 'text/html; charset=utf-8', body: pages.html}),
  )
  await tab.goto('https://embedder.test/embedder.html')
  await expect(tab.locator('#status')).toHaveText('· Dependencies', {timeout: 30_000})
  const packages = tab.frameLocator('#artifact').locator('iframe.ph-frame').first().contentFrame().locator('[data-entity-id^="package:"]')
  await packages.first().click()
  await expect(tab.locator('#add')).toBeEnabled()
  await tab.locator('#draft').fill('Why does this depend on that?')
  await tab.locator('#add').click()
  await expect(tab.locator('.thread')).toHaveCount(1)
  await expect(tab.locator('.thread')).toHaveAttribute('data-state', 'open')
  const marker = tab
    .frameLocator('#artifact')
    .locator('iframe.ph-frame')
    .first()
    .contentFrame()
    .locator('[data-projections-annotation][data-tone="attention"]:not([hidden])')
  await expect(marker.first()).toHaveText('1', {timeout: 15_000})
})
