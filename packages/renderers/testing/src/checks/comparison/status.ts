// The checks of change status: in reserved space, and stated as text.
import type {ComparisonMode} from '@githubnext/projections-renderer-sdk/protocol'
import type {EntityLabels, EntitySample, EntityText, OpeningMeasurement, StageSubject} from '../../types.js'
import {Skip, progressModes, limit, samples, label, type Checks} from '../support.js'
import type {CheckDriver} from '../catalog.js'
import {changedEntities, pick} from './support.js'
import {noHeightAttempts, quarterProgresses, sampledSteps, sizeAttempts} from '../../constants.js'

/** A change's status as its words start a status line, written out: an unchanged item that has a change was renamed. */
const statusStarts = {added: 'Added', removed: 'Removed', modified: 'Modified', renamed: 'Renamed', unchanged: 'Renamed'} as const

export const statusChecks: Pick<Checks, 'stable-layout' | 'status-text'> = {
  async 'stable-layout'(driver, subject, {modes}) {
    if (subject.mode !== 'comparison') throw new Skip('Single extractions show no change status.')
    const failures: string[] = []
    if (modes.includes('diff')) {
      await driver.load(subject, {progress: 1, comparisonMode: 'diff', highlighting: 1})
      await sized(driver)
      const on = await samples(driver)
      const framedOn = await framed(driver)
      await driver.load(subject, {progress: 1, comparisonMode: 'diff', highlighting: 'off'})
      await sized(driver)
      const moved = shifted(on, await samples(driver), 'In the diff')
      // Two loads of one diff that differ: say how each was framed, so a difference the frame makes shows.
      if (moved.length) moved.push(`In the diff, the frame with highlighting ${framedOn}; without it ${await framed(driver)}.`)
      failures.push(...moved)
    }
    const progresses = progressSamples(modes)
    if (progresses.length) await driver.load(subject, {progress: progresses[0]!})
    for (const progress of progresses) {
      await driver.seek(progress, {highlighting: 1})
      const on = await samples(driver)
      // Signs grow only while a comparison plays: elsewhere they are whole or absent.
      if (modes.includes('animated')) failures.push(...(await grown(driver, `At ${label(progress)}`)))
      await driver.seek(progress, {highlighting: 0})
      failures.push(...shifted(on, await samples(driver), `At ${label(progress)}`))
      if (failures.length >= limit) break
    }
    return failures.slice(0, limit)
  },

  async 'status-text'(driver, subject, {modes}) {
    if (subject.mode !== 'comparison') throw new Skip('Single extractions show no change status.')
    if (!changedEntities(subject.comparison).length) throw new Skip('The comparison changes no entities.')
    const names = labelsOf(subject)
    const failures: string[] = []
    if (modes.includes('diff')) {
      await driver.load(subject, {progress: 1, comparisonMode: 'diff', highlighting: 1})
      await driver.measure('settle')
      failures.push(...missingStatus(await driver.measure<EntityText[]>('statusText', names), statusOf(subject), subject, 'In the diff'))
    }
    if (modes.includes('animated')) {
      const state = await driver.load(subject, {progress: 0})
      const ends = state.steps.filter(end => end > 0 && end < 1)
      // Each step's own changes. A relationship's step also touches its ends (`touched`), which may take its emphasis
      // (highlight-scope allows it), but an end changed by a later step has no status to state yet.
      const touches = subject.comparison.steps.map(step => new Set(step.changes))
      if (ends.length === touches.length) {
        for (const [index, end] of pick([...ends.entries()], sampledSteps)) {
          await driver.seek(end, {highlighting: 1})
          await driver.measure('settle')
          failures.push(
            ...missingStatus(
              await driver.measure<EntityText[]>('statusText', names),
              statusOf(subject, touches[index]),
              subject,
              `After step ${index + 1}`,
            ),
          )
          if (failures.length >= limit) break
        }
      }
    } else if (modes.some(mode => progressModes.includes(mode))) {
      // Two panes, as a host presents them: each names its side's changes, Before its removals and changes, After its
      // additions and changes.
      for (const progress of [0, 1]) {
        await driver.load(subject, {progress, highlighting: 1, pane: progress === 0 ? 'before' : 'after'})
        await driver.measure('settle')
        const expected = new Map([...statusOf(subject)].filter(([, word]) => word !== (progress === 0 ? 'Added' : 'Removed')))
        failures.push(
          ...missingStatus(
            await driver.measure<EntityText[]>('statusText', names),
            expected,
            subject,
            `At ${label(progress)} with highlighting`,
          ),
        )
      }
    }
    return failures.slice(0, limit)
  },
}

export const statusWords = /\b(Added|Removed|Modified|Renamed|Moved)\b/u

/**
 * A status stated as text, in any case: a status is one string, whose later words continue it in lower case
 * (`Superseded and modified`, the kit's `joinStatusLabels`).
 */
const statedStatus = /\b(?:Added|Removed|Modified|Renamed|Moved)\b/iu

/** Progress values a renderer is presented at in its progress modes: through the transition when animated, else the endpoints. */
function progressSamples(modes: readonly ComparisonMode[]): number[] {
  if (modes.includes('animated')) return [...quarterProgresses]
  return modes.some(mode => progressModes.includes(mode)) ? [0, 1] : []
}

