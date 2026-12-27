// Quiet text for a card's facts: a key-value list with human labels (`Facts`, `Fact`). Lists of values marked inline
// (`ValueList`) are in value-list.tsx, exported from here too.
import {use, type ReactNode} from 'react'
import {paneChange, statusMessageIds, type ChangeClassification} from '../emphasis.js'
import {useKitMessages} from './messages.js'
import {memberMark} from './changed-value.js'
import {useHeldPane} from './shell/frame.js'
import {emphasisStyle, markTags, ValueMark} from './value-mark.js'
import type {TextFont} from './type.js'
import {codeValue, DeclaredValueFontContext, LabelFontContext, labelIn, ValueFontContext} from './value-font.js'
import {declaredFont} from '@githubnext/projections-renderer-sdk/presentation'
import {shownValue, type ValueNode} from './shown-value.js'

export {ValueList, type ValueItem} from './value-list.js'

const hasContent = (value: ReactNode) => value !== undefined && value !== null && value !== false && value !== ''

/**
 * A key-value list: each row a label in the UI font, muted, and its value, the labels in one column so every value
 * starts at the same place. Use it for an item's facts and settings, rather than pills; `labelFont="code"` is for
 * labels that are data keys (`Fields` is that). `valueFont="code"` sets every value as code (paths, versions,
 * expressions), and a row's own `font` sets one.
 */
export function Facts({
  children,
  labelFont = 'text',
  valueFont,
  label,
  className,
}: {
  children: ReactNode
  /**
   * `text` (the default) for human labels ("Runs on"); `code` for data keys (`timeoutMinutes`), in monospace, a text
   * label wrapping between its words (`BreakableText`).
   */
  labelFont?: TextFont
  /** `text` (the default) for values in words; `code` for values that are code (`ubuntu-latest`, `>= 18`), in monospace. */
  valueFont?: TextFont
  /** The list's accessible name, when its context doesn't give one. */
  label?: string
  className?: string
}) {
  return (
    <dl className={className ? `pk-facts ${className}` : 'pk-facts'} data-label-font={labelFont} aria-label={label}>
      <LabelFontContext value={labelFont}>
        <ValueFontContext value={valueFont ?? 'text'}>
          <DeclaredValueFontContext value={valueFont}>{children}</DeclaredValueFontContext>
        </ValueFontContext>
      </LabelFontContext>
    </dl>
  )
}

/**
 * One row of `Facts`: its label, its value and, optionally, a muted note after the value (`meta`: "and 8 run steps"),
 * so a count or a note sits beside a label rather than alone on a line. A row that arrives or leaves as a whole takes
 * `change`: its label is marked in the change's hue, struck through when it leaves, and said in words. In a held pane
 * it is marked only on its side (`paneShows`), and never struck through. `font` sets the value's font (by default the
 * list's `valueFont`); the note stays in the UI font.
 */
export function Fact({
  label,
  children: given,
  meta,
  font,
  change = 'unchanged',
  emphasis,
}: {
  label: ReactNode
  /** The value: text or any node, or an exact number, drawn as its exact text (`shownValue`). */
  children?: ValueNode
  meta?: ReactNode
  /** `code` for a value that is code (a path, a version, an expression), in monospace; left out, the list's `valueFont`. */
  font?: TextFont
  change?: ChangeClassification
  /** How strongly `change` shows, 0 to 1; left out, the row follows the `--emphasis` of the item around it. */
  emphasis?: number
}) {
  const children = shownValue(given)
  const listFont = use(ValueFontContext)
  const listDeclared = use(DeclaredValueFontContext)
  const declared = font ?? listDeclared
  const value = (font ?? listFont) === 'code' && hasContent(children) ? codeValue(children) : children
  const name = labelIn(use(LabelFontContext), label)
  const pane = useHeldPane()
  const messages = useKitMessages()
  const shown = paneChange(change, pane)
  const changed = shown !== 'unchanged'
  // A held pane shows one revision: its changes in their hue, never struck through (`del`) or underlined (`ins`).
  const Label = markTags[pane ? 'unchanged' : shown] ?? 'span'
  return (
    <div className="pk-fact" style={emphasisStyle(emphasis)}>
      <dt className="pk-type-label">
        {changed ? (
          <Label className="pk-value-mark" data-change={shown} {...memberMark(shown, pane)}>
            <span className="sr-only">{messages[statusMessageIds[shown]]}: </span>
            {name}
          </Label>
        ) : (
          name
        )}
      </dt>
      <dd {...declaredFont(declared)}>
        {changed ? (
          <Label className="pk-value-mark" data-change={shown}>
            {value}
          </Label>
        ) : (
          value
        )}
        {meta !== undefined && meta !== null && meta !== false && (
          <span className="pk-fact-meta" data-alone={hasContent(children) ? undefined : ''}>
            {meta}
          </span>
        )}
      </dd>
    </div>
  )
}

export {ValueMark}
