// The checks of what a renderer draws in its frame: legend, overflow, relationships, content top and identifiers.
import type {ComparisonMode} from '@githubnext/projections-renderer-sdk/protocol'
import type {ContentTop, EntitySample, IdentifierMeasurement, OverflowMeasurement, StageSubject} from '../../types.js'
import type {CheckDriver} from '../catalog.js'
import {Skip, progressModes, primaryMode, limit, label, type Checks} from '../support.js'
import {besideAcknowledgementMs, contentTopSlack, midProgress} from '../../constants.js'

type ContentCheck = 'legend' | 'phone-overflow' | 'stage-overflow' | 'relationships' | 'content-top' | 'identifiers'

export const contentChecks: Pick<Checks, ContentCheck> = {
  async legend(driver, subject, {modes}) {
    const mode = primaryMode(subject, modes)
    // A renderer presented as a diff has no progress to scrub.
    const progresses = subject.mode === 'comparison' && !mode.comparisonMode ? [0, midProgress, 1] : [1]
    await driver.load(subject, {progress: progresses[0]!, ...mode})
    const failures: string[] = []
    const sent: [number, string][] = []
    for (const progress of progresses) {
      if (progresses.length > 1) await driver.seek(progress)
      await driver.measure('settle')
      // The legend message travels beside the paint acknowledgement; give it a moment.
      await driver.sleep(besideAcknowledgementMs)
      const found = await driver.measure<string[]>('legends')
      if (found.length) {
        failures.push(
          `At ${label(progress)}, the renderer draws ${found.length} ${found.length === 1 ? 'legend' : 'legends'} in its frame (${found.join(', ')}); send it to the host instead, which draws it once beside every pane.`,
        )
      }
      sent.push([progress, JSON.stringify((await driver.state()).legend ?? null)])
    }
    const [first] = sent
    for (const [progress, legend] of sent.slice(1)) {
      if (legend !== first![1]) {
        failures.push(`The legend changes while scrubbing: ${first![1]} at ${label(first![0])} but ${legend} at ${label(progress)}.`)
      }
    }
    return failures
  },

  async 'phone-overflow'(driver, subject, {phoneWidth, modes}) {
    return overflowAt(driver, subject, modes, phoneWidth)
  },

  async 'stage-overflow'(driver, subject, {stageWidths, modes}) {
    const failures: string[] = []
    for (const width of stageWidths) failures.push(...(await overflowAt(driver, subject, modes, width, {panes: true})))
    return failures
  },

  async relationships(driver, subject, {modes, rendererOptions}) {
    if (rendererOptions.showRelationships === false) throw new Skip('The presentation turns relationships off (showRelationships: false).')
    const state = await driver.load(subject, {progress: 1, ...primaryMode(subject, modes)})
    if (state.capabilities?.drawsRelationships === false) {
      throw new Skip('The renderer declares drawsRelationships: false: it deliberately draws no relationships.')
    }
    await driver.measure('settle')
    const drawn = new Set(await driver.measure<string[]>('entities'))
    const shown = subject.mode === 'comparison' ? subject.after : subject.extraction
    // A presentation that draws one relationship kind expects only that kind.
    const kind =
      typeof rendererOptions.relationships === 'string' && rendererOptions.relationships !== 'all'
        ? rendererOptions.relationships
        : undefined
    const expected = shown.relationships.filter(link => drawn.has(link.from) && drawn.has(link.to) && (!kind || link.kind === kind))
    if (!expected.length) {
      throw new Skip(
        kind
          ? `No ${kind} relationship, the kind the presentation draws, connects two entities the renderer draws.`
          : 'No relationship connects two entities the renderer draws.',
      )
    }
    if (expected.some(link => drawn.has(link.id))) return []
    // A card may present a relationship it stands for rather than draw it apart (the kit's `EntityCard` `aliases`), such as
    // the containment that puts it in its group: that draws it too. Read only here, as most renderers pass above.
    const presented = new Set((await driver.measure<EntitySample[]>('samples')).flatMap(sample => sample.aliases ?? []))
    if (expected.some(link => presented.has(link.id))) return []
    return [
      `The extraction has ${expected.length} ${expected.length === 1 ? 'relationship' : 'relationships'} between drawn entities (for example "${expected[0]!.id}"), but no element is marked as one: put the relationship's ID in data-entity-id on what draws it (or in data-entity-aliases on a card presenting it), or declare capabilities.drawsRelationships: false if it deliberately draws none.`,
    ]
  },

  async 'content-top'(driver, subject, {modes, phoneWidth}) {
    const failures: string[] = []
    for (const width of [undefined, phoneWidth]) {
      await driver.load(subject, {progress: 1, ...primaryMode(subject, modes), ...(width !== undefined && width !== 0 ? {width} : {})})
      await driver.measure('settle')
      const top = await driver.measure<ContentTop>('contentTop')
      if (Number.isFinite(top.top) && top.top > top.allowance + contentTopSlack) {
        failures.push(
          `${width !== undefined && width !== 0 ? `At ${width}px` : 'At full width'}, the content starts ${top.top}px below the frame top (${top.element}); keep it within the stage padding, ${top.allowance}px.`,
        )
      }
    }
    return failures
  },

  async identifiers(driver, subject, {modes, phoneWidth}) {
    let count = 0
    const failures: string[] = []
    for (const width of [undefined, phoneWidth]) {
      await driver.load(subject, {progress: 1, ...primaryMode(subject, modes), ...(width !== undefined && width !== 0 ? {width} : {})})
      const measured = await identifiersAt(driver, width !== undefined && width !== 0 ? `At ${width}px` : 'At full width')
      count += measured.count
      failures.push(...measured.failures)
    }
    if (!count) throw new Skip('The renderer marks no identifiers (data-projections-identifier).')
    return failures.slice(0, limit)
  },
}

