// A changed circle's status: a line of its change's icon and word, or of what changed in it, or its icon alone.
import {useLayoutEffect, useRef, useState, type ReactNode} from 'react'
import {isDrawn, statusIcons, statusLine, statusParts, type StatusPart} from '@githubnext/projections-renderer-kit'
import {HaloText, SvgIcon, useHeldPane} from '@githubnext/projections-renderer-kit/react'
import {changedValueOf, statusOf} from '@githubnext/projections-renderer-sdk/presentation'
import type {Circle} from './transition.js'
import {changeText, lineStatus, type ChangePart, type ValueChangePart} from './changes.js'
import {statusAdvance, statusIcon, statusPartGap} from './constants.js'

/**
 * One change a modified item's status line names (`circleChanges`): an old value struck through and its new one; a
 * value's difference alone (`+340 B`); or a flag gained or lost by name (its change's icon goes before it, see
 * `changePiece`). All unpainted, as the kit's `ValueText paint={false}` is: the circle's change ring is drawn around
 * them, and change colors never nest. A held pane shows its own side's value alone, and the flags its side has.
 */
function ChangeSpans({part, pane}: {part: ChangePart; pane: 'before' | 'after' | undefined}) {
  if (part.type === 'flag') {
    return <tspan className={part.gained || pane ? 'fp-change-now' : 'fp-change-was'}>{part.flag}</tspan>
  }
  if (part.type === 'delta' && !pane) {
    return <tspan className="fp-change-now">{changeText(part)}</tspan>
  }
  return <ValueSpans part={part.type === 'delta' ? part.values : part} pane={pane} />
}

/** A changed value as `ChangeSpans` draws it: what it is (`weight`), the old value struck through, the new, its unit. */
function ValueSpans({part, pane}: {part: ValueChangePart; pane: 'before' | 'after' | undefined}) {
  const key = part.key ? <tspan className="fp-change-key">{`${part.key} `}</tspan> : null
  const unit = part.unit ? <tspan className="fp-change-key">{` ${part.unit}`}</tspan> : null
  if (pane) {
    return (
      <>
        {key}
        <tspan className="fp-change-now">{pane === 'before' ? part.before : part.after}</tspan>
        {unit}
      </>
    )
  }
  return (
    <>
      {key}
      <tspan className="fp-change-was">{part.before}</tspan>
      <tspan className="fp-change-sign"> → </tspan>
      <tspan className="fp-change-now">{part.after}</tspan>
      {unit}
    </>
  )
}

/**
 * One part of a status as drawn: its change's icon (`statusIcons`, bare: its mark, not encircled), then its words. A
 * part whose words already state the change (`77 → 158 lines`, `+9 lines`, `+340 B`) has no icon; an icon alone has no
 * words. Never a text glyph (`~`, `+`, `−`, `→`) for the change.
 */
interface StatusPiece {
  part: StatusPart
  icon: boolean
  /** Its words as plain text, to key and estimate it until it is measured; empty for an icon alone. */
  text: string
  words?: ReactNode
}

/** How a status reads its parts: whether it is on its circle's fill (in its label's accent) and what marks its words. */
interface StatusLook {
  id: string
  y: number
  font: number
  emphasis: number
  onFill: boolean
  marks: Readonly<Record<string, string>>
  className: string
  /** It names the item whose status it is (`statusOf`): a line does; an icon alone, which has no words, doesn't. */
  named: boolean
  /** Its words are knocked out of what they cross (a folder's, at its foot), on a halo under every letter (`HaloText`). */
  halo: boolean
}

/**
 * A status's pieces in one centred row at `y`: each piece's icon then its words, pieces `statusPartGap` apart. Words are
 * laid out at their measured length, estimated (`statusAdvance`) until measured, so the row is centred exactly.
 */
