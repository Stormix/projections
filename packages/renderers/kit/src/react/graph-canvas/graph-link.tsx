// A relationship as drawn: its hit target and emphasised line, and its arrowhead and origin dot over the cards.
import type {KeyboardEvent} from 'react'
import {annotationAtAttribute, entityAliasesAttribute} from '@githubnext/projections-renderer-sdk/interactions'
import {relationshipName} from '@githubnext/projections-renderer-sdk/presentation'
import type {Relationship} from '@githubnext/projections-schemas'
import {arrowHeadStyle} from '../../arrowhead.js'
import {cardBorderOutset, type BorderWidths} from '../../border.js'
import {type ChangeClassification, classifyChange, edgePaint, graphEdgeWeight} from '../../emphasis.js'
import {crossfaded} from '@githubnext/projections-renderer-sdk/crossover'
import type {TransitionBlock, TransitionEdge, TransitionNode} from '../../graph-transition.js'
import {changeMark} from '../../diff/model.js'
import {drawnEdge, edgeEnd, raisedEdges} from '../../graph-canvas/edges.js'
import type {Point} from '../../edge-arrows.js'
import {crossedCards, routeMark, surfaceMark, type RouteObstacle} from '../../surfaces.js'
import type {LabelBox} from '../../graph-canvas/edge-label-placement.js'
import {edgeDescription, relationshipSpokenName, type Drawing} from './drawing.js'
import {isDrawn} from '../../policy/emphasis.js'
import {presenceStatus} from '../../policy/presence.js'
import {obstacleOpacity} from '../../constants/react.js'
import {useMedium} from '../shell/frame.js'

/** The defaults for optional list and set props: one each, so a default never changes between renders. */
const none: readonly never[] = []
const noKeys: ReadonlySet<string> = new Set()

export interface DrawnLink {
  edge: TransitionEdge
  arrow: ReturnType<typeof drawnEdge>
  relationship: Relationship
  /** Its accessible name and tooltip (`relationshipName`): its ends and kind, then its own label. */
  name: string
  emphasis: number
  change: ChangeClassification
  paint: ReturnType<typeof edgePaint>
  /** The block whose tray it leaves or enters, when its source or target is a block's card (see `GraphLayout.blocks`). */
  blocks: {from: string | undefined; to: string | undefined}
  /** The cards its route passes through, when no route around them was found (`data-projections-route="crossing"`). */
  crosses: string[]
  /**
   * The relationships it draws as one arrow, each by ID and name, when an edge label merges them (`labelLinks`): it
   * carries their label, and inspecting it offers each of them.
   */
  members?: readonly {id: string; name: string}[] | undefined
  /** The label whose arrow draws it (`labelLinks`): its element lies on that arrow, under it, for its rings and annotations. */
  mergedInto?: string | undefined
}

/** Each relationship's route, name, change and paint as drawn now. */
export function drawnLinks(
  edges: readonly TransitionEdge[],
  nodeById: ReadonlyMap<string, TransitionNode>,
  drawing: Drawing,
  labelsIn: {before: (id: string) => string | undefined; after: (id: string) => string | undefined},
  borders: BorderWidths,
  /** The block each block's card is in: its relationships run from and to the block's tray (see `GraphLayout.blocks`). */
  blockOf: ReadonlyMap<string, TransitionBlock> = new Map(),
): DrawnLink[] {
  // A block's relationships end on its tray, so their arrowheads stand on its face rather than a card's.
  const end = (id: string) => edgeEnd(nodeById.get(id)!, blockOf.get(id))
  // In the diff a rewired relationship is drawn twice: its old route is removed and its new one added.
  const edgeChange = (edge: TransitionEdge): ChangeClassification =>
    edge.part ? presenceStatus(edge.part === 'before', edge.part === 'after') : classifyChange(edge)
  // The cards a route could cross: shown ones, not boundaries (which hold what they enclose).
  const cards: RouteObstacle[] = [...nodeById.values()].filter(node => !node.group && node.opacity > obstacleOpacity)
  return edges.map(edge => {
    const relationship = edge.part === 'before' ? edge.before! : crossfaded(edge, edge.local)!
    const emphasis = drawing.props.emphasis(edge)
    const change = edgeChange(edge)
    return {
      edge,
      arrow: drawnEdge(edge, end(edge.fromId), end(edge.toId), cardBorderOutset(borders)),
      blocks: {from: blockOf.get(edge.fromId)?.key, to: blockOf.get(edge.toId)?.key},
      crosses: crossedCards(edge.points, cards, [edge.fromId, edge.toId]),
      relationship,
      name: relationshipName(relationship, relationship === edge.after ? labelsIn.after : labelsIn.before),
      emphasis,
      change,
      paint: edgePaint(
        change === 'renamed' ? {status: 'unchanged', renamed: true} : {status: change},
        emphasis,
        graphEdgeWeight,
        drawing.props.relationshipColor?.(relationship),
      ),
    }
  })
}

