import {
  Component,
  Fragment,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ErrorInfo,
  type HTMLAttributes,
  type ReactNode,
} from 'react'
import {BreakableText} from './breakable.js'
import {type ChangeStatus, proseSpans} from '@githubnext/projections-schemas'
import {rendererLimits} from '@githubnext/projections-renderer-sdk/protocol'
import {
  changedValue,
  identifier,
  keyed,
  variedBeyond,
  variedBeyondLabel,
  type EntityChange,
} from '@githubnext/projections-renderer-sdk/presentation'
import {arrowHead, arrowHeadLength, arrowHeadStyle} from '../arrowhead.js'
import {LegendContext} from './legend-context.js'
import {surfaceMark} from '../surfaces.js'
import {describeChange, shownStatusParts, statusLabels, statusLine, statusParts, type StatusPart} from '../emphasis.js'
import {Icon, SvgIcon} from './icons.js'
import {statusIconTop, svgIcon, svgIconGap, svgPartGap, svgWordAdvance, type StatusChange} from '../svg-status.js'
import {FittedStatus} from './fitted-status.js'
import {fitWords} from './fit-words.js'
import {highlightedHeadStroke, measuredWidthsLimit, textAnchorShare} from '../constants/react.js'
import {useDrawnPart} from './drawn-report.js'
import {nothingDrawn} from '../drawn.js'
import {isAnnounced, isDrawn} from '../policy/emphasis.js'

/**
 * Change badges, faded by emphasis. At zero emphasis they render nothing, so
 * endpoints carry no change decoration and release the badge's footprint.
 */
export function Badge({
  status,
  renamed,
  varied,
  emphasis = 1,
}: {
  status: ChangeStatus
  renamed?: boolean | undefined
  varied?: EntityChange<unknown>['varied'] | undefined
  emphasis?: number
}) {
  if (emphasis <= 0) return null
  return (
    <>
      {renamed && (
        <span className="badge renamed" style={{opacity: emphasis}} aria-hidden={!isAnnounced(emphasis)}>
          <span className="pk-label">{statusLabels.renamed}</span>
        </span>
      )}
      {(!renamed || status !== 'unchanged') && (
        <span className={`badge ${status}`} style={{opacity: emphasis}} aria-hidden={!isAnnounced(emphasis)}>
          <span className="pk-label">{statusLabels[status]}</span>
        </span>
      )}
      {variedBeyond({status, varied}) && <VariedMarker emphasis={emphasis} />}
    </>
  )
}

/**
 * The volatile marker: a `modified` change with a volatile value beyond its
 * tolerance (the SDK's `variedBeyond`) shows the `varied` icon beside its
 * status. It is neutral, in the text color rather than a change color,
 * and named for assistive technology ("Volatile field changed beyond
 * tolerance"). It fades with the status it accompanies. Draws nothing for any
 * other change, so an item that varied only within tolerance stays unchanged.
 */
export function VariedMarker({emphasis = 1, change}: {emphasis?: number; change?: StatusChange}) {
  if (!isDrawn(emphasis) || (change && !variedBeyond(change))) return null
  return (
    <span
      className="pk-varied"
      data-varied="beyond"
      role="img"
      aria-label={variedBeyondLabel}
      title={variedBeyondLabel}
      style={{opacity: Math.min(1, emphasis)}}
      aria-hidden={!isAnnounced(emphasis) || undefined}
    >
      <Icon name="varied" />
    </span>
  )
}

/**
 * A status's words as its tooltip says them: its line's words, after the change's generic words where a domain's own
 * wording (`worded`) doesn't say them, as a graph card's accessible name has them ("Modified, Superseded"), so the
 * generic word is never lost.
 */
function statusTitle(change: StatusChange, line: StatusPart, worded: boolean): string {
  const generic = describeChange(change)
  if (!worded || line.label.toLowerCase().includes(generic.toLowerCase())) return line.label
  else return `${generic}, ${line.label}`
}

/**
 * A change's status as one icon and one string (`statusLine`: Added, Renamed and modified, …), tinted with the change
 * color, so status never rests on color alone. Fades with `emphasis` and is empty at 0 (laid out unseen with
 * `reserve`). `boxed` gives the words their own box (`.pk-status-word`), which a footer strip ends in an ellipsis where
 * they don't fit, the whole status its tooltip. `worded` is a domain's own wording of the change (see `StatusPart`).
 */
