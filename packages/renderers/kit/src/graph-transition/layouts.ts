// The ELK layouts a staged graph transition moves between.
import type {Entity, Relationship} from '@githubnext/projections-schemas'
import type {EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import type {Point} from '../edge-arrows.js'
import {cardHeight, cardWidth, compareIds, layoutGraph, type GraphLayout, type LayoutEdge, type LayoutNode} from '../layout.js'
import {classifyChange} from '../emphasis.js'
import type {ComparisonModel} from '../model.js'
import type {GraphTransitionOptions} from '../graph-transition.js'
import type {Timing} from './timing.js'

/** Lays out the rows in `active` at `moment` (undefined for the union of both revisions). */
export type StageLayout = (
  active: Set<string>,
  moment: number | undefined,
  hints?: ReadonlyMap<string, Point>,
  bridge?: boolean,
  reference?: GraphLayout,
) => Promise<GraphLayout>

/**
 * How a transition lays out its stages: `entities` are the rows it presents. `bands` deepens cards to their layer's
 * depth (see `layerBands`): their height top to bottom, their width left to right.
 */
export function stageLayout(
  model: ComparisonModel,
  entities: readonly EntityChange<Entity>[],
  timing: Timing,
  options: GraphTransitionOptions,
  bands?: ReadonlyMap<string, number>,
): StageLayout {
  const {displayed, edgeAliases} = timing
  const orientation = options.orientation ?? 'vertical'
  /**
   * Relationships a layout places. Between the endpoints (`bridge`), a
   * relationship of either revision whose endpoints are both present keeps
   * shaping the layout, so dropping a link between survivors before its
   * replacement arrives never strands a card in a rank that implies a
   * structure neither revision has. Each carries how it is drawn (`LayoutEdge.bundle`), so differently drawn routes
   * never share a port or a trunk: its relationship's change, except that the diff draws a rewired relationship's old
   * route removed and its new one added (see `diffFrame`) where the animation draws both as the relationship's own;
   * then, after `|`, how the renderer draws it (`GraphTransitionOptions.drawn`), such as its kind's color.
   * One key holds in every layout, as a frame of either mode may take its routes from any of them.
   */
  function graphEdges(active: Set<string>, moment: number, bridge = false): LayoutEdge[] {
    const result: LayoutEdge[] = []
    for (const {change, old, next, same, oldEvent, nextEvent} of edgeAliases) {
      const own = classifyChange(change)
      // How the diff draws it, then the animation, when they differ, then how the renderer draws it (`drawn`).
      const bundle = (diff: string, relationship: Relationship) => {
        const changedLook = () => {
          if (diff !== own) return `${diff}/${own}`
          return own === 'unchanged' ? undefined : own
        }
        const changed = changedLook()
        const look = options.drawn?.(relationship)
        const key = look === undefined ? changed : `${changed ?? 'unchanged'}|${look}`
        return key === undefined ? {} : {bundle: key}
      }
      if (same && old) {
        if (active.has(old.from) && active.has(old.to)) {
          result.push({...old, id: change.id, kind: displayed(change, moment).kind, ...bundle(own, displayed(change, 1))})
        }
        continue
      }
      if (old && (bridge || moment < oldEvent) && active.has(old.from) && active.has(old.to)) {
        result.push({...old, id: `${change.id}:before`, kind: change.before!.kind, ...bundle(next ? 'removed' : own, displayed(change, 0))})
      }
      if (next && (bridge || moment >= nextEvent) && active.has(next.from) && active.has(next.to)) {
        result.push({...next, id: `${change.id}:after`, kind: change.after!.kind, ...bundle(old ? 'added' : own, displayed(change, 1))})
      }
    }
    return result
  }

  const compound = options.compound ?? false
  const junctions = options.junctions ?? false
  // `moment` undefined: either revision's kind, the same whichever way the comparison runs.
  const heights = options.diffOnly?.heights
  const widths = options.widths
  const footer = options.footer ?? model.mode === 'comparison'
  const nodesOf = (active: Set<string>, moment: number | undefined): LayoutNode[] =>
    entities
      .filter(row => active.has(row.id))
      .map(row => {
        const kind =
          moment === undefined
            ? [row.before?.kind, row.after?.kind].filter(revisionKind => revisionKind !== undefined).toSorted(compareIds)[0]!
            : displayed(row, moment).kind
        // A card of a fixed height (`GraphTransitionOptions.heights`) keeps it, and its width, whatever its layer's depth.
        const fixed = options.heights?.get(row.id)
        const band = fixed === undefined ? (bands?.get(row.id) ?? 0) : 0
        const own =
          fixed ?? (moment === undefined ? heights?.get(row.id) : undefined) ?? cardHeight(kind, footer) + (options.grow?.get(row.id) ?? 0)
        const height = orientation === 'vertical' ? Math.max(band, own) : own
        const width = orientation === 'horizontal' && band ? Math.max(band, widths?.get(row.id) ?? cardWidth) : widths?.get(row.id)
        const headingWidth = options.headings?.get(row.id)
        return {
          id: row.id,
          kind,
          ...(height !== cardHeight(kind) ? {height} : {}),
          ...(width !== undefined && width !== cardWidth ? {width} : {}),
          ...(headingWidth === undefined ? {} : {headingWidth}),
        }
      })
  // Every step keeps its reference's (the union's) boundaries, so a boundary emptied by removals never becomes a card,
  // wraps only cards one of its blocks did, and keeps a wrapped layer's cards in their cells.
  const kept = (reference: GraphLayout) => ({
    layerGap: reference.layerGap,
    alignment: reference.alignment,
    boundaries: new Set(reference.groups.keys()),
    blocks: new Map([...reference.blocks].map(([id, block]) => [id, block.members])),
    wraps: reference.wraps,
    hintSizes: reference.sizes,
    ...(reference.columnPitch === undefined ? {} : {columnPitch: reference.columnPitch}),
  })
  return (active, moment, hints, bridge, reference) =>
    layoutGraph(nodesOf(active, moment), graphEdges(active, moment ?? 1, bridge), {
      orientation,
      compound,
      junctions,
      ...(hints ? {hints} : {}),
      ...(reference ? kept(reference) : {}),
    })
}
