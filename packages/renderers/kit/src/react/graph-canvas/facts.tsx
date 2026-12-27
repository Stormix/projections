// A card's facts drawn: its badges, in rows under its text, and its accent band along its leading edge.
import {useId} from 'react'
import {identifier, keyed} from '@githubnext/projections-renderer-sdk/presentation'
import type {TransitionNode} from '../../graph-transition.js'
import {statusFooterHeight} from './card-growth.js'
import {cardTextMetrics} from '../../card-text.js'
import {badgeMetrics, badgeRoom, badgeText, diffBadges, placeBadges, type CardAccent, type CardBadge} from '../../graph-canvas/badges.js'
import {cardPresentation} from '../../graph-canvas/presented-facts.js'
import {revisionMix} from './revision-mix.js'
import type {Drawing} from './drawing.js'
import {SvgIcon} from '../icons.js'
import {isShown} from '../../policy/emphasis.js'
import {badgeTextDrop} from '../../constants/react.js'

/** A pill path with fully rounded ends. */
function pill(x: number, y: number, width: number): string {
  const r = badgeMetrics.height / 2
  return `M${x + r} ${y}H${x + width - r}A${r} ${r} 0 0 1 ${x + width - r} ${y + badgeMetrics.height}H${x + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`
}

/** A badge's text attributes: code is an identifier; words are centred on a pill and start where they are bare. */
function textAttributes(prose: boolean, pilled: boolean) {
  if (!prose) return identifier
  return pilled ? {textAnchor: 'middle' as const} : {}
}

/**
 * A card's badges in rows at the bottom of its text, above its status footer. In the diff, both revisions' badges are
 * drawn, those the change added or removed marked as such (never a presentation field's, see `diffBadges`); otherwise the shown revision's, crossfading with the card's
 * own step when they differ.
 */
export function CardBadges({node, drawing}: {node: TransitionNode; drawing: Drawing}) {
  const {props, diff} = drawing
  const grow = props.badgeGrowth?.get(node.id)
  if (grow === undefined || grow === 0 || !props.badges) return null
  const [before, after] = [node.before, node.after].map(side => (side ? (props.badges!(side) ?? []) : []))
  const section = props.sections?.get(node.id)
  const lines = props.cards?.get(node.id)?.statusLines ?? props.statusLines?.get(node.id)
  const footer = section?.footer ?? (props.comparing ? statusFooterHeight(lines) : 0)
  const top = node.height / 2 - footer - (section?.height ?? 0) - grow - badgeMetrics.gap
  const left = -node.width / 2 + cardTextMetrics.inset
  const room = badgeRoom(node.width)
  const group = (
    values: readonly CardBadge[],
    tone: (value: CardBadge, index: number) => string | undefined,
    opacity = 1,
    key = 'badges',
  ) => (
    <g key={key} className="node-badges" opacity={opacity}>
      {keyed(placeBadges(values, room, props.textScale), badge => badge.text).map(([badgeKey, badge], index) => {
        const y = top + badge.row * badgeMetrics.row
        const change = tone(values[index]!, index)
        const x = left + badge.x
        const icon = badge.tone === 'highlight' ? badgeMetrics.icon + badgeMetrics.iconGap : 0
        const pilled = badge.tone === undefined || badge.tone === 'highlight'
        const inset = pilled ? badgeMetrics.inset : 0
        return (
          <g key={badgeKey} className={`node-badge${badge.tone ? ` ${badge.tone}` : ''}${change ? ` ${change}` : ''}`}>
            {pilled && <path className="node-badge-surface" d={pill(x, y, badge.width)} />}
            {icon > 0 && (
              <SvgIcon
                name="enforced"
                className="node-badge-icon"
                x={x + badgeMetrics.inset}
                y={y + (badgeMetrics.height - badgeMetrics.icon) / 2}
                size={badgeMetrics.icon}
              />
            )}
            {/* Words on a pill are centred: it is sized to the sans advance, which most text is narrower than. */}
            {/* A caption reads as a card's kind does: a muted label (`pk-type-kind`). */}
            <text
              className={`node-badge-text pk-diff-text${badge.tone === 'caption' ? ' pk-type-kind' : ''}`}
              x={badge.prose && pilled ? x + inset + icon + (badge.width - 2 * inset - icon) / 2 : x + inset}
              y={y + badgeMetrics.height / 2 + badgeTextDrop}
              {...textAttributes(badge.prose, pilled)}
            >
              {badge.text}
            </text>
          </g>
        )
      })}
    </g>
  )
  if (diff) {
    const {badges, changes} = diffBadges(before!, after!, cardPresentation(props.model, node))
    // Only a modified card marks its badges: an added or removed card's change is the whole card.
    const marked = Boolean(node.before && node.after)
    return group(badges, (_, index) => (marked ? changes[index] : undefined))
  }
  const same = before!.length === after!.length && before!.every((value, index) => badgeText(value) === badgeText(after![index]!))
  if (same || !node.before || !node.after) return group(node.after ? after! : before!, () => undefined)
  // Mid-step both revisions' badges show, crossfading; settled, only the shown one is drawn (`revisionMix`).
  const mix = revisionMix(node, props.progress)
  return (
    <>
      {mix < 1 && group(before!, () => undefined, 1 - mix, 'before')}
      {mix > 0 && group(after!, () => undefined, mix, 'after')}
    </>
  )
}

