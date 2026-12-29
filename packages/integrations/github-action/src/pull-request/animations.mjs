// The compare command's apng input (render.mjs): each changed projection's comparison recorded as the viewer plays it,
// one looping animated PNG a theme, and which of them the publish command commits. No dependencies.
import {copyFileSync, mkdtempSync, readFileSync, rmSync, statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {drawInColorModes, predatesAnimation, predatesBothThemes, sha256, snapshotThemes} from '../lib.mjs'
import {explainMaxWidth, maxWidthArguments} from '../max-width.mjs'
import {maxImageBytes, maxImagesBytes} from '../publish-target.mjs'
import {animationName, annotation, keepNotes, maxAnimationSeconds, themes} from './lib.mjs'

/** Bytes in the megabyte the log and notes count in. */
const megabyte = 1024 * 1024
const megabytes = bytes => `${(bytes / megabyte).toFixed(1)} MB`

/** Why a recording stopped: it reached the end of its share of the run's maxAnimationSeconds (`animateProjection`). */
const overrun = `it was still recording at the end of its share of the comparison's ${maxAnimationSeconds / 60} minutes of recording`

/**
 * Draws the playback of the comparison `id` in every theme (`snapshotThemes`) into `directory`, as one looping animated
 * PNG each at its `animationName`, by calling `run` with the `show` options that say what to draw where: once with
 * `--color-mode light,dark` (`drawInColorModes`), which records the playback on one page in each theme (writing `--apng <id>.animated.png` as
 * each theme's `recordedAnimationName`, which the caller renames to its `animationName`), or, with a CLI from before that (it
 * refuses two themes for --apng, `predatesBothThemeAnimations`), once for each theme (`--apng FILE --color-mode THEME`),
 * with the same `maxWidth` as `drawThemes`. A CLI from before `--apng` refuses it before doing anything
 * (`predatesAnimation`), and nothing more is tried. Returns each run's `{themes, result}`.
 * @param {string} directory
 * @param {string} id
 * @param {(drawing: string[]) => any} run
 * @param {{maxWidth?: string}} [options]
 */
async function drawAnimations(directory, id, run, {maxWidth} = {}) {
  const sizing = maxWidthArguments(maxWidth)
  const draw = async drawing => explainMaxWidth(await run([...drawing, ...sizing]))
  const both = await drawInColorModes(draw, ['--apng', path.join(directory, `${id}.animated.png`)], snapshotThemes.join(','))
  if (!predatesBothThemeAnimations(both)) return [{themes: snapshotThemes, result: both}]
  console.log('This CLI records one theme a run, so each theme is recorded on its own')
  const runs = []
  for (const theme of snapshotThemes) {
    const result = await drawInColorModes(draw, ['--apng', path.join(directory, animationName(id, theme))], theme)
    runs.push({themes: [theme], result})
    if (result.status !== 0) break
  }
  return runs
}

/**
 * Whether a CLI run refused `--apng FILE --theme light,dark`, as a CLI from before recording both themes in one run
 * does: one that takes two themes for stills but one for --apng (`--frames and --apng draw one --theme`), or one from
 * before two themes at all (`predatesBothThemes`). See `drawAnimations`.
 */
function predatesBothThemeAnimations(result) {
  return predatesBothThemes(result) || (result.status === 1 && /--frames and --apng draw one --theme/u.test(String(result.stderr ?? '')))
}

/**
 * Where a run that records every theme (`drawAnimations`) writes `theme`'s animated image: `--apng <id>.animated.png`
 * with the theme before its extension, as the CLI names each theme's file.
 */
function recordedAnimationName(id, theme) {
  return `${id}.animated.${theme}.png`
}

/**
 * Records the comparison `id` light and dark into `directory` with `show` (the CLI's `show --from` on its comparison,
 * given what to draw where and the `timeout` that stops it at `deadline`, a `performance.now()` time, after which its
 * result says `timedOut`) and `maxWidth`,
 * as its images are drawn (lib.mjs's `drawAnimations`): `{animations}`, both themes' (each with the `bytes`
 * publishedAnimations weighs) or none, as one theme alone would show the other theme's readers the wrong one. What
 * the CLI said is added to `notes`, and why it couldn't, which is warned about. `{refused: true}` when the CLI is from
 * before --apng.
 * @param {{maxWidth?: string, notes: string[], failure: (result: any) => string, deadline: number}} options
 */
async function recordAnimations(directory, id, show, options) {
  // Recorded apart, so its files never meet another projection's, whose names its own intermediate names can be.
  const staging = mkdtempSync(path.join(tmpdir(), 'projections-recording-'))
  try {
    return await recordAnimationsIn(staging, directory, id, show, options)
  } finally {
    rmSync(staging, {recursive: true, force: true})
  }
}

/** recordAnimations, recorded into `staging` and copied into `directory` only once every theme is recorded. */
async function recordAnimationsIn(staging, directory, id, show, {maxWidth, notes, failure, deadline}) {
  const animations = []
  // At least a millisecond: a timeout of 0 is none at all.
  const bounded = drawing => show(drawing, {timeout: Math.max(1, Math.ceil(deadline - performance.now()))})
  for (const {themes: recorded, result} of await drawAnimations(staging, id, bounded, {maxWidth})) {
    if (predatesAnimation(result)) return {animations: [], refused: true}
    if (result.status !== 0) {
      // Whether the timeout stopped it, as the run says: a timer can fire a little before the clock reaches the deadline.
      const message = result.timedOut ? overrun : failure(result)
      console.log(annotation('warning', `Projection ${id}`, `Couldn't animate it (${recorded.join(' and ')}): ${message}`))
      notes.push(`Couldn't animate it: ${message}`)
      break
    }
    keepNotes(id, result.stderr, notes)
    for (const theme of recorded) {
      // A run that recorded every theme wrote each beside the file it was given (`recordedAnimationName`).
      const file = recorded.length > 1 ? recordedAnimationName(id, theme) : animationName(id, theme)
      const bytes = readFileSync(path.join(staging, file))
      animations.push({theme, path: animationName(id, theme), sha256: sha256(bytes), bytes: bytes.length, file})
    }
  }
  if (animations.length !== themes.length) return {animations: []}
  for (const animation of animations) copyFileSync(path.join(staging, animation.file), path.join(directory, animation.path))
  return {animations: animations.map(({file, ...animation}) => animation)}
}

/** Whether `projection` plays, so it is recorded: only a changed comparison does, and only one whose stills were drawn. */
export function animatesProjection(projection) {
  return projection.status === 'changed' && Boolean(projection.images?.length)
}

/**
 * Records `projection`'s comparison (recordAnimations), into its `animations`, when it plays (`animatesProjection`),
 * within its share of the run's maxAnimationSeconds: of what is left once the run has spent `spent`, an equal share
 * among the `sharing` projections still to record, this one included, so time one doesn't use goes to those after it.
 * None starts once the run has spent all of it, which a note says, and one still recording at the end of its share is
 * stopped, so the stills are written in time. `{refused}` when the CLI is from before --apng, and the `seconds` it took.
 * @param {{maxWidth?: string, notes: string[], failure: (result: any) => string, spent: number, sharing?: number}} options
 */
export async function animateProjection(directory, projection, show, {sharing = 1, ...options}) {
  if (!animatesProjection(projection)) return {seconds: 0}
  if (options.spent >= maxAnimationSeconds) {
    options.notes.push(`Not animated: the comparison spent its ${maxAnimationSeconds / 60} minutes of recording on earlier projections.`)
    return {seconds: 0}
  }
  const started = performance.now()
  const deadline = started + ((maxAnimationSeconds - options.spent) / Math.max(1, sharing)) * 1000
  const {animations, refused} = await recordAnimations(directory, projection.id, show, {...options, deadline})
  if (animations.length) projection.animations = animations
  return {refused, seconds: (performance.now() - started) / 1000}
}

/**
 * Records each of `recordings` (`{projection, notes}`, and what `show` needs) in turn with animateProjection, as the
 * `show` that `show(recording)` returns, sharing the run's maxAnimationSeconds fairly: each gets an equal share of what
 * is left, and what one doesn't use goes to those after it, so the first can't spend the time of the rest. Each
 * projection keeps its `notes`. A CLI from before --apng records none after the first (`refuse` says so). Returns the
 * seconds they took together.
 * @param {{show: (recording: any) => Function, refuse: () => void, maxWidth?: string, failure: (result: any) => string}} options
 */
export async function animateProjections(directory, recordings, {show, refuse, ...options}) {
  let seconds = 0
  for (const [index, recording] of recordings.entries()) {
    const {projection, notes} = recording
    const sharing = recordings.length - index
    const recorded = await animateProjection(directory, projection, show(recording), {...options, notes, spent: seconds, sharing})
    seconds += recorded.seconds
    if (notes.length) projection.notes = notes
    if (recorded.refused) {
      refuse()
      break
    }
  }
  return seconds
}

/**
 * The snapshots.json entries of the animated images publish commits, beside every still: each no larger than one
 * image publish takes, and together within what it takes at once, the earliest projections first. The rest stay in
 * the comparison artifact, with a note on their projection. Each projection's `animations` lose the `bytes`
 * recordAnimations measured, which the index doesn't keep; the log says how many, how large and how long (`seconds`).
 */
export function publishedAnimations(directory, projections, seconds) {
  const animated = projections.filter(projection => projection.animations)
  if (!animated.length) return []
  const stills = projections.flatMap(projection => projection.images ?? [])
  let total = stills.reduce((sum, image) => sum + statSync(path.join(directory, image.path)).size, 0)
  let recorded = 0
  const listed = []
  for (const projection of animated) {
    const bytes = projection.animations.reduce((sum, image) => sum + image.bytes, 0)
    recorded += bytes
    if (projection.animations.every(image => image.bytes <= maxImageBytes) && total + bytes <= maxImagesBytes) {
      total += bytes
      listed.push(
        ...projection.animations.map(({theme, path: file, sha256: digest}) => ({
          id: projection.id,
          theme,
          path: file,
          sha256: digest,
          animated: true,
        })),
      )
    } else {
      const note = `Shown still: its animated images, ${megabytes(bytes)} together, are too large to publish; they're in the comparison artifact.`
      projection.notes = [...(projection.notes ?? []), note]
    }
    for (const image of projection.animations) delete image.bytes
  }
  console.log(`Animated ${animated.length} of ${projections.length} projections, ${megabytes(recorded)} in ${Math.round(seconds)} s`)
  return listed
}
