// One value marked with its own change, inline (`ValueMark`), and the marks `ValueList` sets its items in.
import type {ReactNode} from 'react'
import {paneChange, statusMessageIds, type ChangeClassification} from '../emphasis.js'
import {useKitMessages} from './messages.js'
import {useHeldPane} from './shell/frame.js'
import {memberMark} from './changed-value.js'
import {ChangeSign, signIcons} from './change-sign.js'

/** The element a change is set in outside a held pane: struck through (`del`) when it leaves, `ins` when it arrives. */
export const markTags: Partial<Record<ChangeClassification, 'del' | 'ins'>> = {removed: 'del', added: 'ins'}

/**
 * How a mark carries its change: painted, as a change (`data-change`, which sets its hue and makes whatever holds it a
 * container of changes, drawn neutral); unpainted, as words and a sign alone (`data-paint="false"`, facts.css), so the
 * item around it keeps its own mark and fill.
 */
export function changePaint(change: ChangeClassification, paint: boolean): Record<string, string> {
  return paint ? {'data-change': change} : {'data-paint': 'false'}
}

export const emphasisStyle = (emphasis: number | undefined) =>
  emphasis === undefined ? undefined : ({'--emphasis': emphasis} as Record<string, number>)

/**
 * One value marked with its own change, inline, as `ValueList` marks its items: its change's hue on the text, its sign
 * before it (`sign`), struck through when it leaves, said in words, fading with `emphasis` (or the item's around it).
 * Unchanged, it is the value alone. In a held pane it is marked only on its side (`paneShows`), in its hue alone: no
 * sign and nothing struck through, whatever `sign` says. `paint={false}` takes no hue (`unpainted`): for a value that
 * arrives or leaves with an item already marked around it, so change colors never nest.
 */
export function ValueMark({
  change = 'unchanged',
  sign = true,
  paint = true,
  emphasis,
  children,
}: {
  change?: ChangeClassification
  sign?: boolean
  /** Paints the change in its hue (the default); `false` says it in its sign and words alone (`unpainted`). */
  paint?: boolean
  emphasis?: number
  children: ReactNode
}) {
  const pane = useHeldPane()
  const messages = useKitMessages()
  const shown = paneChange(change, pane)
  if (shown === 'unchanged') return <>{children}</>
  // A held pane shows one revision: its changes in their hue, never struck through (`del`) or underlined (`ins`).
  const Tag = markTags[pane ? 'unchanged' : shown] ?? 'span'
  return (
    <Tag className="pk-value-mark" {...changePaint(shown, paint)} style={emphasisStyle(emphasis)} {...memberMark(shown, pane)}>
      <span className="sr-only">{messages[statusMessageIds[shown]]}: </span>
      {sign && !pane && signIcons[shown] && <ChangeSign change={shown} className="pk-value-sign" />}
      {children}
    </Tag>
  )
}
