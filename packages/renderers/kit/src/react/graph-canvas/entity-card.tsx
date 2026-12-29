// An entity's card: its surface, change border and status footer, its file icon, and its text.
import type {MouseEvent} from 'react'
import type {Entity} from '@githubnext/projections-schemas'
import {classifyChange, mixedChange} from '../../emphasis.js'
import type {TransitionNode} from '../../graph-transition.js'
import {diffCardMetrics} from '../../diff-card/metrics.js'
import {displayed, DiffCardLines} from './cards.js'
import {CardChangeMarks, plainBorderProps} from './card-change.js'
import {statusFooterHeight} from './card-growth.js'
import {CardAccentBand, CardBadges} from './facts.js'
import {CardSection} from './section.js'
import {CardLines, cardLinesLayout} from './card-lines.js'
import type {Drawing} from './drawing.js'
import {CardSubtitle} from './subtitle.js'
import {CardIcon} from './card-icon.js'
import {useMedium} from '../shell/frame.js'
import {HeaderMetrics, metricWords} from './header-metrics.js'
import {revisionMix} from './revision-mix.js'
import {SvgIcon} from '../icons.js'
import {entityAliasesAttribute} from '@githubnext/projections-renderer-sdk/interactions'
import {isMassFold} from '../../mass-fold.js'
import {isIdenticalGroup} from '../../change-groups/model.js'
import {surfaceMark} from '../../surfaces.js'
import {unionFormMark} from '../../shared-scale.js'
import {presenceScale, expanderGap} from '../../constants.js'
import {fileIconLift, fileIconOrigin, expanderMetrics} from '../../constants/react.js'
import {SizedCompactFace} from './compact-card.js'
import {rowIcons} from '../../card-icons.js'
export {expanderMetrics} from '../../constants/react.js'

