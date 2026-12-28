import {expect, test, type FrameLocator} from '@playwright/test'
import {languageColor, languageNamed} from '@githubnext/projections-renderer-sdk/languages'
import {defaultThemeTokens} from '@githubnext/projections-renderer-sdk/protocol'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {mutedPaint} from '../src/accent.js'
import {Circles, type Drawn} from '../src/circles.js'
import {visibleFill} from '../src/ring.js'
import {openStage, type EntitySample} from '@githubnext/projections-renderer-testing/playwright'
import {harnessInspector, openRenderer, samples} from '@githubnext/projections-renderer-harness/playwright'
import {weightedFiles} from '../../kit/browser/fixtures.js'
import {measureFrame, type FrameMeasurement} from '../../kit/browser/invariants/frame.js'
import {scrubFailures} from '../../kit/browser/invariants/scrub.js'
import {scrubSuite, selectionSuite} from '../../kit/browser/suite.js'

scrubSuite([weightedFiles()])
selectionSuite(weightedFiles(), 'b')

const radius = (frame: FrameLocator, id: string) =>
  frame.locator(`.fp-node[data-entity-id="${id}"] .fp-surface`).evaluate(circle => Number(circle.getAttribute('r')))

test('circle areas follow weights at both endpoints', async ({page}) => {
  const {before, after} = weightedFiles()
  const renderer = await openRenderer(page, {renderer: 'file-packing', before, after, progress: 0})
  expect(((await radius(renderer.frame, 'c')) / (await radius(renderer.frame, 'b'))) ** 2).toBeCloseTo(1.5, 5)
  await renderer.seek(1)
  expect(((await radius(renderer.frame, 'b')) / (await radius(renderer.frame, 'c'))) ** 2).toBeCloseTo(35 / 15, 5)
})

test('names are drawn in the code font, folders included', async ({page}) => {
  const renderer = await openStage(page, harnessInspector(), {scenario: 'file-packing/sample-app', progress: 1})
  const {count, proportional} = await renderer.measure<{count: number; proportional: string[]}>('identifiers')
  expect(count).toBeGreaterThan(3)
  expect(proportional).toEqual([])
  const fonts = await renderer.frame.locator('.pk').evaluate(root => ({
    name: getComputedStyle(root.querySelector('.fp-label')!).fontFamily,
    folder: getComputedStyle(root.querySelector('.fp-folder-label')!).fontFamily,
  }))
  expect(fonts.folder).toBe(fonts.name)
})

test('files are colored by type, consistently from before to after, with the legend drawn by the host', async ({page}) => {
  const renderer = await openStage(page, harnessInspector(), {scenario: 'file-packing/sample-app', progress: 0})
  const fill = (id: string) =>
    renderer.frame.locator(`[data-entity-id="${id}"] .fp-surface`).evaluate(circle => getComputedStyle(circle).fill)
  const before = {ts: await fill('file:src/api/client.ts'), css: await fill('file:src/styles/app.css')}
  expect(before.ts).not.toBe(before.css)
  await renderer.seek(1)
  expect(await fill('file:src/api/types.ts')).toBe(before.ts)
  expect(await fill('file:src/search/rank.ts')).toBe(before.ts)
  const {legend} = await renderer.state()
  expect(legend?.title).toBe('Languages and file types, sized by bytes')
  const typescript = languageColor(languageNamed('TypeScript')!, 'light')!
  expect(legend?.items.find(item => item.label === 'TypeScript')).toEqual({label: 'TypeScript', color: typescript, shape: 'circle'})
  // The circle is that color muted into the folder surface (`mutedPaint`); the legend keeps the full color.
  const muted = mutedPaint(typescript, defaultThemeTokens('light'))?.fill ?? ''
  const [r, g, b] = [1, 3, 5].map(index => Number.parseInt(muted.slice(index, index + 2), 16))
  expect(before.ts).toBe(`rgb(${r}, ${g}, ${b})`)
})

test('hovering a circle shows its path, size and how its size changed', async ({page}) => {
  const renderer = await openStage(page, harnessInspector(), {scenario: 'file-packing/sample-app', progress: 1})
  await renderer.frame.locator('[data-entity-id="file:src/api/client.ts"]').hover()
  const tooltip = renderer.frame.locator('.fp-tooltip')
  await expect(tooltip).toContainText('src/api/client.ts')
  await expect(tooltip).toContainText('4.8 KB')
  await expect(tooltip).toContainText('+2.5 KB (was 2.4 KB)')
  // Another pane's hover shows the same details once the pointer leaves.
  await page.mouse.move(0, 0)
  await renderer.hover('file:src/search/rank.ts')
  await expect(tooltip).toContainText('Added')
})

