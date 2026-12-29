// The check that a view opens at its start unless the host asks for a focus, and on what a focus names when it does:
// probe calls `opening`.
import type {ComparisonMode, FilterPayload, RendererFocus} from '@githubnext/projections-renderer-sdk/protocol'
import type {OpeningMeasurement, StageSubject} from '../../types.js'
import type {CheckDriver} from '../catalog.js'
import {openingFrame} from '../../constants.js'
import {Passed, Skip, limit, type Checks} from '../support.js'
import {canvasFinding} from './opening.js'

/** The Changes scope as a host that predates `FilterPayload.scope` sends it: a scope that must not move the view either. */
const changesOnly: FilterPayload = {query: '', changesOnly: true, ids: null}

/** A focus on a comparison's changes, as `--focus changes` and an agent's focus ask for. */
const onChanges: RendererFocus = {on: 'changes'}

/** Scroll that counts as the start, CSS px: rounding at a fractional device scale. */
const startSlack = 1

const startFix =
  'open at the start: only a focus the host asks for (RendererFocus) moves the opening view; a diff, the Changes ' +
  "scope or the frame's size never does (the kit's useOpeningReveal reveals only focusedIds)."

/** One way a host opens the subject: a comparison mode and its first progress, or an extraction. */
interface Presentation {
  name: string
  comparisonMode?: ComparisonMode
  progress: number
}

/** The diff when the renderer offers it, and one progress mode at its start, or one revision. */
function presentations(subject: StageSubject, modes: readonly ComparisonMode[]): Presentation[] {
  if (subject.mode !== 'comparison') return [{name: 'one revision', progress: 1}]
  const progressMode = modes.find(mode => mode !== 'diff')
  return [
    ...(modes.includes('diff') ? [{name: 'the diff', comparisonMode: 'diff' as const, progress: 1}] : []),
    ...(progressMode ? [{name: progressMode.replaceAll('-', ' '), comparisonMode: progressMode, progress: 0}] : []),
  ]
}

/** Opens `subject` as `presentation` in a frame of fixed size and measures where it opened. */
async function open(
  driver: CheckDriver,
  subject: StageSubject,
  presentation: Presentation,
  width: number | undefined,
  extra: {filter?: FilterPayload; focus?: RendererFocus} = {},
): Promise<OpeningMeasurement> {
  const phone = width !== undefined && width !== 0
  await driver.load(subject, {
    progress: presentation.progress,
    height: phone ? openingFrame.phoneHeight : openingFrame.height,
    ...(phone ? {width} : {}),
    ...(presentation.comparisonMode ? {comparisonMode: presentation.comparisonMode} : {}),
    ...extra,
  })
  await driver.measure('settle')
  // Relationships are lines, which may cross an edge of the view, unlike the cards they join (see `opening`).
  return driver.measure<OpeningMeasurement>('opening', relationshipIds(subject))
}

/** The IDs of the relationships the subject holds, in either revision. */
function relationshipIds(subject: StageSubject): string[] {
  const extractions = subject.mode === 'comparison' ? [subject.before, subject.after] : [subject.extraction]
  return extractions.flatMap(extraction => extraction.relationships.map(link => link.id))
}

/** What is scrolled away from its start, outside a zoomable canvas (which `opens-fitted` checks): none at the start. */
function awayFromStart(measured: OpeningMeasurement): string[] {
  const {top, left} = measured.scroll
  const document = Math.abs(top) > startSlack || Math.abs(left) > startSlack ? [`the document scrolled to [${left}, ${top}]`] : []
  return [...document, ...measured.scrolled]
}

export const opensAtStartChecks: Pick<Checks, 'opens-at-start'> = {
  async 'opens-at-start'(driver, subject, {modes, phoneWidth}) {
    const failures: string[] = []
    const notes: string[] = []
    const comparing = subject.mode === 'comparison'
    for (const width of [undefined, phoneWidth]) {
      for (const presentation of presentations(subject, modes)) {
        const size = width !== undefined && width !== 0 ? `${width}px` : 'full width'
        // Without a focus, and in the Changes scope, which narrows the view but never moves it.
        for (const scope of comparing ? [undefined, changesOnly] : [undefined]) {
          const measured = await open(driver, subject, presentation, width, scope ? {filter: scope} : {})
          const where = `At ${size} (${measured.viewport.width}×${measured.viewport.height}), ${presentation.name}${scope ? ' in the Changes scope' : ''}, with no focus`
          const away = awayFromStart(measured)
          if (away.length) failures.push(`${where}, opens away from its start: ${away.join('; ')}; ${startFix}`)
          else notes.push(`${where}: at its start.`)
          // A zoomable canvas opens fitted or on the start of its content in the Changes scope too, which `opens-fitted`
          // (loading no scope) doesn't present.
          for (const canvas of scope ? measured.canvases : []) {
            const finding = canvasFinding(canvas, where, true)
            if ('failure' in finding) failures.push(finding.failure)
          }
        }
      }
    }
    // An explicit focus on the changes still moves the view to one: the diff, where the kit marks them (`data-change`).
    if (comparing && modes.includes('diff')) {
      const diff = {name: 'the diff', comparisonMode: 'diff' as const, progress: 1}
      const unfocused = await open(driver, subject, diff, undefined)
      const focused = await open(driver, subject, diff, undefined, {focus: onChanges})
      const where = `At full width, the diff with focus {on: 'changes'}`
      const canvasChanges = focused.canvases.reduce((sum, canvas) => sum + canvas.changes.count, 0)
      const canvasInView = focused.canvases.reduce((sum, canvas) => sum + canvas.changes.inView, 0)
      const count = focused.changes.count + canvasChanges
      const inView = focused.changes.inView + canvasInView
      const hidden = unfocused.changes.inView + unfocused.canvases.reduce((sum, canvas) => sum + canvas.changes.inView, 0) === 0
      if (!count) notes.push(`${where}: no change is marked (data-change), so its landing isn't measured.`)
      else if (!inView) {
        const zooms = focused.canvases.map(canvas => `${canvas.element} at zoom ${canvas.zoom}`).join(', ')
        failures.push(
          `${where}, opens with none of its ${count} changes in view (the document scrolled to [${focused.scroll.left}, ${focused.scroll.top}]${zooms ? `, ${zooms}` : ''}); a focus the host asks for opens on what it names (the kit's useOpeningReveal, or a canvas's focusArea).`,
        )
      } else notes.push(`${where}: ${inView} of ${count} changes in view${hidden ? ', none of which open in view without it' : ''}.`)
    }
    if (!notes.length && !failures.length) throw new Skip('The subject presents nothing to open.')
    if (!failures.length) throw new Passed(notes)
    return failures.slice(0, limit)
  },
}
