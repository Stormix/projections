// A chip: one small item as a pill (a category dot, a label, trailing content), its change painted, signed or said in a
// status tab under it.
import {Children, use, type ReactNode} from 'react'
import {declaredFont, identifier as identifierAttributes} from '@githubnext/projections-renderer-sdk/presentation'
import {memberMark} from './changed-value.js'
import {classifyChange, describeChange, paneChange, paneShows, statusMessageIds, type ChangeClassification} from '../emphasis.js'
import {useKitMessages} from './messages.js'
import type {StatusChange} from '../svg-status.js'
import {toneAttributes, type Tone} from '../tone.js'
import {StatusTab} from './status-tab.js'
import {useHeldPane, useSelectable} from './shell/frame.js'
import {ChipsContext, DeclaredChipFontContext} from './chips-context.js'
import {useGrowSlack} from './grow-slack.js'
import {signGrowth} from './step-sign.js'
import {surfaceMark} from '../surfaces.js'
import {breakable} from './breakable.js'
import {ChangeSign, signIcons} from './change-sign.js'
import {shownValue, type ValueNode} from './shown-value.js'

/**
 * A chip's label as drawn: a plain string is data text (an identifier, a name, a version) that wraps only between its
 * words and identifier separators (`breakable`), never inside a word, whatever the chip allows around it
 * (`overflow-wrap: anywhere`); a long word is set whole and cut with an ellipsis where the chip is narrower. Anything
 * else (an element, a `ValueChange`) is drawn as given, breaking as it says.
 */
function chipLabel(label: ReactNode): ReactNode {
  return breakable(label)
}

/** Props of `Chip`. */
export interface ChipProps {
  /** What the chip names; an exact number is drawn as its exact text (`shownValue`). */
  label: ValueNode
  /** `code` (the default) sets the label in the monospace font as an identifier; `text` keeps the UI font. */
  font?: 'code' | 'text' | undefined
  /** The chip's own change. Unchanged (the default) draws it plain. */
  change?: ChangeClassification | undefined
  /**
   * Paints the change: the chip's edge and fill in its hue (the default). Turn it off for a chip that arrives or
   * leaves with an item already marked around it, so change colors never nest; its sign and words still say it.
   */
  paint?: boolean | undefined
  /**
   * Puts the change's sign (its icon, `signIcons`) before the label, as a diff does; never in a held pane. `true` draws it whole, for a static
   * comparison. A number from 0 to 1 grows it in place on the progress clock: pass `props.sign(row)` (`stepSigns`), 0
   * at both endpoints, where the chip is drawn exactly as an unchanged one, with no sign and no room for it. A growing
   * chip changes width; the lines, rows and cards around it keep the size of its widest state (see `Chips`).
   */
  sign?: boolean | number | undefined
  /**
   * How strongly the change is shown (`RendererProps.emphasis`), 0 to 1: the hue and the status tab fade with it. Left
   * out, the chip follows the `--emphasis` of the item around it (fully shown when there is none).
   */
  emphasis?: number | undefined
  /**
   * A status tab hanging under the chip (`StatusTab`), for its change in words; keep its room with `<Chips tabs>`. The
   * chip reserves the tab's width from `status`, so the chip's width doesn't change as the tab fades in or out. Pass
   * `status` to every chip in a comparison at every progress, including the endpoints: either the item's change row
   * or `{status: 'unchanged'}` (which reserves nothing and shows no tab). Passing `status` only while a change is
   * visible makes the chip narrow when the tab disappears.
   */
  status?: StatusChange | undefined
  /** A category's color (a CSS color, such as `useCategories`' `color(key)`), as a dot before the label. */
  dot?: string | undefined
  /**
   * The dot's category key, set as `data-projections-category` (as `Swatch` does) so renderer checks treat the dot as
   * a category color rather than change paint. Pass it whenever the dot's color comes from a palette ranked over both
   * revisions (`useCategories`, `categoriesOf`): the checks compare the key, not the color, which re-ranking changes.
   * When omitted, the key is the `dot` color itself, which holds only for a color fixed per category.
   */
  category?: string | undefined
  /** How much the chip asks for attention apart from its change (`Tone`). */
  tone?: Tone | undefined
  /** What follows the label: a count, a note. */
  children?: ReactNode
  /** Makes the chip a button that selects this ID (`data-entity-id`), with `onSelect`. */
  id?: string | undefined
  /** Whether the host has selected the chip's item (`RendererProps.selectedId`). */
  selected?: boolean | undefined
  /** Selects the chip's item (`RendererProps.onSelect`). */
  onSelect?: ((id: string) => void) | undefined
  /**
   * Marks the chip as a ring unit of its own (`data-projections-unit`), for a chip that is an item. By default a
   * selectable chip is a part (`pk-part`) of the unit around it.
   */
  unit?: boolean | undefined
  /** Extra words for assistive technology, after the label. */
  description?: string | undefined
  /** More classes on the chip. */
  className?: string | undefined
}