test('the root holding everything is not selectable: empty space clears, and focus starts at the top level', async ({page}) => {
  const renderer = await openStage(page, harnessInspector(), {scenario: 'file-packing/sample-app', progress: 1})
  await renderer.measure('settle')
  // The root is the stage itself, not an item: nothing stands for it, so nothing draws a ring around the whole stage.
  await expect(renderer.frame.locator('[data-entity-id="directory:."]')).toHaveCount(0)
  await renderer.frame.locator('[data-entity-id="file:README.md"]').click()
  await expect.poll(async () => (await renderer.state()).selection).toBe('file:README.md')
  const stage = await renderer.frame.locator('.fp-packing').boundingBox()
  if (!stage) throw new Error('The packing has no box.')
  // A point of the stage that no circle covers.
  const empty = await renderer.frame.locator('.fp-packing').evaluate(svg => {
    const box = svg.getBoundingClientRect()
    for (let y = box.top + 2; y < box.bottom; y += 8) {
      for (let x = box.left + 2; x < box.right; x += 8) {
        const hit = document.elementFromPoint(x, y)
        if (hit && svg.contains(hit) && !hit.closest('[data-entity-id]')) return {x: x - box.left, y: y - box.top}
      }
    }
    return undefined
  })
  if (!empty) throw new Error('The stage has no empty space.')
  await page.mouse.click(stage.x + empty.x, stage.y + empty.y)
  await expect.poll(async () => (await renderer.state()).selection).toBeNull()
  // The first item keyboard focus reaches is a circle on the stage, not something around it.
  await renderer.frame.locator('body').evaluate(body => body.focus())
  await page.keyboard.press('Tab')
  const first = renderer.frame.locator(':focus')
  await expect(first).toHaveClass(/\bfp-node\b/u)
  await expect(first).toHaveAttribute('data-ground', 'stage')
  await expect(first).toHaveAttribute('data-entity-id', /^(?!directory:\.$)/u)
})

test('depth and folder controls collapse and hide folders', async ({page}) => {
  const renderer = await openStage(page, harnessInspector(), {scenario: 'file-packing/sample-app', progress: 1})
  const {controls} = await renderer.state()
  expect(controls.map(control => control.id)).toEqual([
    'maxDepth',
    'measure',
    'hideDependencies',
    'hideLockfiles',
    'show.docs',
    'show.public',
    'show.src',
    'show.test',
  ])
  await renderer.setOptions({maxDepth: 1})
  await expect(renderer.frame.locator('[data-entity-id="file:src/main.ts"]')).toHaveCount(0)
  await expect(renderer.frame.locator('.fp-file[data-entity-id="directory:src"]')).toHaveCount(1)
  await renderer.setOptions({'show.src': false, hideLockfiles: true})
  await expect(renderer.frame.locator('[data-entity-id="directory:src"]')).toHaveCount(0)
  await expect(renderer.frame.locator('[data-entity-id="file:package-lock.json"]')).toHaveCount(0)
  await expect(renderer.frame.locator('[data-entity-id="file:README.md"]')).toHaveCount(1)
})

