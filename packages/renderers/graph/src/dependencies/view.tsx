import {useEffect, useMemo, useState} from 'react'
import {
  countText,
  entityKindLine,
  joinStatusLabels,
  statusGlyphs,
  statusIcons,
  stepEmphasis,
  type StatusPart,
} from '@githubnext/projections-renderer-kit'
import {
  GraphCanvas,
  graphCanvasControls,
  KindNouns,
  useKindLabel,
  useKindNoun,
  useKitMessages,
  type GraphAnchor,
  type RendererProps,
} from '@githubnext/projections-renderer-kit/react'
import type {Entity} from '@githubnext/projections-schemas'
import type {RendererControl} from '@githubnext/projections-renderer-sdk/protocol'
import {dependencyView, type DependencyView, type FoldReach} from './model.js'
import {isCollapseCard, isCompactSummary, isTransitiveSummary, kindIcon, summaryOwner} from './kinds.js'
import {shownVersionOf, versionStatus} from './versions.js'
import {foldedFramework} from './fold.js'
import {namedGroups} from './groups.js'
import {drawnNouns} from './drawn-nouns.js'
import {packageFields} from './package-fields.js'
import {dependencyFields} from './dependency-fields.js'
import {sourceChange, sourceHosts, sourceStatus} from './sources.js'
import {importNote} from './import-names.js'
import {packageLabelLines, reachNoteNameLimit} from '../constants.js'
import {graphKindLabel} from '../kind-labels.js'
export {packageLabelLines} from '../constants.js'

/**
 * A source change's status with the version change beside it, as one part: the source's warning icon and words first,
 * then the version's (`New source host and patch upgrade`). It explains the change, so the card fits it whole rather
 * than cutting it (`statusFit`).
 */
function sourceWithVersion(source: StatusPart, version: readonly StatusPart[] | undefined): StatusPart {
  if (version === undefined || version.length === 0) return source
  else return {...source, label: joinStatusLabels([source.label, ...version.map(part => part.label)]), explainsChange: true}
}
/** The host draws these for the dependency graph: the canvas zoom and whether every transitive package is shown. */
export const dependencyControls: readonly RendererControl[] = [
  ...graphCanvasControls,
  {
    id: 'transitive',
    label: 'All packages',
    description: 'Show every transitive package instead of summarizing unchanged ones',
    type: 'toggle',
    group: 'packages',
    groupLabel: 'Packages',
    default: false,
  },
  {
    id: 'paths',
    label: 'Every dependency',
    description: 'Draw every dependency edge instead of the path that pulls each package in',
    type: 'toggle',
    group: 'dependencies',
    groupLabel: 'Dependencies',
    default: false,
  },
]

/**
 * A package dependency graph, left to right from the workspace members or
 * projects: what each one pulls in, directly and transitively. Changed packages
 * and the path that pulls them in are always shown; unchanged transitive
 * packages collapse into a summary card per package that pulls them in, which
 * expands when selected; in its place, a card to collapse them again.
 */
