import {expect, test, type Page} from '@playwright/test'
import {build} from 'vite'
import {fileURLToPath} from 'node:url'
import {defaultThemeTokens} from '@githubnext/projections-renderer-sdk/protocol'
import {runChecks, type CheckDriver, type StageState, type StageSubject} from '@githubnext/projections-renderer-testing'

/**
 * A renderer's own words for the kit's fixed words (`MountOptions.messages`): the kit's components show them, in a
 * table's Change column and an item's status badge, and every word the renderer doesn't replace stays English.
 */
const kit = fileURLToPath(new URL('../', import.meta.url))
/** The renderer checks' probe, which measures inside the renderer's frame. */
const probeScript = fileURLToPath(new URL('../../testing/dist/probe.js', import.meta.url))
const channel = 'messages-page-channel-0001'

const entity = (id: string, version: string) => ({id, kind: 'package', label: id, data: {version}})
const extraction = (entities: ReturnType<typeof entity>[]) => ({protocolVersion: 0, schema: 'graph/v0', entities, relationships: []})
/** The host's `init`: a comparison in the diff, where `router` was added, `core` modified and `legacy` removed. */
const init = {
  type: 'init',
  mode: 'comparison',
  comparisonMode: 'diff',
  before: extraction([entity('core', '1.0.0'), entity('legacy', '0.9.0')]),
  after: extraction([entity('core', '1.1.0'), entity('router', '2.0.0')]),
  comparison: {
    protocolVersion: 0,
    changes: [
      {id: 'core', collection: 'entities', status: 'modified', before: ['core'], after: ['core'], correspondence: 'exact'},
      {id: 'router', collection: 'entities', status: 'added', before: [], after: ['router'], correspondence: 'none'},
      {id: 'legacy', collection: 'entities', status: 'removed', before: ['legacy'], after: [], correspondence: 'none'},
    ],
    steps: [{changes: ['core', 'router', 'legacy']}],
  },
  projection: {id: 'packages', title: 'Packages', renderer: 'packages'},
  theme: {colorMode: 'light', tokens: defaultThemeTokens('light')},
  reducedMotion: true,
  locale: 'es-ES',
}

/** The host page: the renderer's document in a frame, answering its `ready` with `init`. */
const host = (renderer: string) => `<!doctype html><html><body><iframe id="renderer" style="width:600px;height:400px"></iframe><script>
  const channel = ${JSON.stringify(channel)}
  const frame = document.getElementById('renderer')
  addEventListener('message', event => {
    if (event.source !== frame.contentWindow || event.data?.channel !== channel) return
    if (event.data.type === 'ready') frame.contentWindow.postMessage({projections: 0, channel, ...${JSON.stringify(init)}}, '*')
  })
  frame.srcdoc = ${JSON.stringify(renderer).replaceAll('</script', '<\\/script')}
</script></body></html>`

const pages = new Map<string, Promise<string>>()
/** The host page around a renderer that words the kit's words as `messages` says. */
function messagesPage(messages: Record<string, string>) {
  const key = JSON.stringify(messages)
  let page = pages.get(key)
  if (!page) {
    page = (async () => {
      const built = await build({
        root: kit,
        configFile: false,
        logLevel: 'warn',
        define: {'process.env.NODE_ENV': '"production"', pageMessages: key},
        build: {
          write: false,
          minify: true,
          cssCodeSplit: false,
          lib: {entry: 'browser/messages-page.ts', formats: ['iife'], name: 'messagesPage', fileName: () => 'messages.js'},
        },
      })
      const chunks = (Array.isArray(built) ? built : [built]).flatMap(result => ('output' in result ? result.output : []))
      const script = chunks.flatMap(chunk => (chunk.type === 'chunk' ? [chunk.code] : [])).join('\n')
      const css = chunks
        .flatMap(chunk => (chunk.type === 'asset' && chunk.fileName.endsWith('.css') ? [String(chunk.source)] : []))
        .join('\n')
      return host(
        `<!doctype html><html><head><style>${css}</style></head><body><div id="root"></div><script>${script.replaceAll('</script', '<\\/script')}</script></body></html>`,
      )
    })()
    pages.set(key, page)
  }
  return page
}

/** Whether `text` shows all of itself: nothing of it cut off at its box's end. */
const whole = (text: Element) => text.scrollWidth <= text.clientWidth