test('the diff keeps removed files where they were and marks every change', async ({page}) => {
  // Wide enough for the status lines this names: a phone's smaller circles state them as glyphs.
  await page.setViewportSize({width: 1280, height: 800})
  const renderer = await openStage(page, harnessInspector(), {scenario: 'file-packing/sample-app', comparisonMode: 'diff'})
  const removed = renderer.frame.locator('[data-entity-id="file:src/vendor/moment.js"]')
  await expect(removed).toHaveAttribute('aria-label', /Removed/u)
  await expect(removed.locator('.fp-emphasis.removed')).toHaveCount(1)
  await expect(renderer.frame.locator('[data-entity-id="file:src/search/rank.ts"] .fp-emphasis.added')).toHaveCount(1)
  // A modified file's status line names how its size changed, in place of `Modified`: old → new where that fits, else
  // the difference alone.
  const status = (id: string) => renderer.frame.locator(`.fp-labels [data-label-for="${id}"] .fp-status`)
  await expect(status('file:src/api/client.ts')).toHaveText(/2\.4 KB → 4\.8 KB/u)
  await expect(status('file:README.md')).toHaveText(/\+340 B/u)
  await expect(renderer.frame.locator('.fp-labels .fp-status', {hasText: 'Modified'})).toHaveCount(0)
  // Words that state the change draw no icon; a word (`Removed`) follows its change's bare icon, never a text glyph.
  await expect(status('file:src/api/client.ts').locator('.pk-svg-icon')).toHaveCount(0)
  const removedStatus = status('file:src/vendor/moment.js')
  await expect(removedStatus.locator('.pk-status-part.removed .pk-svg-icon[data-icon="removed"][data-icon-variant="bare"]')).toHaveCount(1)
  await expect(removedStatus.locator('text')).toHaveText('Removed')
  // A circle too small for its line shows its icon alone, never a glyph in text.
  await expect(renderer.frame.locator('.fp-labels .fp-glyph text')).toHaveCount(0)
  // Every status icon is the bare mark, never encircled.
  const variants = await renderer.frame
    .locator('.fp-labels .pk-svg-icon')
    .evaluateAll(icons => [...new Set(icons.map(icon => icon.getAttribute('data-icon-variant')))])
  expect(variants).toEqual(['bare'])
})

// The skill's frame review, as a regression: 2% steps through this repository's own tree there and back, every
// painted frame free of partly overlapping circles, with endpoints undecorated.
test('this repository’s tree scrubs without collisions in either direction', async ({page}) => {
  test.setTimeout(240_000)
  const renderer = await openStage(page, harnessInspector(), {scenario: 'file-packing/opensource-tree', progress: 0})
  const frames: FrameMeasurement[] = []
  await renderer.scrub(samples(50, {roundTrip: true}), async () => {
    frames.push(await renderer.frame.locator('.pk').evaluate(measureFrame))
  })
  expect(scrubFailures(frames)).toEqual([])
  const ends = frames.filter(frame => frame.progress === 0 || frame.progress === 1)
  expect(ends.every(frame => frame.decorated.length === 0)).toBe(true)
  expect(frames.some(frame => frame.decorated.length > 0)).toBe(true)
})

// Hover must stay as cheap as in other renderers: another pane's hover and the pointer only mark the entity and show
// the tooltip, without recomputing the frame or the labels or redrawing the circles (see the performance marks).
test('hover never recomputes the layout, the labels or the circles', async ({page}) => {
  const renderer = await openStage(page, harnessInspector(), {scenario: 'file-packing/opensource-tree', progress: 1})
  const marks = () =>
    renderer.frame
      .locator('body')
      .evaluate(() =>
        Object.fromEntries(['layout', 'labels', 'draw'].map(name => [name, performance.getEntriesByName(`file-packing:${name}`).length])),
      )
  await renderer.measure('settle')
  const settled = await marks()
  expect(settled.layout).toBeGreaterThan(0)
  const id = 'file:README.md'
  await renderer.hover(id)
  await expect(renderer.frame.locator(`[data-entity-id="${id}"][data-projections-hovered]`)).toHaveCount(1)
  await expect(renderer.frame.locator('.fp-tooltip')).toContainText('README.md')
  await renderer.hover(null)
  await renderer.frame.locator(`[data-entity-id="${id}"]`).hover()
  await expect(renderer.frame.locator('.fp-tooltip')).toContainText('README.md')
  await page.mouse.move(1, 1)
  await expect(renderer.frame.locator('.fp-tooltip')).toHaveCount(0)
  expect(await marks()).toEqual(settled)
})