function StatusRow({pieces, look}: {pieces: readonly StatusPiece[]; look: StatusLook}) {
  const {id, y, font, emphasis, onFill, marks, className, named, halo} = look
  const texts = useRef<(SVGTextElement | null)[]>([])
  const [measured, setMeasured] = useState<readonly number[]>([])
  // Measured after each layout, before paint: kept unless a length changed, so it settles at once.
  // What the words say, which is all a measurement depends on.
  const said = pieces.map(piece => piece.text).join('\u0000')
  useLayoutEffect(() => {
    const lengths = said.split('\u0000').map((_, index) => texts.current[index]?.getComputedTextLength() ?? 0)
    setMeasured(current =>
      current.length === lengths.length && current.every((value, index) => value === lengths[index]) ? current : lengths,
    )
  }, [said, font])
  const icon = font * statusIcon.size
  const gap = font * statusIcon.gap
  const words = pieces.map((piece, index) => (piece.text ? (measured[index] ?? piece.text.length * font * statusAdvance) : 0))
  const widths = pieces.map((piece, index) => (piece.icon ? icon : 0) + (piece.icon && piece.text ? gap : 0) + (words[index] ?? 0))
  const total = widths.reduce((sum, width) => sum + width, 0) + statusPartGap * (pieces.length - 1)
  const starts = widths.map((_, index) => -total / 2 + widths.slice(0, index).reduce((sum, width) => sum + width + statusPartGap, 0))
  return (
    <g
      transform={`translate(0,${y})`}
      className={`pk-svg-status ${className}${onFill ? ' fp-on-fill' : ''}`}
      opacity={Math.min(1, emphasis)}
      aria-hidden="true"
      {...(named ? statusOf([id]) : {})}
      {...marks}
    >
      {pieces.map(({part, icon: drawsIcon, text, words: content}, index) => {
        const start = starts[index] ?? 0
        return (
          <g
            key={`${part.status}:${text}`}
            {...(drawsIcon ? {className: `pk-status-part ${part.status}`, 'data-change-status': part.status} : {})}
          >
            {drawsIcon && (
              // An icon alone is centered exactly where it's laid out (on its circle's center), as the packing's scale
              // and fractional circles keep no unit on a pixel to snap to; one beside words is set as the kit sets it.
              <SvgIcon name={part.icon} variant={statusIcon.variant} x={start} y={-icon / 2} size={icon} snap={named} />
            )}
            {text && halo && (
              <HaloText
                ref={element => {
                  texts.current[index] = element
                }}
                x={start + (drawsIcon ? icon + gap : 0)}
                dominantBaseline="central"
              >
                {content}
              </HaloText>
            )}
            {text && !halo && (
              <text
                ref={element => {
                  texts.current[index] = element
                }}
                x={start + (drawsIcon ? icon + gap : 0)}
                dominantBaseline="central"
              >
                {content}
              </text>
            )}
          </g>
        )
      })}
    </g>
  )
}

/**
 * A change a modified item's status line names, as a piece of it: a value's change states itself (`77 → 158 lines`,
 * `+340 B`), so it has no icon; a flag gained or lost is a word, so its change's icon goes before it, as a status
 * word's does. A held pane draws only the flags its side has, as its side's value: no sign is drawn in a held pane.
 */
export function changePiece(id: string, modified: StatusPart, change: ChangePart, pane: 'before' | 'after' | undefined): StatusPiece[] {
  const words = (
    <tspan {...(pane ? {} : changedValueOf([id]))}>
      <ChangeSpans part={change} pane={pane} />
    </tspan>
  )
  if (change.type !== 'flag') {
    return [{part: modified, icon: false, text: `${pane ?? ''}${changeText(change)}`, words}]
  }
  if (pane && pane !== (change.gained ? 'after' : 'before')) return []
  if (pane) return [{part: modified, icon: false, text: change.flag, words}]
  const status = change.gained ? 'added' : 'removed'
  return [{part: {status, glyph: '', icon: statusIcons[status], label: change.flag}, icon: true, text: change.flag, words}]
}

/**
 * A change's status as one centred line, for a circle's reserved status band: one icon and one string (`Added`,
 * `Renamed and modified`: its parts joined, decision 0076), or for a modified item what changed in it
 * (`61 → 70 lines`), which states the change, so without an icon, marked as that item's change (the SDK's
 * `changedValueOf`). The line names the item whose status it is (`statusOf`), as it is drawn
 * apart from its circle.
 */
export function StatusLine({
  id,
  row,
  changes,
  emphasis,
  y,
  font,
  onFill,
  marks,
  halo = false,
}: {
  id: string
  row: Circle['row']
  changes: readonly ChangePart[]
  emphasis: number
  y: number
  font: number
  onFill: boolean
  marks: Readonly<Record<string, string>>
  /** A folder's line, knocked out of the outline and change ring it crosses (see `StatusLook`). */
  halo?: boolean
}) {
  const pane = useHeldPane()
  const parts = isDrawn(emphasis) ? statusParts(row) : []
  if (!parts.length) return null
  const {head, modified} = lineStatus(parts, changes)
  const pieces: StatusPiece[] = [
    ...(head ? [{part: head, icon: true, text: head.label, words: head.label}] : []),
    ...(modified ? changes.flatMap(change => changePiece(id, modified, change, pane)) : []),
  ]
  return <StatusRow pieces={pieces} look={{id, y, font, emphasis, onFill, marks, className: 'fp-status', named: true, halo}} />
}

/**
 * A change's one icon alone (its status line's, `statusLine`, bare), for a circle too small for that line: `size`
 * square, a file's shrunk to fit its fill (`loneIconSize`).
 */
export function StatusGlyph({
  id,
  row,
  emphasis,
  y,
  size,
  onFill,
  marks,
}: {
  id: string
  row: Circle['row']
  emphasis: number
  y: number
  size: number
  onFill: boolean
  marks: Readonly<Record<string, string>>
}) {
  const line = isDrawn(emphasis) ? statusLine(statusParts(row)) : undefined
  if (!line) return null
  const pieces: StatusPiece[] = [{part: line, icon: true, text: ''}]
  // The row draws its icon a label size square (`statusIcon.size` ems): this one's label size is the icon's.
  const font = size / statusIcon.size
  return <StatusRow pieces={pieces} look={{id, y, font, emphasis, onFill, marks, className: 'fp-glyph', named: false, halo: false}} />
}