test("a renderer's words for the kit's fixed words show in its table and badges, and the rest stay English", async ({page: target}) => {
  await target.setContent(
    await messagesPage({'status.added': 'Añadido', 'status.removed': 'Eliminado del catálogo', 'table.change-heading': 'Cambio'}),
  )
  const renderer = target.frameLocator('#renderer')
  const table = renderer.getByRole('table', {name: 'Packages'})
  // The table's Change column is headed in the renderer's word.
  await expect(table.getByRole('columnheader')).toHaveText(['Name', 'Cambio'])
  // The added row says its change in the renderer's word; the modified one, which it doesn't replace, in English.
  await expect(table.locator('[data-entity-id="router"] [data-change-status="added"]')).toHaveText('Añadido')
  await expect(table.locator('[data-entity-id="core"] [data-change-status="modified"]')).toHaveText('Modified')
  // A status word longer than the English ones fits the column's reserved room, whole.
  const removed = table.locator('[data-entity-id="legacy"] .pk-change-status .pk-status-text')
  await expect(removed).toHaveText('Eliminado del catálogo')
  expect(await removed.evaluate(whole)).toBe(true)
  // So do the status badges.
  await expect(renderer.locator('[data-badge="router"] .badge')).toHaveText('Añadido')
  await expect(renderer.locator('[data-badge="core"] .badge')).toHaveText('Modified')
})

test('a status word of wide characters fits the Change column whole, though it has no more characters than Modified', async ({
  page: target,
}) => {
  await target.setContent(await messagesPage({'status.removed': 'カタログから削除'}))
  const removed = target.frameLocator('#renderer').locator('[data-entity-id="legacy"] .pk-change-status .pk-status-text')
  await expect(removed).toHaveText('カタログから削除')
  expect(await removed.evaluate(whole)).toBe(true)
})

test('a status word too long for a third of the frame ends in an ellipsis, the whole status its tooltip', async ({page: target}) => {
  const word = 'Eliminado definitivamente del catálogo de paquetes publicados'
  await target.setContent(await messagesPage({'status.removed': word}))
  const renderer = target.frameLocator('#renderer')
  const status = renderer.locator('[data-entity-id="legacy"] .pk-change-status .pk-status-text')
  await expect(status).toHaveAttribute('title', word)
  // The Change column stays within a third of the frame, so names and values keep their room.
  const share = await renderer
    .locator('[data-entity-id="legacy"] .pk-table-status')
    .evaluate(cell => cell.getBoundingClientRect().width / document.documentElement.clientWidth)
  expect(share).toBeLessThanOrEqual(0.4)
  // The word ends in an ellipsis inside the column rather than running past it.
  expect(await status.locator('.pk-label').evaluate(label => getComputedStyle(label).textOverflow)).toBe('ellipsis')
  await expect(renderer.locator('[data-entity-id="core"] .pk-change-status .pk-status-text')).not.toHaveAttribute('title')
})

/** Calls the checks' probe in the renderer's frame, whose parent this page is. */
async function frameProbe<T>(target: Page, call: string, args?: unknown): Promise<T> {
  const result = await target.evaluate(
    ([name, given]) =>
      new Promise<unknown>((resolve, reject) => {
        const frame = document.querySelector<HTMLIFrameElement>('#renderer')
        const ports = new MessageChannel()
        ports.port1.addEventListener('message', ({data}: MessageEvent<{id: number; result?: unknown; error?: string}>) => {
          if (data.id !== 1) return
          if (data.error) reject(new Error(data.error))
          else resolve(data.result)
        })
        ports.port1.start()
        frame?.contentWindow?.postMessage({projectionsProbe: 0, type: 'connect'}, '*', [ports.port2])
        ports.port1.postMessage({id: 1, call: name, args: given})
      }),
    [call, args] as const,
  )
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- The probe answers each call with what it measures.
  return result as T
}

/** The renderer checks' driver over the page as it is: the host already presents the diff, with highlighting. */
function frameDriver(target: Page): CheckDriver {
  const state: StageState = {
    status: 'ready',
    capabilities: {changeHighlighting: 'supported', comparisonModes: ['diff']},
    progress: 1,
    highlighting: 1,
    direction: 1,
    rendered: 1,
    selection: null,
    selections: [],
    steps: [],
    controls: [],
    opened: [],
    errors: [],
    rejected: [],
  }
  return {
    load: () => Promise.resolve(state),
    seek: () => Promise.resolve(state),
    select: () => undefined,
    hover: () => undefined,
    state: () => state,
    measure: (call, args) => frameProbe(target, call, args),
    compare: () => Promise.reject(new Error('The page presents its own comparison')),
    sleep: ms =>
      new Promise<void>(resolve => {
        setTimeout(resolve, ms)
      }),
  }
}

test("the status-text check reads a renderer's own status words in the kit's status parts", async ({page: target}) => {
  await target.setContent(await messagesPage({'status.added': 'Añadido', 'status.removed': 'Eliminado', 'status.modified': 'Modificado'}))
  const renderer = target.frameLocator('#renderer')
  await expect(renderer.locator('[data-entity-id="router"] [data-change-status="added"]')).toHaveText('Añadido')
  const frame = target.frames().find(candidate => candidate.parentFrame() === target.mainFrame())
  await frame?.addScriptTag({path: probeScript})
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- The host's `init` holds a comparison.
  const subject = {mode: 'comparison', before: init.before, after: init.after, comparison: init.comparison} as StageSubject
  const [result] = await runChecks(frameDriver(target), subject, {checks: ['status-text']})
  expect(`${result?.status} ${result?.details.join(' ')}`).toBe('pass ')
})
