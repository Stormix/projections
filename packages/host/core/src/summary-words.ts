// A summary figure in words: its count, and what pressing its toggles does.
import {summaryCountText, type SummaryDelta} from '@githubnext/projections-renderer-sdk/presentation'
import type {SummaryFigure} from './summary.js'
import {formatHostMessage, hostMessages, type HostMessages} from './messages.js'

/**
 * `count` of a figure's items in its words: `3 tables`, or for a kind nothing names, the kind as written, `service (3)`
 * (`kindCountText`).
 */
export const figureText = (figure: Pick<SummaryFigure, 'noun' | 'kinds'>, count: number, locale?: string): string =>
  summaryCountText(count, figure.noun, locale, figure.kinds[0]?.kind ?? '')

/**
 * What pressing a filter toggle does, as its tooltip, in the host's `messages` (its English by default):
 * `Show every item` while it is pressed, else `Show only the tables` (`summary.show-only`), or for a kind nothing names,
 * `Show only service` (`summary.show-only-kind`).
 */
export const summaryToggleTitle = (figure: SummaryFigure, pressed: boolean, messages: HostMessages = hostMessages): string => {
  if (pressed) return messages['filter.show-every-item']
  else if (figure.noun) return formatHostMessage('summary.show-only', {things: figure.noun.plural}, messages)
  else return formatHostMessage('summary.show-only-kind', {kind: figure.kinds[0]?.kind ?? ''}, messages)
}

/**
 * What pressing one of a count figure's change counts does: `Show every item` while it is pressed, else
 * `Show only the tables added` (`summary.show-only-delta`), or for a kind nothing names, `Show only service added`
 * (`summary.show-only-kind-delta`).
 */
export const summaryDeltaTitle = (
  figure: SummaryFigure,
  delta: SummaryDelta,
  pressed: boolean,
  messages: HostMessages = hostMessages,
): string => {
  if (pressed) return messages['filter.show-every-item']
  else if (figure.noun) return formatHostMessage('summary.show-only-delta', {things: figure.noun.plural, delta}, messages)
  else return formatHostMessage('summary.show-only-kind-delta', {kind: figure.kinds[0]?.kind ?? '', delta}, messages)
}
