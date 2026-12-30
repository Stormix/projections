import {useLayoutEffect, useState, type RefObject} from 'react'
import {
  summaryCounts,
  summaryDeltas,
  summaryFigureKey,
  summaryItems,
  summaryDeltaText,
  type SubjectPresence,
  type SummaryCount,
  type SummaryDelta,
} from '@githubnext/projections-renderer-sdk/presentation'
import type {SummaryCountNoun, SummaryFactTone, SummaryItem} from '@githubnext/projections-renderer-sdk/protocol'
import type {Row, ViewSubject} from './model.js'
import {presenceFigures, presenceSentence} from './presence.js'
import {figureText, summaryToggleTitle} from './summary-words.js'
import {hostMessages, type HostMessages} from './messages.js'
export {figureText, summaryDeltaTitle, summaryToggleTitle} from './summary-words.js'

/** An extraction kind a summary figure counts; without `collection`, the kind in both. */
export interface SummaryKind {
  collection?: 'entities' | 'relationships'
  kind: string
  /** The pointer to the definition's noun its renderer counted it in (`SummaryCountNoun.definition`), if it named one. */
  definition?: string
}

/**
 * One figure of the summary bar. A `count` figure: a noun of the renderer's domain (none for a kind nothing names,
 * which `figureText` writes as written: `service (3)`), the kinds it counts, their total (in `after` for a comparison) and, for a comparison, their changes by status,
 * counted by the host from the subject (only the words and order come from the renderer). A `fact` figure: a finding
 * the renderer reports (`SummaryFactItem`), its count and changes as sent, with its `icon`, `tone`, `description` and
 * the item `ids` it filters to.
 */
export interface SummaryFigure {
  type: 'count' | 'fact'
  /** Stable key: a count's plural noun, lowercased, else `kind:<collection>:<kind>`; `fact:<id>` for a fact. */
  key: string
  /** Its words; a count figure of a kind nothing names has none. */
  noun?: SummaryCountNoun
  /**
   * Its words in English, where the definition's catalogs worded `noun` in the viewer's language (`definitionNouns`):
   * the definition's English catalog's, else the renderer's own. A count message the host says in English (an override,
   * or the English fallback) says these instead, never mixing two languages.
   */
  sourceNoun?: SummaryCountNoun
  /** The kinds a count figure counts; none for a fact. */
  kinds: SummaryKind[]
  count: number
  added: number
  removed: number
  modified: number
  /** A fact's icon token name (`--projections-icon-<name>`). */
  icon?: string
  /** A fact's tone. */
  tone?: SummaryFactTone
  /** The item IDs a fact filters to; without them it is not a filter. */
  ids?: string[]
  /** A fact's sentence of context, for its tooltip and accessible description. */
  description?: string
}

/**
 * The summary bar's filter: the items of a count figure's kinds (or only those with one change status), or the items
 * a fact names (`ids`, matched against a row's own ID and the item IDs it presents on either side).
 */
export interface SummaryFilter {
  kinds: SummaryKind[]
  ids?: string[]
  status?: SummaryDelta
  /** The items that break a structural rule (`violationsFilter`), which the controller resolves to their `ids`. */
  violations?: true
}

const matchesKind = (counted: SummaryCount, kind: SummaryKind) =>
  counted.kind === kind.kind && (kind.collection === undefined || counted.collection === kind.collection)

/**
 * The summary bar's figures for a subject: the renderer's `items` (its words, order and kinds) when it sent any, else
 * every kind without words, written as written (`figureText`). Counts are always the host's own (`summaryCounts`), whatever the
 * renderer reported. Figures with the same noun are one figure, so a renderer may name several kinds alike. A
 * comparison that adds or removes what the projection describes counts it once (`presenceFigures`).
 */
export function summaryFigures(subject: ViewSubject, items?: readonly SummaryItem[]): SummaryFigure[] {
  const counts = summaryCounts(subject)
  const named = items?.length !== undefined && items.length > 0 ? items : summaryItems(subject)
  const figures = new Map<string, SummaryFigure>()
  for (const item of named) {
    const key = summaryFigureKey(item)
    if (item.type === 'fact') {
      figures.set(key, {
        type: 'fact',
        key,
        noun: item.noun,
        kinds: [],
        count: item.count,
        added: item.added ?? 0,
        removed: item.removed ?? 0,
        modified: item.modified ?? 0,
        ...(item.icon ? {icon: item.icon} : {}),
        ...(item.tone ? {tone: item.tone} : {}),
        ...(item.ids ? {ids: item.ids} : {}),
        ...(item.description ? {description: item.description} : {}),
      })
      continue
    }
    const kind: SummaryKind = {
      ...(item.collection ? {collection: item.collection} : {}),
      kind: item.kind,
      ...(item.noun?.definition === undefined ? {} : {definition: item.noun.definition}),
    }
    const matched = counts.filter(counted => matchesKind(counted, kind))
    if (!matched.length) continue
    // Kinds named alike share a figure; a kind without words has one of its own (`summaryFigureKey`). Each has its own
    // namespace, so no declared plural can be taken for an unnamed kind.
    let figure = figures.get(key)
    if (!figure) {
      figure = {type: 'count', key, ...(item.noun ? {noun: item.noun} : {}), kinds: [], count: 0, added: 0, removed: 0, modified: 0}
      figures.set(key, figure)
    }
    figure.kinds.push(kind)
    for (const counted of matched) {
      figure.count += counted.count
      for (const delta of summaryDeltas) figure[delta] += counted[delta] ?? 0
    }
  }
  return presenceFigures(subject, [...figures.values()])
}

