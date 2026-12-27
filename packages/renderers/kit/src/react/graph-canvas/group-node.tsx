// A compound boundary: a dotted outline round its children (dashes mean removed), with its heading and status footer,
// and its heading drawn again over the relationships (`GroupLabels`).
import {identifier, keyed, labelRun} from '@githubnext/projections-renderer-sdk/presentation'
import {classifyChange, mixedChange} from '../../emphasis.js'
import type {TransitionNode} from '../../graph-transition.js'
import {SvgChangeStatus} from '../components.js'
import {displayed, groupHeading} from './cards.js'
import {plainBorderProps} from './card-change.js'
import {CardIcon} from './card-icon.js'
import {cardIconRoom, hasIcon} from '../../card-icons.js'
import {groupCard, groupLabelHalo} from '../../constants/react.js'
import {labelGrounds} from '../../graph-canvas/label-grounds.js'
import {useFilteredWith} from './filtered-with.js'
import {useId, useRef, type CSSProperties} from 'react'
import type {Drawing} from './drawing.js'
import {surfaceMark} from '../../surfaces.js'
import {isDrawn} from '../../policy/emphasis.js'
import {cardLabelRuns} from '../../label-runs.js'

/** `holdsChanges`: changes are drawn inside it, so it is drawn neutral (see `boundariesHoldingChanges`). */
export function GroupNode({node, drawing, holdsChanges = false}: {node: TransitionNode; drawing: Drawing; holdsChanges?: boolean}) {
  const {props, inset, statusOf, label, mark, select} = drawing
  const {selectedId, onSelect} = props
  const entity = displayed(node)
  const emphasis = props.emphasis(node)
  return (
    <g
      className={`graph-node graph-group ${selectedId === node.id ? 'selected' : ''}${holdsChanges ? ' pk-holds-changes' : ''}${mixedChange(node) ? ' pk-mixed-change' : ''}`}
      data-entity-id={node.id}
      {...surfaceMark('group')}
      {...mark(node, emphasis)}
      opacity={node.opacity}
      aria-label={label(node, entity)}
      {...(drawing.selectable
        ? {
            role: 'button',
            tabIndex: 0,
            'aria-pressed': selectedId === node.id,
            onClick: () => onSelect(node.id),
            onKeyDown: select(node.id),
          }
        : {role: 'img'})}
    >
      <title>{entity.id}</title>
      <rect
        className="node-surface"
        data-projections-edge=""
        x={node.x - node.width / 2}
        y={node.y - node.height / 2}
        width={node.width}
        height={node.height}
        rx="8"
        style={{fill: 'none', strokeDasharray: '1.5 3', strokeLinecap: 'round'}}
        {...plainBorderProps(classifyChange(node), emphasis)}
      />
      {isDrawn(emphasis) && (
        <rect
          className={`node-emphasis ${classifyChange(node)}`}
          data-projections-edge=""
          x={node.x - node.width / 2 + inset}
          y={node.y - node.height / 2 + inset}
          width={node.width - 2 * inset}
          height={node.height - 2 * inset}
          rx={Math.max(0, groupCard.cornerRadius - inset)}
          opacity={emphasis}
        />
      )}
      {/* Drawn again over the relationships (`GroupLabels`), the heading here is unseen: it keeps the boundary's to point
          at, select and name, under the one drawn. */}
      <g className="pk-group-heading-hit">
        <GroupHeading node={node} drawing={drawing} />
      </g>
      {/* The boundary's bottom padding is its status footer. */}
      <SvgChangeStatus
        change={node}
        emphasis={emphasis}
        parts={statusOf(node)}
        x={node.x - node.width / 2 + groupCard.inset}
        y={node.y + node.height / 2 - groupCard.statusLift}
        // Within the boundary's insets: words longer than the room end in an ellipsis, whole in the tooltip.
        room={node.width - 2 * groupCard.inset}
        band
      />
    </g>
  )
}

/** The id of the filter that spreads a heading's icon into its halo (`GroupLabels`). */
const haloFilter = 'pk-group-label-halo'
/** A tint's emphasis, which the host's filter recedes it by (`group-labels.css`). */
function groundStyle(emphasis: number): CSSProperties & Record<'--pk-ground-emphasis', number> {
  return {'--pk-ground-emphasis': emphasis}
}
/** A halo's letters: filled and stroked in its mask's paint (`--pk-halo`), inline, so no text style paints over it. */
const haloText = {
  strokeWidth: 2 * groupLabelHalo,
  strokeLinejoin: 'round',
  style: {fill: 'var(--pk-halo)', stroke: 'var(--pk-halo)'},
} as const

