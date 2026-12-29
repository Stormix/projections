// The page of an HTML export (`projections show|compare --html FILE`): one file that opens from `file://` with no
// server and no network, and presents its document as the Inspector's chrome-free view does. The CLI writes this
// script, the Inspector's stylesheet and everything the view reads into the file (see `readExport`): the document,
// the engine's Worker and Wasm modules, and the renderer documents, gzipped (see `unpackExport`). Nothing is fetched: the transport answers from
// the file, Workers start from `data:` URLs (a `file://` page can't start a module Worker from a Blob URL), and
// renderer documents open as Blob documents in their sandboxed frames, with this page's nonce on their scripts.
import {
  loadRendererCatalog,
  mountInspector,
  relayRendererFrames,
  rendererDocumentHtml,
  type InspectorAssets,
  type MountedInspector,
} from '../mount.js'
import {InspectorRequestError, type InspectorTransport} from '../transport.js'
import {addBundledFonts} from '../fonts.js'
import {setRendererDocuments} from '@githubnext/projections-host'
import {createJsEngine, type JsModuleFactory} from '@githubnext/projections-engine/browser'
import {bundledTheme} from '../viewer/theme.js'
import {readExport, unpackExport, type ExportData} from './data.js'
import {httpNotFound} from '../constants.js'
import {watchLoading} from './loading.js'
import {holdLoad} from './load-hold.js'
import {exportEmbedding, type ExportEmbedding} from './embedding.js'
import {withBundledFonts} from './fonts.js'
import {exportPageTheme} from './theme.js'

/** The origin the page's transport names. It is never fetched: `.invalid` never resolves, and nothing here fetches. */
const origin = 'https://projections.invalid'
const customRenderers = `${origin}/custom-renderers/`

/** A module Worker's source as a `data:` URL. */
const moduleUrl = (source: string) => `data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`

/** The runner, answered from the file: its document, and its custom renderer when it has one. */
export function exportTransport(data: ExportData): InspectorTransport {
  return {
    origin,
    request({path}) {
      const route = path.split('?')[0]
      if (route === '/api/document') return Promise.resolve({document: data.document})
      if (route === '/api/renderers') {
        return Promise.resolve({
          renderers: [],
          ...(data.custom === undefined ? {} : {customRendererBase: '/custom-renderers/'}),
          ...(data.withheld === undefined ? {} : {customRendererWithheld: data.withheld}),
          ...(data.origin === undefined ? {} : {customRendererOrigin: data.origin}),
        })
      }
      return Promise.reject(new InspectorRequestError(`${route} is not part of an exported page`, httpNotFound))
    },
  }
}

const isFactory = (value: unknown): value is JsModuleFactory => typeof value === 'function'

/**
 * A JavaScript engine module's factory (`artifacts/*.factory.js`, a function expression) from its source: run as a
 * script element carrying the page's `nonce`, as a page whose policy forbids `eval` may still do.
 */
function scriptFactory(source: string, nonce: string): JsModuleFactory {
  const key = '__projectionsFactory'
  const script = document.createElement('script')
  if (nonce) script.nonce = nonce
  script.textContent = `globalThis.${key}=${source}`
  document.head.append(script)
  script.remove()
  const factory: unknown = Reflect.get(globalThis, key)
  Reflect.deleteProperty(globalThis, key)
  if (!isFactory(factory)) throw new TypeError('The exported page could not start its engine')
  return factory
}

/** The engine the page holds: its Worker and Wasm modules, or its JavaScript build, run in the document. */
function exportEngine(engine: ExportData['engine'], nonce: string): InspectorAssets['engine'] {
  if ('script' in engine) {
    return {
      inDocument: () => Promise.resolve(createJsEngine({engine: scriptFactory(engine.script, nonce)})),
    }
  }
  return {workerUrl: moduleUrl(engine.worker), wasm: {module: engine.wasm}, comparator: {module: engine.comparator}}
}

/** The URL a built-in renderer's frame is given where its document opens as `srcdoc`, never loaded. */
const srcdocRenderer = (name: string) => `${origin}/renderers/${name}/index.html`

/** The Inspector's assets, from the file. */
export function exportAssets(data: ExportData, nonce: string): InspectorAssets {
  const documents = new Map(Object.entries(data.renderers.documents))
  const inline: typeof fetch = input => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.href === `${origin}/renderers/index.json`) {
      return Promise.resolve(new Response(JSON.stringify(data.renderers.catalog), {headers: {'content-type': 'application/json'}}))
    }
    return Promise.resolve(new Response('Not part of an exported page', {status: httpNotFound}))
  }
  return {
    engine: exportEngine(data.engine, nonce),
    // Custom comparators don't run here: the document's comparison is presented as it was computed.
    comparator: {workerUrl: moduleUrl('throw new Error("An exported page runs no comparator")'), rulesInterpreterUrl: 'data:,'},
    async renderers() {
      const entries = await loadRendererCatalog({base: `${origin}/renderers/`, fetch: inline})
      return entries.flatMap(entry => {
        const source = documents.get(entry.name)
        if (source === undefined) return []
        const html = rendererDocumentHtml(source, nonce)
        const url = data.frames === 'srcdoc' ? srcdocRenderer(entry.name) : URL.createObjectURL(new Blob([html], {type: 'text/html'}))
        return [{...entry, url, document: () => Promise.resolve(html)}]
      })
    },
  }
}