test("a settings map takes the definition's kind colors and nouns, draws flags and names every group", async ({page}) => {
  const renderer = await openStage(page, harnessInspector(), {scenario: 'file-packing/settings-map', progress: 1})
  const {legend, summary} = await renderer.state()
  expect(legend?.title).toBe('Kinds, with flags as dots, sized by weight')
  expect(legend?.items.find(item => item.label === 'secret')).toEqual({label: 'secret', token: 'chart-11', shape: 'circle'})
  expect(legend?.items.find(item => item.label === 'pre-release')).toEqual({label: 'pre-release', token: 'chart-15', shape: 'circle'})
  const nouns = Object.fromEntries((summary ?? []).flatMap(item => ('kind' in item ? [[item.kind, item.noun?.plural]] : [])))
  // The definition names `secret`; the kinds it names no noun for are written as written by the host.
  expect(nouns).toMatchObject({secret: 'secret keys', hidden: undefined, 'not-patchable': undefined, 'pre-release': undefined})
  // A secret, hidden key carries a hidden dot in the hidden kind's color, and says so.
  const key = renderer.frame.locator('[data-entity-id="setting:providers.atlas.credentialsFile"]')
  await expect(key).toHaveAttribute('aria-label', /flagged hidden/u)
  const fill = (selector: string) =>
    renderer.frame
      .locator(selector)
      .first()
      .evaluate(circle => getComputedStyle(circle).fill)
  // The dot takes the hidden kind's full color, as its legend swatch does (circles are filled with it muted).
  const hidden = legend?.items.find(item => item.label === 'hidden')
  const token = hidden && 'token' in hidden ? hidden.token : undefined
  expect(token).toBeDefined()
  const tokenFill = await renderer.frame.locator('svg.fp-packing').evaluate((svg, name) => {
    const probe = document.createElementNS('http://www.w3.org/2000/svg', 'circle')
    probe.style.fill = `var(--projections-${name})`
    svg.append(probe)
    const color = getComputedStyle(probe).fill
    probe.remove()
    return color
  }, token)
  expect(await fill('[data-entity-id="setting:providers.atlas.credentialsFile"] .fp-flag[data-flag="hidden"]')).toBe(tokenFill)
  // Crowded or long, every group keeps a name: abbreviated, or along the bottom of its outline.
  for (const width of [1000, 640]) {
    await renderer.setWidth(width)
    await renderer.measure('settle')
    const unnamed = await renderer.frame.locator('.fp-folder').evaluateAll(folders =>
      folders
        .filter(folder => Number(folder.querySelector('.fp-surface')?.getAttribute('r')) >= 24)
        .map(folder => folder.getAttribute('data-entity-id'))
        .filter(id => !document.querySelector(`.fp-labels [data-label-for="${CSS.escape(id ?? '')}"] .fp-folder-label`)),
    )
    expect(unnamed, `at ${width} px`).toEqual([])
  }
})

test("a file's name, drawn in the label layer apart from its circle, gives its circle its category's ink", async ({page}) => {
  const stage = await openStage(page, harnessInspector(), {scenario: 'file-packing/sample-app', progress: 1})
  await stage.measure('settle')
  const sampled = await stage.measure<EntitySample[]>('samples')
  const named = await stage.frame
    .locator('.fp-labels text[data-projections-category-of]')
    .evaluateAll(parts => parts.map(part => part.getAttribute('data-projections-category-of') ?? ''))
  expect(named.length).toBeGreaterThan(0)
  for (const id of named) {
    const sample = sampled.find(candidate => candidate.key === id)
    expect(
      Object.keys(sample?.categories ?? {}).some(key => key.endsWith('::text')),
      id,
    ).toBe(true)
  }
})

/**
 * Which of `references` each pixel of an RGBA image is, by its RGB: one it is within `tolerance` of, else `blend` (an
 * anti-aliased edge between two of them).
 */
function paintOf(data: Uint8ClampedArray, width: number, references: Readonly<Record<string, readonly number[]>>, tolerance: number) {
  return (x: number, y: number) => {
    const at = (y * width + x) * 4
    const pixel = [data[at] ?? 0, data[at + 1] ?? 0, data[at + 2] ?? 0]
    const near = Object.entries(references).find(
      ([, reference]) => Math.hypot(...reference.map((value, index) => value - (pixel[index] ?? 0))) <= tolerance,
    )
    return near?.[0] ?? 'blend'
  }
}

