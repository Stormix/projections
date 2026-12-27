// The drawn-reported check: a renderer says what it draws (the renderer message `drawn`) before it acknowledges painting.
import {drawnRemedy, drawnSinceSdk} from '@githubnext/projections-renderer-sdk/protocol'
import {primaryMode, type Checks} from '../support.js'
import type {CheckDriver} from '../driver.js'
import type {StageSubject} from '../../types.js'
import {readableSdkVersion, sdkBeforeDrawn, type RendererSdk} from '../../measure/sdk.js'
import {undrawnKindsNamed} from '../../constants.js'

const breach = 'The renderer acknowledged painting without saying what it draws first (the renderer message `drawn`).'
const partHint = "Report anything a kit renderer lays out beyond the kit's components with `useDrawnPart`."
const unknownSdk: RendererSdk = {version: null, sendsDrawn: false}

/** The renderer SDK the presented document carries, as the probe reads it; unknown if it can't say. */
async function presentedSdk(driver: CheckDriver): Promise<RendererSdk> {
  try {
    const sdk: unknown = await driver.measure('sdk')
    if (typeof sdk !== 'object' || sdk === null) return unknownSdk
    const {version, sendsDrawn} = sdk as Partial<RendererSdk>
    return {version: readableSdkVersion(version), sendsDrawn: sendsDrawn === true}
  } catch {
    return unknownSdk
  }
}

/** What the subject presents, as the failure names it: its entities by kind (`` `service`, `job` ``). */
function subjectEntities(subject: StageSubject): string {
  const extractions = subject.mode === 'extraction' ? [subject.extraction] : [subject.before, subject.after]
  const kinds = [...new Set(extractions.flatMap(extraction => extraction.entities.map(entity => entity.kind)))].toSorted()
  const named = kinds.slice(0, undrawnKindsNamed).map(kind => `\`${kind}\``)
  const more = kinds.length - named.length
  if (!kinds.length) return 'this document, which has no entities'
  if (more > 0) return `these entities (kinds ${named.join(', ')} and ${more} more)`
  return `these entities (${kinds.length === 1 ? 'kind' : 'kinds'} ${named.join(', ')})`
}

/**
 * Why the renderer painted without saying what it draws. A bundle built with an SDK before `drawnSinceSdk`, by the
 * version it records or, for one that records none, by holding no sender of `drawn`, is rebuilt. Any other drew nothing
 * it reports for the subject's entities: a kit renderer sends `drawn` once a card, table row, group or fold it draws
 * reports itself, so a view that draws none of these kinds sends nothing.
 */
function undrawnCause(sdk: RendererSdk, subject: StageSubject): string {
  if (sdk.version && sdkBeforeDrawn(sdk.version)) {
    return `Its bundle was built with renderer SDK ${sdk.version}, before ${drawnSinceSdk}, which didn't send it: rebuild the bundle against the current SDK. ${partHint}`
  }
  if (!sdk.version && !sdk.sendsDrawn) return `${drawnRemedy} ${partHint}`
  const built = sdk.version ? `Its bundle was built with renderer SDK ${sdk.version}, which sends it` : "Its bundle's renderer SDK sends it"
  return (
    `${built} once anything the renderer draws reports itself, so the renderer drew nothing for ${subjectEntities(subject)}. ` +
    'Check how the renderer handles these kinds: a kit renderer reports each card, table row, group and fold it draws, so a view that draws none of them reports nothing. ' +
    `${partHint} A renderer on the SDK alone calls \`client.drawn({items, changes})\` for each document before acknowledging its paint.`
  )
}

/**
 * Requires the report, not particular counts: what a picture draws is the renderer's to say, and a view that
 * aggregates (a chart of line kinds over languages) can rightly draw no change for a comparison that has some.
 */
export const drawnChecks: Pick<Checks, 'drawn-reported'> = {
  async 'drawn-reported'(driver, subject, {modes}) {
    // The state as it was when the renderer acknowledged its first paint of the documents.
    const {drawn} = await driver.load(subject, {progress: 1, ...primaryMode(subject, modes)})
    if (drawn) return []
    return [`${breach} ${undrawnCause(await presentedSdk(driver), subject)}`]
  },
}