/** `data` with the bundled fonts its built-in renderer documents name by placeholder put back (`withBundledFonts`). */
function withRendererFonts(data: ExportData): ExportData {
  const documents = Object.fromEntries(Object.entries(data.renderers.documents).map(([name, source]) => [name, withBundledFonts(source)]))
  return {...data, renderers: {...data.renderers, documents}}
}

/**
 * Renderer frames open their documents as `srcdoc` from the start, by the URL each was given (`srcdocRenderer`, or
 * the custom renderer's under `customRenderers`), for a page that admits no `blob:` frames: a pull request artifact.
 */
function srcdocFrames(data: ExportData, nonce: string): void {
  const documents = new Map(
    Object.entries(data.renderers.documents).map(([name, source]) => [srcdocRenderer(name), rendererDocumentHtml(source, nonce)]),
  )
  const custom = data.custom === undefined ? undefined : rendererDocumentHtml(data.custom, nonce)
  setRendererDocuments(
    url => {
      const html = url.href.startsWith(customRenderers) ? custom : documents.get(`${url.origin}${url.pathname}`)
      return html === undefined
        ? Promise.reject(new Error(`${url.pathname} is not part of the exported page`))
        : Promise.resolve({srcdoc: html})
    },
    {first: true},
  )
}

/**
 * Mounts the exported view into `element`, from the data the CLI wrote into the page, with the embedding bridge's
 * annotations and theme when a page frames it (`embedding`).
 */
export function mountExport(element: HTMLElement, held: ExportData, nonce: string, embedding?: ExportEmbedding): MountedInspector {
  const data = withRendererFonts(held)
  if (data.custom !== undefined && data.frames !== 'srcdoc') {
    const url = URL.createObjectURL(new Blob([rendererDocumentHtml(data.custom, nonce)], {type: 'text/html'}))
    relayRendererFrames(customRenderers, () => Promise.resolve(url))
  }
  if (data.frames === 'srcdoc') srcdocFrames(data, nonce)
  // The page takes the theme it was written with (GitHub's, `github`, on a pull request artifact, a page that names the
  // pull request's base and head), or the one in its URL (`exportPageTheme`). A page that frames the file may give it
  // its own color mode and colors over the embedding bridge, over either.
  const bridge = embedding?.bridge
  const own = exportPageTheme(data.theme, location.search).modes
  const theme = bridge || Object.keys(own).length ? bundledTheme(document, own, bridge?.theme) : undefined
  const annotations = bridge && {
    get: bridge.annotations.get,
    subscribe: bridge.annotations.subscribe,
    onActivate: bridge.annotationActivated,
  }
  const host = theme ? {theme, ...(data.revisionsNamed ? {revisionsNamed: true} : {}), ...(annotations ? {annotations} : {})} : undefined
  const mounted = mountInspector(element, {
    transport: exportTransport(data),
    assets: exportAssets(data, nonce),
    chrome: 'none',
    // A file that is shared opens for each reader as it was made: what one dismisses lasts only while the page is open.
    noticeStorage: 'page',
    // A page with the engine's JavaScript build holds no comparator: its comparison is checked as saved.
    ...('script' in data.engine ? {comparisons: 'saved' as const} : {}),
    ...(data.details === 'panel' ? {detailsPanel: true} : {}),
    ...(host ? {host} : {}),
  })
  embedding?.attach(data.document, mounted.handle())
  return mounted
}

const root = typeof document === 'undefined' ? null : document.getElementById('root')
if (root) {
  addBundledFonts(document)
  // What a pull request artifact shows where its scripts never run (`#root .projections-fallback`): never a running page.
  root.querySelector('.projections-fallback')?.remove()
  const failed = watchLoading(document)
  const loaded = holdLoad(globalThis.window)
  // A module script has no `currentScript`; the page's scripts all carry its nonce.
  const nonce = document.querySelector<HTMLScriptElement>('script[nonce]')?.nonce ?? ''
  // Listening starts now, before the page unpacks, so a framing page's `hello` on load is never missed.
  const embedding = exportEmbedding(globalThis)
  Promise.resolve()
    .then(() => unpackExport(readExport(document)))
    .then(data => mountExport(root, data, nonce, embedding))
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      if (failed) failed(message)
      else root.textContent = message
      loaded()
    })
}