/**
 * Waits, a bounded while, for the frame to reach the height the renderer last asked for. A load resolves at the
 * renderer's first painted frame, which a new frame paints at its initial height before the host has applied the
 * renderer's request; a reused frame already has it. Two loads compared before that round trip differ by the frame,
 * not the renderer.
 */
async function sized(driver: CheckDriver): Promise<void> {
  for (let attempt = 0; attempt < sizeAttempts; attempt++) {
    const asked = (await driver.state()).height
    // A renderer that asks for no height keeps the frame the host gives it.
    if (asked === undefined && attempt >= noHeightAttempts) return
    if (asked !== undefined && Math.abs((await driver.measure<OpeningMeasurement>('opening')).viewport.height - asked) < 1) return
    await driver.measure('settle')
  }
}

/** How the stage is framed now: the frame's size, the height the renderer asked for, and each zoomable canvas's visible area and drawn content. */
async function framed(driver: CheckDriver): Promise<string> {
  const {viewport, canvases} = await driver.measure<OpeningMeasurement>('opening')
  const asked = (await driver.state()).height
  const areas = canvases.map(
    canvas => `canvas [${canvas.area.join(', ')}] drawing [${canvas.content?.join(', ') ?? ''}] at zoom ${canvas.zoom}`,
  )
  return `${viewport.width}×${viewport.height}${asked === undefined ? '' : ` (asked for ${asked})`}${areas.length ? `, ${areas.join('; ')}` : ''}`
}

/**
 * What growing marks (a chip's sign growing in, `data-projections-grows`) move now: compared with every mark at its
 * widest, only the marks and what shares their lines may move, along them; whatever holds them keeps its box.
 */
async function grown(driver: CheckDriver, where: string): Promise<string[]> {
  return (await driver.measure<string[]>('growth')).map(failure => `${where}, ${failure}`)
}

/**
 * Entities that status moved or resized: each whose box differs with highlighting and without it, compared where it
 * sits in what scrolls around it when both samples say (so highlighting that scrolls a change into view moves nothing,
 * and a shift a scroll hides still counts), else in the viewport.
 */
function shifted(on: Map<string, EntitySample>, off: Map<string, EntitySample>, where: string): string[] {
  const failures: string[] = []
  for (const [key, sample] of on) {
    const other = off.get(key)
    if (!other) continue
    const [before, after] = other.placed && sample.placed ? [placedBox(other), placedBox(sample)] : [other.box, sample.box]
    if (before.join(',') !== after.join(',')) {
      const scrolled = before !== other.box ? ' in what scrolls around it' : ''
      failures.push(
        `${where}, "${key}" is at [${before.join(', ')}]${scrolled} without highlighting but [${after.join(', ')}] with it: status must not move or resize anything.`,
      )
    }
  }
  return failures
}

/** A sample's box where it sits in what scrolls around it: its `placed` corner, at its size. */
function placedBox({placed = [0, 0], box}: EntitySample): number[] {
  return [...placed, box[2], box[3]]
}

/** Each item's labels in either revision, by ID: what names it where it is drawn (`EntityText.outOfView`). */
function labelsOf(subject: Extract<StageSubject, {mode: 'comparison'}>): EntityLabels {
  // A map, not an object, so any ID (`constructor`, `__proto__`) is an entry of its own.
  const labels = new Map<string, string[]>()
  for (const extraction of [subject.before, subject.after]) {
    for (const item of [...extraction.entities, ...extraction.relationships]) {
      if (item.label === undefined) continue
      const known = labels.get(item.id) ?? []
      if (!known.includes(item.label)) labels.set(item.id, [...known, item.label])
    }
  }
  return Object.fromEntries(labels)
}

/** Entities whose change a status should name, with the word expected. */
function statusOf(subject: Extract<StageSubject, {mode: 'comparison'}>, ids?: ReadonlySet<string>): Map<string, string> {
  const result = new Map<string, string>()
  for (const change of changedEntities(subject.comparison)) {
    if (ids && ![change.id, ...change.before, ...change.after].some(id => ids.has(id))) continue
    const word = statusStarts[change.status]
    result.set(change.id, word)
  }
  return result
}

function missingStatus(
  texts: EntityText[],
  expected: Map<string, string>,
  subject: Extract<StageSubject, {mode: 'comparison'}>,
  where: string,
): string[] {
  const failures: string[] = []
  for (const [id, word] of expected) {
    const change = subject.comparison.changes.find(item => item.id === id)!
    const ids = new Set([id, ...change.before, ...change.after])
    const drawn = texts.filter(text => ids.has(text.id))
    if (!drawn.length) continue
    // A status part the renderer marks (`data-change-status`) states it in the renderer's words, in any language;
    // unmarked, only the English words count.
    if (!drawn.some(text => statedStatus.test(text.text) || (text.marked ?? []).length > 0)) {
      failures.push(
        `${where}, the ${word.toLowerCase()} "${id}" states no status as text (expected "${word}" or another status word, or a status part marked data-change-status).`,
      )
    }
    // Words drawn for the eye but out of its view say nothing to it: the item shows, its status doesn't.
    const hidden = drawn.flatMap(text => text.outOfView ?? [])
    if (hidden.length) {
      failures.push(
        `${where}, the ${word.toLowerCase()} "${id}" is in view but its status ("${hidden[0]}") is drawn out of view, past the edge of a box that scrolls or clips it: keep its status in view, as the kit's DataTable keeps its Change column.`,
      )
    }
  }
  return failures
}