async function identifiersAt(driver: CheckDriver, where: string): Promise<{count: number; failures: string[]}> {
  await driver.measure('settle')
  const measured = await driver.measure<IdentifierMeasurement>('identifiers')
  return {count: measured.count, failures: measured.proportional.map(item => `${where}: ${item}, not a monospace font.`)}
}

/**
 * Where the renderer document scrolls sideways in a frame `width` px wide: in the diff, when declared, and at the
 * start, middle and end of the animation (the endpoints of a two-pane mode; once for an extraction). With `panes`, a
 * renderer without an animation is measured in its held Before and After panes, highlighted as a host holds them.
 */
async function overflowAt(
  driver: CheckDriver,
  subject: StageSubject,
  modes: readonly ComparisonMode[],
  width: number,
  {panes = false}: {panes?: boolean} = {},
): Promise<string[]> {
  const failures: string[] = []
  const measure = async (where: string) => {
    await driver.measure('settle')
    const overflow = await driver.measure<OverflowMeasurement>('overflow')
    if (overflow.scrollWidth > overflow.clientWidth + 1) {
      failures.push(
        `At ${where} and ${width}px, the document is ${overflow.scrollWidth}px wide for a ${overflow.clientWidth}px viewport${overflow.offenders.length ? `: ${overflow.offenders.join(', ')}` : ''}.`,
      )
    }
  }
  if (subject.mode === 'comparison' && modes.includes('diff')) {
    await driver.load(subject, {progress: 1, width, comparisonMode: 'diff'})
    await measure('the diff')
  }
  const paned = panes && subject.mode === 'comparison' && !modes.includes('animated') ? heldPaneMode(modes) : undefined
  if (paned) {
    for (const [pane, progress] of [
      ['before', 0],
      ['after', 1],
    ] as const) {
      await driver.load(subject, {progress, width, comparisonMode: paned, pane, highlighting: 1})
      await measure(`the held ${pane === 'before' ? 'Before' : 'After'} pane`)
    }
    return failures
  }
  const progresses = overflowProgresses(subject, modes)
  if (!progresses.length) return failures
  await driver.load(subject, {progress: progresses[0]!, width})
  for (const progress of progresses) {
    await driver.seek(progress)
    await measure(label(progress))
  }
  return failures
}

/** The progresses a frame is measured at: the animation's start, middle and end, or a two-pane mode's endpoints. */
function overflowProgresses(subject: StageSubject, modes: readonly ComparisonMode[]): number[] {
  if (subject.mode !== 'comparison') return [1]
  if (modes.includes('animated')) return [0, midProgress, 1]
  if (modes.some(mode => progressModes.includes(mode))) return [0, 1]
  return []
}

/** The declared mode that holds Before and After as panes, if any: side by side, else swipe. */
function heldPaneMode(modes: readonly ComparisonMode[]): ComparisonMode | undefined {
  return modes.find(mode => mode === 'side-by-side' || mode === 'swipe')
}
