import '@githubnext/projections-renderer-kit/react.css'
import {useEffect, useMemo} from 'react'
import type {SummaryFactContext} from '@githubnext/projections-renderer-kit'
import {
  GraphCanvas,
  graphCanvasControls,
  graphCanvasPace,
  mountRenderer,
  type RendererProps,
} from '@githubnext/projections-renderer-kit/react'
import type {Entity} from '@githubnext/projections-schemas'
import {defineControls} from '@githubnext/projections-renderer-sdk/protocol'
import {
  actionPart,
  attributeChanges,
  boundaryKinds,
  infrastructureIcon,
  infrastructureStatus,
  plannedAction,
  presentsPlan,
  resourceType,
} from './infrastructure/resources.js'
import {dependents} from './infrastructure/dependents.js'
import {infrastructureFacts} from './infrastructure/facts.js'
import {DependencyGraph} from './dependencies/view.js'
import {dependencyContext} from './dependencies/scope.js'
import {ArchitectureRenderer} from './architecture/view.js'
import {dependencyFacts} from './dependencies/facts.js'
import {accepts} from './accepts.js'
import {declaredNouns} from './declared-nouns.js'
import {FactGraph} from './fact-graph.js'
import {unknownIconFacts} from './facts.js'
import {graphKindLabel} from './kind-labels.js'
import {graphNounsOf} from './summary-nouns.js'

const infrastructureControls = defineControls([
  ...graphCanvasControls,
  {
    id: 'dependents',
    label: 'Dependents',
    description: 'Highlight everything that depends on the selected resource',
    type: 'toggle',
    default: true,
  },
])

/**
 * Infrastructure as a resource graph: resource types as the kind line,
 * modules, resource groups and parent resources as boundaries, and each
 * change worded as its planned action (Create, Update in place, Replace,
 * Destroy), or as a plain change when the graph is what configuration
 * declares rather than a plan (see `presentsPlan`). Selecting a resource
 * brings forward everything that depends on it.
 */
function InfrastructureRenderer(props: RendererProps) {
  const {model, comparing, selectedId, declareControls} = props
  useEffect(() => declareControls(infrastructureControls), [declareControls])
  const planned = useMemo(() => presentsPlan(model), [model])
  // One revision: the pending action is part of what the revision describes.
  const kindLine = useMemo(
    () => (entity: Entity) => {
      const type = resourceType(entity)
      const action = comparing ? undefined : plannedAction(entity)
      // The action's first word (`Update`, not `Update in place`), so the type keeps its room.
      const note = action ? actionPart(action, entity)?.label.split(' ')[0] : undefined
      return type && note ? {...type, note} : type
    },
    [comparing],
  )
  const focus = useMemo(() => {
    if (props.controls.dependents === false || !selectedId) return undefined
    const row = model.entities.find(entity => entity.id === selectedId)
    const entity = row && (row.after ?? row.before)
    if (!entity || (entity.kind !== 'resource' && entity.kind !== 'data-source')) return undefined
    const found = dependents(model, selectedId)
    const name = entity.label
    const label = found.size
      ? `${found.size.toLocaleString(props.locale)} ${found.size === 1 ? 'resource depends' : 'resources depend'} on ${name}`
      : `Nothing depends on ${name}`
    return {ids: new Set([selectedId, ...found]), label}
  }, [model, selectedId, props.controls.dependents, props.locale])
  // Diff mode: each changed resource's attributes on its card.
  return (
    <div className="infrastructure-view">
      <GraphCanvas
        changedFields={attributeChanges}
        {...props}
        compound={boundaryKinds}
        kindLine={kindLine}
        kindLabel={graphKindLabel}
        icon={infrastructureIcon}
        describeStatus={comparing && planned ? infrastructureStatus : undefined}
        {...(props.controls.dependents === false ? {} : {focus})}
      />
    </div>
  )
}

/**
 * One bundle for every staged-graph renderer name, so the graph layout engine
 * ships once: `graph`, `graph-horizontal` (the same graph left to right),
 * `dag`, `architecture`, `infrastructure` and `dependencies` (a package dependency graph).
 */
function GraphRenderer(props: RendererProps<typeof accepts>) {
  if (props.rendererName === 'dependencies') return <DependencyGraph {...props} />
  if (props.rendererName === 'architecture') return <ArchitectureRenderer {...props} />
  if (props.rendererName === 'infrastructure') return <InfrastructureRenderer {...props} />
  return <FactGraph {...props} orientation={props.rendererName === 'graph-horizontal' ? 'horizontal' : 'vertical'} />
}

/**
 * The summary bar's facts, by renderer: an infrastructure plan's actions (`2 to add`, `1 to replace`; none for what
 * configuration declares, see `presentsPlan`), and a dependency
 * graph's upgrades and downgrades by bump with the direct dependencies that changed. The other graphs' kind counts say
 * everything their diff marks; they warn only of cards whose **Icon** field names an icon they don't draw.
 */
function graphFacts({model, rendererName, controls}: SummaryFactContext) {
  if (rendererName === 'infrastructure') return infrastructureFacts(model)
  if (rendererName === 'dependencies') return dependencyFacts(model)
  return unknownIconFacts(model, controls.icon)
}

mountRenderer(GraphRenderer, {
  name: 'graph',
  // The Changes scope lays out only the changes and their context: the rest takes no room. A dependency graph keeps each
  // changed package's path from the workspace, which says why it is installed. A card's neighbours that only connect it
  // are drawn as one group card each (`connectingContext`).
  scope: {
    layout: 'subset',
    groups: true,
    context: (all, changes, renderer) => (renderer === 'dependencies' ? dependencyContext(all, changes) : []),
  },
  accepts,
  capabilities: {changeHighlighting: 'supported', pace: graphCanvasPace, comparisonModes: ['side-by-side', 'animated', 'swipe', 'diff']},
  controls: graphCanvasControls,
  nouns: declaredNouns,
  nounsOf: graphNounsOf,
  facts: graphFacts,
})