function StatusText({
  change,
  emphasis,
  boxed = false,
  reserve = false,
  worded,
}: {
  change: StatusChange
  emphasis: number
  boxed?: boolean
  reserve?: boolean
  worded?: readonly StatusPart[] | undefined
}) {
  const {parts, drawn} = shownStatusParts(change, emphasis, reserve, worded)
  const [line] = parts
  if (!line) return null
  return (
    <span
      className="pk-status-text"
      // Reserved while not drawn: laid out unseen, so a status that wraps keeps its height as it fades.
      style={drawn ? {opacity: Math.min(1, emphasis)} : {visibility: 'hidden'}}
      aria-hidden={!drawn || !isAnnounced(emphasis)}
      // A footer's words may end in an ellipsis (status.css): its whole status is its tooltip.
      {...(boxed && drawn ? {title: statusTitle(change, line, worded !== undefined)} : {})}
    >
      <span className={`pk-status-part ${line.status}`} data-change-status={line.status}>
        <Icon name={line.icon} />
        <span className={boxed ? 'pk-status-word pk-label' : 'pk-label'}>{line.label}</span>
      </span>
      {variedBeyond(change) && <VariedMarker />}
    </span>
  )
}

/**
 * A change-status strip at the bottom of an item (a card, chip, tile or row).
 * Its height is always reserved, for unchanged items too and at every
 * progress, so status appearing or fading never moves anything. It shows the
 * status (see `StatusText`) while the change is emphasized: empty at both
 * endpoints and with highlighting off. `status` words the change in its domain's own words (see `StatusPart`), such as
 * a decision record's `Superseded`, in the hue of the change it stands for; the generic words otherwise. Either way it
 * is one icon and one string.
 * `children` follow the status in the strip, such as a domain's own verdict on the change; give them the same fade.
 */
export function ChangeFooter({
  change,
  emphasis,
  status,
  className,
  children,
}: {
  change: StatusChange
  emphasis: number
  /** The domain's own wording of this change, one icon and one string (see `StatusPart`); the generic wording otherwise. */
  status?: StatusPart | undefined
  className?: string
  children?: ReactNode
}) {
  return (
    <div className={`pk-change-footer${className ? ` ${className}` : ''}`} data-change-footer="" {...surfaceMark('band')}>
      <StatusText change={change} emphasis={emphasis} worded={status && [status]} boxed />
      {children}
    </div>
  )
}

/**
 * A change-status cell of fixed width, for table-like rows that keep their
 * status in a column: reserved on every row, filled while the change is
 * emphasized. `width` defaults to room for one part (`~ Modified`).
 */
export function ChangeStatus({change, emphasis, className}: {change: StatusChange; emphasis: number; className?: string}) {
  return (
    <span className={`pk-change-status${className ? ` ${className}` : ''}`} data-change-footer="" {...surfaceMark('status')}>
      {/* Its parts wrap where its holder grows (status.css), so they're laid out even while not drawn. */}
      <StatusText change={change} emphasis={emphasis} reserve />
    </span>
  )
}

/**
 * A change-status cell holding only the icon of the change's last status part, for rows too narrow for a word (a
 * table's columns): reserved on every row, tinted and faded with `emphasis`; size its cell with `className`. `description` (the change in words, by
 * default its status) is its tooltip and what assistive technology hears.
 */
export function ChangeGlyph({
  change,
  emphasis,
  description,
  className,
}: {
  change: StatusChange
  emphasis: number
  description?: string | undefined
  className?: string
}) {
  const line = isDrawn(emphasis) ? statusLine(statusParts(change)) : undefined
  const words = line ? (description ?? line.label) : undefined
  return (
    <span className={`pk-change-glyph${className ? ` ${className}` : ''}`} data-change-footer="" title={words} {...surfaceMark('status')}>
      {line && words && (
        <span className="pk-status-text" style={{opacity: Math.min(1, emphasis)}} aria-hidden={!isAnnounced(emphasis)}>
          <span className={`pk-status-part ${line.status}`} data-change-status={line.status} aria-hidden="true">
            <Icon name={line.icon} />
          </span>
          <span className="sr-only">{words}</span>
        </span>
      )}
    </span>
  )
}

let statusFont = ''
let statusCanvas: CanvasRenderingContext2D | null | undefined

const measuredWidths = new Map<string, number>()