/**
 * A boundary's heading at its top-left: its icon, then its kind and name. As a `halo`, its letters are stroked and its
 * icon spread `groupLabelHalo` past their edges, to be the shape of its mask (`GroupLabels`).
 */
function GroupHeading({node, drawing, halo = false}: {node: TransitionNode; drawing: Drawing; halo?: boolean}) {
  const {props, diff, kindOf} = drawing
  const entity = displayed(node)
  const left = node.x - node.width / 2 + groupCard.inset
  const baseline = node.y - node.height / 2 + groupCard.headingBaseline
  const icon = <CardIcon node={node} icon={props.icon} diff={diff} x={left} baseline={baseline} />
  return (
    <>
      {halo ? <g filter={`url(#${haloFilter})`}>{icon}</g> : icon}
      <text className="node-label" x={left + (hasIcon(node, props.icon) ? cardIconRoom : 0)} y={baseline} {...(halo ? haloText : {})}>
        {groupHeading(kindOf(entity), entity.kind, diff, props.kindLabel?.(entity.kind))}
        {keyed(cardLabelRuns(props)(entity), run => `${run.format}:${run.text}`).map(([key, run]) => (
          <tspan
            key={key}
            className="pk-diff-text"
            {...(run.format === 'code' ? identifier : {})}
            {...labelRun(run.format)}
            {...(halo ? {style: haloText.style} : {})}
          >
            {run.text}
          </tspan>
        ))}
      </text>
    </>
  )
}

/**
 * The boundaries' headings, drawn over the relationships and under the cards, so a line crosses a boundary's dotted
 * outline but passes behind its words: each heading stands on a halo of the ground its boundary draws there (the
 * stage, then the tint of each boundary round it and its own, `labelGrounds`), so there is no box round it. The halo's
 * shape (its letters stroked, its icon spread) is drawn once, as a mask, and each ground painted through it once, so a
 * translucent tint (a dark theme's) isn't laid twice where the letters' strokes overlap. Each moves
 * and fades with its boundary, takes its change mark and recedes with it under the host's filter. The layer takes no
 * pointer events: the heading under it (`pk-group-heading-hit`), unseen, is the boundary's to point at and select.
 */
export function GroupLabels({
  groups,
  drawing,
  holding,
}: {
  groups: readonly TransitionNode[]
  drawing: Drawing
  holding: ReadonlySet<string>
}) {
  const layer = useRef<SVGGElement>(null)
  // Each canvas's masks are its own: a page may draw several canvases (a side-by-side comparison's panes).
  const masks = useId().replaceAll(/[^\w-]/gu, '')
  // Each heading recedes with its boundary, and each tint under it with the boundary it is drawn in.
  useFilteredWith(layer, '[data-label-of], [data-ground-of]', (piece, svg) => {
    const id = piece.getAttribute('data-ground-of') ?? piece.getAttribute('data-label-of') ?? ''
    return svg.querySelector(`.graph-group[data-entity-id="${CSS.escape(id)}"]`)
  })
  if (!groups.length) return null
  const {props, mark} = drawing
  return (
    <g ref={layer} className="pk-group-labels" aria-hidden="true">
      <defs>
        {/* In sRGB, so a translucent ground (a dark theme's change tint) spreads as it is, not round-tripped through linear light. */}
        <filter id={haloFilter} x="-50%" y="-50%" width="200%" height="200%" colorInterpolationFilters="sRGB">
          <feMorphology operator="dilate" radius={groupLabelHalo} />
        </filter>
      </defs>
      {groups.map((node, index) => {
        const emphasis = props.emphasis(node)
        const shape = `${haloFilter}-${masks}-${index}`
        // The halo's grounds cover the boundary, painted only through its heading's halo.
        const ground = {
          x: node.x - node.width / 2,
          y: node.y - node.height / 2,
          width: node.width,
          height: node.height,
          mask: `url(#${shape})`,
        }
        return (
          <g key={node.id} className="pk-group-label" data-label-of={node.id} opacity={node.opacity} {...mark(node, emphasis)}>
            <defs>
              <mask id={shape} className="pk-group-halo-shape" style={{maskType: 'alpha'}}>
                <GroupHeading node={node} drawing={drawing} halo />
              </mask>
            </defs>
            <rect className="pk-group-halo" {...ground} />
            {labelGrounds(node, groups, props.emphasis, holding).map(tint => (
              <rect
                key={tint.of}
                className={`pk-group-halo ${tint.change}`}
                data-ground-of={tint.of}
                opacity={tint.opacity}
                style={groundStyle(tint.emphasis)}
                {...ground}
              />
            ))}
            <GroupHeading node={node} drawing={drawing} />
          </g>
        )
      })}
    </g>
  )
}