/** The relationships drawn again over the others: a ringed card's, then the ringed ones (`raisedEdges`). */
export function raisedLinks(links: readonly DrawnLink[], drawing: Drawing, hot: ReadonlySet<string>): DrawnLink[] {
  return raisedEdges(links, link => link.edge, [drawing.props.hoveredId, drawing.props.selectedId], hot)
}

/** Whether a relationship recedes, outside a focus (GraphCanvas `focus`). */
export function linkRecedes({edge}: DrawnLink, {props, receded}: Drawing): boolean {
  return Boolean(props.focus) && (receded(edge.fromId) || receded(edge.toId))
}

/** A relationship's line: emphasis is its own stroke, ending at the arrowhead's base like the shaft. */
function EdgeLine({link}: {link: DrawnLink}) {
  const {arrow, relationship, emphasis, change, paint} = link
  return (
    <path
      d={arrow.d}
      data-projections-edge="line"
      className={`graph-edge ${relationship.confidence === 'inferred' ? 'inferred' : ''} ${isDrawn(emphasis) ? `graph-edge-emphasis ${change}` : ''}`}
      style={paint}
      strokeDasharray={isDrawn(emphasis) && change === 'removed' ? '5 3' : undefined}
    />
  )
}

/**
 * A relationship's line drawn again over the others (`raisedLinks`): artwork only, ringing with its relationship
 * (`data-projections-ring-with`), or in the hover color while a synthetic one is `hot`.
 */
export function RaisedLink({link, drawing, hot}: {link: DrawnLink; drawing: Drawing; hot: boolean}) {
  const synthetic = drawing.props.synthetic?.(link.edge.id) ?? false
  return (
    <g
      className={`graph-link-raised${linkRecedes(link, drawing) ? ' receded' : ''}${synthetic && hot ? ' hot' : ''}`}
      opacity={link.edge.opacity}
      data-edge-key={link.edge.key}
      data-merged-into={link.mergedInto}
      {...surfaceMark('route')}
      {...(synthetic ? {} : {'data-projections-ring-with': link.edge.id})}
    >
      <EdgeLine link={link} />
    </g>
  )
}

export function GraphLink({
  link,
  drawing,
  sharedOpen,
  inspect,
  hot = false,
  onPointer,
  onFocusChange,
  pill,
}: {
  link: DrawnLink
  drawing: Drawing
  sharedOpen: boolean
  inspect: (edge: TransitionEdge) => void
  /** A synthetic relationship under the pointer or keyboard focus: drawn in the hover color, as the SDK rings others. */
  hot?: boolean
  /** Reports the pointer entering (`true`) or leaving it. */
  onPointer?: (over: boolean) => void
  /** Reports keyboard focus entering (`true`) or leaving it. */
  onFocusChange?: (focused: boolean) => void
  /** The box of the edge label it carries (`EdgeLabelLayer`), which takes the pointer for it: the pill takes none. */
  pill?: LabelBox | undefined
}) {
  const {edge, arrow, name, change} = link
  const {props, diff} = drawing
  const menu = edge.shared || link.members !== undefined
  const synthetic = props.synthetic?.(edge.id) ?? false
  // Where nothing can be selected, only a synthetic relationship (its own action) is a control; one drawn by another's
  // arrow is inspected through that arrow. In a still image, none is.
  const merged = link.mergedInto !== undefined
  const still = useMedium() === 'static'
  const control = !merged && (synthetic || drawing.selectable) && !still
  // A selected or hovered card's relationships, drawn again over the others (`raisedLinks`).
  const incident = [props.selectedId, props.hoveredId].some(id => id !== null && (id === edge.fromId || id === edge.toId))
  return (
    <g
      className={`graph-link${linkRecedes(link, drawing) ? ' receded' : ''}${synthetic && hot ? ' hot' : ''}`}
      opacity={edge.opacity}
      {...(synthetic ? {'data-graph-synthetic': edge.id} : {'data-entity-id': edge.id})}
      data-edge-key={edge.key}
      {...surfaceMark('route')}
      {...routeMark(link.crosses)}
      {...(diff ? changeMark(change) : {})}
      data-projections-annotation-anchor="bottom-right"
      data-from={edge.fromId}
      data-to={edge.toId}
      data-from-block={link.blocks.from}
      data-to-block={link.blocks.to}
      data-incident={incident ? '' : undefined}
      data-merged-into={link.mergedInto}
      {...aliasesOf(link)}
      data-end={`${arrow.tip.x},${arrow.tip.y}`}
    >
      {/* Its name, for its tooltip and for what names it elsewhere, such as its annotation badge. */}
      <title>{name}</title>
      <path
        d={arrow.d}
        className="edge-hit"
        {...(merged ? {pointerEvents: 'none', 'aria-hidden': true} : {})}
        aria-label={relationshipSpokenName(name, control, props.comparing ? edgeDescription(edge, drawing.messages) : [], drawing.messages)}
        {...(control
          ? {
              role: 'button',
              tabIndex: 0,
              'aria-haspopup': menu ? 'menu' : undefined,
              'aria-expanded': menu ? sharedOpen : undefined,
              onClick: () => inspect(edge),
              onPointerEnter: () => onPointer?.(true),
              onPointerLeave: () => onPointer?.(false),
              onFocus: () => onFocusChange?.(true),
              onBlur: () => onFocusChange?.(false),
              onKeyDown: (event: KeyboardEvent) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  inspect(edge)
                }
              },
            }
          : {role: 'img'})}
      />
      {pill && control && (
        // Invisible (so it paints nothing), it takes a click or hover anywhere on the pill, not only on the line under it.
        <rect
          className="edge-hit-pill"
          x={pill.x}
          y={pill.y}
          width={pill.width}
          height={pill.height}
          opacity={0}
          aria-hidden="true"
          // A control, as the line's hit target is: opening the list of its relationships selects none of them.
          data-projections-action=""
          onClick={event => {
            event.preventDefault()
            inspect(edge)
          }}
          onPointerEnter={() => onPointer?.(true)}
          onPointerLeave={() => onPointer?.(false)}
        />
      )}
      <EdgeLine link={link} />
      {/*
        A relationship's annotation badge sits at its target end, where its arrowhead starts, clear of the source card's
        status footer: not at a corner of its line's box, which can lie on another relationship (an edge rising to its
        target has its box's bottom right beside its source).
      */}
      <rect
        x={arrow.base.x - 1}
        y={arrow.base.y - 1}
        width={2}
        height={2}
        fill="none"
        pointerEvents="none"
        aria-hidden="true"
        {...{[annotationAtAttribute]: ''}}
      />
    </g>
  )
}

