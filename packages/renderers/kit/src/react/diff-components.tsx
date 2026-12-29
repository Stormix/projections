import type {ReactNode} from 'react'
import {changedValue, declaredFont, identifier as identifierAttributes} from '@githubnext/projections-renderer-sdk/presentation'
import {statusMessageIds} from '../emphasis.js'
import {useKitMessages, useValueWords} from './messages.js'
import {formatValue, listMembers, valueLiteral, type ListMembers} from '../diff/lines.js'
import {sameValue} from '../diff/fields.js'
import {cutChange} from '../cut.js'
import {excerptMark, MemberChange, scalarList, type Scalar} from './value-change-parts.js'
import {cutBoth, wholeChange, type Cut} from './value-cuts.js'
import {breakable} from './breakable.js'
import {Replacement} from './replacement.js'
import {paneValue, present} from './pane-value.js'
import {ValueText} from './value-text.js'
import {shownChange, shownTextChange, shownValue, type ValueNode} from './shown-value.js'
import type {ExactNumber} from '@githubnext/projections-schemas'
import {CodeValue} from './code-value.js'
import {declaredFontOf} from './value-font.js'
import {Chip} from './chip.js'
import {Chips} from './chips.js'
import {useHeldPane} from './shell/frame.js'
import type {TextFont} from './type.js'
import {valueChangeLimit} from '../constants/react.js'

export {ValueText} from './value-text.js'
export {valueChangeLimit} from '../constants/react.js'

/** A change's two sides as `ValueChange` reads them: lists of scalars as they are, any other value as `shownChange` draws it. */
function changeSides(
  before: ValueNode | readonly Scalar[],
  after: ValueNode | readonly Scalar[],
): [ReactNode | readonly Scalar[], ReactNode | readonly Scalar[]] {
  if (scalarList(before) || scalarList(after)) {
    const side = (value: ValueNode | readonly Scalar[]) => (scalarList(value) ? value : shownValue(value))
    return [side(before), side(after)]
  }
  return shownChange(before, after)
}

/**
 * A value that changed: the old one struck through in a removed pill, then
 * the new one in an added pill, stacked (the default) or on one line with an
 * arrow (`ChangeArrow`; on one line where both fit, else the new pill under the old, after the arrow turned
 * down, `Replacement`). Assistive technology reads "was …, now …". A missing side shows
 * only the other pill. `font="code"` marks the values as code (a type, a
 * version, a path, an expression), in the monospace font; the UI font is the
 * default, for values in words. `variant="text"` draws the same change as
 * text, with no pills: the old value struck through in the removed hue, an
 * arrow, then the new one in the added hue (on one line where both fit, else the new one under the old, ↳); use it in
 * key-value lists and running text, where pills would be loud. A held pane shows only its side's value, in its
 * change's hue (modified when both sides have one), struck through nowhere. A text value wraps only between its words
 * (`BreakableText`).
 *
 * It is the kit's one way to show a changed attribute. Its values show whole, wrapping between their words onto as many
 * lines as they take, as an unchanged field's value does (the wrap-before-truncating rule), except where they first
 * differ inside a word longer than `valueChangeLimit`, which a narrow line would cut before the difference: those show
 * from just before it (`wholeChange`). Given a `limit`, a string
 * longer than `limit` characters is cut at a word or identifier boundary with an ellipsis (`cutAtBreak`), from the word
 * where two long values first differ when what they share would hide it (`cutChange`), whole in its tooltip and in the
 * host's details: for a dense row held to its line (`densityCut`), not for text with room to wrap. Two lists of
 * strings, numbers or booleans show the members the list gained and lost (`listMembers`), each by name, rather than
 * the two lists whole; a list whose members only moved shows whole. In diff mode it marks what it draws as a changed
 * value (`data-projections-changed-value`), which the `changes-shown` check looks for.
 */
