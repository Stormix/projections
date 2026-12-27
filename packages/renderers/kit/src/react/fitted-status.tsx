// A status whose lone explanation fits its band (`StatusFit` `fit`): broken between words, never cut inside one.
import type {RefObject} from 'react'
import {changedValue, variedBeyond} from '@githubnext/projections-renderer-sdk/presentation'
import type {StatusPart} from '../emphasis.js'
import {SvgIcon} from './icons.js'
import {surfaceMark} from '../surfaces.js'
import {isAnnounced} from '../policy/emphasis.js'
import {markerRoom, statusIconTop, svgIcon, svgIconGap, wordLines, type StatusChange} from '../svg-status.js'
import {statusFitMetrics} from '../constants.js'
import {textAnchorShare} from '../constants/react.js'
import {useKitMessage} from './messages.js'

/**
 * A lone status part's explanation on at most `lines` lines no wider than `room`, broken between words at the drawn
 * font's widths (`wordLines`): its icon on the first line, as a one-line status has it, every line starting after the
 * icon, and the volatile marker after the first line, as after a one-line status; the block starts at `x`, ends there
 * or is centred on it (`anchor`). The last line the band holds is on `y`; fewer lines than it holds sit in its
 * middle. Only the last line can end in an ellipsis, after a whole word, and then the whole explanation is its tooltip.
 */
export function FittedStatus({
  part,
  change,
  anchor,
  lines,
  emphasis,
  x,
  y,
  room,
  width,
  band,
  word,
}: {
  part: StatusPart
  change: StatusChange
  anchor: keyof typeof textAnchorShare
  lines: number
  emphasis: number
  x: number
  y: number
  room: number | undefined
  width: (text: string) => number
  band: boolean
  word: RefObject<SVGTextElement | null>
}) {
  const varied = useKitMessage('status.varied-beyond-tolerance')
  const lead = svgIcon + svgIconGap
  const marker = variedBeyond(change)
  // Every line keeps the marker's room, as the card was laid out for (`markerRoom`).
  const markerWidth = markerRoom(change)
  const drawn = room === undefined ? {lines: [part.label], cut: false} : wordLines(part.label, room - lead - markerWidth, lines, width)
  const first = y - (lines - 1) * statusFitMetrics.line + ((lines - drawn.lines.length) * statusFitMetrics.line) / 2
  const [firstLine = ''] = drawn.lines
  const block = lead + Math.max(width(firstLine) + markerWidth, ...drawn.lines.map(width))
  const left = x - block * textAnchorShare[anchor]
  return (
    <g
      className="pk-svg-status"
      opacity={Math.min(1, emphasis)}
      aria-hidden={!isAnnounced(emphasis)}
      {...surfaceMark(band ? 'band' : 'status')}
    >
      {drawn.cut && <title>{part.label}</title>}
      <g className={`pk-status-part ${part.status}`} data-change-status={part.status}>
        <SvgIcon name={part.icon} x={left} y={statusIconTop(first)} size={svgIcon} />
        {drawn.lines.map((text, index) => {
          const baseline = first + index * statusFitMetrics.line
          return (
            <text
              key={baseline}
              ref={index === 0 ? word : undefined}
              x={left + lead}
              y={baseline}
              {...(part.explainsChange ? changedValue : {})}
              data-projections-font={part.explainsChange ? 'text' : undefined}
            >
              {text}
            </text>
          )
        })}
      </g>
      {marker && (
        <g className="pk-varied" data-varied="beyond" role="img" aria-label={varied}>
          <title>{varied}</title>
          <SvgIcon name="varied" x={left + lead + width(firstLine) + svgIconGap * 2} y={statusIconTop(first)} size={svgIcon} />
        </g>
      )}
    </g>
  )
}