test("a small changed file's ring never touches its fill: a pixel of ground parts them at r = 5 and 7", async ({browser}) => {
  // The real `Circles` at radii 5 and 7, drawn into the renderer's own page (its CSS and theme) at 4 device pixels per
  // CSS pixel, so the 1 px of ground the ring keeps from the fill is 4 pixels wide. The fill is a probe blue, far from
  // any blend of a ring and the ground, so a pixel of fill is told from a ring's anti-aliased edge.
  const scale = 4
  const statuses = ['modified', 'added'] as const
  const probe = '#0000ff'
  const spots = statuses.flatMap((status, row) => [5, 7].map((r, index) => ({status, r, x: 12 + index * 24, y: 12 + row * 24})))
  const drawn: Drawn[] = spots.map(({status, r, x, y}) => {
    const id = `ring-${status}-${r}`
    const entity = {id, kind: 'file', label: id}
    const row = {id, status, ...(status === 'added' ? {} : {before: entity}), after: entity}
    return {
      circle: {id, x, y, r, depth: 1, filled: true, value: r * r, category: 'ts', row, opacity: 1, local: 1},
      id,
      row,
      r,
      emphasis: 1,
      changed: true,
      paint: probe,
      folder: false,
      select: () => undefined,
      label: id,
      text: undefined,
      status: undefined,
      labelY: 0,
      statusY: 0,
      arc: 'top',
      flags: [],
      removedGhost: false,
      ground: 'stage',
      holdsChanges: false,
      changes: [],
      ink: 'text',
      muted: {fill: probe, ink: {color: '#000000', ratio: 1, shifted: false}},
      statusOnFill: false,
      iconSize: undefined,
    }
  })
  const circles = renderToStaticMarkup(createElement(Circles, {drawn, selectedId: null, arcIds: new Map(), font: 12}))
  const context = await browser.newContext({deviceScaleFactor: scale, viewport: {width: 1320, height: 900}})
  try {
    const page = await context.newPage()
    const stage = await openStage(page, harnessInspector(), {scenario: 'file-packing/sample-app', width: 1280, progress: 1})
    await stage.measure('settle')
    const colors = await stage.frame
      .locator('svg.fp-packing')
      .first()
      .evaluate((host, drawing: string) => {
        const overlay = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
        overlay.setAttribute('class', host.getAttribute('class') ?? '')
        overlay.setAttribute('id', 'ring-pixels')
        overlay.setAttribute('width', '48')
        overlay.setAttribute('height', '48')
        overlay.style.cssText = 'position: fixed; left: 0; top: 0; z-index: 99999'
        overlay.innerHTML = drawing
        // Beside the real drawing, so it takes the renderer's own custom properties.
        ;(host.parentElement ?? document.body).append(overlay)
        const paint = (selector: string, property: 'fill' | 'stroke') => {
          const element = overlay.querySelector(selector)
          return element ? getComputedStyle(element)[property] : ''
        }
        const ground = paint('.fp-gap', 'stroke')
        // Opaque, so nothing drawn under it shows through: the ground the circles stand on.
        overlay.style.background = ground
        return {
          fill: paint('.fp-surface', 'fill'),
          ground,
          modified: paint('.fp-emphasis[data-change-hue="modified"]', 'stroke'),
          added: paint('.fp-emphasis[data-change-hue="added"]', 'stroke'),
        }
      }, circles)
    const shot = await stage.frame.locator('#ring-pixels').screenshot({animations: 'disabled'})
    const pixels = await page.evaluate(async png => {
      const image = new Image()
      image.src = `data:image/png;base64,${png}`
      await image.decode()
      const canvas = new OffscreenCanvas(image.width, image.height)
      const drawing = canvas.getContext('2d')
      drawing?.drawImage(image, 0, 0)
      const read = drawing?.getImageData(0, 0, image.width, image.height)
      return {data: [...(read?.data ?? [])], width: image.width}
    }, shot.toString('base64'))
    const rgb = (color: string) => (color.match(/\d+/gu) ?? []).slice(0, 3).map(Number)
    // No pixel of the ring may have a pixel of the fill within 2 device pixels: with a 1 px gap of ground they are 4 apart,
    // the anti-aliased edges either side of it aside; a ring on the fill leaves at most one blended pixel between them.
    const touching = spots.flatMap(({status, r, x, y}) => {
      const kind = paintOf(Uint8ClampedArray.from(pixels.data), pixels.width, {fill: rgb(colors.fill), ring: rgb(colors[status])}, 24)
      const reach = Math.ceil((r + 1) * scale)
      const [cx, cy] = [Math.round(x * scale), Math.round(y * scale)]
      const found: string[] = []
      for (let py = cy - reach; py <= cy + reach; py++) {
        for (let px = cx - reach; px <= cx + reach; px++) {
          if (kind(px, py) !== 'ring') continue
          const near = [-2, -1, 0, 1, 2]
          const beside = near.flatMap(dy => near.map(dx => kind(px + dx, py + dy)))
          if (beside.includes('fill')) found.push(`${status} r=${r} at (${px - cx}, ${py - cy})`)
        }
      }
      return found
    })
    expect(new Set([colors.fill, colors.ground, colors.modified, colors.added]).size, JSON.stringify(colors)).toBe(4)
    expect(touching).toEqual([])
  } finally {
    await context.close()
  }
})

