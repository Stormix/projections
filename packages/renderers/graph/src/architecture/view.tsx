import {use, useMemo, useState} from 'react'
import {architectureIcon, countText, entityKindLine, kindCountWords} from '@githubnext/projections-renderer-kit'
import {
  DefinedFieldPhrases,
  useKindLabel,
  useKindNoun,
  useKitMessages,
  type GraphAnchor,
  type RendererProps,
} from '@githubnext/projections-renderer-kit/react'
import {presentationFields, type Entity} from '@githubnext/projections-schemas'
import type {EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import {defineControls, type SubjectIconName} from '@githubnext/projections-renderer-sdk/protocol'
import {FactGraph} from '../fact-graph.js'
import {drawnKinds, withRelationships} from '../facts.js'
import {architectureView, boundaryKindsOf, boundaryRows, foldKey} from './collapse.js'
import {collapseLimit} from './limits.js'
import {loneAliases, standIn, withoutLoneBoundaries} from './lone-boundaries.js'
import {aspireSubtitle, conditionFields} from './conditions.js'
import {isAspireAppModel} from './nouns.js'
import {replacement} from './replacement.js'
import {ReachView, useReachTable} from './reach-view.js'
import {boundaryKind} from './reach.js'
import {graphKindLabel} from '../kind-labels.js'
import {useDossier, withSource} from './dossier-view.js'
import {sourceLine} from './dossier-controls.js'
import {architectureStatus, comparisonOf} from './reasons.js'
import {routeMethod} from './route-method.js'

const isSource = (entity: Entity, subtitle: string) => sourceLine(entity) === subtitle

/**
 * The subject of each resource kind of an Aspire app model (`aspire-app-model`, whose kinds name what each `Add*` call
 * adds): a project or external service is a service, an executable a program, a container a workload, a database,
 * database server, cache or storage a store, a broker, queue, topic or subscription a channel of messages, and a
 * parameter or connection string a setting (a secret parameter a credential). An environment or other resource draws
 * none. Only a document with an AppHost is an Aspire app model: another extraction's `project` may be code, not a
 * service.
 */
const aspireIcons: Readonly<Record<string, SubjectIconName>> = {
  project: 'host',
  'external-service': 'host',
  executable: 'application',
  container: 'workload',
  database: 'schema',
  'database-server': 'schema',
  cache: 'schema',
  storage: 'schema',
  broker: 'event',
  queue: 'event',
  topic: 'event',
  subscription: 'event',
  parameter: 'setting',
  'connection-string': 'setting',
}
function aspireIcon(entity: Entity): SubjectIconName | undefined {
  if (entity.kind === 'parameter' && entity.data?.secret === true) return 'credential'
  return Object.hasOwn(aspireIcons, entity.kind) ? aspireIcons[entity.kind] : undefined
}

/**
 * An architecture large enough to collapse lays out left to right: its layers (entry points, the packages they reach,
 * the stores and services flows end at) are columns a page scrolls down, where top to bottom a layer of dozens of cards
 * is a row wider than any screen. A small one keeps its layers as rows. The size, not what is open, decides, so opening a
 * card never turns the drawing.
 */
const overviewOrientation = (collapsible: boolean) => (collapsible ? 'horizontal' : 'vertical')

/**
 * For an architecture that says what its entry points reach (`reachTable`): the overview, or the reach view, a grid of
 * what each entry point reaches.
 */
const viewControls = defineControls([
  {
    id: 'view',
    label: 'View',
    description: 'Draw the architecture, or a grid of the outside systems each entry point reaches',
    type: 'choice',
    group: 'view',
    groupLabel: 'View',
    default: 'overview',
    choices: [
      {value: 'overview', label: 'Overview'},
      {value: 'reach', label: 'Reach'},
    ],
  },
])

/** For an architecture large enough to collapse its unchanged boundaries, whether to show them all. */
const componentsControls = defineControls([
  {
    id: 'components',
    label: 'Every component',
    description: 'Show every component instead of collapsing unchanged boundaries into summary cards',
    type: 'toggle',
    group: 'components',
    groupLabel: 'Components',
    default: false,
  },
])

/**
 * Module boundaries around their components. A large comparison (see `architectureView`) collapses each unchanged
 * boundary into a summary card that names it and counts its components, and the unchanged components of a changed one
 * into a card beside its changes; activating the card expands it, and a card in its place collapses it again. Selecting a hidden component, or a link joined to a summary card, expands what it
 * belongs to. One revision draws every component up to `oneRevisionCollapseAbove`, and the canvas opens at the readable
 * text floor on the start of a large one.
 */
export function ArchitectureRenderer(props: RendererProps) {
  const {model, onSelect, locale} = props
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  // The card activated last, which the next view keeps in place (see `GraphAnchor`).
  const [anchor, setAnchor] = useState<GraphAnchor>()
  const [document, setDocument] = useState(model)
  if (document !== model) {
    setDocument(model)
    setExpanded(new Set())
    setAnchor(undefined)
  }
  const all = props.controls.components === true
  // Only the relationships the **Relationships** control draws join summary cards.
  const kinds = useMemo(() => drawnKinds(model, 'architecture'), [model])
  const boundaryKinds = useMemo(() => boundaryKindsOf(model), [model])
  const shown = kinds.length > 1 ? String(props.controls.relationships ?? 'all') : 'all'
  // A boundary round one member that already says its name is drawn as that member alone (see `loneBoundaries`), which
  // stands for it when the host selects or focuses it.
  const {model: drawn, lone} = useMemo(
    () => withoutLoneBoundaries(withRelationships(model, shown), boundaryKinds),
    [model, shown, boundaryKinds],
  )
  const aliases = useMemo(() => loneAliases(lone), [lone])
  const selectedId = props.selectedId === null ? null : standIn(lone, props.selectedId)
  const request = props.focusRequest
  const focusRequest = useMemo(() => (request?.id ? {...request, id: standIn(lone, request.id)} : request), [request, lone])
  const focused = focusRequest?.id
  const pinned = useMemo(() => new Set(focused ? [focused] : []), [focused])
  const noun = useKindNoun()
  const messages = useKitMessages()
  // What each entry point reaches is a fact of the whole document, not of the items the Changes scope lays out: the
  // reach view reads every item (`scope.all`), and a comparison lists the entry points whose reach changed.
  const whole = props.scope?.all ?? model
  const reach = useReachTable(whole)
  // What the reach view lists, the overview folds sooner (`listedKindFoldMinimum`).
  const listed = useMemo(() => new Set(reach ? [boundaryKind] : []), [reach])
  const view = useMemo(
    () => architectureView(drawn, all ? 'all' : expanded, pinned, collapseLimit(drawn.mode), noun, messages, listed),
    [drawn, all, expanded, pinned, noun, messages, listed],
  )
  // The cards and links the view adds are drawn compact, one quiet line that opens or folds what it stands for.
  const synthetic = useMemo(() => (id: string) => view.synthetic.has(id), [view])
  const compact = useMemo(() => (row: {id: string}) => view.synthetic.has(row.id), [view])
  const prose = useMemo(() => (entity: Entity) => view.synthetic.has(entity.id), [view])
  const dossier = useDossier(whole, model, props.controls, view.synthetic, noun, locale, props.kindIcons)
  const phrase = use(DefinedFieldPhrases)
  const comparison = comparisonOf(props.init)
  const diffing = props.diff && props.comparing
  const aspire = useMemo(() => isAspireAppModel(model), [model])
  const leading = aspire ? conditionFields : undefined
  const describeStatus = useMemo(() => {
    const fields = presentationFields(model)
    const presentation = (row: EntityChange<Entity>) => fields.of('entities', row.before, row.after)
    return architectureStatus(phrase, comparison, {diff: diffing, bodyless: boundaryRows(view.model), leading, presentation})
  }, [phrase, comparison, diffing, leading, view.model, model])
  const extraControls = useMemo(() => {
    const controls = [...(reach ? viewControls : []), ...(view.collapsible ? componentsControls : []), ...dossier.controls]
    return controls.length ? controls : undefined
  }, [reach, view.collapsible, dossier.controls])
  // A component selected elsewhere (the host's table, the other pane) opens the boundary that hides it.
  // Activating a card, or opening the card that hides a component, keeps that card's place on screen.
  const activate = (boundaries: readonly string[]) => {
    const [id, card] = [...view.cards].find(([, candidate]) => !candidate.open && boundaries.includes(candidate.boundary)) ?? []
    if (id && card) setAnchor({from: id, to: replacement(card)})
    setExpanded(new Set([...expanded, ...boundaries]))
  }
  const hiding = selectedId === null ? undefined : view.hidden.get(selectedId)
  if (hiding !== undefined) activate([hiding])
  const select = (id: string | null) => {
    if (id === null) {
      onSelect(id)
      return
    }
    const toggled = (key: string, open: boolean) => {
      const next = new Set(expanded)
      if (open) next.delete(key)
      else next.add(key)
      return next
    }
    // A kind fold opens in place, and its card stays where it was to fold them again.
    const fold = view.folds.get(id)
    const card = view.cards.get(id)
    const link = view.links.get(id)
    if (fold) {
      setAnchor({from: id, to: id})
      setExpanded(toggled(foldKey(fold.kind), fold.open))
    } else if (card) {
      setAnchor({from: id, to: replacement(card)})
      setExpanded(toggled(card.boundary, card.open))
    } else if (link) activate(link)
    else onSelect(id)
  }
  // The definition's word for a kind first, then the graph renderers' (`useKindLabel`).
  const kindLabel = useKindLabel(graphKindLabel)
  const kindLine = useMemo(
    () => (entity: Entity) => {
      const card = view.cards.get(entity.id)
      if (!card) return undefined
      if (card.rest && !card.open) return {text: 'Unchanged'}
      const boundary = view.model.entities.find(row => row.id === card.boundary) ?? model.entities.find(row => row.id === card.boundary)
      const kind = (boundary?.after ?? boundary?.before)?.kind ?? 'module'
      const line = entityKindLine(kind, kindLabel(kind))
      return card.open ? line : {...line, note: countText(card.count, 'component', 'components', locale)}
    },
    [view.cards, view.model, model, locale, kindLabel],
  )
  // The boundaries the presentation knows lead with their subject (`kindIcon`), and so does a summary card that names one;
  // so do an Aspire app model's resources.
  const kindIcon = useMemo(
    () => (entity: Entity) => {
      const card = view.cards.get(entity.id)
      if (!card) return architectureIcon(entity.kind, props.kindIcons) ?? (aspire ? aspireIcon(entity) : undefined)
      if (card.rest && !card.open) return undefined
      const boundary = view.model.entities.find(row => row.id === card.boundary) ?? model.entities.find(row => row.id === card.boundary)
      return architectureIcon((boundary?.after ?? boundary?.before)?.kind ?? 'module', props.kindIcons)
    },
    [view.cards, view.model, model, aspire, props.kindIcons],
  )
  // An Aspire resource's card says when it applies, unless the diff lists its condition's change (`aspireSubtitle`).
  const diff = diffing
  const source = props.controls.source === true
  const kindSubtitle = useMemo(
    () => withSource(aspire ? aspireSubtitle(model, diff) : undefined, source, view.synthetic),
    [aspire, model, diff, source, view.synthetic],
  )
  const syntheticAction = (entity: Entity) => {
    const fold = view.folds.get(entity.id)
    if (fold) {
      const counted = kindCountWords(fold.count, fold.kind, noun(fold.kind), messages)
      return {label: `${fold.open ? 'Hide' : 'Show'} ${counted}`, expanded: fold.open}
    }
    const card = view.cards.get(entity.id)
    if (!card) return undefined
    const name = view.model.entities.find(row => row.id === card.boundary) ?? model.entities.find(row => row.id === card.boundary)
    const boundary = (name?.after ?? name?.before)?.label ?? card.boundary
    const components = countText(
      card.count,
      card.rest ? 'unchanged component' : 'component',
      card.rest ? 'unchanged components' : 'components',
      locale,
    )
    return {label: `${card.open ? 'Collapse' : 'Show'} ${components} of ${boundary}`, expanded: card.open}
  }
  if (reach && props.controls.view === 'reach') return <ReachView props={props} table={reach} controls={extraControls ?? []} />
  return (
    <div className="architecture-view">
      <FactGraph
        {...props}
        document={model}
        extraControls={extraControls}
        model={view.model}
        selectedId={selectedId}
        focusRequest={focusRequest}
        aliases={aliases}
        anchor={anchor}
        onSelect={select}
        compound={boundaryKinds}
        orientation={overviewOrientation(view.collapsible)}
        kindLine={kindLine}
        kindIcon={kindIcon}
        kindSubtitle={kindSubtitle}
        band={dossier.band}
        describeStatus={describeStatus}
        statusFit="fit"
        sourceSubtitle={source ? isSource : undefined}
        leadingFields={leading}
        prose={prose}
        method={routeMethod}
        compact={compact}
        synthetic={synthetic}
        syntheticAction={syntheticAction}
        source={model}
      />
    </div>
  )
}