/**
 * The other relationships an edge label's arrow draws, as its aliases (`data-entity-aliases`): the host's filter and
 * find keep the arrow while any of them matches, as they keep a fold that presents a match.
 */
function aliasesOf(link: DrawnLink): Record<string, string> {
  const others = (link.members ?? []).map(member => member.id).filter(id => id !== link.edge.id)
  return others.length ? {[entityAliasesAttribute]: JSON.stringify(others)} : {}
}

/** The junction a relationship routed through a shared-prerequisite stage passes, if it is drawn. */
function junctionOf(edge: TransitionEdge, junctions: readonly Point[]): Point | undefined {
  if (!edge.shared) return undefined
  return junctions.find(junction => edge.points.some(point => Math.hypot(point.x - junction.x, point.y - junction.y) < 1))
}

/**
 * Arrowheads are drawn over the cards, so a tip on a card's face sits on top of its border. Each also carries a clear
 * copy of its relationship's junction dot, which the SDK fills in the ring's color while the relationship is hovered,
 * focused or selected: a junction is shared by every relationship through it, so the one drawn junction can't be
 * any single relationship's edge.
 */
export function Arrowheads({
  links,
  drawing,
  junctions = none,
  hot = noKeys,
}: {
  links: readonly DrawnLink[]
  drawing: Drawing
  junctions?: readonly Point[]
  /** The synthetic relationships under the pointer or keyboard focus, by key (see `GraphLink`'s `hot`). */
  hot?: ReadonlySet<string>
}) {
  const {props, receded} = drawing
  return (
    <g className="graph-arrowheads" aria-hidden="true" {...surfaceMark('route')}>
      {/* A relationship an edge label's arrow draws comes after the arrow's own head, so its ring is drawn over it. */}
      {[...links.filter(link => !link.mergedInto), ...links.filter(link => link.mergedInto)].map(({edge, arrow, paint, mergedInto}) => (
        <g
          key={edge.key}
          data-merged-into={mergedInto}
          className={`graph-link-head${props.focus && (receded(edge.fromId) || receded(edge.toId)) ? ' receded' : ''}${hot.has(edge.key) ? ' hot' : ''}`}
          opacity={edge.opacity}
          data-edge-key={edge.key}
          data-head-of={edge.id}
          {...(props.synthetic?.(edge.id) ? {} : {'data-projections-ring-with': edge.id})}
        >
          <path
            d={arrow.head}
            className="graph-arrowhead"
            data-projections-edge="fill"
            style={arrowHeadStyle(paint.stroke)}
            data-direction={`${arrow.direction.x},${arrow.direction.y}`}
            data-base={`${arrow.base.x},${arrow.base.y}`}
          />
          {(() => {
            const junction = junctionOf(edge, junctions)
            return (
              junction && <circle className="graph-junction-ring" data-projections-edge="fill" cx={junction.x} cy={junction.y} r="2.5" />
            )
          })()}
        </g>
      ))}
    </g>
  )
}
