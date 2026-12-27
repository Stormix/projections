// A compact card's face (`GraphCanvasProps.compact`): a quiet label, an icon and an expander. The graph canvas draws it
// for its compact cards, and a renderer that draws its own SVG cards can draw it too (`CompactCard`).
import {useId, type KeyboardEvent, type MouseEvent} from 'react'
import {keyed, wrapAttribute} from '@githubnext/projections-renderer-sdk/presentation'
import {cardIconRoom, type CardIconName} from '../../card-icons.js'
import {cardTextMetrics} from '../../card-text.js'
import {compactCard, compactCardMetrics} from '../../graph-canvas/compact-card.js'
import {capMiddle, cardCornerRadius, expanderMetrics} from '../../constants/react.js'
import {SvgIcon} from '../icons.js'
import {CardIconGlyph} from './card-icon.js'

/** What a compact card shows. */
export interface CompactCardFaceProps {
  /** Its text, such as `2 unchanged packages`, wrapped and cut short to fit as `compactCard` sizes it. */
  label: string
  /** The icon at its left, such as its members' kind's. */
  icon?: CardIconName | undefined
  /** Whether what it stands for is open (a collapse icon), or closed (expand); no expander when undefined. */
  expanded?: boolean | undefined
  /** The theme's card text size over the default (see `GraphCardText.textScale`). */
  textScale?: number | undefined
  /** The widest it may be (see `CompactCardText.max`). */
  max?: number | undefined
}

/**
 * A compact card's surface and its label, centred on the origin and sized by `compactCard`: the icon at its left inset,
 * the label after it in the text font (on the lines `compactCard` wraps it onto, marked one wrapped text of its own,
 * `wrapAttribute`), the icon level with its first line, and the expander, when it has one, at its right inset. It has
 * no kind line and no status footer: what it stands for has no change. Drawn inside a `.graph-node.pk-compact` (as
 * `CompactCard` and the graph canvas draw it), it is quieter than the cards around it.
 */
export function CompactCardFace(props: CompactCardFaceProps) {
  return <SizedCompactFace {...props} />
}

/**
 * A compact card's face drawn at `size`, its surface's width and height, when the graph canvas draws it at another
 * size than `compactCard`'s: while the canvas moves a card between a full card's size and its compact one, its surface
 * keeps to the size its relationships are routed to. Internal to the canvas (`EntityCard`).
 */
export function SizedCompactFace({size, ...face}: CompactCardFaceProps & {size?: {width: number; height: number} | undefined}) {
  const {label, icon, expanded, textScale, max} = face
  const card = compactCard({label, icon: icon !== undefined, expander: expanded !== undefined, textScale, max})
  const {width, height} = size ?? card
  const left = -width / 2 + compactCardMetrics.inset
  // The label's lines stand centred on the card, its first line's baseline above the middle by half the others.
  const first = capMiddle - ((card.lines.length - 1) * cardTextMetrics.labelLine) / 2
  const x = left + (icon === undefined ? 0 : cardIconRoom)
  // Keyed by the card itself, as a compact card may stand for no entity of its own (`data-graph-synthetic`) and two may
  // share a label: each card's lines are read as one text, not with another's.
  const wrap = `compact${useId()}lines`
  return (
    <>
      <rect
        className="node-surface"
        data-projections-edge=""
        x={-width / 2}
        y={-height / 2}
        width={width}
        height={height}
        rx={cardCornerRadius}
      />
      {icon !== undefined && <CardIconGlyph name={icon} x={left} baseline={first} />}
      <text className="node-compact-label" x={x} y={first}>
        {card.lines.length === 1
          ? card.label
          : keyed(card.lines, line => line).map(([key, line], index) => (
              <tspan key={key} x={x} dy={index === 0 ? 0 : cardTextMetrics.labelLine} {...{[wrapAttribute]: wrap}}>
                {line}
              </tspan>
            ))}
      </text>
      {expanded !== undefined && (
        <g className="node-expander">
          <SvgIcon
            name={expanded ? 'collapse' : 'expand'}
            x={width / 2 - compactCardMetrics.inset - expanderMetrics.size}
            y={-expanderMetrics.size / 2}
            size={expanderMetrics.size}
          />
        </g>
      )}
    </>
  )
}

/** A compact card as its own control, for a renderer that draws its own SVG cards. */
export interface CompactCardProps extends CompactCardFaceProps {
  /** The card's centre, across. */
  x: number
  /** The card's centre, down. */
  y: number
  /** Its accessible name, such as `Show 2 unchanged packages`; its label by default. */
  action?: string | undefined
  /** Activating it (a click, Enter or Space), such as to open or fold what it stands for. */
  onActivate: () => void
}

/**
 * A compact card (`CompactCardFace`) at `x`, `y`, as a button: named for what activating it does, `aria-expanded` when
 * it has an expander, and activated by a click, Enter or Space. Its size is `compactCard`'s, so lay it out at that.
 */
export function CompactCard({x, y, action, onActivate, ...face}: CompactCardProps) {
  return (
    <g
      className="graph-node pk-compact"
      transform={`translate(${x} ${y})`}
      role="button"
      tabIndex={0}
      aria-label={action ?? face.label}
      aria-expanded={face.expanded}
      onClick={(event: MouseEvent) => {
        if (event.detail <= 1) onActivate()
      }}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        onActivate()
      }}
    >
      <title>{face.label}</title>
      <CompactCardFace {...face} />
    </g>
  )
}