test("a file's icon alone lies on its uncovered fill, and a folder's status clear of everything inside it, at every size", async ({
  page,
}) => {
  test.setTimeout(120_000)
  const crossing: string[] = []
  const small = new Set<string>()
  for (const scenario of ['file-packing/sample-app', 'file-packing/opensource-tree']) {
    const stage = await openStage(page, harnessInspector(), {scenario, progress: 1, comparisonMode: 'diff'})
    for (const width of [390, 1280]) {
      await stage.setWidth(width)
      await stage.measure('settle')
      const measured = await stage.frame.locator('.pk').evaluate(root => {
        const disc = (node: Element) => {
          const surface = node.querySelector(':scope > .fp-surface')
          const box = surface?.getBoundingClientRect()
          const r = Number(surface?.getAttribute('r'))
          const gap = node.querySelector(':scope > .fp-gap')
          return {
            id: node.getAttribute('data-entity-id') ?? '',
            folder: node.classList.contains('fp-folder'),
            x: (box?.left ?? 0) + (box?.width ?? 0) / 2,
            y: (box?.top ?? 0) + (box?.height ?? 0) / 2,
            radius: (box?.width ?? 0) / 2,
            r,
            // Where the fill shows, drawn: the inner edge of its gap of ground.
            gapInner: gap ? Number(gap.getAttribute('r')) - Number(gap.getAttribute('stroke-width')) / 2 : undefined,
          }
        }
        const nodes = [...root.querySelectorAll('.fp-node')].map(disc)
        // A file's icon alone (`.fp-glyph`), and a folder's status, line or icon.
        const icons = [...root.querySelectorAll('.fp-labels [data-label-for] .pk-svg-icon rect')]
          .filter(rect => {
            const id = rect.closest('[data-label-for]')?.getAttribute('data-label-for') ?? ''
            return rect.closest('.fp-glyph') !== null || root.querySelector(`.fp-folder[data-entity-id="${CSS.escape(id)}"]`) !== null
          })
          .map(rect => {
            const box = rect.getBoundingClientRect()
            return {
              id: rect.closest('[data-label-for]')?.getAttribute('data-label-for') ?? '',
              box: {left: box.left, right: box.right, top: box.top, bottom: box.bottom},
            }
          })
        return {nodes, icons}
      })
      const byId = new Map(measured.nodes.map(node => [node.id, node]))
      for (const node of measured.nodes) {
        if (!node.folder && node.radius >= 5 && node.radius <= 12) small.add(`${scenario}@${width}:${node.id}`)
      }
      for (const {id, box} of measured.icons) {
        const node = byId.get(id)
        if (!node) continue
        const where = `${scenario} at ${width} px: ${id}`
        const corners = [
          [box.left, box.top],
          [box.right, box.top],
          [box.left, box.bottom],
          [box.right, box.bottom],
        ] as const
        if (!node.folder) {
          // Drawn scale, CSS px per layout unit, and the fill its ring and gap leave (a removed file's, which has no gap, as laid out).
          const scale = node.radius / node.r
          const fill = (node.gapInner ?? visibleFill(node.r, {folder: false, changed: true})) * scale
          const out = Math.max(...corners.map(([x, y]) => Math.hypot(x - node.x, y - node.y))) - fill
          if (out > 0.5) crossing.push(`${where} (r ${node.radius.toFixed(1)}): its icon reaches ${out.toFixed(1)} px past its fill`)
          continue
        }
        for (const other of measured.nodes) {
          if (other === node || Math.hypot(other.x - node.x, other.y - node.y) + other.radius > node.radius + 0.5) continue
          const x = Math.min(Math.max(other.x, box.left), box.right),
            y = Math.min(Math.max(other.y, box.top), box.bottom)
          if (Math.hypot(other.x - x, other.y - y) < other.radius - 0.5) {
            crossing.push(`${where}: its folder's icon is drawn over ${other.id}`)
          }
        }
      }
    }
  }
  expect(small.size, 'files drawn at r 5 to 12 px').toBeGreaterThan(0)
  expect(crossing).toEqual([])
})

