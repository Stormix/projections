// A `ValueList`'s lines of prose (`layout="lines"`): which item is a reworded line, and how one is drawn.
import {statusMessageIds} from '../emphasis.js'
import {useKitMessages} from './messages.js'
import {ProseDiff} from './prose-diff.js'
import {useHeldPane} from './shell/frame.js'
import {ChangeSign} from './change-sign.js'
import type {ValueListLayout} from './value-separator.js'

/** What `reworded` reads of a `ValueList` item. */
interface LineItem {
  change?: string | undefined
  was?: unknown
  label: unknown
}

/** Whether an item is a reworded line: in `layout="lines"`, modified, its old and new wording both text. */
export function reworded<T extends LineItem>(layout: ValueListLayout, item: T): item is T & {was: string; label: string} {
  return layout === 'lines' && item.change === 'modified' && typeof item.was === 'string' && typeof item.label === 'string'
}

/**
 * A reworded line: its change said in words and, with `sign`, the modified icon in the modified hue (the sign alone takes the hue,
 * so the line around the word diff stays neutral), then a word diff of its two wordings (`ProseDiff`). A held pane
 * draws its own side's wording, with no sign.
 */
export function RewordedLine({
  was,
  label,
  sign,
  paint,
  emphasis,
}: {
  was: string
  label: string
  sign: boolean
  /** Paints the sign and the changed words in their hues; `false` says the change in the sign and words alone. */
  paint: boolean
  emphasis?: number
}) {
  const pane = useHeldPane()
  const messages = useKitMessages()
  return (
    <>
      <span className="sr-only">{messages[statusMessageIds.modified]}: </span>
      {sign && !pane && (
        <ChangeSign
          change="modified"
          className="pk-value-sign"
          attributes={paint ? {'data-change-hue': 'modified'} : {'data-paint': 'false'}}
        />
      )}
      <ProseDiff before={was} after={label} paint={paint} {...(emphasis !== undefined ? {emphasis} : {})} />
    </>
  )
}
