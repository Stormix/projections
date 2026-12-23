import {expect, test, type Page} from '@playwright/test'
import {build} from 'vite'
import {fileURLToPath} from 'node:url'
import {defaultThemeTokens} from '@githubnext/projections-renderer-sdk/protocol'

/**
 * The wrap-before-truncating rule in HTML: a group's title longer than its band wraps between its words, the band
 * growing to hold it, rather than being cut on one line, and the `wrap-before-cut` measure (`textCuts`) reports a box
 * that cuts words on one line, with CSS or in script, but not one long word, status held to one line in its reserved
 * band, or a density cut (`densityCut`) that keeps its whole text in its title.
 */
const kit = fileURLToPath(new URL('../', import.meta.url))

let page: Promise<string> | undefined
function textCutPage() {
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
        lib: {entry: 'browser/text-cut-page.ts', formats: ['iife'], name: 'textCutPage', fileName: () => 'text-cuts.js'},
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

test("a group's long title wraps in its band, and only words cut on one line are reported", async ({page: target}) => {
  await target.setContent(await textCutPage())
  await target.evaluate(() => globalThis.showCuts(320))
  // The title wraps onto more lines, whole, with no ellipsis.
  expect(await target.evaluate(() => globalThis.titleLines())).toBeGreaterThan(1)
  const title = await target.locator('.pk-group-label').evaluate(element => ({
    clipped: element.scrollWidth > element.clientWidth + 0.5,
    text: element.textContent,
  }))
  expect(title.clipped).toBe(false)
  const cuts = await target.evaluate(() => globalThis.cuts())
  // Words cut with CSS, a density cut without its whole text in a title, and words cut in script are reported; one
  // long word, status in its band, a density cut with its whole text in its title, a placeholder (`{…}`) and a diff
  // card's excerpt are not. A density cut whose title doesn't hold its text is.
  expect(cuts.map(found => found.text)).toEqual([
    'Optimize the media library database',
    'Refresh upcoming and missing series',
    'Clean the cache directory',
    'Clean the transcode…',
    'Load configured implementation…',
    'Refresh…missing episodes',
  ])
})

test('a digest is never broken inside: whole on its own line where one holds it, else cut at a stable start', async ({page: target}) => {
  await target.setContent(await textCutPage())
  await target.evaluate(() => globalThis.showDigest(720))
  const wide = await target.evaluate(() => globalThis.digestBox())
  expect(wide.breaks).toBe(0)
  // Whole: its box is as wide as all its digits.
  expect(Math.abs(wide.width - wide.whole)).toBeLessThan(1)
  const widths: number[] = []
  for (const width of [320, 260]) {
    await target.evaluate(shown => globalThis.showDigest(shown), width)
    const narrow = await target.evaluate(() => globalThis.digestBox())
    expect(narrow.breaks, `${width}px`).toBe(0)
    expect(narrow.width, `${width}px`).toBeLessThan(narrow.whole)
    widths.push(narrow.width)
  }
  // The same 12 digits and its ellipsis at either width.
  const [first = 0, second = 0] = widths
  expect(Math.abs(first - second)).toBeLessThan(0.5)
})

test('the token rule: a parameter type moves to the next line whole, not broken at its hump', async ({page: target}) => {
  await target.setContent(await textCutPage())
  // Room for `function: WithInfoValidator` but not the whole parameter, as this browser's fonts draw them: the type
  // moves down whole.
  const {humps, whole} = await target.evaluate(() => globalThis.signatureWidths())
  for (const width of [Math.ceil(humps) + 4, Math.floor(whole) - 4]) {
    await target.evaluate(shown => globalThis.showSignature(shown), width)
    expect(await target.evaluate(() => globalThis.signatureLines()), `${width}px`).toEqual(['function:', 'WithInfoValidatorFunction'])
  }
  // Too narrow for the type alone, it breaks inside, at its humps, inline with the text before it: it continues the
  // line it starts on rather than filling lines of its own.
  await target.evaluate(() => globalThis.showSignature(120))
  expect((await target.evaluate(() => globalThis.signatureLines())).slice(0, 2)).toEqual(['function: With', 'InfoValidator'])
})

test("a change's old and new values may break between them, and a side's list items each: no line breaks inside a word", async ({
  page: target,
}) => {
  await target.setContent(await textCutPage())
  for (const width of [200, 320]) {
    await target.evaluate(shown => globalThis.showChange(shown), width)
    expect(await target.evaluate(() => globalThis.changeBreaks()), `${width}px`).toEqual([])
  }
})

test("a presentation-only card's wrapped label is read on its own, never run on into another card's", async ({page: target}) => {
  await target.setContent(await textCutPage())
  await target.evaluate(() => globalThis.showWrappedSummaries(true))
  expect(await target.evaluate(() => globalThis.changeBreaks())).toEqual([])
  // Lines no card holds are read as one text, so the same lines there break between `installed` and `2`.
  await target.evaluate(() => globalThis.showWrappedSummaries(false))
  expect((await target.evaluate(() => globalThis.changeBreaks())).map(found => found.text)).toEqual(['ll installed|2 more packa'])
})

test('a box cut on one line is reported by whether its first word fits it, whatever the stage zoom', async ({page: target}) => {
  await target.setContent(await textCutPage())
  for (const scale of [0.5, 1, 3]) {
    await target.evaluate(zoom => globalThis.showZoomedCuts(zoom), scale)
    expect(
      (await target.evaluate(() => globalThis.cuts())).map(found => found.text),
      `×${scale}`,
    ).toEqual(['Optimize the media library database'])
  }
})

test("a group's meta is a line of its own under its title, from the start, wrapping there and never cut, with the status on the title's line", async ({
  page: target,
}) => {
  await target.setContent(await textCutPage())
  const texts = [
    'build for production',
    'options every command accepts',
    'Scheduled task triggers',
    'start a dev server in the current directory, watching every configured root for changes',
    'late shipments',
    'tagged on main',
  ]
  for (const width of [1280, 390, 320]) {
    await target.evaluate(shown => globalThis.showMeta(shown), width)
    const boxes = await target.evaluate(() => globalThis.metaBoxes())
    expect(boxes.map(meta => meta.text)).toEqual(texts)
    for (const meta of boxes) {
      expect(meta.clipped, `${width}px: "${meta.text}" is whole`).toBe(false)
      expect(meta.height, `${width}px: "${meta.text}" is drawn`).toBeGreaterThan(0)
      expect(meta.below, `${width}px: "${meta.text}" is under its title`).toBe(true)
      // Its text starts where the title's does: at the band's inset, or past the subject's icon.
      expect(Math.abs(meta.inset), `${width}px: "${meta.text}" starts under the title's text`).toBeLessThan(1)
      // The status and any action are centred on the title's line (its lines, where it wraps), not on the band's middle.
      expect(Math.abs(meta.statusOffset), `${width}px: "${meta.text}"'s status is centred on the title`).toBeLessThan(1)
      expect(Math.abs(meta.actionsOffset), `${width}px: "${meta.text}"'s action is centred on the title`).toBeLessThan(1)
    }
    // Short meta is one line however wide the band; meta longer than the band wraps between its words.
    expect(boxes[0]?.lines, `${width}px`).toBe(1)
    if (width < 1280) expect(boxes[3]?.lines, `${width}px`).toBeGreaterThan(1)
    // A title too long for the band wraps beside its icon, never under it.
    if (width < 1280) expect(boxes[4]?.iconBeside, `${width}px`).toBe(true)
    expect(
      (await target.evaluate(() => globalThis.cuts())).map(found => found.text),
      `${width}px`,
    ).toEqual([])
  }
})

test('a value change wraps its values whole by default, never cut at a character count', async ({page: target}) => {
  await target.setContent(await textCutPage())
  for (const width of [1280, 390]) {
    await target.evaluate(shown => globalThis.showSignatureChange(shown), width)
    const pills = await target.locator('.pk-change-pill').evaluateAll(found => found.map(pill => pill.textContent))
    // Both sides whole (each pill's text after its words for assistive technology), with no ellipsis.
    expect(
      pills.map(text => text.replace(/^(?:was |, now |now )/u, '')),
      `${width}px`,
    ).toEqual([
      'function preloadCode(pathname: string): Promise<void>',
      'function preloadCode(pathname: string, options?: {signal?: AbortSignal}): Promise<void>',
    ])
    expect(
      (await target.evaluate(() => globalThis.cuts())).map(found => found.text),
      `${width}px`,
    ).toEqual([])
  }
})

test("a word cut short in a card's field keeps the card's padding: only what is drawn of it is measured", async ({page: target}) => {
  await target.setContent(await textCutPage())
  // Across widths, the hidden rest of the cut word ends at every distance from the card's edge, touching it at some.
  for (let width = 1180; width <= 1300; width += 3) {
    await target.evaluate(shown => globalThis.showCutIdentifier(shown), width)
    // The quoted segment is longer than the value's column, so it is cut.
    expect(await target.evaluate(() => globalThis.cutWords()), `${width}px`).toContain('"apiregistration.')
    // The frame-edges check's measure reads the drawn text, inset from the card's edge, not the text its box hides.
    expect(await target.evaluate(() => globalThis.unpadded()), `${width}px`).toEqual([])
  }
})

test('a change inside one long word shows where the two values differ, though the word is cut at its line', async ({page: target}) => {
  await target.setContent(await textCutPage())
  for (const [width, kind] of [
    [1280, 'value'],
    [390, 'value'],
    [1280, 'list'],
    [390, 'list'],
    [390, 'members'],
  ] as const) {
    await target.evaluate(([shown, given]) => globalThis.showLongWordChange(shown, given), [width, kind] as const)
    const [was = '', now = ''] = await target.evaluate(() => globalThis.visiblePills())
    // The two sides read differently as drawn: each shows its own last character.
    expect(was, `${width}px`).not.toEqual(now)
    expect(was.replace(/…$/u, '').endsWith('1'), `${width}px: ${was}`).toBe(true)
    expect(now.replace(/…$/u, '').endsWith('2'), `${width}px: ${now}`).toBe(true)
    expect(
      (await target.evaluate(() => globalThis.cuts())).map(found => found.text),
      `${width}px`,
    ).toEqual([])
  }
})

test('members a long word changed in, whose ends read alike, keep the start that tells them apart', async ({page: target}) => {
  await target.setContent(await textCutPage())
  for (const width of [1280, 390]) {
    await target.evaluate(shown => globalThis.showLongWordChange(shown, 'shared-endings'), width)
    const shown = await target.evaluate(() => globalThis.visiblePills())
    // Their start up to where they differ (`namea`, `nameb`), and their own ends, all drawn.
    expect(shown, `${width}px`).toEqual([
      expect.stringMatching(/^namea.*1$/u),
      expect.stringMatching(/^nameb.*1$/u),
      expect.stringMatching(/^namea.*2$/u),
      expect.stringMatching(/^nameb.*2$/u),
    ])
  }
})

test('members a long word changed in read apart as drawn, however their other words and ends differ', async ({page: target}) => {
  await target.setContent(await textCutPage())
  for (const kind of ['later-words', 'shared-suffix'] as const) {
    for (const width of [1280, 390]) {
      await target.evaluate(([shown, given]) => globalThis.showLongWordChange(shown, given), [width, kind] as const)
      const shown = await target.evaluate(() => globalThis.visiblePills())
      expect(shown, `${kind}, ${width}px`).toHaveLength(4)
      // Every pill reads apart from every other as drawn: none hides what tells it apart.
      expect(new Set(shown).size, `${kind}, ${width}px: ${shown.join(' | ')}`).toBe(4)
    }
  }
})

/** Frames of the `frame-edges` measure's edge cases (each its own class, as the measure reports a frame and side once). */
async function unpaddedIn(target: Page, markup: string) {
  await target.setContent(await textCutPage())
  return target.evaluate(html => {
    document.body.insertAdjacentHTML('beforeend', html)
    return globalThis.unpadded()
  }, markup)
}

test('frame-edges skips a line that a box inside the frame hides below its clip', async ({page: target}) => {
  const reported = await unpaddedIn(
    target,
    `<div style="width:160px;border:1px solid black"><div style="height:4px;overflow:hidden;position:relative"><span style="position:absolute;left:0;top:16px;white-space:nowrap">hidden line</span></div></div>
     <div style="width:160px;border:1px solid black">visible line</div>`,
  )
  expect(reported.map(item => item.text)).toEqual(['visible line'])
})

test('frame-edges clips text to the padding box of a box that cuts it, inside its border', async ({page: target}) => {
  const reported = await unpaddedIn(
    target,
    `<div style="width:160px;border:1px solid black"><span style="display:inline-block;box-sizing:border-box;width:100%;padding-left:8px;border-right:8px solid transparent;white-space:nowrap;overflow:hidden">com.example.identifier.that.is.much.longer.than.the.displayed.column</span></div>`,
  )
  expect(reported).toEqual([])
})

test('frame-edges still reads text a clip margin lets a box draw past its edge', async ({page: target}) => {
  await target.setContent(await textCutPage())
  test.skip(!(await target.evaluate(() => CSS.supports('overflow-clip-margin', '32px'))), 'overflow-clip-margin unsupported')
  const reported = await unpaddedIn(
    target,
    `<div style="width:280px;min-height:40px;border:1px solid black"><div style="height:4px;overflow:clip;overflow-clip-margin:32px;position:relative"><span style="position:absolute;left:0;top:8px;white-space:nowrap">visible within the margin</span></div></div>`,
  )
  expect(reported.map(({text, side}) => [text, side])).toEqual([['visible within the margin', 'left']])
})

test("frame-edges leaves a row scrolled under its frame's edge to the scroll box, which cuts nothing", async ({page: target}) => {
  // A wide table's scroll box flush with its group's sides: the row runs under the group's edge, scrolled.
  const reported = await unpaddedIn(
    target,
    `<div style="width:200px;border:1px solid black;padding-block:8px"><div style="overflow-x:auto"><div style="width:600px;padding-inline:12px;white-space:nowrap">a row of cells wider than its frame, scrolled sideways</div></div></div>`,
  )
  expect(reported).toEqual([])
})

// After @zachshallbetter's review of #960: only a scroll edge flush with the frame's lets a line run under it.
test('frame-edges exempts a line only past a scroll edge flush with its frame, not one set in from it', async ({page: target}) => {
  await target.setContent(await textCutPage())
  const measured = await target.evaluate(() => {
    const line = (name: string) => `${name} contains enough words to reach well past the edge of this scroll box`
    document.body.insertAdjacentHTML(
      'beforeend',
      `<div class="flush-frame" style="width:160px;border:1px solid black"><div class="flush-scroll" style="overflow-x:auto;white-space:nowrap">${line('scrolled')}</div></div>
       <div class="inset-frame" style="width:160px;border:1px solid black"><div class="inset-scroll" style="margin-inline:1px;overflow-x:auto;white-space:nowrap">${line('inset')}</div></div>
       <div class="start-frame" style="width:160px;border:1px solid black"><div style="overflow-x:auto;white-space:nowrap">${line('unscrolled')}</div></div>
       <div class="truncated-frame" style="width:160px;border:1px solid black"><div style="overflow:hidden;padding-left:8px;white-space:nowrap">${line('truncated')}</div></div>`,
    )
    const scrollers = [...document.querySelectorAll<HTMLElement>('.flush-scroll, .inset-scroll')]
    for (const box of scrollers) box.scrollLeft = 30
    return {
      offsets: scrollers.map(box => box.scrollLeft),
      edges: globalThis.unpadded().map(({text, side}) => [(text ?? '').split(' ')[0] ?? '', side]),
    }
  })
  expect(measured.offsets).toEqual([30, 30])
  // Scrolled flush: under the frame's edge on both sides. Set in by 1px: unpadded. Unscrolled: its start is at the edge.
  expect(measured.edges).toEqual([
    ['inset', 'left'],
    ['inset', 'right'],
    ['unscrolled', 'left'],
    ['truncated', 'right'],
  ])
})

test('frame-edges reads text a clip margin lets a box draw past its sides', async ({page: target}) => {
  await target.setContent(await textCutPage())
  test.skip(!(await target.evaluate(() => CSS.supports('overflow-clip-margin', '8px'))), 'overflow-clip-margin unsupported')
  const reported = await unpaddedIn(
    target,
    `<div class="margin-right" style="width:160px;border:1px solid black"><div style="margin-inline:8px;overflow:clip;overflow-clip-margin:8px;white-space:nowrap">a long line reaches the right frame edge</div></div>
     <div class="margin-left" style="width:160px;border:1px solid black"><div style="margin-inline:8px;overflow:clip;overflow-clip-margin:8px"><span style="position:relative;left:-24px">left frame edge</span></div></div>
     <div class="zero-margin" style="width:160px;border:1px solid black"><div style="margin-inline:8px;overflow:clip;white-space:nowrap">this long line stops short of the right frame edge</div></div>
     <div class="hidden-margin" style="width:160px;border:1px solid black"><div style="margin-inline:8px;overflow:hidden;overflow-clip-margin:8px;white-space:nowrap">this long hidden line stops short of the right frame edge</div></div>`,
  )
  expect(reported.map(({text, side}) => [text, side])).toEqual([
    ['a long line reaches the right frame edge', 'right'],
    ['left frame edge', 'left'],
  ])
})