/**
 * A file's icon alone is centered on its circle by its glyph's own ink, not its icon cell: the ink's box, read from the
 * glyph image the icon masks with, centered on the circle across, and on an unnamed file, where the icon is all it
 * shows, down too. Within a tenth of a pixel: an icon set on whole units, as the kit sets one by default, sits about
 * half a pixel up and left. At several widths, so the packing's scale and every circle's place vary.
 */
/**
 * A file's icon alone never crosses its change ring: its whole box lies on the fill the ring and its gap leave, shrunk to
 * fit (from the label size down to the kit's smallest icon) where the whole icon doesn't, and it is drawn in its label's
 * ink there, never its change's hue, a removed file's fading ghost's included. In every scenario, at several widths.
 */
test("a file's icon alone lies inside its ring, in its label's ink, shrunk to fit", async ({page}) => {
  test.setTimeout(180_000)
  const problems: string[] = []
  const sizes = new Set<number>()
  let icons = 0
  for (const scenario of [
    'file-packing/sample-app',
    'file-packing/sample-app-lines',
    'file-packing/settings-map',
    'file-packing/opensource-tree',
  ]) {
    const stage = await openStage(page, harnessInspector(), {scenario, progress: 1, comparisonMode: 'diff'})
    for (const width of [320, 390, 800, 1280]) {
      await stage.setWidth(width)
      await stage.measure('settle')
      const measured = await stage.frame.locator('.pk').evaluate(root => {
        const hues = new Set(
          ['--green', '--red', '--amber', '--violet'].map(variable => {
            const probe = document.createElementNS('http://www.w3.org/2000/svg', 'g')
            probe.style.setProperty('fill', `var(${variable})`)
            root.querySelector('svg')?.append(probe)
            const fill = getComputedStyle(probe).fill
            probe.remove()
            return fill
          }),
        )
        return [...root.querySelectorAll('.fp-labels > :not([data-folder]) .fp-glyph')].flatMap(glyph => {
          const id = glyph.closest('[data-label-for]')?.getAttribute('data-label-for') ?? ''
          const node = root.querySelector(`.fp-node[data-entity-id="${CSS.escape(id)}"]:not(.fp-folder)`)
          const surface = node?.querySelector(':scope > .fp-surface')
          const ring = node?.querySelector(':scope > .fp-emphasis')
          const gap = node?.querySelector(':scope > .fp-gap')
          const rect = glyph.querySelector('.pk-svg-icon rect')
          const part = glyph.querySelector('.pk-status-part')
          if (!surface || !ring || !rect || !part) return []
          const circle = surface.getBoundingClientRect()
          const [cx, cy] = [circle.left + circle.width / 2, circle.top + circle.height / 2]
          const scale = circle.width / 2 / Number(surface.getAttribute('r'))
          const ringInner = (Number(ring.getAttribute('r')) - Number.parseFloat(getComputedStyle(ring).strokeWidth) / 2) * scale
          const fill = gap ? (Number(gap.getAttribute('r')) - Number(gap.getAttribute('stroke-width')) / 2) * scale : ringInner
          const box = rect.getBoundingClientRect()
          const reach = Math.max(
            ...[
              [box.left, box.top],
              [box.right, box.top],
              [box.left, box.bottom],
              [box.right, box.bottom],
            ].map(([x, y]) => Math.hypot((x ?? 0) - cx, (y ?? 0) - cy)),
          )
          const painted = getComputedStyle(part).fill
          return [{id, reach, fill, ringInner, size: box.width / scale, painted, ink: getComputedStyle(glyph).fill, hue: hues.has(painted)}]
        })
      })
      for (const icon of measured) {
        icons++
        sizes.add(Math.round(icon.size * 4) / 4)
        const where = `${scenario} at ${width} px: ${icon.id}`
        if (icon.reach > icon.ringInner + 0.05) {
          problems.push(`${where}: its icon crosses its ring by ${(icon.reach - icon.ringInner).toFixed(2)} px`)
        } else if (icon.reach > icon.fill + 0.05) {
          problems.push(`${where}: its icon reaches ${(icon.reach - icon.fill).toFixed(2)} px past its fill`)
        }
        if (icon.hue || icon.painted !== icon.ink) {
          problems.push(`${where}: its icon is painted ${icon.painted}, not its label's ink ${icon.ink}`)
        }
      }
    }
  }
  expect(problems).toEqual([])
  expect(icons, 'icons drawn alone').toBeGreaterThan(10)
  expect(
    [...sizes].some(size => size < 11),
    `some icon shrunk to fit (sizes drawn: ${[...sizes].join(', ')})`,
  ).toBe(true)
})