export function ValueChange({
  before: givenBefore,
  after: givenAfter,
  layout = 'stacked',
  font,
  code = false,
  variant = 'pills',
  limit = false,
  members: given,
  className,
}: {
  /** The old value: text or any node, an exact number, or a list of strings, numbers (exact ones too) or booleans. */
  before?: ValueNode | readonly Scalar[]
  /** The new value: text or any node, an exact number, or a list of strings, numbers (exact ones too) or booleans. */
  after?: ValueNode | readonly Scalar[]
  layout?: 'stacked' | 'inline'
  /**
   * `text` (the default) for values in words; `code` for code (a type, a version, a path), in the monospace font.
   * Given (or `code`), it is declared (`declaredFont`): the `code-font` check takes the values at their word.
   */
  font?: TextFont
  /** The older spelling of `font="code"`, kept for renderers written before `font`. */
  code?: boolean
  /** `pills` (the default): each side in its own pill; `text`: plain text in the change hues. */
  variant?: 'pills' | 'text'
  /**
   * Most characters a string value shows, cut past them; `false` (the default) shows it whole, wrapped, unless that
   * could hide where the two values differ (`wholeChange`).
   */
  limit?: number | false
  /**
   * A list's change as the members it gained and lost, worked out already (a `FieldLine`'s `members`): drawn instead of
   * `before` and `after` outside a held pane, which shows its side's value.
   */
  members?: ListMembers | undefined
  className?: string
}) {
  const pane = useHeldPane()
  const messages = useKitMessages()
  const words = useValueWords()
  const isCode = (font ?? (code ? 'code' : 'text')) === 'code'
  // A font the renderer gave is declared on each value it draws (`declaredFont`), for the `code-font` check.
  const declared = declaredFontOf(font, code)
  // An exact number is drawn as its exact text, told apart from its digits as a string (`shownChange`).
  const [before, after] = changeSides(givenBefore, givenAfter)
  const lists = scalarList(before) && scalarList(after)
  const members = pane ? undefined : (given ?? (lists ? listMembers(before, after) : undefined))
  if (members) {
    return <MemberChange members={members} variant={variant} code={isCode} declared={declared} limit={limit} className={className} />
  }
  // Lists read as their members, comma-separated; where that would read the same for different members (`1`, `'1'`),
  // with every string quoted, so a member's type still shows however long the list is (`[1]`, `["1"]` as `valueLiteral`
  // writes them where they fit).
  const listed = (value: readonly Scalar[]) => value.map(item => formatValue(item)).join(', ')
  const ambiguous = lists && listed(before) === listed(after) && !sameValue(before, after)
  const typed = (value: readonly Scalar[]) =>
    value.map(item => (typeof item === 'string' ? JSON.stringify(item) : formatValue(item))).join(', ')
  const asRead = (value: ReactNode | readonly Scalar[]): ReactNode => {
    if (!scalarList(value)) return value
    return ambiguous ? (valueLiteral(value) ?? typed(value)) : listed(value)
  }
  const [read, reread] = [asRead(before), asRead(after)]
  const [was, now] = limit === false ? wholeChange(read, reread) : cutBoth(read, reread, limit)
  const has = present
  const label = {...(isCode ? identifierAttributes : {}), ...declaredFont(declared)}
  if (pane && variant === 'pills') {
    const shown = paneValue(was.shown, now.shown, pane)
    if (!shown) return null
    const whole = pane === 'before' ? was.whole : now.whole
    return (
      <span className={`pk-value-change${className ? ` ${className}` : ''}`} data-layout={layout}>
        <span className="pk-change-pill" data-change={shown.change} title={whole} {...excerptMark(pane === 'before' ? was : now)}>
          <span className="sr-only">{messages[statusMessageIds[shown.change]]}: </span>
          <span className="pk-label" {...label}>
            {breakable(shown.value, {title: whole})}
          </span>
        </span>
      </span>
    )
  }
  if (variant === 'text') {
    // Each side as text: code whole (`CodeValue`) or words, with its whole value as its title where it is cut.
    const text = (side: Cut) => {
      const {shown, whole, excerpt} = side
      if (!has(shown)) return undefined
      const mark = excerptMark(side)
      // Code declares itself (`CodeValue`), so it stays the strike's own child (facts.css, "One straight strike over code").
      if (isCode) {
        const value = (
          <CodeValue title={whole} declared={declared !== undefined}>
            {breakable(shown, {title: whole})}
          </CodeValue>
        )
        return excerpt ? <span {...mark}>{value}</span> : value
      }
      return (
        <span title={whole} {...mark} {...declaredFont(declared)}>
          {breakable(shown, {title: whole})}
        </span>
      )
    }
    return <ValueText before={text(was)} after={text(now)} {...(className !== undefined ? {className} : {})} />
  }
  const both = has(was.shown) && has(now.shown)
  const [lead = '', between = '', trail = ''] = both ? words.wasNow : []
  const removed = has(was.shown) && (
    <del className="pk-change-pill" data-change="removed" title={was.whole} {...excerptMark(was)}>
      <span className="sr-only">{both ? lead : words.was[0]}</span>
      <span className="pk-label" {...label}>
        {breakable(was.shown, {title: was.whole})}
      </span>
      {!both && words.was[1] && <span className="sr-only">{words.was[1]}</span>}
    </del>
  )
  const added = has(now.shown) && (
    <ins className="pk-change-pill" data-change="added" title={now.whole} {...excerptMark(now)}>
      <span className="sr-only">{both ? between : words.now[0]}</span>
      <span className="pk-label" {...label}>
        {breakable(now.shown, {title: now.whole})}
      </span>
      {(both ? trail : words.now[1]) && <span className="sr-only">{both ? trail : words.now[1]}</span>}
    </ins>
  )
  const classes = `pk-value-change${className ? ` ${className}` : ''}`
  // Both values on a line: a replacement, `old → new` where they fit and the new one set in under the old where not.
  if (removed !== false && added !== false && layout === 'inline') {
    return <Replacement className={classes} attributes={{'data-layout': layout, ...changedValue}} was={removed} now={added} />
  }
  return (
    <span className={classes} data-layout={layout} {...changedValue}>
      {removed}
      {added}
    </span>
  )
}