/** The width of `text` drawn in the CSS `font`, measured on a canvas; undefined where there is none (outside a browser). */
function measuredWidth(font: string, text: string): number | undefined {
  if (!font) return undefined
  const key = `${font}\u0000${text}`
  const known = measuredWidths.get(key)
  if (known !== undefined) return known
  if (statusCanvas === undefined) statusCanvas = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d')
  if (!statusCanvas) return undefined
  statusCanvas.font = font
  const width = statusCanvas.measureText(text).width
  if (measuredWidths.size > measuredWidthsLimit) measuredWidths.clear()
  measuredWidths.set(key, width)
  return width
}

/**
 * One row of an SVG card's footer band, such as a change line (`Lifetime Scoped → Singleton`) above the status:
 * centred on `x` (by default 0, the middle of a card drawn about its centre) at the baseline `y`, as the status line
 * is (`SvgChangeStatus` with `anchor="middle"`), so every row of the band shares one axis. Its `children` are the
 * row's `tspan`s (spacing between them with `dx` is centred with them). Lay its text out within
 * `cardFooterRoom(width)`, wrapping longer text onto more rows, so it never reaches the card's sides.
 */
export function SvgFooterRow({
  x = 0,
  y,
  className,
  children,
}: {
  x?: number
  y: number
  className?: string | undefined
  children: ReactNode
}) {
  return (
    <text className={className} x={x} y={y} textAnchor="middle" data-card-footer-row="" aria-hidden="true">
      {children}
    </text>
  )
}

/**
 * `StatusText` for SVG cards: one line at `x`, `y` (the text baseline) with
 * an icon and a word per part, for the card's own reserved footer band:
 * starting at `x`, ending there, or centred on it (`anchor`), never wider
 * than `room` (its last words end in an ellipsis instead, whole in its
 * tooltip). Words are measured in the font they are drawn in, so a centred
 * line is centred exactly from its first frame. Empty at zero emphasis.
 */
export function SvgChangeStatus({
  change,
  emphasis,
  x,
  y,
  anchor = 'start',
  room,
  parts: worded,
  band = false,
  lines,
}: {
  change: StatusChange
  emphasis: number
  x: number
  y: number
  anchor?: 'start' | 'end' | 'middle'
  /** The most the line may take, icons included; its words are cut short to fit. Unlimited by default. */
  room?: number | undefined
  /** The domain's own wording of this change (see `StatusPart`); the generic wording otherwise. */
  parts?: readonly StatusPart[] | undefined
  /** The line is a footer band of its own (a boundary's bottom padding), marked so for the renderer checks (`surfaceMark`). */
  band?: boolean
  /**
   * Fit a lone explanation (`StatusFit` `fit`) on at most this many lines within `room`, broken only between words
   * (`FittedStatus`); the last line is on `y`. Unset, the line is cut short as it needs.
   */
  lines?: number | undefined
}) {
  // One icon and one string, however many parts the change is worded in (`statusLine`).
  const shown = isDrawn(emphasis) ? statusLine(worded ?? statusParts(change)) : undefined
  const parts = shown ? [shown] : []
  const word = useRef<SVGTextElement | null>(null)
  // The font the words are drawn in, read once painted (and kept for the next status); until then words are
  // estimated at the label metrics' average advance.
  const [font, setFont] = useState(statusFont)
  const key = parts.map(part => part.label).join('\u0000')
  useLayoutEffect(() => {
    const element = word.current
    if (!element) return
    const style = getComputedStyle(element)
    const drawn = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
    statusFont = drawn
    if (drawn !== font) setFont(drawn)
  }, [font, key])
  if (!parts.length) return null
  const width = (text: string) => measuredWidth(font, text) ?? text.length * svgWordAdvance
  const [lone] = parts
  if (lines !== undefined && lone?.explainsChange && parts.length === 1) {
    return (
      <FittedStatus
        part={lone}
        change={change}
        anchor={anchor}
        lines={lines}
        emphasis={emphasis}
        x={x}
        y={y}
        room={room}
        width={width}
        band={band}
        word={word}
      />
    )
  }
  const marker = variedBeyond(change)
  const markerWidth = marker ? svgIconGap * 2 + svgIcon : 0
  const line = (words: readonly string[]) =>
    words.reduce((sum, text) => sum + svgIcon + svgIconGap + width(text), 0) + svgPartGap * (words.length - 1) + markerWidth
  const words = fitWords(
    parts.map(part => part.label),
    room,
    line,
  )
  const spans = words.map(text => svgIcon + svgIconGap + width(text))
  const total = line(words)
  const start = x - total * textAnchorShare[anchor]
  // Each part's left edge, its icon then its word, one after another.
  const lefts: number[] = []
  let cursor = start
  for (const span of spans) {
    lefts.push(cursor)
    cursor += span + svgPartGap
  }
  const cut = words.some((text, index) => text !== parts[index]!.label)
  return (
    <g
      className="pk-svg-status"
      opacity={Math.min(1, emphasis)}
      aria-hidden={!isAnnounced(emphasis)}
      {...surfaceMark(band ? 'band' : 'status')}
    >
      {cut && <title>{parts.map(part => part.label).join(', ')}</title>}
      {words.map((text, index) => {
        const part = parts[index]!
        const left = lefts[index]!
        return (
          <g key={part.status} className={`pk-status-part ${part.status}`} data-change-status={part.status}>
            <SvgIcon name={part.icon} x={left} y={statusIconTop(y)} size={svgIcon} />
            <text
              ref={index === 0 ? word : undefined}
              x={left + svgIcon + svgIconGap}
              y={y}
              {...(part.explainsChange ? changedValue : {})}
              data-projections-font={part.explainsChange ? 'text' : undefined}
            >
              {text}
            </text>
          </g>
        )
      })}
      {marker && (
        <g className="pk-varied" data-varied="beyond" role="img" aria-label={variedBeyondLabel}>
          <title>{variedBeyondLabel}</title>
          <SvgIcon name="varied" x={start + total - svgIcon} y={statusIconTop(y)} size={svgIcon} />
        </g>
      )}
    </g>
  )
}

