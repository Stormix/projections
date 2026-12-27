// The compare command's second step (compare/action.yml), which gets no token: compares each projection's saved
// extractions from the two artifacts resolve.mjs downloaded (the base branch's and the pull request's merge commit's)
// with `projections compare --before-extraction --after-extraction` (and `--comparator`, a custom comparator's file as
// resolve.mjs read it at the base commit, which the sandboxed rules interpreter runs), and draws each one the pull
// request changes, laid out once and drawn light and dark, in the browser's sandbox, with the built-in renderer for its
// schema (a custom renderer is code the artifacts don't carry). It extracts nothing and needs no repository. It writes the images, each
// comparison, comparison.json for the comment command and snapshots.json, which lists the images for the publish
// command. With apng, it also records each changed projection's comparison as it plays, one animated PNG a theme.
import {spawnSync} from 'node:child_process'
import {appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {drawThemes, predatesPlainPrArtifact, predatesRendererBundle, projectionId, refusedOption, sha256, snapshotIndex} from '../lib.mjs'
import {maxWidthInput} from '../max-width.mjs'
import {animatesProjection, animateProjections, publishedAnimations} from './animations.mjs'
import {
  annotation,
  artifactManifest,
  keepNotes,
  changeCounts,
  comparisonIndex,
  comparisonNotices,
  failureText,
  htmlName,
  imageName,
  maxChangeText,
  maxCliOutput,
  maxDrawn,
  indexTitles,
  notable,
  planFile,
  projectionPlan,
  redefined,
  savedDocumentPath,
} from './lib.mjs'
import {comparatorJudge} from './comparators.mjs'
import {builtInInstead, rendererChoice, savedExtractions} from './renderers.mjs'
import {cliFailure as failure, runBounded} from './run-cli.mjs'
import {writePrArtifact} from './pr-artifact-page.mjs'

const environment = process.env
const output = (name, value) => {
  if (environment.GITHUB_OUTPUT) appendFileSync(environment.GITHUB_OUTPUT, `${name}=${value}\n`)
}
const inputs = environment.PROJECTIONS_INPUTS
const temporary = environment.RUNNER_TEMP
if (!inputs || !temporary) throw new Error('PROJECTIONS_INPUTS and RUNNER_TEMP must be set')
const plan = JSON.parse(readFileSync(path.join(inputs, planFile), 'utf8'))
const cli = path.join(inputs, 'cli', process.platform === 'win32' ? 'projections.exe' : 'projections')
if (process.platform !== 'win32') chmodSync(cli, 0o755)

const out = path.join(temporary, 'projections-pull-request')
// With html, each drawn projection's interactive viewer, apart from the comparison so its artifact stays as it is.
const htmlOut = path.join(temporary, 'projections-pull-request-html')
const exportsHtml = environment.INPUT_HTML === 'true'
// With apng, each changed projection's playback too, as animated PNGs beside its images; a CLI from before --apng
// turns it off for the rest of the run.
let animates = environment.INPUT_APNG === 'true'
// Testing the recording itself: fewer frames a second than the CLI's default, so a test records a real animated PNG
// without recording every frame of a long playback.
const testFps = environment.PROJECTIONS_TEST_APNG_FPS ? ['--fps', environment.PROJECTIONS_TEST_APNG_FPS] : []
// With pr-artifacts, each drawn projection's page for the pull request's Artifacts tab, in the comparison itself, for the
// artifact command to publish.
const exportsPrArtifacts = environment.INPUT_PR_ARTIFACTS === 'true'
// Each page's source opens with the Projections mark, drawn in text, unless pr-artifact-art is 'false'.
const prArtifactArt = environment.INPUT_PR_ARTIFACT_ART !== 'false'
// The most each image's width is; empty, they hug their content.
const maxWidth = maxWidthInput(environment.INPUT_MAX_WIDTH)
rmSync(out, {recursive: true, force: true})
rmSync(htmlOut, {recursive: true, force: true})
mkdirSync(htmlOut, {recursive: true})
mkdirSync(path.join(out, 'comparisons'), {recursive: true})
// The CLI runs outside any repository, so it reads nothing but the files it is given.
/** The current projection's custom renderer, as `show` takes it: the base's staged bundle, else none. */
let rendererArguments = []
// The renderer that draws a projection, given its choice: the choice itself, until a CLI from before --renderer-bundle
// refuses one (`refuseCustomRenderers`), and the built-in renderer for the rest of the run.
let drawable = choice => choice
const work = mkdtempSync(path.join(tmpdir(), 'projections-compare-'))

const load = side => {
  const file = path.join(inputs, side, artifactManifest)
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined
}
const headManifest = load('head')
const baseManifest = plan.base.missing ? undefined : load('base')
/** A side's projections by ID; an ID that isn't one could name a file outside the output, so it's refused. */
function entries(side, manifest) {
  return new Map(
    (manifest?.projections ?? []).map(entry => {
      if (typeof entry?.id !== 'string' || !projectionId.test(entry.id)) {
        throw new Error(`The ${side} artifact lists a projection with the invalid ID ${JSON.stringify(entry?.id)}`)
      }
      return [entry.id, entry]
    }),
  )
}
const [heads, bases] = [entries('head', headManifest), entries('base', baseManifest)]

/** A side's saved document for a projection, its bytes checked against the manifest. */
function documentFile(side, entry) {
  if (!savedDocumentPath.test(entry.path ?? '')) throw new Error(`The ${side} artifact lists ${entry.id}'s document at ${entry.path}`)
  const file = path.join(inputs, side, ...entry.path.split('/'))
  if (sha256(readFileSync(file)) !== entry.sha256) throw new Error(`The ${side} artifact's ${entry.path} doesn't match its manifest`)
  return file
}

const judge = comparatorJudge(plan, inputs, headManifest)

/**
 * A saved document (`{document}`), or why it couldn't be read (`{problem}`): it isn't JSON, which the CLI then
 * reports in its turn.
 * @returns {{document?: any, problem?: string}}
 */
function savedDocument(file) {
  try {
    return {document: JSON.parse(readFileSync(file, 'utf8'))}
  } catch (error) {
    return {problem: error instanceof Error ? error.message : String(error)}
  }
}

/** One side's projection title: its saved document's (`file`, when it was extracted), or else its definition's. */
function sideTitle(file, side) {
  return (file && savedDocument(file).document?.projection?.title) ?? side?.title
}

/**
 * Writes text the CLI printed, which can echo an artifact's contents, to the log with workflow commands off, so no
 * line of it is read as one.
 */
function printUntrusted(text) {
  const token = randomUUID()
  console.log(`::stop-commands::${token}`)
  process.stdout.write(text.endsWith('\n') ? text : `${text}\n`)
  console.log(`::${token}::`)
}

/**
 * Runs the CLI's `show` on `document` with `drawing`, the options saying what to draw where, logging what it says.
 * With a `timeout` in milliseconds, the run is stopped once it passes it.
 */
async function show(document, drawing, {timeout} = {}) {
  const result = await runShow(document, drawing, {timeout})
  if (result.stderr && !refusedOption(result)) printUntrusted(result.stderr)
  return result
}

/**
 * Runs the CLI's `show` on `document` with `options` and the current projection's renderer, logging the command: a CLI
 * that refuses the renderer runs it again with the built-in renderer.
 */
async function runShow(document, options, {timeout} = {}) {
  // Never --trust or --browser-no-sandbox: renderer code draws in the browser's sandbox. The only custom renderer is the
  // base's, as its push run packaged it (rendererArguments).
  const args = ['show', '--from', document, ...options, ...rendererArguments]
  console.log(`projections ${args.join(' ')}`)
  const result = await runBounded(cli, args, {cwd: work, env: {...environment, NO_COLOR: '1'}, timeout})
  if (!predatesRendererBundle(result)) return result
  refuseCustomRenderers()
  return runShow(document, options, {timeout})
}

/**
 * A CLI from before --renderer-bundle: the built-in renderers draw for the rest of the run, which each projection's
 * notes say (`builtInInstead`).
 */
function refuseCustomRenderers() {
  drawable = choice => builtInInstead(choice, plan.cli)
  rendererArguments = []
  console.log(
    annotation(
      'warning',
      'Projections compare',
      `Projections ${plan.cli} can't draw a repository's renderer, so the built-in renderers draw`,
    ),
  )
}

/**
 * Draws `document` light and dark into the output directory, laid out once and drawn in each theme (a CLI from before
 * that draws each theme on its own): its images, the CLI's text and notes.
 */
async function draw(id, document) {
  const notes = []
  const images = []
  let text
  for (const run of await drawThemes(out, id, drawing => show(document, drawing), {maxWidth})) {
    const {result} = run
    // The CLI prints the change list before it draws, so it is kept even when drawing fails.
    text ??= result.stdout.trim()
    if (result.status !== 0) {
      const message = failure(result)
      console.log(annotation('warning', `Projection ${id}`, `Couldn't draw it (${run.themes.join(' and ')}): ${message}`))
      notes.push(`Couldn't draw it: ${message}`)
      break
    }
    keepNotes(id, result.stderr, notes)
    images.push(
      ...run.themes.map(theme => ({theme, path: imageName(id, theme), sha256: sha256(readFileSync(path.join(out, imageName(id, theme))))})),
    )
  }
  return {images, text, notes}
}

/** Has `show` draw with `renderer`'s custom renderer, when it has one that is drawable (`rendererArguments`). */
function useRenderer(renderer) {
  const {directory} = drawable(renderer)
  rendererArguments = directory ? ['--renderer-bundle', path.join(inputs, directory)] : []
}

/** A CLI from before --apng: it animates nothing for the rest of the run, which the comment's notes say. */
function refuseAnimation() {
  animates = false
  console.log(annotation('warning', 'Projections compare', `Projections ${plan.cli} can't draw animated PNGs; apng needs 0.7.0 or later`))
  plan.notes = [...(plan.notes ?? []), `Not animated: apng needs Projections 0.7.0 or later, and this comparison used ${plan.cli}.`]
}

/**
 * Writes `document` as a self-contained interactive viewer, `<id>.html`, with the same built-in renderer and sandbox
 * as the images: its file and SHA-256, or undefined when the CLI couldn't, which is warned about.
 */
async function exportHtml(id, document) {
  const name = htmlName(id)
  const result = await runShow(document, ['--html', path.join(htmlOut, name)])
  if (result.stderr) printUntrusted(result.stderr)
  if (result.status !== 0 || !existsSync(path.join(htmlOut, name))) {
    console.log(annotation('warning', `Projection ${id}`, `Couldn't export its viewer: ${failure(result)}`))
    return undefined
  }
  return {path: name, sha256: sha256(readFileSync(path.join(htmlOut, name)))}
}

/**
 * Writes `document`'s page for the pull request's Artifacts tab (`writePrArtifact`).
 * Without pr-artifact-art, a CLI from before `--no-pr-artifact-art` writes the page without it: its pages have no mark.
 */
function exportPrArtifact(id, document) {
  const write = async page => {
    if (prArtifactArt) return show(document, ['--pr-artifact', page])
    const result = await show(document, ['--pr-artifact', page, '--no-pr-artifact-art'])
    return predatesPlainPrArtifact(result) ? show(document, ['--pr-artifact', page]) : result
  }
  return writePrArtifact(out, id, {
    write,
    describe: failure,
    warn: message => console.log(annotation('warning', `Projection ${id}`, message)),
  })
}

/**
 * The first line of the CLI's account of a comparison's changes: its count (`3 changes in 1 step: …`), or, for a
 * comparison that adds or removes what its projection describes, the summary that stands in for it.
 */
const changeListStart = /^(?:\d+ changes? in \d+ steps?|(?:Added|Removed) in this change: |Not in either revision\.)/u

/**
 * The CLI's account of a comparison from its count of changes on (`3 changes in 1 step: …` and each step), without
 * the lines before it, which name the projection, the commits and the definition the comment already shows, and say
 * its notices, which the comment shows from the comparison itself (`comparisonNotices`).
 */
function changeList(text) {
  const lines = text.split(/\r?\n/u)
  const start = lines.findIndex(line => changeListStart.test(line))
  return lines.slice(Math.max(start, 0)).join('\n').trim()
}

const projections = []
const withheld = new Set(plan.base.withheld ?? [])
const ids = plan.base.missing ? [] : [...new Set([...heads.keys(), ...bases.keys()])].toSorted()
let drawn = 0
// The changed projections to record once every projection is drawn, with what each needs to record (see below).
const recordings = []
for (const id of ids) {
  const head = heads.get(id)
  const base = bases.get(id)
  const decision = projectionPlan(base, head, withheld.has(id))
  const projection = {id, status: decision.status, notable: Boolean(decision.notable)}
  const headDocument = head?.status === 'extracted' ? documentFile('head', head) : undefined
  const baseDocument = base?.status === 'extracted' ? documentFile('base', base) : undefined
  // The base's renderer draws only extractions it presents: a pull request can change a projection's schema.
  const extractions = savedExtractions([baseDocument, headDocument], file => savedDocument(file).document)
  const renderer = rendererChoice({
    base,
    head,
    states: plan.renderers,
    heads: plan.headRenderers,
    revision: plan.base.revision,
    extractions,
  })
  useRenderer(renderer)
  const titled = headDocument ?? baseDocument
  const saved = titled ? savedDocument(titled) : {}
  if (saved.problem) console.log(annotation('warning', `Projection ${id}`, `Its saved document isn't JSON: ${saved.problem}`))
  const title = saved.document?.projection?.title ?? (head ?? base)?.title
  // The base's own title too, for a projection the pull request renames: its artifact was named after it.
  const baseTitle = sideTitle(baseDocument, base)
  Object.assign(projection, indexTitles(title, baseTitle))
  if (decision.status === 'failed') projection.message = failureText(head.diagnostics)
  let drawing = decision.draw === 'head' ? headDocument : undefined
  const sides = decision.status === 'compare' ? [documentFile('base', base), headDocument].map(file => savedDocument(file).document) : []
  // A custom comparator's projection the pull request redefines shows the head alone, as any redefined one does.
  const judged = judge(sides)
  if (judged.redefines) {
    Object.assign(projection, {status: 'redefined', notable: true})
    drawing = headDocument
  } else if (judged.problem) {
    Object.assign(projection, {status: 'error', notable: true, message: judged.problem.slice(0, 500)})
  } else if (decision.status === 'compare') {
    const comparison = path.join(out, 'comparisons', `${id}.json`)
    const args = [
      'compare',
      '--before-extraction',
      documentFile('base', base),
      '--after-extraction',
      headDocument,
      ...judged.arguments,
      '--json',
      '--output',
      comparison,
    ]
    console.log(`projections ${args.join(' ')}`)
    // --output writes the comparison; nothing it prints is needed but its error.
    const result = spawnSync(cli, args, {cwd: work, encoding: 'utf8', stdio: ['ignore', 'ignore', 'pipe'], maxBuffer: maxCliOutput})
    if (result.error) throw result.error
    if (result.status !== 0 || !existsSync(comparison)) {
      const message = failure(result)
      Object.assign(projection, redefined(message) ? {status: 'redefined', notable: true} : {status: 'error', notable: true, message})
      if (redefined(message)) drawing = headDocument
    } else {
      const compared = JSON.parse(readFileSync(comparison, 'utf8'))
      const counts = changeCounts(compared)
      const changed = counts.added + counts.removed + counts.modified > 0
      Object.assign(projection, changed ? {status: 'changed', notable: true, counts} : {status: 'unchanged'})
      // What qualifies the changes, such as a changed extractor configuration, leads them, as the CLI's text does.
      projection.notices = comparisonNotices(compared)
      if (changed) drawing = comparison
      else rmSync(comparison)
    }
  }
  if (drawing && drawn < maxDrawn) {
    drawn++
    const {images, text, notes} = await draw(id, drawing)
    if (images.length) projection.images = images
    if (text && projection.status === 'changed') projection.text = changeList(text).slice(0, maxChangeText)
    notes.unshift(...drawable(renderer).notes)
    if (notes.length) projection.notes = notes
    if (animates && animatesProjection(projection)) recordings.push({projection, drawing, renderer, notes})
    if (exportsHtml) {
      const viewer = await exportHtml(id, drawing)
      if (viewer) projection.html = viewer
    }
    if (exportsPrArtifacts) Object.assign(projection, await exportPrArtifact(id, drawing))
  } else if (drawing) projection.notes = [`Not drawn: at most ${maxDrawn} projections are.`]
  else if (renderer.change && projection.status === 'unchanged') {
    // A pull request that changes only the renderer changes no extraction: the comment still says so.
    Object.assign(projection, {notable: true, notes: [renderer.change]})
  }
  projections.push(projection)
}

// Recorded once every projection is drawn, so the run's recording time is shared fairly (animateProjections).
const animationSeconds = await animateProjections(out, recordings, {
  maxWidth,
  failure,
  refuse: refuseAnimation,
  show: ({drawing, renderer}) => {
    useRenderer(renderer)
    return (options, limits) => show(drawing, [...options, ...testFps], limits)
  },
})

const animated = publishedAnimations(out, projections, animationSeconds)

const index = {
  format: 'projections.pull-request-comparison',
  version: 0,
  repository: plan.repository,
  number: plan.number,
  base: plan.base,
  head: plan.head,
  // The artifacts' name, for the comment command to find newer ones (ranking.mjs).
  artifactName: plan.artifactName,
  requestedRun: plan.requestedRun,
  cli: plan.cli,
  notes: plan.notes ?? [],
  projections,
}
writeFileSync(path.join(out, comparisonIndex), `${JSON.stringify(index, null, 2)}\n`)
// The images as snapshots of the pull request, for the publish command to commit under pull/<number>/compare/.
const subject = {kind: 'pull-request', number: plan.number, base: plan.base.revision, head: plan.head.head, revision: plan.head.revision}
const snapshots = [
  ...projections.flatMap(projection => (projection.images ?? []).map(image => ({id: projection.id, ...image}))),
  ...animated,
]
writeFileSync(
  path.join(out, snapshotIndex),
  `${JSON.stringify({format: 'projections.snapshots', version: 0, of: 'comparison', subject, snapshots}, null, 2)}\n`,
)
rmSync(work, {recursive: true, force: true})
const affected = projections.filter(projection => projection.notable).length
console.log(
  plan.base.missing
    ? `Not compared: ${plan.base.missing}`
    : `Pull request #${plan.number} affects ${affected} of ${projections.length} projections`,
)
output('directory', out)
output('notable', notable(index))
// The viewers, for the step that uploads them and for callers that link them: [{id, path}], relative to html-directory.
const viewers = projections.flatMap(projection => (projection.html ? [{id: projection.id, path: projection.html.path}] : []))
output('html-directory', exportsHtml ? htmlOut : '')
output('html', JSON.stringify(viewers))
output('html-count', viewers.length)
