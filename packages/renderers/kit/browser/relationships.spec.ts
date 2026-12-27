import {expect, test, type Page} from '@playwright/test'
import {build} from 'vite'
import {fileURLToPath} from 'node:url'
import {defaultThemeTokens} from '@githubnext/projections-renderer-sdk/protocol'

/**
 * A `RelationshipItem` whose content runs to several lines (a flag's name and type, its usage, its status) keeps room
 * between its lines and its tint's edge, measured by the region-insets check's own probe; one-line items keep their
 * height. One holding a value change (`ValueChange`) shows both values whole, on one line or stacked, and one named by
 * a long identifier shows all of it, measured by the clipping and label-centring checks' probe. One whose label is
 * code (`font="code"`) breaks its text only between words, as an `Identifier` does, measured by the text-breaks check's
 * probe. One holding its status on its line (`ChangeStatus`) keeps its height as the status fades out and back.
 */
const kit = fileURLToPath(new URL('../', import.meta.url))
const probeScript = fileURLToPath(new URL('../../testing/dist/probe.js', import.meta.url))

const pages = new Map<'light' | 'dark', Promise<string>>()
/** The relationship page: the kit's styles and a default theme's tokens (light unless asked), and `relationship-page.ts` bundled. */
function relationshipPage(colorMode: 'light' | 'dark' = 'light') {
  const page =
    pages.get(colorMode) ??
    (async () => {
      const built = await build({
        root: kit,
        configFile: false,
        logLevel: 'warn',
        define: {'process.env.NODE_ENV': '"production"'},
        build: {
          write: false,
          minify: true,
          cssCodeSplit: false,
          lib: {entry: 'browser/relationship-page.ts', formats: ['iife'], name: 'relationshipPage', fileName: () => 'relationships.js'},
        },
      })
      const chunks = (Array.isArray(built) ? built : [built]).flatMap(result => ('output' in result ? result.output : []))
      const script = chunks.flatMap(chunk => (chunk.type === 'chunk' ? [chunk.code] : [])).join('\n')
      const css = chunks
        .flatMap(chunk => (chunk.type === 'asset' && chunk.fileName.endsWith('.css') ? [String(chunk.source)] : []))
        .join('\n')
      const variables = Object.entries(defaultThemeTokens(colorMode))
        .map(([name, value]) => `--projections-${name}: ${value};`)
        .join('\n')
      return `<!doctype html><html data-color-mode="${colorMode}"><head><style>:root{${variables}} body{color-scheme:${colorMode}} ${css}</style></head><body><div id="root"></div><script>${script.replaceAll('</script', '<\\/script')}</script></body></html>`
    })()
  pages.set(colorMode, page)
  return page
}

