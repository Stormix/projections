// A summary figure's noun in the viewer's language: a renderer names the definition's noun a count is in
// (`SummaryCountNoun.definition`), and the host words it from the definition's catalogs (decision 0099).
import {catalogNounData, frameMessages, type NounData} from '@githubnext/projections-renderer-sdk/presentation'
import type {FrameCatalog} from '@githubnext/projections-renderer-sdk/protocol'
import type {SummaryFigure} from './summary.js'
import {hostMessagesLocale} from './constants.js'

/**
 * `figures` with each count's noun that names the definition's (`noun.definition`) as the first locale of `locale`'s
 * chain words it in the definition's `catalogs`, its forms, grammar and locale included (`definitionNoun`). Only the
 * words a figure says change: the figures are grouped, counted and filtered by the renderer's own words beforehand
 * (`summaryFigures`), so the viewer's language never changes what a figure counts. A noun no catalog of the chain words
 * keeps the renderer's English, and without catalogs `figures` are as they came.
 */
export function definitionNouns(
  figures: SummaryFigure[],
  catalogs: Readonly<Record<string, FrameCatalog>> | undefined,
  locale: string,
): SummaryFigure[] {
  // The catalogs a frame of the locale is sent, so the bar says what the frame says.
  const messages = frameMessages(catalogs, locale)
  if (!messages) return figures
  // The chain's catalogs in its order, each already canonical and bounded (`frameMessages`).
  const locales = Object.entries(messages.definition ?? {})
  // The English chain's, for a count message the host says in English (an override, or the English fallback).
  const english = Object.entries(frameMessages(catalogs, hostMessagesLocale)?.definition ?? {})
  return figures.map(figure => {
    // The first locale of the chain that words any of its kinds' nouns, and in it the first kind, whichever kind the
    // figure started with.
    const pointers = figure.kinds.flatMap(kind => (kind.definition === undefined ? [] : [kind.definition]))
    const noun = firstWorded(locales, pointers)
    const sourceNoun = firstWorded(english, pointers) ?? figure.noun
    if (noun && sourceNoun) return {...figure, noun, sourceNoun}
    else if (noun) return {...figure, noun}
    else return figure
  })
}

/**
 * The noun of the first of `locales` (each a locale and its catalog, in the chain's order) that words any of
 * `pointers`, and in it the first of them, read straight from the catalog; undefined if none does.
 */
function firstWorded(locales: readonly (readonly [string, FrameCatalog])[], pointers: readonly string[]): NounData | undefined {
  for (const [locale, catalog] of locales) {
    for (const pointer of pointers) {
      const entry = Object.hasOwn(catalog, pointer) ? catalog[pointer] : undefined
      if (entry !== undefined && typeof entry !== 'string') return catalogNounData(entry, locale)
    }
  }
  return undefined
}
