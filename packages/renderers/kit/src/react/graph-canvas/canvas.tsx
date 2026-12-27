// The graph canvas: lays out each comparison step, then draws the transition.
import {use, useEffect, useMemo, useState} from 'react'
import type {Entity} from '@githubnext/projections-schemas'
import type {EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import {statusLine, statusParts, type StatusPart} from '../../emphasis.js'
import {createGraphTransition} from '../../graph-transition/create.js'
import type {GraphTransition} from '../../graph-transition.js'
import {cardWidthRange, entityKindLine} from '../../card-text.js'
import {graphCardWidth} from '../../card-width.js'
import {hasIcon} from '../../card-icons.js'
import {usePaintGate} from '../shell/frame.js'
import {inKitWords, useKitMessages} from '../messages.js'
import type {KitMessages} from '../../messages.js'
import {diffCardText} from '../../diff-card/text.js'
import type {DiffCardText} from '../../diff-card/metrics.js'
import type {FieldLine} from '../../diff/lines.js'
import {relationshipFieldLines} from '../../graph-canvas/relationship-fields.js'
import {entityFieldLines} from '../../graph-canvas/presented-lines.js'
import {cardPresentation} from '../../graph-canvas/presented-facts.js'
import {graphEntityLimit, type GraphCanvasProps} from './props.js'
import {useStillActions} from './still-actions.js'
import {bandMetrics, cssPrecision, defaultTextSize, focusedEntityLimit, expanderGap} from '../../constants.js'
import {graphCap, type GraphCap} from '../../graph-canvas/cap.js'
import {LaidOutGraph} from './laid-out-graph.js'
import {sameItems} from './same-items.js'
import {expanderMetrics} from './entity-card.js'
import {badgeCardWidth, badgeGrowth} from '../../graph-canvas/badges.js'
import {fanInWidths} from '../../graph-canvas/fan-in.js'
import {subtitleGrowth} from './subtitle.js'
import {
  cardSections,
  labelGrowth,
  statusLineCounts,
  statusLineGrowth,
  statusLinesOf,
  totalGrowth,
  type MeasuredSection,
} from './card-growth.js'
import {useMassFolds} from './mass-folds.js'
import {compactCards} from './compact-cards.js'
import {boundaryHeadingWidths} from './boundary-headings.js'
import {useNeighbourGroups} from './neighbour-groups.js'
import {useIdenticalGroups} from './identical-groups.js'
import {isMassFold} from '../../mass-fold.js'
import {cardLabelRuns} from '../../label-runs.js'
import {useLabelRuns} from './declared-labels.js'
import {isIdenticalGroup} from '../../change-groups/model.js'
import {DefinedFieldPhrases, useKindLabel} from '../kind-nouns.js'
import {statusNode, useSettledCallbacks} from './settled-callbacks.js'

/** A status's parts as the footer draws them, one line in `messages` (`statusLine`), so a card is sized for that line. */
function drawnLine(parts: readonly StatusPart[], messages: KitMessages): StatusPart[] {
  const line = statusLine(parts, messages)
  return line ? [line] : []
}
/**
 * The room a row's card keeps at the right of its kind line for its expander, when it has one (see `EntityCard`): on
 * top of what its text needs, even at the widest text width (`cardWidthRange`).
 */
function expanderRoom(props: GraphCanvasProps, row: EntityChange<Entity>): number {
  const expands =
    ((props.synthetic?.(row.id) ?? false) || isMassFold(row.id) || isIdenticalGroup(row.id)) &&
    props.syntheticAction?.((row.after ?? row.before)!)?.expanded !== undefined
  return expands ? expanderMetrics.size + expanderGap : 0
}

/**
 * The theme's extra-small type size (card text) over the default 12, read once when the canvas mounts, after the host
 * theme is applied; 1 outside a browser. Cards are sized to their text at that size (see `GraphCardText.textScale`).
 */
function useCardTextScale(): number {
  const [scale] = useState(() => {
    if (typeof document === 'undefined') return 1
    const size = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--projections-font-size-xs'))
    return size > 0 ? Math.round((size / defaultTextSize) * cssPrecision) / cssPrecision : 1
  })
  return scale
}

/** Inputs a transition was laid out for, to tell a current layout from a stale one. */
interface Laid {
  inputs: readonly unknown[]
  source: unknown
  /** The cap the layout was laid out for: what it includes, and what its notice says is left out. */
  cap: GraphCap
  transition?: GraphTransition
  error?: Error
}

/**
 * The staged graph canvas shared by the graph, DAG and architecture renderers:
 * ELK layouts per comparison step (laid out off the main thread before the
 * first paint), identity-stable cards, spline relationships that morph on the
 * same clock as their cards, stable framing across the whole transition, and
 * host-driven change emphasis. A dozen or more sibling cards removed (or added)
 * together fold into one card that counts them and opens in place
 * (`foldMassChanges`), as do the Changes scope's neighbour groups
 * (`useNeighbourGroups`), and in the Changes scope, identical changes (`useIdenticalGroups`). Its presentation
 * callbacks are held by what they return (`useSettledCallbacks`), so a renderer may pass new functions on every render:
 * only a callback that returns something else lays the graph out again.
 */
export function GraphCanvas(props: GraphCanvasProps) {
  // A card's kind line says the definition's word for its kind first, then the renderer's (`useKindLabel`).
  const kindLabel = useKindLabel(props.kindLabel)
  const labelRuns = useLabelRuns(props)
  const grouped = useIdenticalGroups(useMassFolds(useNeighbourGroups({...props, kindLabel, labelRuns})))
  const latest = useStillActions(grouped)
  return <Canvas props={useSettledCallbacks(latest)} latest={latest} />
}

/**
 * Lays out and sizes the cards from `props`, whose callbacks are settled (`useSettledCallbacks`), and draws them with
 * `latest`, the callbacks as the renderer last passed them: what a callback returns for something the settling doesn't
 * ask about, such as a boundary's status, is drawn as it is now.
 */
function Canvas({props, latest}: {props: GraphCanvasProps; latest: GraphCanvasProps}) {
  const {model, schedule, comparing, visibleIds} = props
  const messages = useKitMessages()
  // Under the Changes scope the model is a view of the whole one, which a renderer's own `source` (its input model) is
  // in All: Changes and All are views of one document, so the drawing stays while the other is laid out, and moves to it.
  const source = props.scope?.all ?? props.source
  const orientation = props.orientation ?? 'vertical'
  const compound = props.compound ?? false
  // Past the limit, the changes and the most connected entities are laid out, with the relationships among them; opened
  // on one item, the item and those nearest it.
  const around = props.focusRequest?.id
  const cap = useMemo(() => graphCap(model, graphEntityLimit, visibleIds, around, focusedEntityLimit), [model, visibleIds, around])
  const {include} = cap
  // Shared prerequisites join and split at one point in a pipeline's own layout (its jobs, and the trigger that starts
  // them); comparisons draw every link.
  const junctions =
    !comparing && model.schema === 'dag/v0' && model.entities.every(row => ['job', 'trigger'].includes((row.after ?? row.before)!.kind))
  // Diff mode lays out one union, with modified cards grown for their field changes.
  const diff = props.diff && comparing
  // A held pane of side by side or swipe lays out only the revision it draws, framed to the larger revision.
  const held = comparing && !diff ? props.pane : undefined
  const {changedFields, changedRelationshipFields} = props
  // A relationship's changed field reads in the phrase its kind declares for it, where it declares one.
  const phrase = use(DefinedFieldPhrases)
  const fields = useMemo(() => {
    if (!diff) return undefined
    const lines = entityFieldLines(model, changedFields)
    // The modified relationships into each card follow its own changes.
    if (changedRelationshipFields !== false) {
      for (const [id, found] of relationshipFieldLines(model, changedRelationshipFields, phrase)) {
        lines.set(id, [...(lines.get(id) ?? []), ...found])
      }
    }
    return lines.size ? lines : undefined
  }, [diff, changedFields, changedRelationshipFields, model, phrase])
  // A graph's cards share the width its longest card text needs (`graphCardsWidth`), and a diff card's text is laid out
  // whole, its card growing to hold it. The card's text functions are read as they are when what the cards are laid out
  // from changes, without relaying out when a renderer passes new but equivalent ones.
  const textScale = useCardTextScale()
  // Cards with badges grow a row for each row of them, and are at least as wide as their widest badge needs.
  const {badges, icon, labelLines} = props
  // Which cards are compact, by value: a new but equivalent `compact` sizes nothing again, a changed one does.
  const compactIds = model.entities
    .filter(row => props.compact?.(row) ?? false)
    .map(row => row.id)
    .join('\n')
  // The settled text callbacks too: each is a new function only when it returns something else (`useSettledCallbacks`).
  const textInputs = [
    diff,
    model,
    fields,
    textScale,
    badges,
    icon,
    comparing,
    orientation,
    labelLines,
    compactIds,
    props.kindLine,
    props.kindLabel,
    props.detail,
    props.detailField,
    props.metrics,
    props.prose,
    props.labelRuns,
    props.method,
    props.describeStatus,
    props.statusFit,
    props.synthetic,
    props.syntheticAction,
  ]
  const [text, setText] = useState({inputs: textInputs, props})
  if (!sameItems(text.inputs, textInputs)) setText({inputs: textInputs, props})
  const {band, locale} = props
  const badgeWidth = useMemo(
    () => Math.max(band ? bandMetrics.width : 0, badgeCardWidth(model.entities, badges, textScale)),
    [band, model, badges, textScale],
  )
  // Compact cards keep their own one-line size in every layout, and leave the other cards' shared width alone.
  const compact = useMemo(() => compactCards(model, text.props, textScale), [model, text, textScale])
  const sized = useMemo(() => model.entities.filter(row => !compact.has(row.id)), [model, compact])
  // A boundary is laid out at least as wide as its heading needs, so the heading stays inside its outline.
  const headings = useMemo(
    () => (compound === false ? undefined : boundaryHeadingWidths(model, text.props, textScale)),
    [compound, model, text, textScale],
  )
  const cards = useMemo(() => {
    if (!diff) return undefined
    const {kindLine, kindLabel, detail, method, describeStatus} = text.props
    const runsOf = cardLabelRuns(text.props)
    const card = (row: EntityChange<Entity>, width?: number) => {
      const entity = (row.after ?? row.before)!
      return diffCardText({
        before: row.before,
        after: row.after,
        kind: kindLine?.(entity) ?? entityKindLine(entity.kind, kindLabel?.(entity.kind)),
        icon: hasIcon(row, icon),
        detail,
        detailField: text.props.detailField,
        metrics: text.props.metrics,
        // A presentation field's metric or detail reads as unchanged.
        presentation: cardPresentation(text.props.model, row),
        // Each revision's label run by run, in the fonts the other comparison modes draw it in.
        labelRuns: runsOf,
        method,
        labelLines: text.props.labelLines,
        fields: fields?.get(row.id),
        // Measured in the words the footer draws.
        status: drawnLine(inKitWords(describeStatus?.(statusNode(row)) ?? statusParts(row, messages), messages), messages),
        statusFit: text.props.statusFit,
        change: row,
        textScale,
        width,
        reserve: expanderRoom(text.props, row),
      })
    }
    // The graph's cards share the width the widest needs, and their text wraps to it.
    const width = Math.max(cardWidthRange.min, badgeWidth, ...sized.map(row => card(row).width))
    return new Map(sized.map(row => [row.id, card(row, width)]))
  }, [diff, sized, fields, textScale, badgeWidth, icon, text, messages])
  // Hubs grow so the relationships into them keep apart (see `fanInWidths`); otherwise the cards keep one width and
  // line up in columns.
  const {subtitle} = props
  const widths = useMemo(() => {
    const own = [...compact].map(([id, card]) => [id, card.width] as const)
    if (cards) return new Map([...fanInWidths(model, new Map([...cards].map(([id, card]) => [id, card.width])), orientation), ...own])
    const {kindLine, kindLabel, detail, prose, labelRuns, method, describeStatus} = text.props
    // Measured in the words the footer draws.
    const status = (row: EntityChange<Entity>) =>
      drawnLine(inKitWords(describeStatus?.(statusNode(row)) ?? statusParts(row, messages), messages), messages)
    const statusFit = text.props.statusFit
    const rowText = {
      kindLine,
      kindLabel,
      detail,
      metrics: text.props.metrics,
      prose,
      labelRuns,
      method,
      icon,
      status,
      comparing,
      statusFit,
      textScale,
      labelLines,
    }
    const width = Math.max(
      badgeWidth,
      cardWidthRange.min,
      ...sized.map(row => graphCardWidth(row, rowText) + expanderRoom(text.props, row)),
    )
    return new Map([...fanInWidths(model, new Map(sized.map(row => [row.id, width] as const)), orientation), ...own])
  }, [cards, compact, model, sized, comparing, textScale, badgeWidth, orientation, icon, labelLines, text, messages])
  // Cards grow for their badge rows, their label's wrapped lines and their subtitle's lines.
  const badgeRows = useMemo(
    () => (badges ? badgeGrowth(model.entities, badges, widths, textScale, row => cardPresentation(model, row)) : undefined),
    [badges, model, widths, textScale],
  )
  const subtitleRows = useMemo(
    () => (subtitle ? subtitleGrowth(model.entities, subtitle, widths, textScale, props.sourceSubtitle) : undefined),
    [subtitle, model, widths, textScale, props.sourceSubtitle],
  )
  // Diff cards lay out their text whole, wrapped labels and all.
  const labelRows = useMemo(
    () => (cards ? undefined : labelGrowth(model.entities, text.props, widths, textScale, row => expanderRoom(text.props, row))),
    [cards, model, text, widths, textScale],
  )
  // Outside the diff, a card grows for its fitting status's further lines, as a diff card lays them out itself.
  const statusLines = useMemo(
    () => statusLineCounts(sized, {...text.props, comparing, laidOut: Boolean(cards)}, widths, textScale),
    [cards, comparing, sized, text, widths, textScale],
  )
  const sections = useMemo(
    () => cardSections(sized, band, widths, textScale, diff, comparing, locale, statusLinesOf(cards, statusLines)),
    [sized, band, widths, textScale, diff, comparing, locale, cards, statusLines],
  )
  const grow = useMemo(
    () =>
      totalGrowth(
        badgeRows,
        labelRows,
        subtitleRows,
        statusLineGrowth(statusLines),
        sections && new Map([...sections].map(([id, section]) => [id, section.growth])),
      ),
    [badgeRows, labelRows, subtitleRows, statusLines, sections],
  )
  // Routes drawn in different colors (`relationshipColor`) never share a port or a trunk.
  const {relationshipColor} = props
  const inputs = useMemo(
    () => [
      model,
      schedule,
      orientation,
      compound,
      include,
      junctions,
      diff,
      cards,
      compact,
      widths,
      headings,
      grow,
      held,
      relationshipColor,
    ],
    [model, schedule, orientation, compound, include, junctions, diff, cards, compact, widths, headings, grow, held, relationshipColor],
  )
  const [laid, setLaid] = useState<Laid>()
  useEffect(() => {
    let current = true
    const heights = new Map([...(cards ?? [])].map(([id, card]) => [id, card.height + (grow?.get(id) ?? 0)]))
    createGraphTransition(model, schedule, {
      orientation,
      compound,
      include,
      junctions,
      widths,
      footer: comparing,
      ...(grow ? {grow} : {}),
      ...(compact.size ? {heights: new Map([...compact].map(([id, card]) => [id, card.height]))} : {}),
      ...(headings ? {headings} : {}),
      ...(held ? {held} : {}),
      ...(diff ? {diffOnly: {heights}} : {}),
      ...(relationshipColor ? {drawn: relationshipColor} : {}),
    }).then(
      transition => {
        if (current) setLaid({inputs, source, cap, transition})
      },
      (error: unknown) => {
        if (current) setLaid({inputs, source, cap, error: error instanceof Error ? error : new Error(String(error))})
      },
    )
    return () => {
      current = false
    }
  }, [
    inputs,
    source,
    cap,
    model,
    schedule,
    orientation,
    compound,
    include,
    junctions,
    diff,
    cards,
    compact,
    widths,
    headings,
    grow,
    comparing,
    held,
    relationshipColor,
  ])
  const ready = laid?.inputs === inputs
  usePaintGate(ready)
  if (ready && laid.error) throw laid.error
  // While a new step order, or a new view of the same document, is laid out, the current layout stays rather than
  // flashing empty, so cards keep their focus.
  const same = laid && (laid.inputs[0] === model || (source !== undefined && laid.source === source))
  const drawable = same ? laid : undefined
  const transition = drawable?.transition
  // While another document is laid out, the graph drawn last stays as it was (its rendered acknowledgement waits for
  // the new one), so presenting another document is one change, not empty and then drawn. Another document is drawn
  // afresh (framed and zoomed as it opens); a new layout or view of the same one keeps the view.
  const document = source ?? model
  const [last, setLast] = useState<Drawn>()
  // A layout the props have moved past is drawn only in place of a view of the same document already shown. As the
  // first view it would open on what the host no longer shows (every item, while the scope it sent with its documents
  // is laid out), then jump to the layout it asked for.
  const next: Drawn | undefined =
    transition && (ready || last?.document === document)
      ? {
          key: last?.document === document ? last.key : (last?.key ?? 0) + 1,
          document,
          props: latest,
          transition,
          orientation,
          // The layout's own cap, not the props': while a new scope is laid out, the notice above the drawing still says
          // what the drawing leaves out, so the stage doesn't refit the old layout around a notice for the new one.
          cap: drawable.cap,
          fields,
          cards,
          textScale,
          badgeGrowth: badgeRows,
          sections,
          subtitleGrowth: subtitleRows,
          statusLines,
          stale: !ready,
        }
      : last
  const shown = next && last && sameDrawn(next, last) ? last : next
  if (shown !== last) setLast(shown)
  return shown ? (
    <LaidOutGraph
      key={shown.key}
      {...shown.props}
      transition={shown.transition}
      orientation={shown.orientation}
      cap={shown.cap}
      fields={shown.fields}
      cards={shown.cards}
      textScale={shown.textScale}
      badgeGrowth={shown.badgeGrowth}
      sections={shown.sections}
      subtitleGrowth={shown.subtitleGrowth}
      statusLines={shown.statusLines}
      stale={shown.stale}
      busy={!ready}
    />
  ) : (
    <div className="graph-container">
      <div className="graph-loading" role="status" aria-busy="true">
        <span>{messages['graph.laying-out']}</span>
      </div>
    </div>
  )
}

/** The graph drawn last: its document and the props and layout it was drawn with. */
interface Drawn {
  key: number
  /** The document drawn (its `source`, else its model). */
  document: unknown
  props: GraphCanvasProps
  transition: GraphTransition
  orientation: 'vertical' | 'horizontal'
  cap: GraphCap
  fields: ReadonlyMap<string, readonly FieldLine[]> | undefined
  cards: ReadonlyMap<string, DiffCardText> | undefined
  textScale: number
  badgeGrowth: ReadonlyMap<string, number> | undefined
  sections: ReadonlyMap<string, MeasuredSection> | undefined
  subtitleGrowth: ReadonlyMap<string, number> | undefined
  statusLines: ReadonlyMap<string, number> | undefined
  /** Whether `transition` was laid out for earlier props than `props` (see `LaidOutGraphProps.stale`). */
  stale: boolean
}

/** Every field of a drawing. */
const drawnFields = [
  'key',
  'document',
  'props',
  'transition',
  'orientation',
  'cap',
  'fields',
  'cards',
  'textScale',
  'badgeGrowth',
  'sections',
  'subtitleGrowth',
  'statusLines',
  'stale',
] as const satisfies readonly (keyof Drawn)[]

/** Whether two drawings are the same: every field the same value. */
function sameDrawn(a: Drawn, b: Drawn): boolean {
  return drawnFields.every(field => a[field] === b[field])
}