/**
 * A card's accent band: the shown revision's, crossfading with the card's own step when it changes. It is cut to the
 * card's own corners (`clipPath`s of the card's shape, their radii the theme's), so it follows them. Its rim covers the
 * outer half of the card's border along it, so the band replaces the border there rather than drawing beside it; the
 * rim gives way while the card is ringed, so the ring shows round the whole card. Both stay as narrow as the band, so
 * the band never encloses what the card holds.
 */
export function CardAccentBand({node, drawing}: {node: TransitionNode; drawing: Drawing}) {
  const {props, diff, stroke} = drawing
  const id = useId().replaceAll(/[^\w-]/gu, '')
  if (!props.accent) return null
  const [before, after] = [node.before, node.after].map(side => (side ? props.accent!(side) : undefined))
  const [left, top, half] = [-node.width / 2, -node.height / 2, stroke / 2]
  const band = (accent: CardAccent | undefined, opacity: number, key: string) =>
    accent && isShown(opacity) ? (
      <g key={key} opacity={opacity} {...(accent.category === undefined ? {} : {'data-projections-category': accent.category})}>
        <rect
          className="node-accent-rim"
          x={left - half}
          y={top - half}
          width={badgeMetrics.accent + half}
          height={node.height + stroke}
          clipPath={`url(#${id}-outer)`}
          style={{fill: accent.paint}}
        />
        <rect
          className="node-accent"
          x={left}
          y={top}
          width={badgeMetrics.accent}
          height={node.height}
          clipPath={`url(#${id}-inner)`}
          style={{fill: accent.paint}}
        />
      </g>
    ) : null
  const shapes = (
    <defs>
      <clipPath id={`${id}-outer`}>
        <rect className="node-accent-outer" x={left - half} y={top - half} width={node.width + stroke} height={node.height + stroke} />
      </clipPath>
      <clipPath id={`${id}-inner`}>
        <rect className="node-accent-inner" x={left} y={top} width={node.width} height={node.height} />
      </clipPath>
    </defs>
  )
  if (diff || !node.before || !node.after || before?.paint === after?.paint) {
    return (
      <>
        {shapes}
        {band(after ?? before, 1, 'accent')}
      </>
    )
  }
  return (
    <>
      {shapes}
      {band(before, 1 - node.local, 'before')}
      {band(after, node.local, 'after')}
    </>
  )
}