for (const width of [1280, 390]) {
  test(`a relationship of several lines keeps room from its tint's edge, and one of one line its height (${width}px)`, async ({
    page: target,
  }) => {
    await target.setViewportSize({width, height: 600})
    await target.setContent(await relationshipPage())
    await target.addScriptTag({path: probeScript})
    await target.evaluate(() => globalThis.showRelationships(1))
    await target.evaluate(() => document.fonts.ready)
    // The probe answers its parent: a top-level page is its own.
    const insets = () =>
      target.evaluate(
        () =>
          new Promise<unknown>((resolve, reject) => {
            const channel = new MessageChannel()
            channel.port1.addEventListener('message', ({data}: MessageEvent<{id: number; result?: unknown; error?: string}>) => {
              if (data.id !== 1) return
              if (data.error) reject(new Error(data.error))
              else resolve(data.result)
            })
            channel.port1.start()
            window.postMessage({projectionsProbe: 0, type: 'connect'}, '*', [channel.port2])
            channel.port1.postMessage({id: 1, call: 'insets'})
          }),
      )
    // With the one-line padding the kit had, the probe finds the added flag's lines against its tint's left edge.
    const buttons = target.locator('.pk-relationship > button')
    await buttons.evaluateAll(each => {
      for (const button of each) if (button instanceof HTMLElement) button.style.padding = '0 var(--projections-space-1)'
    })
    expect(await insets()).toEqual([
      expect.objectContaining({element: expect.stringContaining('--attach'), side: 'left'}),
      expect.objectContaining({element: expect.stringContaining('--label'), side: 'left'}),
    ])
    // Lines set tighter than their font, their boxes overlapping, are still lines of their own.
    await buttons.evaluateAll(each => {
      for (const button of each) if (button instanceof HTMLElement) button.style.lineHeight = '0.8'
    })
    expect(await insets()).toEqual(
      expect.arrayContaining([expect.objectContaining({element: expect.stringContaining('--attach'), side: 'left'})]),
    )
    // Drawn at a fiftieth of its size, as a renderer fitting a large drawing does, its lines are still lines.
    await buttons.evaluateAll(each => {
      for (const button of each) if (button instanceof HTMLElement) button.style.lineHeight = ''
    })
    await target.locator('.pk-entity-card').evaluate(card => {
      if (card instanceof HTMLElement) card.style.cssText = 'transform: scale(0.02); transform-origin: 0 0'
    })
    expect(await insets()).toEqual(
      expect.arrayContaining([expect.objectContaining({element: expect.stringContaining('--attach'), side: 'left'})]),
    )
    expect(await insets()).toEqual(
      expect.arrayContaining([expect.objectContaining({element: expect.stringContaining('--attach'), side: 'left'})]),
    )
    await buttons.evaluateAll(each => {
      for (const button of each) button.removeAttribute('style')
    })
    await target.locator('.pk-entity-card').evaluate(card => card.removeAttribute('style'))
    // A region of one line in two sizes, on one baseline, set close to its edge: one line, not checked.
    await target.locator('.pk').evaluate(root => {
      const region = document.createElement('div')
      region.setAttribute('data-change', 'modified')
      region.style.cssText = 'width:200px;padding:0 3px;background:#eef;box-shadow:inset 0 0 0 1px #446'
      region.innerHTML = '<span style="font-size:32px">Big</span> <span style="font-size:11px">small</span>'
      root.append(region)
    })
    expect(await insets()).toEqual([])
    // One-line relationships keep the height of their line.
    const heights = await target
      .locator('.pk-relationship:is([data-entity-id="--body"], [data-entity-id="--web"])')
      .evaluateAll(items => items.map(item => item.getBoundingClientRect().height))
    const lineHeight = await target
      .locator('.pk-relationship')
      .first()
      .evaluate(item => Number.parseFloat(getComputedStyle(item).lineHeight))
    for (const height of heights) expect(height).toBeLessThanOrEqual(lineHeight + 2)
  })
}

/** What the checks' probe answers to `call` on a top-level page, its own parent. */
const probe = (target: Page, call: string) =>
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

for (const width of [1280, 390]) {
  test(`a relationship holding a value change shows both values whole, on one line or stacked (${width}px)`, async ({page: target}) => {
    await target.setViewportSize({width, height: 900})
    await target.setContent(await relationshipPage())
    await target.addScriptTag({path: probeScript})
    for (const emphasis of [1, 0]) {
      await target.evaluate(shown => globalThis.showRelationships(shown, true), emphasis)
      await target.evaluate(() => document.fonts.ready)
      // Nothing cut off: neither the new value after the arrow nor the stacked pills' lines.
      expect(await probe(target, 'clipping'), `emphasis ${emphasis}`).toEqual([])
      expect(await probe(target, 'labels'), `emphasis ${emphasis}`).toEqual([])
      // Each pill sets its own lines, none drawn over another: a pill's label is at least a line tall per line.
      const pills = await target.locator('.pk-relationship .pk-change-pill > .pk-label').evaluateAll(labels =>
        labels.map(label => ({
          height: label.getBoundingClientRect().height,
          lines: label.getClientRects().length,
          line: Number.parseFloat(getComputedStyle(label).lineHeight),
        })),
      )
      expect(pills).toHaveLength(4)
      for (const pill of pills) expect(pill.line).toBeGreaterThan(0)
      for (const pill of pills) expect(pill.height).toBeGreaterThanOrEqual(pill.line - 1)
    }
  })
}