/**
 * Text that is a code identifier or symbol (see the SDK's `identifier`):
 * drawn in the theme's monospace font, about a pixel smaller than its sans
 * neighbours so the two line up optically. Text wraps only between its words
 * and separators, never inside a word (`BreakableText`). Pass `truncate` for a
 * name that shrinks to an ellipsis on one line; its full text becomes the title.
 */
export function Identifier({
  children,
  truncate = false,
  className,
  title,
  ...rest
}: HTMLAttributes<HTMLSpanElement> & {truncate?: boolean}) {
  const text = typeof children === 'string' ? children : undefined
  return (
    <span
      {...rest}
      {...identifier}
      className={`pk-identifier${truncate ? ' pk-truncate' : ''}${className ? ` ${className}` : ''}`}
      title={title ?? (truncate ? text : undefined)}
    >
      {text !== undefined && !truncate ? <BreakableText text={text} /> : children}
    </span>
  )
}

/**
 * Human-readable protocol text (a reason, summary, notice, diagnostic or
 * detail) whose backtick-delimited spans are inline code, as the contracts
 * define: each span is drawn as a code identifier (monospace, marked
 * `data-projections-identifier`), the rest in the text font. Text is never
 * inserted as HTML. For a title, label or assistive text, use `plainProse`.
 */
export function Prose({children}: {children: string}) {
  return (
    <>
      {keyed(proseSpans(children), span => `${span.code ? 'code' : 'text'}:${span.text}`).map(([key, span]) =>
        span.code ? (
          <code key={key} className="pk-code" {...identifier}>
            <BreakableText text={span.text} />
          </code>
        ) : (
          <Fragment key={key}>{span.text}</Fragment>
        ),
      )}
    </>
  )
}

/**
 * One line holding a name and its change badges: the name takes the room
 * left over and truncates with an ellipsis, while badges keep their full
 * width on the same line, never wrapping below or clipping at the edge.
 */
export function NameLine({children, badges, className}: {children: ReactNode; badges?: ReactNode; className?: string}) {
  return (
    <span className={`pk-name-line${className ? ` ${className}` : ''}`}>
      <span className="pk-name">{children}</span>
      {Boolean(badges) && <span className="pk-badges">{badges}</span>}
    </span>
  )
}

/**
 * A domain renderer's empty state, announced as a status: `title` as its heading (`No visible entities` by default)
 * and `children` explaining why, for example that a search matched nothing.
 */
export function EmptyDomain({title = 'No visible entities', children}: {title?: string; children: ReactNode}) {
  // It says so in place of a picture: it draws nothing.
  useDrawnPart(nothingDrawn)
  return (
    <div className="empty-state" role="status">
      <h3>{title}</h3>
      <p>{children}</p>
    </div>
  )
}

/**
 * A status line saying a renderer draws only `shown` of `total` items (`noun`, plural, such as `entities`), then
 * `children` when given (which items it kept and what it left out), pointing to search and the host's table for the
 * rest. Renders nothing when everything is shown.
 */
