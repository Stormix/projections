import {expect, test, type Page} from '@playwright/test'
import {build} from 'vite'
import {fileURLToPath} from 'node:url'
import {defaultThemeTokens} from '@githubnext/projections-renderer-sdk/protocol'

/**
 * A change's status, its icon alone (`ChangeGlyph`) or with its words (`ChangeStatus`), passes the host's spacing check
 * (`styles`) at every type size a renderer sets it in: its icon sits a fifth of its type size from its words, a gap
 * beside text, which has no hard edge for the check to hold to whole pixels. Spacing between hard edges still is.
 */
const kit = fileURLToPath(new URL('../', import.meta.url))
const probeScript = fileURLToPath(new URL('../../testing/dist/probe.js', import.meta.url))

let statusHtml: Promise<string> | undefined
/** The status spacing page: the kit's styles and the default light theme's tokens, and its script bundled. */
function statusPage() {
  statusHtml ??= (async () => {
    const built = await build({
      root: kit,
      configFile: false,
      logLevel: 'warn',
      define: {'process.env.NODE_ENV': '"production"'},
      build: {
        write: false,
        minify: true,
        cssCodeSplit: false,
        lib: {entry: 'browser/status-spacing-page.ts', formats: ['iife'], name: 'statusSpacingPage', fileName: () => 'statuses.js'},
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
  return statusHtml
}

interface Styles {
  tokens: {spaces: number[]}
  elements: {element: string; spacing: Record<string, number>}[]
}

/** The probe's style measurement (`styles`) of the page, as the spacing check reads it. */
const styles = (target: Page) =>
  target.evaluate(
    () =>
      new Promise<Styles>((resolve, reject) => {
        const channel = new MessageChannel()
        channel.port1.addEventListener('message', ({data}: MessageEvent<{id: number; result?: Styles; error?: string}>) => {
          if (data.id !== 1) return
          if (data.error) reject(new Error(data.error))
          else resolve(data.result ?? {tokens: {spaces: []}, elements: []})
        })
        channel.port1.start()
        window.postMessage({projectionsProbe: 0, type: 'connect'}, '*', [channel.port2])
        channel.port1.postMessage({id: 1, call: 'styles'})
      }),
  )

/** Each measured element's spacing off the check's scale (none, a 1–2px hairline, or a space token, each to half a pixel). */
function offScale({tokens, elements}: Styles, of: (element: string) => boolean): string[] {
  const scale = [0, 1, 2, ...tokens.spaces]
  return elements
    .filter(element => of(element.element))
    .flatMap(element =>
      Object.entries(element.spacing)
        .filter(([, value]) => !scale.some(step => Math.abs(Math.abs(value) - step) <= 0.5))
        .map(([property, value]) => `${element.element} ${property} ${value}px`),
    )
}

for (const size of ['xs', 'sm', 'md', 'lg', 'xl']) {
  test(`a change's status passes the spacing check at type size ${size}`, async ({page: target}) => {
    await target.setContent(await statusPage())
    await target.addScriptTag({path: probeScript})
    // `ChangeStatus` at the size too, not its own xs, so its icon-and-words part is measured there as well.
    await target.evaluate(shown => globalThis.showStatuses(shown, true), size)
    await target.evaluate(() => document.fonts.ready)
    const measured = await styles(target)
    expect(measured.elements.filter(element => element.element.includes('pk-status-part')).length).toBeGreaterThan(5)
    expect(offScale(measured, element => element.includes('pk-status'))).toEqual([])
  })
}

/** Spacing a fraction of a pixel off the scale, at 14px (0.2em is 2.8px): beside text, and between hard edges. */
const spacings = `<!doctype html><html><head><style>
:root { --projections-space-1: 4px; --projections-space-2: 8px; }
body { font: 14px sans-serif; }
.boxed { display: inline-block; width: 16px; height: 16px; border: 1px solid #000; }
.pseudo-box { position: relative; display: inline-block; padding: 0.2em; }
.pseudo-box::before { content: ''; position: absolute; inset: 0; border: 1px solid #000; }
</style></head><body>
<div class="icon-words" style="display: flex; gap: 0.2em"><svg width="12" height="12"><circle cx="6" cy="6" r="5"></circle></svg><span>Added</span></div>
<div class="words-words" style="display: inline-flex; gap: 0.2em"><span>Arrange</span><span>submenu</span></div>
<span class="padded-words" style="padding: 0 0.2em">Arrange</span>
<span class="shadowed-words" style="padding: 0 0.2em; box-shadow: 0 0 0 1px transparent">Arrange</span>
<span class="outlined-words" style="display: inline-block; padding: 0.2em; outline: 1px solid #000">Arrange</span>
<span class="pseudo-box">Arrange</span>
<div class="hidden-words" style="margin-top: 2.75px"><span style="visibility: hidden">Arrange</span></div>
<div class="boxes" style="display: flex; gap: 0.2em"><span class="boxed"></span><span class="boxed"></span></div>
<div class="padded-box" style="border: 1px solid #000; padding: 0.2em">Arrange</div>
<div class="boxed"></div><div class="spacer" style="margin-top: 2.75px"></div><div class="boxed"></div>
<span style="display: inline-block; background: #ddd"><span class="trimmed-label" style="display: inline-block; line-height: 16px; min-height: 22px; padding: 3px 0; text-box-trim: trim-both; text-box-edge: cap alphabetic">Arrange</span></span>
</body></html>`

test('the spacing check lets spacing beside text off whole pixels, and holds spacing between hard edges to them', async ({
  page: target,
}) => {
  await target.setContent(spacings)
  await target.addScriptTag({path: probeScript})
  const measured = await styles(target)
  const of = (name: string) => offScale(measured, element => element.includes(`.${name}`))
  // Text has no hard edge: an icon beside its words, words beside words, words in a box that paints nothing.
  expect.soft([...of('icon-words'), ...of('words-words'), ...of('padded-words')]).toEqual([])
  // A shadow it can't see draws no edge.
  expect.soft(of('shadowed-words')).toEqual([])
  // Two bordered boxes 2.8px apart, a bordered box's 2.8px padding, an empty spacer's 2.75px margin between two boxes,
  // and a trimmed label's 3px inset, which sizes the pill around it, still fail. (Margins are in 64ths of a pixel, as
  // WebKit lays them out, so both engines read them alike.)
  expect.soft(of('boxes')).toEqual(['div.boxes row-gap 2.8px', 'div.boxes column-gap 2.8px'])
  expect.soft(of('padded-box')).toEqual(['top', 'right', 'bottom', 'left'].map(side => `div.padded-box padding-${side} 2.8px`))
  expect.soft(of('spacer')).toEqual(['div.spacer margin-top 2.75px'])
  // An outline, or a border drawn by a ::before, is a hard edge; text hidden with visibility isn't text.
  const sides = (name: string, element: string) =>
    ['top', 'right', 'bottom', 'left'].map(side => `${element}.${name} padding-${side} 2.8px`)
  expect.soft(of('outlined-words')).toEqual(sides('outlined-words', 'span'))
  expect.soft(of('pseudo-box')).toEqual(sides('pseudo-box', 'span'))
  expect.soft(of('hidden-words')).toEqual(['div.hidden-words margin-top 2.75px'])
  expect.soft(of('trimmed-label')).toEqual(['span.trimmed-label padding-top 3px', 'span.trimmed-label padding-bottom 3px'])
})

/** Themes for the group meta test: the default, and one whose band gap (`space-3`) isn't three of its `space-1`. */
const metaThemes = [
  {name: 'the default theme', css: ''},
  {name: 'a theme with an 11px space-3', css: ':root { --projections-space-3: 11px; }'},
]

for (const theme of metaThemes) {
  test(`a group's meta starts under its title's text on the space scale, past the subject's icon or not, in ${theme.name}`, async ({
    page: target,
  }) => {
    await target.setContent(await statusPage())
    if (theme.css) await target.addStyleTag({content: theme.css})
    await target.addScriptTag({path: probeScript})
    await target.evaluate(() => globalThis.showGroupMeta())
    await target.evaluate(() => document.fonts.ready)
    const measured = await styles(target)
    expect(measured.elements.filter(element => element.element.includes('pk-group-meta')).length).toBeGreaterThan(2)
    expect(offScale(measured, element => element.includes('pk-group'))).toEqual([])
    // Each line of the meta starts where the title's text does, a wrapped line included.
    const starts = await target.evaluate(() =>
      [...document.querySelectorAll('.pk-group-header')].map(header => {
        const label = header.querySelector('.pk-group-label')
        const meta = header.querySelector('.pk-group-meta')
        if (!label || !meta) return undefined
        // Where each line of its text starts: its leftmost box. A box within half a line of a line's top (an icon beside
        // its words) is on that line.
        const lineStarts = (element: Element) => {
          const range = document.createRange()
          range.selectNodeContents(element)
          const half = Number.parseFloat(getComputedStyle(element).lineHeight) / 2
          const lines: {top: number; left: number}[] = []
          for (const rect of range.getClientRects()) {
            if (rect.width === 0) continue
            const line = lines.find(({top}) => Math.abs(top - rect.top) < half)
            if (line) line.left = Math.min(line.left, rect.left)
            else lines.push({top: rect.top, left: rect.left})
          }
          return lines.map(({left}) => left)
        }
        return {title: lineStarts(label)[0], meta: lineStarts(meta)}
      }),
    )
    const aligned = (start: (typeof starts)[number]) => {
      if (start?.title === undefined) return false
      const {title, meta} = start
      return meta.every(left => Math.abs(left - title) < 0.5)
    }
    expect(starts.every(aligned), JSON.stringify(starts)).toBe(true)
    expect(starts[1]?.meta.length, 'the long meta wraps').toBeGreaterThan(1)
  })
}