for (const width of [0, 200, 160]) {
  test(`a relationship labelled as code breaks its text only between words (${width ? `${width}px card` : 'full width'})`, async ({
    page: target,
  }) => {
    await target.setViewportSize({width: 1280, height: 1200})
    await target.setContent(await relationshipPage())
    await target.addScriptTag({path: probeScript})
    await target.evaluate(() => globalThis.showRelationships(1, true))
    if (width) {
      await target.locator('.pk-entity-card').evaluate((card, shown) => {
        if (card instanceof HTMLElement) card.style.width = `${shown}px`
      }, width)
    }
    await target.evaluate(() => document.fonts.ready)
    await expect(target.locator('[data-entity-id="transition"]')).toBeVisible()
    expect(await probe(target, 'textBreaks')).toEqual([])
    expect(await probe(target, 'clipping')).toEqual([])
  })
}

for (const colorMode of ['light', 'dark'] as const) {
  for (const width of [1280, 390]) {
    test(`a route held to one line is cut as a dense row, its whole route in its tooltip (${colorMode}, ${width}px)`, async ({
      page: target,
    }) => {
      await target.setViewportSize({width, height: 900})
      await target.setContent(await relationshipPage(colorMode))
      await target.addScriptTag({path: probeScript})
      await target.evaluate(() => globalThis.showRoutes())
      await target.evaluate(() => document.fonts.ready)
      // Each long path stays on its one line, cut short with an ellipsis, as `HttpRoute` promises.
      const paths = await target.locator('.pk-relationship .pk-http-path').evaluateAll(each =>
        each.map(path => ({
          text: path.textContent,
          cut: path.scrollWidth > path.clientWidth + 0.5,
          lines: path.getClientRects().length,
          title: path.closest('.pk-http-route')?.getAttribute('title'),
        })),
      )
      expect(paths).toHaveLength(6)
      expect(paths.filter(path => path.cut).length).toBeGreaterThanOrEqual(4)
      for (const path of paths) {
        expect(path.lines, path.text).toBe(1)
        expect(path.title, path.text).toContain(path.text)
      }
      // The wrap-before-cut check passes it by: a dense row's one-line cut, its whole route findable in its title.
      expect(await probe(target, 'textCuts')).toEqual([])
      expect(await probe(target, 'clipping')).toEqual([])
    })
  }
}

test('a relationship holding its status keeps its height whether the status shows or not, one part or two', async ({page: target}) => {
  await target.setContent(await relationshipPage())
  const heights = async (emphasis: number, renamed: boolean, volatile = false) => {
    await target.evaluate(([shown, twice, varied]) => globalThis.showRelationships(shown, true, twice, varied), [
      emphasis,
      renamed,
      volatile,
    ] as const)
    await target.evaluate(() => document.fonts.ready)
    return target
      .locator('.pk-relationship[data-entity-id^="option-"]')
      .evaluateAll(items => items.map(item => item.getBoundingClientRect().height))
  }
  for (const renamed of [false, true]) {
    const shown = await heights(1, renamed)
    expect(shown).toHaveLength(2)
    await expect(target.locator('[data-entity-id="option-added"] .pk-status-text')).toBeVisible()
    // Renamed too, the status is one icon and one string (`Renamed and added`), which wraps between its words and makes
    // the row taller.
    if (renamed) {
      const status = target.locator('[data-entity-id="option-added"]')
      await expect(status.locator('[data-icon]')).toHaveCount(1)
      const lines = await status.locator('.pk-status-part .pk-label').evaluate(label => {
        const range = document.createRange()
        range.selectNodeContents(label)
        return new Set([...range.getClientRects()].map(box => Math.round(box.top))).size
      })
      expect(lines).toBeGreaterThan(1)
    }
    // Faded out, as with highlighting off or at an endpoint, the status is laid out unseen, so the row keeps its height.
    expect(await heights(0, renamed), `renamed: ${renamed}`).toEqual(shown)
    await expect(target.locator('[data-entity-id="option-added"] .pk-status-text')).toBeHidden()
  }
  // One part beside the volatile marker, which wraps under it: laid out unseen together, so the row keeps its height.
  const marked = await heights(1, false, true)
  await expect(target.locator('[data-entity-id="option-modified"] [data-varied="beyond"]')).toBeVisible()
  expect(await heights(0, false, true), 'volatile').toEqual(marked)
})