/** One pill of a `ChangePills` list. */
export interface PillItem {
  /** React key for the pill: unique within the list and stable across renders. */
  key: string
  /** The pill's content; an exact number is drawn as its exact text (`shownValue`). */
  label: ValueNode
  /** Changed pills carry a sign (+, − or ~) and their hue; unchanged ones are plain. */
  change?: 'added' | 'removed' | 'modified' | 'unchanged'
  /** Makes the pill a selectable part (`data-entity-id`), activated with `onSelect`. */
  entityId?: string
}

/**
 * A list whose items arrive, leave or change, as chips (`Chip`): added ones with the added icon in the added hue, removed
 * ones with the removed icon struck through in the removed hue, modified ones with the modified icon in its hue, and unchanged ones plain, for
 * context. Each says its change to assistive technology. Pills with an `entityId` are buttons that select it.
 */
export function ChangePills({
  items,
  label,
  onSelect,
  selectedId,
  className,
}: {
  items: readonly PillItem[]
  /** The list's accessible name. */
  label: string
  onSelect?: ((id: string) => void) | undefined
  selectedId?: string | null | undefined
  className?: string
}) {
  return (
    <Chips label={label} className={className}>
      {items.map(item => (
        <Chip
          key={item.key}
          label={item.label}
          font="text"
          change={item.change ?? 'unchanged'}
          sign
          {...(item.entityId !== undefined && onSelect ? {id: item.entityId, onSelect, selected: selectedId === item.entityId} : {})}
        />
      ))}
    </Chips>
  )
}

/**
 * `ValueChange` inside SVG: one text line at `x`, `y` (the baseline) with
 * the old value struck through in the removed hue, an arrow, then the new
 * value in the added hue. Pass identifier attributes (the SDK's
 * `identifier`) for code values such as versions. A held pane draws only its
 * side's value, in the modified hue.
 */
export function SvgValueChange({
  before: givenBefore,
  after: givenAfter,
  x,
  y,
  anchor = 'start',
  limit = valueChangeLimit,
  className,
  ...rest
}: {
  /** The old value: text, a number, or an exact number, drawn as its exact text. */
  before: string | number | ExactNumber
  /** The new value: text, a number, or an exact number, drawn as its exact text. */
  after: string | number | ExactNumber
  x: number
  y: number
  anchor?: 'start' | 'middle' | 'end'
  /** Most characters each value shows (48 by default), cut as `ValueChange` cuts them; `false` shows them whole. */
  limit?: number | false
  className?: string
} & Record<`data-${string}`, string>) {
  const pane = useHeldPane()
  const [wholeBefore, wholeAfter] = shownTextChange(givenBefore, givenAfter)
  const [before, after] = limit === false ? [wholeBefore, wholeAfter] : cutChange(wholeBefore, wholeAfter, limit)
  // What was cut, whole, for the line's tooltip.
  const whole = before !== wholeBefore || after !== wholeAfter ? `${wholeBefore} → ${wholeAfter}` : undefined
  if (pane) {
    return (
      <text x={x} y={y} textAnchor={anchor} className={`pk-svg-value-change${className ? ` ${className}` : ''}`} {...rest}>
        {(pane === 'before' ? before !== wholeBefore : after !== wholeAfter) && (
          <title>{pane === 'before' ? wholeBefore : wholeAfter}</title>
        )}
        <tspan className="pk-svg-own" data-change-hue="modified">
          {pane === 'before' ? before : after}
        </tspan>
      </text>
    )
  }
  return (
    <text x={x} y={y} textAnchor={anchor} className={`pk-svg-value-change${className ? ` ${className}` : ''}`} {...changedValue} {...rest}>
      {whole && <title>{whole}</title>}
      <tspan className="pk-svg-was">{before}</tspan>
      <tspan className="pk-svg-arrow"> → </tspan>
      <tspan className="pk-svg-now">{after}</tspan>
    </text>
  )
}