export function DependencyGraph(props: RendererProps) {
  const {declareControls, model, schedule, progress, highlighting, onSelect} = props
  useEffect(() => declareControls(dependencyControls), [declareControls])
  const whole = props.scope?.all ?? model
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  // The summary card last activated: it keeps its place on screen while the packages it opens or folds move around it.
  const [anchor, setAnchor] = useState<GraphAnchor>()
  const all = props.controls.transitive === true
  const paths = props.controls.paths === true ? 'all' : 'primary'
  // A card counting cards of one kind, such as a fold of packages removed together, says them as the graph draws them.
  const frameNoun = useKindNoun()
  const nouns = useMemo(() => drawnNouns(whole, frameNoun), [whole, frameNoun])
  // The Changes scope's group cards count their members as the graph names them (`namedGroups`).
  const messages = useKitMessages()
  const named = useMemo(() => namedGroups(model, props.scope, nouns, messages), [model, props.scope, nouns, messages])
  const view = useMemo(
    () => dependencyView(named, schedule, all ? 'all' : expanded, paths, whole),
    [named, schedule, all, expanded, paths, whole],
  )
  const emphasis = useMemo(
    () => stepEmphasis(view.schedule, progress, highlighting, props.pane),
    [view.schedule, progress, highlighting, props.pane],
  )
  const {locale} = props
  // A row drawn on another's card (a project on its framework's, churn on its owner's) is that card: selected,
  // focused and found by the host there.
  const onCard = (id: string) => view.folded.get(id) ?? id
  const selectedId = props.selectedId && onCard(props.selectedId)
  // A new request only when the host's or the fold changes: the canvas frames a focus once per request.
  const focusRequest = useMemo(() => {
    const request = props.focusRequest
    const card = request?.id === undefined ? undefined : view.folded.get(request.id)
    return card === undefined ? request : {...request, id: card}
  }, [props.focusRequest, view.folded])
  const aliases = useMemo(() => {
    const byCard = new Map<string, string[]>()
    for (const [project, card] of view.folded) byCard.set(card, [...(byCard.get(card) ?? []), project])
    return (id: string) => byCard.get(id)
  }, [view.folded])
  const select = (id: string | null) => {
    if (id === null || !isTransitiveSummary(id)) {
      onSelect(id)
      return
    }
    const owner = summaryOwner(id)
    setAnchor({from: id, to: id})
    if (!expanded.has(owner)) {
      setExpanded(new Set([...expanded, owner]))
      return
    }
    const rest = new Set(expanded)
    rest.delete(owner)
    setExpanded(rest)
    // A selected package the collapse hides is no longer selected.
    if (selectedId && !shows(dependencyView(named, schedule, rest, paths, whole), selectedId)) onSelect(null)
  }
  // A summary card names what it opens or closes: `Collapse 6 transitive packages of body-parser`.
  const syntheticAction = (entity: Entity) => {
    if (!isTransitiveSummary(entity.id)) return undefined
    const count = typeof entity.data?.count === 'number' ? entity.data.count : 0
    const owner = view.model.entities.find(row => row.id === summaryOwner(entity.id))
    const name = (owner?.after ?? owner?.before)?.label ?? summaryOwner(entity.id)
    const open = isCollapseCard(entity)
    return {
      label: `${open ? 'Collapse' : 'Show'} ${countText(count, 'transitive package', 'transitive packages', locale)} of ${name}`,
      expanded: open,
    }
  }
  // A package with dependents the view doesn't visibly connect to it (folded into a summary, left out of the Changes
  // scope, or drawn without the edge, as All's primary paths leave out) says how many on its kind line. The count is of
  // what this view shows, so it is context, not the package's change (see `KindLineText.context`).
  // A summary card counting a changed package that direct dependencies left out of the Changes scope also reach says
  // how many: `stringio: +15 dependents`.
  // The definition's word for a kind first, then the graph renderers' (`useKindLabel`).
  // The hosts the base revision's packages came from: a source change to any other is to a new host.
  const baseHosts = useMemo(() => sourceHosts(whole, 'before'), [whole])
  const changedFields = useMemo(
    () => (row: Parameters<typeof packageFields>[0], context: {presentation?: ReadonlySet<string>}) =>
      packageFields(row, baseHosts, context.presentation),
    [baseHosts],
  )
  const kindLabel = useKindLabel(graphKindLabel)
  const kindLine = useMemo(
    () => (entity: Entity) => {
      const reached = view.reach.get(entity.id)
      if (reached) return {...entityKindLine(entity.kind, kindLabel(entity.kind)), note: reachNote(reached, locale), context: true}
      const others = view.hiddenDependents.get(entity.id)?.length
      return others !== undefined && others !== 0
        ? {
            ...entityKindLine(entity.kind, kindLabel(entity.kind)),
            note: `+${countText(others, 'dependent', 'dependents', locale)}`,
            context: true,
          }
        : undefined
    },
    [view.hiddenDependents, view.reach, locale, kindLabel],
  )
  // Selecting a package brings forward what depends on it and what it depends on, every edge counted.
  const focus = useMemo(() => {
    const links = selectedId ? view.neighbors.get(selectedId) : undefined
    if (!selectedId || !links) return undefined
    const name = view.model.entities.find(row => row.id === selectedId)
    const label = (name?.after ?? name?.before)?.label ?? selectedId
    const dependents = countText(links.dependents.length, 'package depends', 'packages depend', locale)
    const dependencies = countText(links.dependencies.length, 'package', 'packages', locale)
    return {
      ids: new Set([selectedId, ...links.dependents, ...links.dependencies]),
      label: `${dependents} on ${label}; it depends on ${dependencies}`,
    }
  }, [selectedId, view, locale])
  return (
    <KindNouns value={nouns}>
      <GraphCanvas
        {...props}
        model={view.model}
        schedule={view.schedule}
        selectedId={selectedId}
        focusRequest={focusRequest}
        aliases={aliases}
        emphasis={emphasis}
        onSelect={select}
        orientation="horizontal"
        detail={entity => (entity.kind === 'transitive' ? undefined : (shownVersionOf(entity) ?? foldedFramework(entity)))}
        kindLine={kindLine}
        subtitle={importNote}
        kindLabel={graphKindLabel}
        icon={kindIcon}
        focus={focus}
        statusFit="fit"
        describeStatus={node => {
          // A card holding folded changes says how many, in place of a status of its own.
          const count = view.held.get(node.id)
          if (count !== undefined) return heldStatus(count, locale)
          // A change of source comes first, before any version change, with its warning icon: it is what a lockfile
          // review looks for. One icon and one string, the two worded together (`New source host and patch upgrade`).
          const source = sourceChange(node, baseHosts)
          const version = versionStatus(node)
          return source ? [sourceWithVersion(sourceStatus(source), version)] : version
        }}
        holdsChanges={id => view.held.has(id)}
        changedFields={changedFields}
        changedRelationshipFields={dependencyFields}
        labelLines={packageLabelLines}
        prose={entity => entity.kind === 'transitive'}
        compact={isCompactSummary}
        anchor={anchor}
        synthetic={id => id.startsWith('transitive')}
        syntheticAction={syntheticAction}
        source={model}
      />
    </KindNouns>
  )
}

/** A Git commit as Git abbreviates it, its first 12 hex digits: a whole object name is wider than a card. */
/** A full Git commit as Git abbreviates it; any other value, or none, as it is. */
function shows(view: DependencyView, id: string) {
  return view.model.entities.some(row => row.id === id) || view.model.relationships.some(row => row.id === id)
}

/**
 * What a summary card says of the direct dependencies the view leaves out that also reach its changed packages, in the
 * words the renderer counts other dependents with: `stringio: +15 dependents`, or the count alone for several, or for
 * one whose name is longer than the note has room for (`reachNoteNameLimit`).
 */
export function reachNote({labels, dependents}: FoldReach, locale: string | undefined): string {
  const count = `+${countText(dependents.size, 'dependent', 'dependents', locale)}`
  const [label] = labels
  return labels.length === 1 && label !== undefined && label.length <= reachNoteNameLimit ? `${label}: ${count}` : count
}

/** What an unchanged card holding changed packages folded into it says: `1 change below`, in the modified hue. */
function heldStatus(count: number, locale: string | undefined): StatusPart[] {
  return [
    {
      status: 'modified',
      glyph: statusGlyphs.modified,
      icon: statusIcons.modified,
      label: `${countText(count, 'change', 'changes', locale)} below`,
    },
  ]
}
