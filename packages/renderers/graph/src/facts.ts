// Card facts a definition can ask for: a data field's values as badges or worded labels, a text field as a subtitle,
// the icon a field names, a numeric field to size cards by, a card color by kind or data field, which relationship
// kinds to draw and a color per relationship kind, each described in the host legend.
import type {Entity, Relationship} from '@githubnext/projections-schemas'
import type {CardAccent, CardBadge, CardMetrics, ComparisonModel, LegendItem, RendererLegend} from '@githubnext/projections-renderer-kit'
import {badgeValues, colorValue, iconValue, pointerField, textValue} from './facts/fields.js'
import {headerNumbers, type MetricField} from './facts/metrics.js'
import {factPalette} from './facts/palette.js'

export * from './facts/fields.js'
export * from './facts/controls.js'
export * from './facts/changes.js'
export * from './facts/icons.js'
export * from './facts/metrics.js'
export * from './facts/palette.js'

export interface CardFacts {
  metrics?: CardMetrics
  badges?: (entity: Entity) => readonly CardBadge[] | undefined
  subtitle?: (entity: Entity) => string | undefined
  /** The card icon a field names (`cardIconNames`), before the card's kind line. */
  icon?: (entity: Entity) => string | undefined
  /** The size field's number, compact (`12K`), at the right of a card's kind line. */
  detail?: (entity: Entity) => string | undefined
  /** The data field `detail` shows (`GraphCanvasProps.detailField`), so the diff never marks a presentation field's. */
  detailField?: string
  /** Why a row's card keeps one form over both revisions: a number on it told apart more precisely (see `headerNumbers`). */
  unionForm?: (row: {before?: Entity | undefined; after?: Entity | undefined}) => string | undefined
  accent?: (entity: Entity) => CardAccent | undefined
  relationshipColor?: (relationship: Relationship) => string | undefined
  legend: RendererLegend | undefined
}

/** The card fact control values (pointers or `none`) a document's cards are drawn with. */
export interface CardFactOptions {
  badges: string
  colorBy: string
  kinds: readonly string[]
  colorMode: 'light' | 'dark'
  labels?: string
  highlights?: string
  tags?: string
  subtitle?: string
  icon?: string
  sizeBy?: string
  metrics?: readonly MetricField[]
  locale?: string | undefined
}

/** The canvas props and the legend for the chosen facts. */
export function cardFacts(model: ComparisonModel, options: CardFactOptions): CardFacts {
  const badgeField = pointerField(options.badges)
  const labelField = pointerField(options.labels ?? 'none')
  const highlightField = pointerField(options.highlights ?? 'none')
  const tagField = pointerField(options.tags ?? 'none')
  const subtitleField = pointerField(options.subtitle ?? 'none')
  const iconField = pointerField(options.icon ?? 'none')
  const {header, sizeField} = headerNumbers(model, options.metrics, options.sizeBy, options.locale)
  const colorBy = options.colorBy === 'kind' || pointerField(options.colorBy) !== undefined ? options.colorBy : undefined
  const palette = factPalette(model, colorBy, options.kinds, options.colorMode)
  const field = colorBy && colorBy !== 'kind' ? pointerField(colorBy) : undefined
  const swatch = (key: string) => palette?.entry(key)?.swatch ?? {}
  const cardItems: LegendItem[] = []
  const edgeItems: LegendItem[] = options.kinds.map(kind => ({label: kind, ...swatch(`edge:${kind}`), shape: 'line'}))
  for (const entry of palette?.ranked ?? []) {
    if (entry.category.key.startsWith('card:')) cardItems.push({label: entry.category.label, ...entry.swatch})
  }
  // The title names what colors the cards (a field's name verbatim); relationship kinds are lines, which say what they are.
  const legendTitle = () => {
    if (colorBy) return field ?? 'Kind'
    return options.kinds.length ? 'Relationships' : 'Cards'
  }
  const title = legendTitle()
  // What the number on each card is has no swatch: it is said in words.
  const sizeItems: LegendItem[] = sizeField === undefined ? [] : [{label: `Number on each card: ${sizeField}`}]
  const items = [...cardItems, ...edgeItems, ...sizeItems]
  // Highlights first, then labels and badges on pills, then the quiet tags. Each names its field, so the diff never
  // marks a presentation field's (`CardBadge.field`).
  const badgeParts: ((entity: Entity) => CardBadge[])[] = []
  if (highlightField !== undefined) {
    badgeParts.push(entity => badgeValues(entity, highlightField).map(text => ({text, tone: 'highlight' as const, field: highlightField})))
  }
  if (labelField !== undefined) {
    badgeParts.push(entity => badgeValues(entity, labelField).map(text => ({text, prose: true, field: labelField})))
  }
  if (badgeField !== undefined) badgeParts.push(entity => badgeValues(entity, badgeField).map(text => ({text, field: badgeField})))
  if (tagField !== undefined) {
    badgeParts.push(entity => badgeValues(entity, tagField).map(text => ({text, tone: 'quiet' as const, field: tagField})))
  }
  return {
    ...header,
    ...(sizeField === undefined ? {} : {detailField: sizeField}),
    ...(badgeParts.length ? {badges: (entity: Entity) => badgeParts.flatMap(part => part(entity))} : {}),
    ...(subtitleField === undefined ? {} : {subtitle: (entity: Entity) => textValue(entity, subtitleField)}),
    ...(iconField === undefined ? {} : {icon: (entity: Entity) => iconValue(entity, iconField)}),
    ...(colorBy && palette
      ? {
          accent: (entity: Entity) => {
            const value = colorValue(entity, colorBy)
            if (value === undefined) return undefined
            // The kind is already in the card's name; a boolean's value names its field.
            const accentLabel = () => {
              if (!field) return ''
              return typeof entity.data?.[field] === 'boolean' ? value : `${field}: ${value}`
            }
            const label = accentLabel()
            return {paint: palette.paintOf(`card:${value}`), label, category: value}
          },
        }
      : {}),
    ...(options.kinds.length && palette
      ? {relationshipColor: (relationship: Relationship) => palette.paintOf(`edge:${relationship.kind}`)}
      : {}),
    legend: items.length ? {title, items} : undefined,
  }
}
