// A change's status as text: its one icon and one string, and the volatile marker beside it.
import {useRef} from 'react'
import {variedBeyond} from '@githubnext/projections-renderer-sdk/presentation'
import {describeChange, shownStatusParts, type StatusPart} from '../emphasis.js'
import {inKitWords, useKitMessage, useKitMessages} from './messages.js'
import {kitMessages, type KitMessages} from '../messages.js'
import {useCutShort} from './cut-short.js'
import {Icon} from './icons.js'
import type {StatusChange} from '../svg-status.js'
import {isAnnounced, isDrawn} from '../policy/emphasis.js'

/**
 * The volatile marker: a `modified` change with a volatile value beyond its
 * tolerance (the SDK's `variedBeyond`) shows the `varied` icon beside its
 * status. It is neutral, in the text color rather than a change color,
 * and named for assistive technology ("Volatile field changed beyond
 * tolerance"). It fades with the status it accompanies. Draws nothing for any
 * other change, so an item that varied only within tolerance stays unchanged.
 */
export function VariedMarker({emphasis = 1, change}: {emphasis?: number; change?: StatusChange}) {
  const label = useKitMessage('status.varied-beyond-tolerance')
  if (!isDrawn(emphasis) || (change && !variedBeyond(change))) return null
  return (
    <span
      className="pk-varied"
      data-varied="beyond"
      role="img"
      aria-label={label}
      title={label}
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
function statusTitle(change: StatusChange, line: StatusPart, worded: boolean, messages: KitMessages): string {
  const generic = describeChange(change, messages)
  if (!worded || line.label.toLowerCase().includes(generic.toLowerCase())) return line.label
  else return `${generic}, ${line.label}`
}

/**
 * A change's status as one icon and one string (`statusLine`: Added, Renamed and modified, …), tinted with the change
 * color, so status never rests on color alone. Fades with `emphasis` and is empty at 0 (laid out unseen with
 * `reserve`). `boxed` gives the words their own box (`.pk-status-word`), which a footer strip ends in an ellipsis where
 * they don't fit, the whole status its tooltip. `worded` is a domain's own wording of the change (see `StatusPart`).
 */
export function StatusText({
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
  const messages = useKitMessages()
  // The domain's own wording, with the words the kit gave it in the renderer's.
  const domain = worded && inKitWords(worded, messages)
  const {parts, drawn} = shownStatusParts(change, emphasis, reserve, domain, messages)
  const [line] = parts
  const text = useRef<HTMLSpanElement>(null)
  // Only a renderer's own words can be wider than the room status keeps (`--pk-status-width`), so only they are measured.
  const cut = useCutShort(text, drawn && !boxed && line && messages !== kitMessages ? line.label : '')
  if (!line) return null
  return (
    <span
      ref={text}
      className="pk-status-text"
      // Reserved while not drawn: laid out unseen, so a status that wraps keeps its height as it fades.
      style={drawn ? {opacity: Math.min(1, emphasis)} : {visibility: 'hidden'}}
      aria-hidden={!drawn || !isAnnounced(emphasis)}
      // A footer's words may end in an ellipsis (status.css), as may a renderer's long word: its whole status is its tooltip.
      {...((boxed || cut) && drawn ? {title: statusTitle(change, line, worded !== undefined, messages)} : {})}
      {...(cut ? {'data-status-cut': ''} : {})}
    >
      <span className={`pk-status-part ${line.status}`} data-change-status={line.status}>
        <Icon name={line.icon} />
        <span className={boxed ? 'pk-status-word pk-label' : 'pk-label'}>{line.label}</span>
      </span>
      {variedBeyond(change) && <VariedMarker />}
    </span>
  )
}
