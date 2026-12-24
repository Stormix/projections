import {expect, test} from '@playwright/test'
import {build} from 'vite'
import {fileURLToPath} from 'node:url'
import {defaultThemeTokens} from '@githubnext/projections-renderer-sdk/protocol'
import {vanishedItems} from '../../testing/src/checks/frame/scope-departures.js'

const kit = fileURLToPath(new URL('../', import.meta.url))
const channel = 'scope-starter-channel'
const names = Array.from({length: 31}, (_, index) => `language${String(index).padStart(2, '0')}`).concat('haskell')
const graph = (revision: string) => ({
  protocolVersion: 0,
  schema: 'graph/v0',
  entities: names.flatMap(name => [
    {id: `language:${name}`, kind: 'language', label: name, data: {family: 'example', extensions: ['one', 'two', 'three']}},
    {
      id: `grammar:${name}`,
      kind: 'grammar',
      label: `${name} grammar`,
      data: {revision: name === 'haskell' ? revision : 'one', source: 'example', files: ['one', 'two']},
    },
  ]),
  relationships: names.map(name => ({
    id: `parses-with:${name}->${name}`,
    kind: 'parses-with',
    from: `language:${name}`,
    to: `grammar:${name}`,
  })),
})
const init = {
  type: 'init',
  mode: 'comparison',
  before: graph('one'),
  after: graph('two'),
  comparison: {
    protocolVersion: 0,
    changes: [
      {
        id: 'grammar:haskell',
        collection: 'entities',
        status: 'modified',
        before: ['grammar:haskell'],
        after: ['grammar:haskell'],
        correspondence: 'exact',
      },
    ],
    steps: [{changes: ['grammar:haskell']}],
  },
  projection: {id: 'scope-starter', title: 'Scope starter', renderer: 'scope-starter'},
  theme: {colorMode: 'light', tokens: defaultThemeTokens('light')},
  reducedMotion: false,
  locale: 'en-US',
}
const filter = (changesOnly: boolean) => ({type: 'filter', query: '', changesOnly, ids: null, scope: null})

declare global {
  var starterHostSends: (message: Record<string, unknown>) => void
}

let page: Promise<string> | undefined
function starterPage() {
  page ??= (async () => {
    const built = await build({
      root: kit,
      configFile: false,
      logLevel: 'warn',
      define: {'process.env.NODE_ENV': '"production"'},
      resolve: {
        alias: [
          {find: '@githubnext/projections-sdk/kit/react', replacement: fileURLToPath(new URL('../src/react.ts', import.meta.url))},
          {find: '@githubnext/projections-sdk/kit', replacement: fileURLToPath(new URL('../src/index.ts', import.meta.url))},
        ],
      },
      build: {
        write: false,
        minify: true,
        cssCodeSplit: false,
        lib: {entry: 'browser/scope-starter-page.ts', formats: ['iife'], name: 'scopeStarter', fileName: () => 'scope-starter.js'},
      },
    })
    const chunks = (Array.isArray(built) ? built : [built]).flatMap(result => ('output' in result ? result.output : []))
    const script = chunks.flatMap(chunk => (chunk.type === 'chunk' ? [chunk.code] : [])).join('\n')
    const css = chunks
      .flatMap(chunk => (chunk.type === 'asset' && chunk.fileName.endsWith('.css') ? [String(chunk.source)] : []))
      .join('\n')
    const renderer = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>${css}</style></head><body style="margin:0"><div id="root"></div><script>${script.replaceAll('</script', '<\\/script')}</script></body></html>`
    return `<!doctype html><html><body style="margin:0"><iframe id="renderer" style="border:0;width:100vw;height:100vh"></iframe><script>
      const channel = ${JSON.stringify(channel)}
      const frame = document.getElementById('renderer')
      globalThis.starterHostSends = message => frame.contentWindow.postMessage({projections: 0, channel, ...message}, '*')
      addEventListener('message', event => {
        if (event.source !== frame.contentWindow || event.data?.channel !== channel || event.data.type !== 'ready') return
        globalThis.starterHostSends(${JSON.stringify(init)})
        globalThis.starterHostSends(${JSON.stringify(filter(true))})
      })
      frame.srcdoc = ${JSON.stringify(renderer).replaceAll('</script', '<\\/script')}
    </script></body></html>`
  })()
  return page
}

test('starter subset context cards and relationships stay drawn when switching Changes to All', async ({page: host}) => {
  await host.setContent(await starterPage())
  const renderer = host.frameLocator('#renderer')
  const language = renderer.locator('[data-entity-id="language:haskell"]')
  const relationship = renderer.locator('[data-entity-id="parses-with:haskell->haskell"]')
  await expect(language).toBeVisible()
  await expect(relationship).toBeVisible()
  const frame = host.frames().find(candidate => candidate !== host.mainFrame())
  if (!frame) throw new Error('The starter renderer frame did not load')
  // Painted, and any view change played: the Changes scope at rest, as the person sees it before switching.
  await frame.evaluate(() => globalThis.settleScope())
  await frame.evaluate(() => globalThis.startScopeRecording({}))
  await host.evaluate(message => globalThis.starterHostSends(message), filter(false))
  await expect(renderer.locator('.pk[data-renderer="scope-starter"]')).not.toHaveAttribute('data-scope', 'changes')
  // Then the switch landed (no part still drawing it) and its glide played out, however long a slow browser takes
  // to draw All before the glide starts.
  await expect(renderer.locator('.pk-waiting, [aria-busy="true"]')).toHaveCount(0)
  await frame.evaluate(() => globalThis.settleScope())
  const recording = await frame.evaluate(() => globalThis.readScopeRecording())
  for (const id of ['language:haskell', 'parses-with:haskell->haskell']) {
    expect(recording.frames[0]?.items[id], `${id} is drawn before the switch`).toBeDefined()
    expect(
      recording.frames.some(drawn => drawn.fading?.some(key => key === id || key.startsWith(`${id}#`))),
      `${id} fades during the switch`,
    ).toBe(true)
  }
  const vanished = vanishedItems(recording.frames, recording.viewport)
  expect(vanished.filter(item => item.item === 'language:haskell' || item.item === 'parses-with:haskell->haskell')).toEqual([])
})