export function EntityCard({node, drawing}: {node: TransitionNode; drawing: Drawing}) {
  const {props, inset, label, mark, select, receded} = drawing
  const {selectedId, onSelect} = props
  const mix = revisionMix(node, props.progress)
  const entity = displayed(node, drawing.diff ? 1 : mix)
  const emphasis = props.emphasis(node)
  const {width, height} = node
  const card = props.cards?.get(node.id)
  const synthetic = props.synthetic?.(node.id) ?? false
  const aliases = synthetic ? undefined : props.aliases?.(node.id)
  const unionForm = props.unionForm?.(node)
  // A fold of mass changes presents its items to the host, as an entity element, and opens them, as a synthetic card.
  // In a still image nothing opens: the card shows what it stands for, as a picture (`useStillActions`).
  const still = useMedium() === 'static'
  const opens = (synthetic || isMassFold(node.id) || isIdenticalGroup(node.id)) && !still
  const action = opens ? (props.syntheticAction?.(entity) ?? {label: `Show ${entity.label}`}) : undefined
  const expander = action?.expanded !== undefined
  const compact = props.compact?.(node) ?? false
  // The lines a fitting status takes: as the diff card laid them out, else as the card grew for them.
  const lines = card?.statusLines ?? props.statusLines?.get(node.id)
  const text = cardLinesLayout(node, entity, drawing, Boolean(card), expander ? expanderMetrics.size + expanderGap : 0)
  const {fileNode, top, labelY} = text
  const numbers = compact ? '' : metricWords(text.metrics, Boolean(card), mix)
  // Text cut short with an ellipsis, whole, for the tooltip: a diff card's long words, else the card's own text.
  const whole = card ? card.cut : text.whole
  const subtitle = props.subtitle?.(entity)
  // A source location belongs with the name, before the diff's field changes.
  const source = Boolean(subtitle && props.sourceSubtitle?.(entity, subtitle))
  const fieldOffset = source ? (props.subtitleGrowth?.get(node.id) ?? 0) : 0
  // What opens something is a control, which the still-controls check looks for (`useMedium`).
  const controlMark = action ? {'data-projections-control': ''} : {}
  const textBottom = card
    ? top + Math.max(0, ...card.lines.filter(line => !source || line.className.startsWith('node-label')).map(line => line.y))
    : text.labelBottom
  return (
    <g
      {...(synthetic ? {'data-graph-synthetic': node.id, 'data-projections-ring-item': ''} : {'data-entity-id': node.id})}
      {...(aliases && aliases.length > 0 ? {[entityAliasesAttribute]: JSON.stringify(aliases)} : {})}
      {...surfaceMark('card')}
      {...(unionForm ? unionFormMark(unionForm) : {})}
      {...(opens && !synthetic ? {'data-fold': action?.expanded === true ? 'open' : 'closed', 'data-projections-action': ''} : {})}
      transform={`translate(${node.x} ${node.y}) scale(${presenceScale.least + node.opacity * presenceScale.growth})`}
      {...mark(node, emphasis)}
      opacity={node.opacity}
      className={`graph-node ${selectedId === node.id ? 'selected' : ''}${receded(node.id) ? ' receded' : ''}${mixedChange(node) ? ' pk-mixed-change' : ''}${props.holdsChanges?.(node.id) ? ' pk-holds-changes' : ''}${compact ? ' pk-compact' : ''}`}
      aria-label={cardName(node, entity, action, label) + numbers}
      {...(action || drawing.selectable
        ? {
            role: 'button',
            tabIndex: 0,
            ...controlMark,
            'aria-pressed': action ? undefined : selectedId === node.id,
            'aria-expanded': action?.expanded,
            // A double click activates a card once: its second click would undo the first (closing the group it
            // opened), and selects no text.
            onMouseDown: (event: MouseEvent) => {
              if (event.detail > 1) event.preventDefault()
            },
            onClick: (event: MouseEvent) => {
              if (event.detail <= 1) onSelect(node.id)
            },
            onKeyDown: select(node.id),
          }
        : {role: 'img'})}
    >
      <title>{`${whole.length ? `${whole.join(' ')}\n` : ''}${subtitle ? `${subtitle}\n` : ''}${entity.id}${entity.confidence ? ` (${entity.confidence})` : ''}`}</title>
      {compact ? (
        <SizedCompactFace
          label={entity.label}
          icon={compactIcon(node, props.icon)}
          expanded={action?.expanded}
          textScale={props.textScale}
          size={{width: node.width, height: node.height}}
        />
      ) : (
        <>
          <rect
            className="node-surface"
            data-projections-edge=""
            x={-node.width / 2}
            y={-height / 2}
            width={node.width}
            height={height}
            rx="6"
            {...plainBorderProps(classifyChange(node), emphasis)}
          />
          <CardChangeMarks
            change={node}
            classification={classifyChange(node)}
            parts={drawing.statusOf(node)}
            footer={props.sections?.get(node.id)?.footer ?? statusFooterHeight(lines)}
            fit={props.statusFit}
            lines={lines}
            emphasis={emphasis}
            x={-width / 2}
            y={-height / 2}
            width={width}
            height={height}
            inset={inset}
          />
          <CardSection node={node} drawing={drawing} />
          <CardAccentBand node={node} drawing={drawing} />
          {fileNode && (
            <path
              className="node-file-icon"
              aria-hidden="true"
              transform={`translate(${fileIconOrigin - width / 2} ${(card ? top + diffCardMetrics.firstBaseline : labelY) - fileIconLift})`}
              d="M-82.5 -7.5h6.5l3.5 3.5v11h-10z M-76 -7.5v3.5h3.5"
            />
          )}
          {card ? (
            <DiffCardLines card={card} top={top} left={-width / 2} fieldOffset={fieldOffset} />
          ) : (
            <CardLines node={node} text={text} reducedMotion={props.reducedMotion} />
          )}
          {!fileNode && <CardIcon node={node} icon={props.icon} diff={drawing.diff} x={text.textLeft} baseline={text.kindY} />}
          {text.metrics.reserve > 0 && <HeaderMetrics text={text} diff={Boolean(card)} local={mix} />}
          <CardSubtitle node={node} drawing={drawing} baseline={textBottom} />
          <CardBadges node={node} drawing={drawing} />
          {expander && (
            <g className="node-expander">
              <SvgIcon
                name={action.expanded ? 'collapse' : 'expand'}
                x={width / 2 - expanderMetrics.inset - expanderMetrics.size}
                y={top + expanderMetrics.inset}
                size={expanderMetrics.size}
              />
            </g>
          )}
        </>
      )}
    </g>
  )
}

/** A compact card's icon: its shown revision's (one that stands for unchanged items has the same in both). */
function compactIcon(node: TransitionNode, icon: ((entity: Entity) => string | undefined) | undefined) {
  const [before, after] = rowIcons(node, icon)
  return after ?? before
}

/**
 * A card's accessible name: what activating it does, for a card that acts; for a group of identical changes, that and
 * what the card says (its kind, label and shared change), which only it says while it is closed.
 */
function cardName(
  node: TransitionNode,
  entity: Entity,
  action: {label: string} | undefined,
  label: (node: TransitionNode, entity: Entity) => string,
): string {
  if (!action) return label(node, entity)
  return isIdenticalGroup(node.id) ? `${action.label}. ${label(node, entity)}` : action.label
}