export function Notice({shown, total, noun, children}: {shown: number; total: number; noun: string; children?: ReactNode}) {
  if (total <= shown) return null
  return (
    <StatusNotice>
      Showing {shown.toLocaleString()} of {total.toLocaleString()} {noun}. {children === undefined ? null : <>{children} </>}Search to
      narrow this view, or use the host's table for the complete model.
    </StatusNotice>
  )
}

/**
 * A status line across the top of a view, such as how much of it is drawn or why it is drawn differently: a band the
 * renderer checks see (`surfaceMark`).
 */
export function StatusNotice({children, className}: {children: ReactNode; className?: string}) {
  return (
    <p className={`graph-notice${className ? ` ${className}` : ''}`} role="status" {...surfaceMark('band')}>
      {children}
    </p>
  )
}

/**
 * Distinct entity kinds, as a legend the host draws once beside every pane.
 * Outside a kit renderer it draws them as compact chips.
 */
export function KindLegend({kinds, label = 'Entity kinds'}: {kinds: readonly string[]; label?: string}) {
  const report = use(LegendContext)
  const key = JSON.stringify([label, kinds])
  useEffect(() => {
    if (!report) return undefined
    const [title, items] = JSON.parse(key) as [string, string[]]
    report({title, items: items.slice(0, rendererLimits.legendItems).map(kind => ({label: kind.slice(0, rendererLimits.legendLabel)}))})
    return () => report({items: []})
  }, [report, key])
  if (report || !kinds.length) return null
  return (
    <div className="kind-legend" role="list" aria-label={label}>
      {kinds.map(kind => (
        <span role="listitem" key={kind}>
          {kind}
        </span>
      ))}
    </div>
  )
}

/**
 * The kit's arrowhead (see `arrowHead`) as an SVG marker, for paths that end
 * at the head's base after a straight lead-in, such as `boxEdge`'s: the base
 * sits on the path's end and the tip `arrowHeadLength` beyond it.
 */
export function EdgeArrowMarker({id, color, highlight = false}: {id: string; color: string; highlight?: boolean}) {
  const head = arrowHead({x: arrowHeadLength, y: 0}, {x: 1, y: 0})
  return (
    <marker
      id={id}
      viewBox={`0 -${arrowHeadLength} ${arrowHeadLength * 2} ${arrowHeadLength * 2}`}
      markerUnits="userSpaceOnUse"
      markerWidth={arrowHeadLength * 2}
      markerHeight={arrowHeadLength * 2}
      refX="0"
      refY="0"
      orient="auto"
      overflow="visible"
    >
      <path
        d={head.path}
        data-projections-edge="fill"
        {...arrowHeadStyle(color)}
        {...(highlight ? {strokeWidth: highlightedHeadStroke} : {})}
      />
    </marker>
  )
}

interface BoundaryProps {
  children: ReactNode
  /** Clears a caught failure when it changes, for example when the host sends a new document. */
  resetKey: unknown
  onError?: ((message: string) => void) | undefined
}

/** Contains a presentation failure and reports it; the host's table and text views stay available. */
export class RendererBoundary extends Component<BoundaryProps, {error: string | null; resetKey: unknown}> {
  /** The caught failure's message, or `null` while the children render; the `resetKey` it was caught under. */
  override state = {error: null as string | null, resetKey: this.props.resetKey}
  /** Keeps a thrown error's message (or its string form, for a non-`Error`) to show in place of the children. */
  static getDerivedStateFromError(error: unknown) {
    return {error: error instanceof Error ? error.message : String(error)}
  }
  /** Clears a caught failure when `resetKey` changes, so the children render again. */
  static getDerivedStateFromProps(props: BoundaryProps, state: {error: string | null; resetKey: unknown}) {
    return props.resetKey === state.resetKey ? null : {error: null, resetKey: props.resetKey}
  }
  /** Reports the failure's message through `onError`, if given. */
  override componentDidCatch(error: Error, _info: ErrorInfo) {
    this.props.onError?.(error.message || String(error))
  }
  /** The children, or after a failure an alert with its message that points to the host's table and text views. */
  override render() {
    return this.state.error ? (
      <div className="error-state" role="alert">
        <h3>This presentation could not be rendered</h3>
        <p>{this.state.error}</p>
        <p>The host's table and text views remain available.</p>
      </div>
    ) : (
      this.props.children
    )
  }
}
