// A list of values whose items arrive, leave or change, marked inline in their change's hue rather than each drawn as a
// pill (`ValueList`): on a line, one per line, or as lines of prose.
import type {ReactNode} from 'react'
import {paneChange, statusMessageIds, type ChangeClassification} from '../emphasis.js'
import {useKitMessages} from './messages.js'
import {ValueChange, ValueText} from './diff-components.js'
import {memberMark} from './changed-value.js'
import {Chip} from './chip.js'
import {Chips} from './chips.js'
import {DeclaredChipFontContext} from './chips-context.js'
import {breakable} from './breakable.js'
import {
  holdsSeparator,
  separatorInside,
  separatorText,
  ValueSeparator,
  type ValueListLayout,
  type ValueListSeparator,
} from './value-separator.js'
import {Prose} from './components.js'
import {reworded, RewordedLine} from './value-lines.js'
import {useDiffEmphasis, useHeldPane, useSelectable} from './shell/frame.js'
import {emphasisStyle, ValueMark} from './value-mark.js'
import {chipSign, drawsPrevious, growingItem, SignRoom, steppedChange, stepSign} from './step-sign.js'
import type {TextFont} from './type.js'
import {CodeValue} from './code-value.js'
import {declaredFontOf} from './value-font.js'
import {declaredFont} from '@githubnext/projections-renderer-sdk/presentation'
import {shownChange, shownValue, type ValueNode} from './shown-value.js'

/** A `ValueItem` as the list draws it: its values as `shownChange` draws them. */
type ShownItem = Omit<ValueItem, 'label' | 'was'> & {label: ReactNode; was?: ReactNode}

function shownItem(item: ValueItem): ShownItem {
  const {was: given, label: now, ...rest} = item
  if (given === undefined) return {...rest, label: shownValue(now)}
  const [was, label] = shownChange(given, now)
  return {...rest, label, was}
}

/** One item of a `ValueList`. */
export interface ValueItem {
  /** React key: unique within the list and stable across renders. */
  key: string
  /** What the item says: its value now (or, removed, its last value). An exact number is drawn as its exact text. */
  label: ValueNode
  /** The item's own change. Unchanged (the default) draws it plain. */
  change?: ChangeClassification | undefined
  /**
   * A modified item's previous value: drawn struck through before `label`, with an arrow (`ValueChange variant="text"`);
   * in `layout="lines"`, where both are text, as a word diff of the two (`ProseDiff`).
   */
  was?: ValueNode
  /** Makes the item a selectable part (`data-entity-id`), with the list's `onSelect`. */
  entityId?: string | undefined
  /**
   * Paints the item's change in its hue (the default). Turn it off for an item that arrives or leaves with an item
   * already marked around it (a grader of a new stimulus in its Added card), so change colors never nest and the card
   * keeps its fill: its sign, strike and words still say the change. A modified chip says its old and new values in
   * words then, not in pills.
   */
  paint?: boolean | undefined
  /**
   * How far the item's sign has grown in now, 0 to 1, as a `Chip`'s numeric `sign`: pass `props.sign(row)` for the row
   * whose change it is (`stepSigns`). The item is then drawn as unchanged at 0 (both endpoints, and before its change's
   * step), and as its change, sign growing in, from there, whatever the host's highlighting; it keeps the room its sign
   * hasn't taken, so nothing around it moves (facts.css). A stepping item shows one value, its `label`, never `was →`
   * before it (`drawsPrevious`): pass the value the step shows. Left out, the item is marked as its `change` says.
   */
  sign?: number | undefined
}

/** What follows an item's text on its last line: its separator (`BreakableText`'s `suffix`) and the characters it draws. */
interface Suffix {
  node: ReactNode
  length: number
}

/**
 * A list of values whose items may arrive, leave or change, as text: comma-separated on a line by default, one per
 * line (`layout="stack"`), or as lines of prose (`layout="lines"`: each item a passage across the list's whole width,
 * its backtick spans set as code as `Prose` sets them, and a reworded item, whose `was` and `label` are both text, a
 * word diff of the two after the modified icon, `listDiff` pairing it from two lists). An arrived item is in the added hue after the added icon, a removed one struck through in the removed
 * hue after the removed icon (each sign its change's icon, `ChangeSign`), and a modified one its old value struck through, an arrow, then its new one; each fades with
 * `emphasis` (left out, the `--emphasis` of the item around it) and is said in words. A held pane shows each item as
 * its side has it (a modified item's old value in Before, its new one in After), marks only its side's changes
 * (`paneShows`) in their hue, and draws no signs and nothing struck through. No item is boxed: for a few
 * items a reader picks out or selects, such as tools or services, `display="chips"` draws them as chips instead
 * (`ChangePills`), keeping each item's change, sign, previous value and font. `font="code"` sets every item as code;
 * its separators stay prose punctuation unless they are the language's own literal syntax (`separatorFont="code"`).
 */