/** Whether a row is one of a filter's items. */
export function rowInSummary(row: Row, filter: SummaryFilter): boolean {
  if (filter.status !== undefined && row.status !== filter.status) return false
  if (filter.ids) return filter.ids.some(id => row.id === id || row.before.includes(id) || row.after.includes(id))
  return filter.kinds.some(kind => row.kind === kind.kind && (kind.collection === undefined || row.collection === kind.collection))
}

/** Whether a figure filters: every count figure, and a fact that names its items. */
export function summaryFilterable(figure: SummaryFigure): boolean {
  return figure.type === 'count' || Boolean(figure.ids?.length)
}

/** The filter a figure's total (`status` omitted) or one of its change counts applies; a fact's is its `ids`. */
export function summaryFilterOf(figure: SummaryFigure, status?: SummaryDelta): SummaryFilter {
  if (figure.type === 'fact') return {kinds: [], ids: figure.ids ?? []}
  return {kinds: figure.kinds, ...(status ? {status} : {})}
}

/** Whether two summary filters show the same items. */
export function sameSummaryFilter(a: SummaryFilter | null | undefined, b: SummaryFilter | null | undefined): boolean {
  if (!a || !b) return a === b
  const kinds = (filter: SummaryFilter) =>
    filter.kinds
      .map(kind => `${kind.collection ?? '*'}:${kind.kind}`)
      .toSorted()
      .join('\n')
  const ids = (filter: SummaryFilter) => (filter.ids ? filter.ids.toSorted().join('\n') : undefined)
  if (a.violations || b.violations) return a.violations === b.violations
  return a.status === b.status && kinds(a) === kinds(b) && ids(a) === ids(b)
}

/**
 * A summary filter toggle: a figure's total (`status` omitted) or one of its change counts. `pressed` while its filter
 * is the one applied; `next` is the filter pressing it applies, `null` (every item) when it is pressed.
 */
export function summaryToggle(
  applied: SummaryFilter | null,
  figure: SummaryFigure,
  status?: SummaryDelta,
): {pressed: boolean; next: SummaryFilter | null} {
  const filter = summaryFilterOf(figure, status)
  const pressed = sameSummaryFilter(applied, filter)
  return {pressed, next: pressed ? null : filter}
}

/**
 * A fact's tooltip: its description, then, when it filters (`pressed` given), what pressing it does, in the host's
 * `messages` (its English by default).
 */
export const summaryFactTitle = (figure: SummaryFigure, pressed?: boolean, messages: HostMessages = hostMessages): string | undefined =>
  [figure.description, pressed === undefined ? undefined : summaryToggleTitle(figure, pressed, messages)].filter(Boolean).join('\n') ||
  undefined

/**
 * The figures as the summary bar's one sentence (`12 workspaces +1 −1 · 18 dependencies +2 · 1 newly enforced`), for
 * text and labels: counts and facts alike, each with its changes in a comparison. With `presence`, where the subject is
 * leads it when it isn't present throughout (`Added in this change · 7 jobs`). Each total says what the bar draws
 * (`figureText`, in the host's `messages`), its noun's form for the count included.
 */
export function figuresSentence(
  figures: readonly SummaryFigure[],
  comparing: boolean,
  locale?: string,
  presence?: SubjectPresence,
  messages: HostMessages = hostMessages,
): string {
  const sentence = figures
    .map(figure => {
      const deltas = comparing ? summaryDeltas.filter(delta => figure[delta] > 0) : []
      return [
        figureText(figure, figure.count, locale, messages),
        ...deltas.map(delta => summaryDeltaText(delta, figure[delta], locale)),
      ].join(' ')
    })
    .join(' · ')
  return presenceSentence(sentence, presence)
}

/**
 * How many figures fit inline: all of them when their widths fit `available`, else as many from the start as fit
 * beside the overflow button (`more` wide), which lists the rest. Never negative.
 */
