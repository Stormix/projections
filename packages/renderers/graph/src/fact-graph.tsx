// The graph, DAG and architecture presentations: the staged graph canvas with the card facts a definition asks for.
import {useEffect, useMemo} from 'react'
import {GraphCanvas, graphCanvasControls, useLegend, type GraphCanvasProps} from '@githubnext/projections-renderer-kit/react'
import type {CardIconName, ComparisonModel} from '@githubnext/projections-renderer-kit'
import type {RendererControl} from '@githubnext/projections-renderer-sdk/protocol'
import type {Entity} from '@githubnext/projections-schemas'
import {presentationFields, type EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import {
  basisFields,
  cardChanges,
  cardFacts,
  drawnKinds,
  eitherUnionForm,
  factControls,
  factFields,
  metricFields,
  parallelKinds,
  pointerField,
  shownMetrics,
  withRelationships,
} from './facts.js'
import {graphKindLabel} from './kind-labels.js'

/**
 * A graph whose cards can show a subtitle, icon, badges, labels and numeric metrics, and be colored by kind or a data
 * field. Relationships can be limited to one kind and colored by kind (see `factControls`). A modified card lists
 * changes the facts don't already show.
 */
export function FactGraph(
  props: GraphCanvasProps & {
    /** The whole document, when `model` is a view of it (collapsed boundaries): facts, controls and colors come from it. */
    document?: ComparisonModel
    /** The presentation's own controls, declared after the canvas's and before the card facts'. */
    extraControls?: readonly RendererControl[] | undefined
    /**
     * The subject icon for a kind the presentation knows (an architecture's `module` boundary), for a card or boundary
     * whose data names none through the **Icon** control.
     */
    kindIcon?: ((entity: Entity) => CardIconName | undefined) | undefined
    /**
     * The subtitle the presentation gives a card (an Aspire resource's `when …` condition), for a card whose data
     * names none through the **Subtitle** control. Pass a stable function.
     */
    kindSubtitle?: ((entity: Entity) => string | undefined) | undefined
    /**
     * The data fields a modified card lists before its other changes in the diff, so its line limit never hides them (an
     * Aspire resource's `condition`, which its card then doesn't repeat as its subtitle).
     */
    leadingFields?: readonly string[] | undefined
  },
) {
  const {document, extraControls, kindIcon, kindSubtitle, leadingFields, ...canvas} = props
  const {rendererName, declareControls, controls, colorMode} = canvas
  const model = document ?? canvas.model
  const fields = useMemo(() => factFields(model), [model])
  const metrics = useMemo(() => metricFields(canvas.options.metrics), [canvas.options.metrics])
  const kinds = useMemo(() => drawnKinds(model, rendererName), [model, rendererName])
  // Two cards linked by relationships of different kinds the canvas can't label draw them in their kinds' colors from the start.
  const parallel = useMemo(() => parallelKinds(model, kinds), [model, kinds])
  const declared = useMemo(
    () => [
      ...graphCanvasControls,
      ...(extraControls ?? []),
      ...factControls(metrics.length ? {...fields, numbers: []} : fields, kinds, parallel),
    ],
    [extraControls, fields, kinds, parallel, metrics],
  )
  useEffect(() => declareControls(declared), [declareControls, declared])
  const option = (id: string, fallback = 'none') => String(controls[id] ?? fallback)
  const badges = option('badges'),
    labels = option('labels'),
    colorBy = option('colorBy'),
    subtitle = option('subtitle'),
    icon = option('icon'),
    sizeBy = metrics.length ? 'none' : option('sizeBy'),
    highlights = option('highlights'),
    tags = option('tags')
  const shown = kinds.length > 1 ? option('relationships', 'all') : 'all'
  const drawn = useMemo(() => (shown === 'all' ? kinds : kinds.filter(kind => kind === shown)), [kinds, shown])
  const colored = (controls.relationshipColors ?? parallel) === true && drawn.length > 1
  const {locale} = canvas
  const facts = useMemo(
    () =>
      cardFacts(model, {
        badges,
        labels,
        highlights,
        tags,
        colorBy,
        subtitle,
        icon,
        sizeBy,
        metrics,
        kinds: colored ? drawn : [],
        colorMode,
        locale,
      }),
    [model, badges, labels, highlights, tags, colorBy, subtitle, icon, sizeBy, metrics, colored, drawn, colorMode, locale],
  )
  // Diff mode: a modified card's changed data fields, except those the card itself marks as changed.
  const changedFields = useMemo(() => {
    const pointers = [badges, labels, highlights, tags].map(pointerField).filter((field): field is string => field !== undefined)
    if (model.schema === 'architecture/v0') pointers.push('implementationDigest')
    // The size and the metrics are drawn in the header, which can't tell two exact numbers apart (`shownMetrics`).
    const size = pointerField(sizeBy)
    const headed = [...(size === undefined ? [] : [{field: size}]), ...metrics]
    const presentation = presentationFields(model)
    return (row: EntityChange<Entity>) =>
      cardChanges(
        row,
        [...pointers, ...shownMetrics(row, headed)],
        locale,
        leadingFields,
        basisFields(model, row),
        presentation.of('entities', row.before, row.after),
      )
  }, [sizeBy, badges, labels, highlights, tags, metrics, locale, leadingFields, model])
  // Only the chosen kind of relationship is drawn; a presentation that derives its model (architecture) limits it first.
  const graph = useMemo(() => withRelationships(canvas.model, shown), [canvas.model, shown])
  useLegend(props.reportLegend, facts.legend)
  // The icon a card's data names, else, where its data names none (the field absent or empty), the one its kind has. A
  // name the kit doesn't draw stays no icon, as the summary bar warns.
  const cardIcon = useMemo(() => {
    const named = facts.icon
    const field = pointerField(icon)
    if (!kindIcon) return named
    if (!named || field === undefined) return kindIcon
    return (entity: Entity) => {
      const value = entity.data?.[field]
      return value === undefined || value === null || value === '' ? kindIcon(entity) : named(entity)
    }
  }, [facts.icon, kindIcon, icon])
  // The subtitle the **Subtitle** control's field gives, else the one the presentation gives.
  const cardSubtitle = useMemo(() => {
    const chosen = facts.subtitle
    if (!kindSubtitle) return chosen
    if (!chosen) return kindSubtitle
    return (entity: Entity) => chosen(entity) ?? kindSubtitle(entity)
  }, [facts.subtitle, kindSubtitle])
  // A card's number told apart over both revisions keeps one form (`headerNumbers`), else whatever form the
  // presentation's own cards share, row by row.
  const cardUnionForm = useMemo(() => eitherUnionForm(facts.unionForm, canvas.unionForm), [facts.unionForm, canvas.unionForm])
  // A synthetic card (a collapsed boundary's summary) carries the facts its presentation gives it in its `data`.
  return (
    <GraphCanvas
      changedFields={changedFields}
      kindLabel={graphKindLabel}
      {...canvas}
      model={graph}
      badges={facts.badges}
      accent={facts.accent}
      subtitle={cardSubtitle}
      icon={cardIcon}
      detail={facts.detail ?? canvas.detail}
      detailField={facts.detail ? facts.detailField : canvas.detailField}
      unionForm={cardUnionForm}
      metrics={facts.metrics ?? canvas.metrics}
      relationshipColor={facts.relationshipColor}
    />
  )
}