export function ValueList({
  items: givenItems,
  label,
  layout = 'inline',
  separator = 'comma',
  separatorFont = 'text',
  font,
  code: codeProp = false,
  sign = true,
  display = 'text',
  emphasis,
  onSelect,
  selectedId,
  className,
}: {
  items: readonly ValueItem[]
  /** The list's accessible name. */
  label: string
  /**
   * `inline` (the default): items on a line that wraps between them; `stack`: one per line; `lines`: one prose passage
   * per line, wrapping across the list's whole width.
   */
  layout?: ValueListLayout
  /** Between inline items: `comma` (the default), `dot` (a middle dot, for short tokens) or `none`. */
  separator?: ValueListSeparator
  /**
   * The separator's font: `text` (the default), list punctuation in the prose font, as the list presents its items;
   * `code` where the separator is part of the value as source code writes it (the commas of a language's own list
   * literal, `["read", "write"]`), in the monospace font with the items.
   */
  separatorFont?: TextFont
  /** `text` (the default) for items in words; `code` for items that are code (identifiers, versions, paths), in monospace. */
  font?: TextFont
  /** The older spelling of `font="code"`, kept for renderers written before `font`. */
  code?: boolean
  /** Puts each changed item's sign (its change's icon, `signIcons`) before it, as a diff does (the default). */
  sign?: boolean
  /** `text` (the default), or `chips` for a few items a reader picks out or selects. */
  display?: 'text' | 'chips'
  /**
   * How strongly changes show, 0 to 1; left out, the host's emphasis in diff mode (so an unchanged card's changed items
   * are still marked, the card itself neutral), else the `--emphasis` of the item around it.
   */
  emphasis?: number
  onSelect?: ((id: string) => void) | undefined
  selectedId?: string | null | undefined
  className?: string
}) {
  const items = givenItems.map(shownItem)
  const code = (font ?? (codeProp ? 'code' : 'text')) === 'code'
  const declaredOwn = declaredFontOf(font, codeProp)
  const declared = declaredFont(declaredOwn)
  // Where nothing can be selected, the items are text, not buttons (a chip sees to its own).
  const selectable = useSelectable()
  const pane = useHeldPane()
  const messages = useKitMessages()
  // A held pane shows each item as its side has it: a modified item's old value in Before, its new one in After.
  const own = (item: ShownItem) => (pane === 'before' && item.change === 'modified' && item.was !== undefined ? item.was : item.label)
  // In the diff, each item marks its own change at the host's emphasis, even in an unchanged card (whose emphasis is 0).
  const diffEmphasis = useDiffEmphasis()
  const strength = emphasis ?? diffEmphasis
  /**
   * A chip's label: a modified item outside a held pane, its old value then its new one, as pills in their hues, or,
   * unpainted (`paint: false`), in words with the old one struck through (`ValueText`), marking no change inside its
   * container; any other item, its own value.
   */
  const chipLabel = (item: ShownItem): ReactNode => {
    if (!drawsPrevious(item, item.change ?? 'unchanged', pane, stepSign(item, pane, sign))) return own(item)
    if (item.paint === false) {
      const side = (value: ReactNode) => (code ? <CodeValue>{breakable(value)}</CodeValue> : breakable(value))
      return <ValueText before={side(item.was)} after={side(item.label)} paint={false} />
    }
    // Only a font the renderer gave is passed on, so the change declares none it didn't (`declaredFont`).
    return <ValueChange layout="inline" {...(declaredOwn === undefined ? {} : {font: declaredOwn})} before={item.was} after={item.label} />
  }
  if (display === 'chips') {
    // Chips wrap in a row, so `layout` and `separator` don't apply; everything else does.
    return (
      // Each chip's label is marked with the declared font (`DeclaredChipFontContext`) rather than wrapped in an element
      // of its own, so a plain string still reaches `Chip` as data text, which breaks only between its words.
      <DeclaredChipFontContext value={declaredOwn}>
        <Chips label={label} {...(className !== undefined ? {className} : {})}>
          {items.map(item => {
            const change = item.change ?? 'unchanged'
            const id = item.entityId
            return (
              <Chip
                key={item.key}
                label={chipLabel(item)}
                font={code ? 'code' : 'text'}
                change={change}
                sign={chipSign(item, sign)}
                paint={item.paint ?? true}
                {...(strength !== undefined ? {emphasis: strength} : {})}
                {...(id !== undefined && onSelect ? {id, onSelect, selected: selectedId === id} : {})}
              />
            )
          })}
        </Chips>
      </DeclaredChipFontContext>
    )
  }
  // An item wraps only between its words and separators (`BreakableText`), never inside a word; a line of prose wraps
  // as prose does, its inline code set as code (`Prose`).
  const prose = layout === 'lines'
  const text = (content: ReactNode, suffix?: Suffix) => {
    if (prose) return typeof content === 'string' ? <Prose>{content}</Prose> : content
    const value = breakable(content, {suffix: suffix?.node, suffixLength: suffix?.length})
    return code ? <CodeValue>{value}</CodeValue> : value
  }
  /**
   * What an item draws, by the first rule that applies: a reworded line, as a word diff of its two wordings
   * (`RewordedLine`); a modified item outside a held pane, its old value struck through, an arrow, then its new one,
   * said in words; an unchanged item (or one its pane doesn't mark), its value alone, after the room a sign that hasn't
   * grown yet keeps (`SignRoom`); any other, its value marked with its change (`ValueMark`).
   */
  const valueOf = (
    item: ShownItem,
    change: ChangeClassification,
    both: boolean,
    suffix: Suffix | undefined,
    growth: number | undefined,
  ): ReactNode => {
    if (reworded(layout, item)) {
      return (
        <RewordedLine
          was={item.was}
          label={item.label}
          sign={sign}
          paint={item.paint ?? true}
          {...(strength !== undefined ? {emphasis: strength} : {})}
        />
      )
    }
    if (both) {
      return (
        <>
          <span className="sr-only">{messages[statusMessageIds.modified]}: </span>
          <ValueText before={text(item.was)} after={text(item.label, suffix)} paint={item.paint ?? true} />
        </>
      )
    }
    if (change === 'unchanged') {
      return (
        <>
          <SignRoom growth={growth} />
          {text(own(item), suffix)}
        </>
      )
    }
    return (
      <ValueMark change={change} sign={sign} paint={item.paint ?? true}>
        {text(own(item), suffix)}
      </ValueMark>
    )
  }
  /**
   * The element an item's value is drawn in, by the first rule that applies: a selectable item's button, its separator
   * inside it after the value (`trailing`: outside, it would follow the button's edge); an item the host can find but
   * not select here, a span that names it; any other, plain text.
   */
  const holder = (id: string | undefined, change: ChangeClassification, button: boolean, value: ReactNode, trailing: ReactNode) => {
    if (button && id !== undefined && onSelect) {
      return (
        <button
          type="button"
          className={id === selectedId ? 'pk-value-select pk-part selected' : 'pk-value-select pk-part'}
          data-entity-id={id}
          {...memberMark(change, pane)}
          aria-pressed={id === selectedId}
          onClick={event => {
            event.stopPropagation()
            onSelect(id)
          }}
        >
          {value}
          {trailing}
        </button>
      )
    }
    if (id !== undefined && onSelect) {
      return (
        <span data-entity-id={id} {...memberMark(change, pane)}>
          {value}
        </span>
      )
    }
    return <span className="pk-value-text">{value}</span>
  }
  return (
    <ul
      className={className ? `pk-value-list ${className}` : 'pk-value-list'}
      {...declared}
      data-layout={layout}
      data-separator={layout === 'inline' ? separator : undefined}
      aria-label={label}
      style={emphasisStyle(strength)}
    >
      {items.map((item, index) => {
        // A sign that grows on the progress clock: at 0 the item is drawn as an unchanged one (see `ValueItem.sign`).
        const growth = stepSign(item, pane, sign)
        const change = steppedChange(paneChange(item.change ?? 'unchanged', pane), growth)
        const id = item.entityId
        const last = index === items.length - 1
        const separated = <ValueSeparator layout={layout} separator={separator} last={last} font={separatorFont} />
        const both = drawsPrevious(item, change, pane, growth)
        // The text it ends with: a modified item's new value, else its own.
        const inline = separatorInside(both ? item.label : own(item))
        // Every item holds its separator's place, drawn or not (`holdsSeparator`), so its parts don't depend on what follows.
        const suffix =
          inline && holdsSeparator(layout, separator) ? {node: separated, length: separatorText(layout, separator, last).length} : undefined
        const value = valueOf(item, change, both, suffix, growth)
        const button = id !== undefined && onSelect !== undefined && selectable
        return (
          <li key={item.key} className="pk-value-item" {...growingItem(growth)}>
            <span className="pk-value-body" data-select={button ? '' : undefined}>
              {holder(id, change, button, value, inline ? null : separated)}
              {!inline && !button && separated}
            </span>
          </li>
        )
      })}
    </ul>
  )
}