export function fitSummary(widths: readonly number[], available: number, more: number): number {
  const total = widths.reduce((sum, width) => sum + width, 0)
  if (total <= available) return widths.length
  let used = more
  let shown = 0
  for (const width of widths) {
    if (used + width > available) break
    used += width
    shown++
  }
  return shown
}

/**
 * Follows how many summary figures fit in a bar (`fitSummary`) as it resizes. The bar draws every figure once more in
 * a hidden measuring row: elements marked `data-summary-measure` holding one `data-summary-figure` per figure, in
 * order, and a `data-summary-more` button. Content marked `data-summary-fixed` (such as the varied toggle) always
 * stays in the bar and takes its room first, at the end and as much again at the start, so the figures stay centred,
 * with the padding of the element marked `data-summary-trail` that holds it and the gaps between the bar's own items;
 * the "…" itself, when it is one of them, is marked `data-summary-overflow`.
 * `key` changes whenever the figures' text does.
 * `room` is the element whose width the bar may take, for a bar sized to its content.
 */
export function useSummaryFit(
  bar: RefObject<HTMLElement | null>,
  count: number,
  key: string,
  room?: RefObject<HTMLElement | null>,
): number {
  const [shown, setShown] = useState(count)
  useLayoutEffect(() => {
    const element = bar.current
    if (!element) return undefined
    const measure = () => {
      const row = element.querySelector('[data-summary-measure]')
      const figures = row ? [...row.querySelectorAll<HTMLElement>('[data-summary-figure]')] : []
      const more = row?.querySelector<HTMLElement>('[data-summary-more]')?.getBoundingClientRect().width ?? 24
      const style = element.ownerDocument.defaultView?.getComputedStyle(element)
      const padding = style ? Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight) : 0
      const gap = style ? Number.parseFloat(style.columnGap) || 0 : 0
      // The fixed content at its full width: measured with the bar out of its tight form (below).
      element.removeAttribute('data-tight')
      const fixed = [...element.querySelectorAll<HTMLElement>('[data-summary-fixed]')].reduce(
        (sum, item) => sum + item.getBoundingClientRect().width + gap,
        0,
      )
      // The figures sit centred: the room the fixed content takes at the end is kept free at the start too.
      // A bar as wide as its content (in a floating foot) fits to the room it may grow to (`room`), not to itself, and
      // keeps no room at its start: it grows to fit its figures, so they are centred anyway.
      const holder = element.parentElement
      // The bar's own width unrounded (`clientWidth` rounds): a bar as wide as its content fits it exactly.
      const borders = style ? Number.parseFloat(style.borderLeftWidth) + Number.parseFloat(style.borderRightWidth) : 0
      const width = room?.current
        ? room.current.clientWidth - (holder ? holder.offsetWidth - holder.clientWidth : 0)
        : element.getBoundingClientRect().width - borders
      const view = element.ownerDocument.defaultView
      const trail = element.querySelector<HTMLElement>('[data-summary-trail]')
      const trailStyle = trail && view?.getComputedStyle(trail)
      const trailPadding = trailStyle ? Number.parseFloat(trailStyle.paddingLeft) + Number.parseFloat(trailStyle.paddingRight) : 0
      // The gaps between the bar's items in its row: not the measuring row (out of it), the fixed content or the "…"
      // (`data-summary-overflow`), whose gaps are counted with them.
      const items = [...element.children].filter(
        child => view?.getComputedStyle(child).position !== 'absolute' && !child.matches('[data-summary-fixed], [data-summary-overflow]'),
      ).length
      const gaps = gap * Math.max(0, items - 1)
      // A hair to spare: fractional widths summed can land a little past an exact fit.
      const available = width - padding - gaps - (room?.current ? 1 : 2) * (fixed + trailPadding) + 0.5
      // Too narrow for even the "…" beside the fixed content: the bar is tight, and the fixed content's words give way
      // (summary-bar.tsx cuts them with an ellipsis) so nothing overlaps the "…".
      if (available < more + gap) element.setAttribute('data-tight', '')
      setShown(
        fitSummary(
          figures.map(figure => figure.getBoundingClientRect().width),
          available,
          more + gap,
        ),
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    if (room?.current) observer.observe(room.current)
    // The measuring row is out of the bar's flow, so a face that finishes loading (the bundled fonts, while they load)
    // changes the figures' widths without resizing the bar: measure again then.
    const fonts = element.ownerDocument.fonts as FontFaceSet | undefined
    fonts?.addEventListener('loadingdone', measure)
    return () => {
      observer.disconnect()
      fonts?.removeEventListener('loadingdone', measure)
    }
  }, [bar, count, key, room])
  return Math.min(shown, count)
}
