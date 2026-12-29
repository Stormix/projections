// What the CLI writes into an exported page (`projections show|compare --html FILE`), as one JSON script element:
// `<script type="application/json" id="projections-export">`. Its `<` are escaped, so no text in it ends the element.
// The document, the engine's Worker and Wasm modules and the renderer documents are gzipped, in base64 (`Packed`), which
// `unpackExport` inflates in the browser.
import type {ComparisonDocument, ExtractionDocument} from '@githubnext/projections-schemas'
import {isBuiltInThemeName, parseThemeSeed, type ThemeChoice} from '@githubnext/projections-host'
import {bytesFromBase64} from '../base64.js'

/** Bytes gzipped, in base64. */
type Packed = string

/** The page's data as the file holds it. */
export interface ExportFile {
  format: 'projections.html-export'
  version: 0
  /** The extraction or comparison the page presents, as JSON. */
  document: Packed
  /**
   * The engine's Worker as one module's source, and its Wasm modules; or, for a page that may run neither (`script`),
   * the engine's JavaScript build (`artifacts/engine.factory.js`) alone: such a page presents its comparison as saved
   * and computes none, so it holds no comparator and names none but the one its comparison records.
   */
  engine: {worker: Packed; wasm: Packed; comparator: Packed} | {script: Packed}
  /** The built-in renderers the page offers: their catalog (`renderers/index.json`) and each one's document, by name. */
  renderers: {catalog: unknown; documents: Record<string, Packed>}
  /** The document's custom renderer's document, when it draws with one the CLI could serve. */
  custom?: Packed
  /**
   * Why the page draws with the built-in renderer for its schema though its definition names a custom renderer (left
   * out of a pull request artifact page too large with it, say), in the CLI's words.
   */
  withheld?: string
  /**
   * Where the custom renderer comes from, in the CLI's words, which About this projection shows: on a pull request
   * artifact page, the repository's renderer as merged on the base branch, at the comparison's base commit.
   */
  origin?: string
  /**
   * The theme the page is drawn in instead of Projections' own (`--theme THEME`, decision 0079): a built-in theme's
   * name (`{name: 'github'}` for a pull request artifact on GitHub) or a seed, as the viewer takes one from its link.
   */
  theme?: ThemeChoice
  /** The surface showing the page names what it compares (a pull request page, its base and head): `InspectorHost.revisionsNamed`. */
  revisionsNamed?: true
  /** `srcdoc`: renderer frames load their documents as `srcdoc`, for a page whose policy admits no `blob:` frames. */
  frames?: 'srcdoc'
  /** `panel`: the selection's details dock beside the view (`InspectorAppProps.detailsPanel`), not over it. */
  details?: 'panel'
}

/** The page's data, inflated. */
export interface ExportData {
  document: ExtractionDocument | ComparisonDocument
  engine: {worker: string; wasm: Uint8Array<ArrayBuffer>; comparator: Uint8Array<ArrayBuffer>} | {script: string}
  renderers: {catalog: unknown; documents: Record<string, string>}
  custom?: string
  withheld?: string
  origin?: string
  theme?: ThemeChoice
  revisionsNamed?: true
  frames?: 'srcdoc'
  details?: 'panel'
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const strings = (record: unknown) => isRecord(record) && Object.values(record).every(item => typeof item === 'string')

const workerEngine = ['worker', 'wasm', 'comparator']
const scriptEngine = ['script']

/** Whether `value` is one of the engines a page holds: its Worker and modules, or its JavaScript build. */
const isEngine = (value: unknown) =>
  isRecord(value) &&
  strings(value) &&
  [workerEngine, scriptEngine].some(keys => keys.length === Object.keys(value).length && keys.every(key => key in value))

/** A written theme: a built-in theme's name or a seed the page accepts, and nothing else. */
function isThemeChoice(value: unknown): value is ThemeChoice {
  if (!isRecord(value)) return false
  const keys = Object.keys(value)
  if (keys.length !== 1) return false
  else if (typeof value.name === 'string') return isBuiltInThemeName(value.name)
  else return value.seed !== undefined && parseThemeSeed(value.seed).seed !== undefined
}

/** Whether `value` has the shape of the export data. */
function isExport(value: unknown): value is ExportFile {
  return (
    isRecord(value) &&
    value.format === 'projections.html-export' &&
    value.version === 0 &&
    typeof value.document === 'string' &&
    isEngine(value.engine) &&
    isRecord(value.renderers) &&
    strings(value.renderers.documents) &&
    (value.custom === undefined || typeof value.custom === 'string') &&
    (value.withheld === undefined || typeof value.withheld === 'string') &&
    (value.origin === undefined || typeof value.origin === 'string') &&
    (value.theme === undefined || isThemeChoice(value.theme)) &&
    (value.revisionsNamed === undefined || value.revisionsNamed === true) &&
    (value.frames === undefined || value.frames === 'srcdoc') &&
    (value.details === undefined || value.details === 'panel')
  )
}

/**
 * Whether `value` is an extraction or comparison document by its format. The CLI wrote a document it validated; the
 * Inspector validates it again with the Engine as it presents it.
 */
function isDocument(value: unknown): value is ExtractionDocument | ComparisonDocument {
  return isRecord(value) && (value.format === 'projections.extraction' || value.format === 'projections.comparison')
}

const unreadable = 'The exported page holds no projection it can read; export it again with this version of Projections'

/** Checks the shape of the export data. */
export function parseExport(value: unknown): ExportFile {
  if (!isExport(value)) throw new Error(unreadable)
  return value
}

/** The export data in `document`'s `#projections-export` element, or an error saying what is wrong with it. */
export function readExport(document: Document): ExportFile {
  const text = document.getElementById('projections-export')?.textContent
  if (!text) throw new Error('The exported page holds no projection')
  return parseExport(JSON.parse(text))
}

/** The bytes `packed` holds, inflated. */
async function inflate(packed: Packed): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([bytesFromBase64(packed)]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

const text = async (packed: Packed) => new TextDecoder().decode(await inflate(packed))

/** The file's data, inflated. */
export async function unpackExport(file: ExportFile): Promise<ExportData> {
  const held = file.engine
  const engine: Promise<ExportData['engine']> =
    'script' in held
      ? text(held.script).then(script => ({script}))
      : Promise.all([text(held.worker), inflate(held.wasm), inflate(held.comparator)]).then(([worker, wasm, comparator]) => ({
          worker,
          wasm,
          comparator,
        }))
  const [document, unpackedEngine, custom, documents] = await Promise.all([
    text(file.document),
    engine,
    file.custom === undefined ? undefined : text(file.custom),
    Promise.all(Object.entries(file.renderers.documents).map(async ([name, packed]) => [name, await text(packed)] as const)),
  ])
  const parsed: unknown = JSON.parse(document)
  if (!isDocument(parsed)) throw new Error(unreadable)
  return {
    document: parsed,
    engine: unpackedEngine,
    renderers: {catalog: file.renderers.catalog, documents: Object.fromEntries(documents)},
    ...(custom === undefined ? {} : {custom}),
    ...(file.withheld === undefined ? {} : {withheld: file.withheld}),
    ...(file.origin === undefined ? {} : {origin: file.origin}),
    ...(file.theme === undefined ? {} : {theme: file.theme}),
    ...(file.revisionsNamed ? {revisionsNamed: true as const} : {}),
    ...(file.frames === undefined ? {} : {frames: file.frames}),
    ...(file.details === undefined ? {} : {details: file.details}),
  }
}
