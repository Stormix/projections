// A summary figure in words: its count, and what pressing its toggles does.
import {summaryCountText, type SummaryDelta} from '@githubnext/projections-renderer-sdk/presentation'
import type {SummaryFigure} from './summary.js'
import type {SummaryCountNoun} from '@githubnext/projections-renderer-sdk/protocol'
import {formatHostMessage, formatHostMessageIn, hostMessageWordedIn, hostMessages, type HostMessages} from './messages.js'

/**
 * `count` of a figure's items in its words, in the host's `messages` (its English by default): `3 tables`
 * (`summary.count`), the noun's form for the count in its own language, or for a kind nothing names, the kind as
 * written, `service (3)` (`kindCountText`). Either is in `locale`'s digits where it names one and no catalog worded the
 * message.
 */
export function figureText(
  figure: Pick<SummaryFigure, 'noun' | 'sourceNoun' | 'kinds'>,
  count: number,
  locale?: string,
  messages: HostMessages = hostMessages,
): string {
  if (figure.noun) {
    const noun = countNoun(figure, figure.noun, messages)
    // The built-in pattern says a translated noun's count in its language's digits unless the caller names a locale.
    return formatHostMessageIn(locale ?? nounLocale(noun), 'summary.count', {count, noun}, messages)
  } else return summaryCountText(count, figure.noun, locale, figure.kinds[0]?.kind ?? '')
}

/** The language subtag of `locale` (`pt` of `pt-BR`). */
const languageOf = (locale: string): string => new Intl.Locale(locale).language

/** The locale a noun's words are in, where a catalog gave them (`catalogNounData`). */
function nounLocale(noun: SummaryCountNoun): string | undefined {
  const locale: unknown = Reflect.get(noun, 'locale')
  if (typeof locale === 'string') return locale
  else return undefined
}

/**
 * The noun `summary.count` says: the viewer's (`noun`), unless an override or a catalog worded the message in another
 * language than the noun's, English along the viewer's chain, which then says the English words (`sourceNoun`) rather
 * than mix two languages.
 */
function countNoun(figure: Pick<SummaryFigure, 'sourceNoun'>, noun: SummaryCountNoun, messages: HostMessages): SummaryCountNoun {
  const worded = hostMessageWordedIn('summary.count', messages)
  const said = nounLocale(noun)
  if (!figure.sourceNoun || worded === undefined || said === undefined) return noun
  else if (languageOf(worded) === languageOf(said)) return noun
  else return figure.sourceNoun
}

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