/**
 * One small item as a pill: an optional category dot, its label (monospace by default) and trailing content, in a
 * neutral edge. A changed chip is painted in its change's hue (fading with `emphasis`), struck through when removed,
 * and can carry its sign and a status tab; assistive technology hears its change in words. With `id` and `onSelect`
 * it is a button that selects the item. In a held pane it is painted only for its side's changes (`paneShows`), with
 * no sign and nothing struck through.
 */
export function Chip({
  label,
  font = 'code',
  change: own = 'unchanged',
  paint = true,
  sign: given = false,
  emphasis,
  status,
  dot,
  category,
  tone,
  children,
  id,
  selected = false,
  onSelect,
  unit = false,
  description,
  className,
}: ChipProps) {
  const pane = useHeldPane()
  const change = paneChange(own, pane)
  const sign = pane ? false : given
  const changed = change !== 'unchanged'
  // The status the tab shows: in a held pane, only a change on its side (`status` still reserves the tab's width).
  const shownStatus = status && pane && !paneShows(status, pane) ? undefined : status
  // A sign that grows: its share, 0 to 1 (`signGrowth`, see chips.css), as `--projections-grow`, which the stable-layout
  // check sets to 1.
  const signed = sign !== false && changed && signIcons[change] !== undefined
  const growth = signed && typeof sign === 'number' ? signGrowth(sign) : undefined
  const listed = use(ChipsContext)
  const declared = use(DeclaredChipFontContext)
  const slack = useGrowSlack(growth !== undefined)
  // What assistive technology hears: the status tab's words when there is one (it is hidden from it), else the change.
  // A shown status says its change; else a changed chip says its own.
  const messages = useKitMessages()
  const statusSays = shownStatus && classifyChange(shownStatus) !== 'unchanged' ? describeChange(shownStatus, messages) : undefined
  const said = statusSays ?? (changed ? messages[statusMessageIds[change]] : undefined)
  // The change it says, which marks its words as status (`data-change-status`) in any language.
  const saidChange = statusSays && shownStatus ? classifyChange(shownStatus) : change
  const painted = changed && paint
  const classes = ['pk-chip', id !== undefined && !unit && 'pk-part', selected && 'selected', className].filter(Boolean).join(' ')
  // The chip's own emphasis, else the item's around it.
  const style: Record<string, number> | undefined =
    emphasis === undefined && growth === undefined
      ? undefined
      : {...(emphasis === undefined ? {} : {'--emphasis': emphasis}), ...(growth === undefined ? {} : {'--projections-grow': growth})}
  const attributes = {
    className: classes,
    ...surfaceMark('chip'),
    ...(painted ? {'data-change': change} : {}),
    ...(changed ? {'data-chip-change': change} : {}),
    ...memberMark(change, pane),
    // Outside a chip list, a growing chip keeps the room it hasn't taken after it; in one, its line keeps it (`Chips`).
    ...(growth === undefined ? {} : {'data-projections-grows': '', ...(listed ? {} : {'data-chip-alone': ''})}),
    // A held pane shows one revision: what it marks is in its hue, never struck through (chips.css).
    ...(pane ? {'data-pane': pane} : {}),
    ...(id !== undefined ? {'data-entity-id': id} : {}),
    ...(unit ? {'data-projections-unit': ''} : {}),
    // Without its own emphasis, a chip's status tab fades with the item's around it, as its paint does.
    ...(status && emphasis === undefined ? {'data-chip-inherits': ''} : {}),
    style,
    ref: slack,
  }
  // Where nothing can be selected, a chip is text, not a button.
  const selectable = useSelectable()
  const content = (
    <>
      {status && (
        <span className="pk-chip-reserve" aria-hidden="true">
          <StatusTab change={status} emphasis={0} measure />
        </span>
      )}
      <span className="pk-chip-body">
        {dot !== undefined && (
          <span className="pk-chip-dot" data-projections-category={category ?? dot} style={{background: dot}} aria-hidden="true" />
        )}
        {signed && <ChangeSign change={change} className="pk-chip-sign" joined={false} />}
        {said && (
          <span className="sr-only" data-change-status={saidChange}>
            {`${said}: `}
          </span>
        )}
        <span
          className="pk-chip-label pk-label"
          {...(font === 'code' ? identifierAttributes : {})}
          {...declaredFont(declared)}
          {...toneAttributes(tone)}
        >
          {chipLabel(shownValue(label))}
        </span>
        {Children.toArray(children).some(child => child !== '') && <span className="pk-chip-trailing pk-label">{children}</span>}
        {description && <span className="sr-only">, {description}</span>}
      </span>
      {status && <StatusTab change={shownStatus ?? {status: 'unchanged'}} emphasis={emphasis ?? 1} />}
    </>
  )
  if (id !== undefined && onSelect && selectable) {
    return (
      <button
        type="button"
        {...attributes}
        aria-pressed={selected}
        onClick={event => {
          event.stopPropagation()
          onSelect(id)
        }}
      >
        {content}
      </button>
    )
  }
  return <span {...attributes}>{content}</span>
}
