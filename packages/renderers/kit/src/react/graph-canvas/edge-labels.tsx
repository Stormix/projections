// Edge labels as drawn (#739): pills on their routes, and a note under a drawing whose labels didn't all fit.
import {labelText, type EdgeLabel, type EdgeLabelPart} from '../../graph-canvas/edge-labels.js'
import type {LabelBox, PlacedEdgeLabel} from '../../graph-canvas/edge-label-placement.js'
import {keyed} from '@githubnext/projections-renderer-sdk/presentation'
import {edgeLabelMetrics} from '../../constants/react.js'
import {pathPrecision} from '../../constants.js'
import {changeTextFill} from '../../emphasis.js'
import {useRef, type CSSProperties} from 'react'
import {useFilteredWith} from './filtered-with.js'
import {formatKitMessage} from '../../messages.js'
import {useKitMessages} from '../messages.js'

/**
 * A part's paint: muted text by its class, or its change hue blended in by its emphasis (`changeTextFill`), with the
 * stylesheet's share of the text color in that hue (`--pk-edge-label-word-share`) so it reads on its tinted pill.
 */
function partFill(part: EdgeLabelPart): {fill: string} | undefined {
  if (part.tone === 'muted') return undefined
  return {fill: changeTextFill(part.tone, part.emphasis, undefined, 'var(--pk-edge-label-word-share, 0%)')}
}

/**
 * The placed labels (`placeEdgeLabels`), over the routes: each a pill on the stage's color, so its line breaks around
 * it, with its text muted or in its relationship's change hue as strongly as its arrow is highlighted. Each fades with
 * the relationship that carries it (`opacityOf`), so a label is never more present than its line. The layer takes no
 * pointer events: a click or hover on a label reaches the relationship's line under it.
 */
export function EdgeLabelLayer({
  placed,
  opacityOf,
  recedes,
  inkOf,
}: {
  placed: readonly PlacedEdgeLabel[]
  opacityOf: (key: string) => number
  /** The color the arrow carrying a label is stroked in (`edgePaint`), its pill's fill and border are tinted from. */
  inkOf: (key: string) => string | undefined
  /** Whether the arrow carrying a label recedes outside the focus (GraphCanvas `focus`, `linkRecedes`): its pill does too. */
  recedes: (key: string) => boolean
}) {
  const layer = useRef<SVGGElement>(null)
  // Each pill recedes with its arrow, which the host's filter and find mark while any relationship it draws matches.
  useFilteredWith(layer, '[data-edge-label-of]', (pill, svg) =>
    svg.querySelector(`.graph-link[data-edge-key="${CSS.escape(pill.getAttribute('data-edge-label-of') ?? '')}"]`),
  )
  if (!placed.length) return null
  return (
    <g ref={layer} className="pk-edge-labels" aria-hidden="true">
      {placed.map(({label, box, centre, hang, crowded}) => (
        <g
          key={label.key}
          className={`pk-edge-label${recedes(label.key) ? ' receded' : ''}`}
          opacity={opacityOf(label.key)}
          style={inkStyle(inkOf(label.key))}
          {...(hang ? {'data-edge-label-hang': hang} : {})}
          {...(crowded ? {'data-edge-label-crowded': ''} : {})}
          data-edge-label-of={label.key}
          data-projections-label={label.key}
          data-edge-label-centre={`${centre.x},${centre.y}`}
        >
          <title>{labelText(label)}</title>
          <PillShape box={box} />
          <text
            className="pk-edge-label-text"
            x={box.x + box.width / 2}
            y={box.y + box.height / 2 + (edgeLabelMetrics.baseline * box.height) / edgeLabelMetrics.height}
            textAnchor="middle"
          >
            {keyed(label.parts, part => part.text).map(([key, part]) => (
              <tspan key={key} className={`pk-edge-label-${part.tone}`} style={partFill(part)}>
                {part.text}
              </tspan>
            ))}
          </text>
        </g>
      ))}
    </g>
  )
}

/**
 * A pill's fill, and its border painted inside its box, at any zoom: a stroke twice the border's width, clipped to the
 * pill's own shape, so what is drawn never reaches past the box placement keeps clear of other lines and cards. The clip
 * is named by its geometry, not render order, so a frame's markup is the same however it was reached (as cards' are).
 */
function PillShape({box}: {box: LabelBox}) {
  const shape = {x: box.x, y: box.y, width: box.width, height: box.height, rx: box.height / 2}
  const id = `pk-edge-label-shape-${[box.x, box.y, box.width, box.height].map(value => String(Math.round(value * pathPrecision) / pathPrecision).replaceAll(/[^0-9-]/gu, '_')).join('-')}`
  return (
    <>
      <rect className="pk-edge-label-back" {...shape} />
      <clipPath id={id}>
        <rect {...shape} />
      </clipPath>
      <rect className="pk-edge-label-border" {...shape} clipPath={`url(#${id})`} />
    </>
  )
}

/** A pill's ink, its arrow's color (`--pk-edge-label-ink`), which its fill and border are tinted from in the stylesheet. */
function inkStyle(ink: string | undefined): (CSSProperties & Record<'--pk-edge-label-ink', string>) | undefined {
  return ink ? {'--pk-edge-label-ink': ink} : undefined
}

/**
 * The note under a drawing some of whose labels had no room: how many, which their relationships' tooltips name. With
 * `reserved` (an animated drawing that labels any pair, where labels come and go as it plays), its band is kept, hidden,
 * while it has nothing to say, so the stage never resizes as it plays.
 */
export function EdgeLabelNote({hidden, reserved}: {hidden: readonly EdgeLabel[]; reserved: boolean}) {
  const messages = useKitMessages()
  const count = hidden.length
  const noRoomNote = (labels: number) => formatKitMessage('graph.labels-without-room', {count: labels}, messages)
  if (!count && !reserved) return null
  if (!count) {
    return (
      <div className="pk-edge-label-note graph-notice-reserved" aria-hidden="true">
        {noRoomNote(1)}
      </div>
    )
  }
  return (
    <div
      className="pk-edge-label-note"
      role="note"
      title={noRoomNote(count)}
      data-edge-labels-hidden={hidden.map(label => label.key).join(' ')}
    >
      {noRoomNote(count)}
    </div>
  )
}