test("a file's icon alone is centered on its circle by its glyph's ink, at every size", async ({page}) => {
  test.setTimeout(120_000)
  // CSS px.
  const centered = 0.1
  const off: string[] = []
  const measured = new Set<string>()
  for (const scenario of ['file-packing/sample-app', 'file-packing/sample-app-lines', 'file-packing/settings-map']) {
    const stage = await openStage(page, harnessInspector(), {scenario, progress: 1, comparisonMode: 'diff'})
    for (const width of [320, 390, 800, 1280]) {
      await stage.setWidth(width)
      await stage.measure('settle')
      const icons = await stage.frame.locator('.pk').evaluate(async root => {
        // The box a glyph image's ink takes in a square `side` pixels wide, as fractions of the square.
        const inkBox = async (href: string) => {
          const side = 512
          const image = new Image()
          image.src = href
          await image.decode()
          const canvas = document.createElement('canvas')
          canvas.width = side
          canvas.height = side
          const context = canvas.getContext('2d')
          if (!context) throw new Error('no 2D canvas to read the glyph from')
          context.drawImage(image, 0, 0, side, side)
          const {data} = context.getImageData(0, 0, side, side)
          let [left, top, right, bottom] = [side, side, -1, -1]
          for (let y = 0; y < side; y++) {
            for (let x = 0; x < side; x++) {
              if ((data[(y * side + x) * 4 + 3] ?? 0) < 128) continue
              left = Math.min(left, x)
              right = Math.max(right, x + 1)
              top = Math.min(top, y)
              bottom = Math.max(bottom, y + 1)
            }
          }
          return {left: left / side, right: right / side, top: top / side, bottom: bottom / side}
        }
        const found = []
        for (const rect of root.querySelectorAll('.fp-labels .fp-glyph .pk-svg-icon rect')) {
          const label = rect.closest('[data-label-for]')
          const id = label?.getAttribute('data-label-for') ?? ''
          const node = root.querySelector(`.fp-node[data-entity-id="${CSS.escape(id)}"]:not(.fp-folder) > .fp-surface`)
          const mask = /url\(#([^)]+)\)/u.exec(rect.getAttribute('mask') ?? '')?.[1]
          const images = mask ? [...(document.getElementById(mask)?.querySelectorAll('image') ?? [])] : []
          const glyph = images.at(-1)?.getAttribute('href')
          if (!node || !glyph) continue
          const cell = rect.getBoundingClientRect()
          const ink = await inkBox(glyph)
          const circle = node.getBoundingClientRect()
          found.push({
            id,
            named: label?.querySelector('.fp-label') !== null,
            dx: cell.left + ((ink.left + ink.right) / 2) * cell.width - (circle.left + circle.width / 2),
            dy: cell.top + ((ink.top + ink.bottom) / 2) * cell.height - (circle.top + circle.height / 2),
            radius: circle.width / 2,
          })
        }
        return found
      })
      for (const {id, named, dx, dy, radius: drawn} of icons) {
        measured.add(`${scenario}:${id}`)
        const where = `${scenario} at ${width} px: ${id} (r ${drawn.toFixed(1)})`
        if (Math.abs(dx) > centered) off.push(`${where}: its icon's ink is ${dx.toFixed(2)} px off center across`)
        if (!named && Math.abs(dy) > centered) off.push(`${where}: its icon's ink is ${dy.toFixed(2)} px off center down`)
      }
    }
  }
  expect(measured.size, 'files drawn with their icon alone').toBeGreaterThan(3)
  expect(off).toEqual([])
})

test("a settings map's change marks, flags' included, are never a filled badge", async ({page}) => {
  const stage = await openStage(page, harnessInspector(), {scenario: 'file-packing/settings-map', progress: 1, comparisonMode: 'diff'})
  // Its circles are small: where one has room on its fill for its icon, the icon is bare.
  for (const width of [390, 1280]) {
    await stage.setWidth(width)
    await stage.measure('settle')
    const variants = await stage.frame
      .locator('.fp-labels .pk-svg-icon')
      .evaluateAll(nodes => nodes.map(node => node.getAttribute('data-icon-variant')))
    expect(
      variants.filter(variant => variant !== 'bare'),
      `at ${width} px`,
    ).toEqual([])
  }
})
