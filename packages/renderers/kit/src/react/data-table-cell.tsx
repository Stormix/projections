// Parts of a data table's cell outside the diff: a version as a pill, and the versions it reserves room for.
import {isValidElement, type ReactNode} from 'react'
import {identifier as identifierAttributes} from '@githubnext/projections-renderer-sdk/presentation'
import {ValueChange} from './diff-components.js'
import {BreakableText, breakable} from './breakable.js'
import type {DataTableColumn} from './data-table.js'
import {codeCell} from './data-table-font.js'
import {valueChangeLimit} from '../constants/react.js'
import type {TableRow} from '../table.js'
import {shownValue, type ValueNode} from './shown-value.js'
import {useValueWords} from './messages.js'

/** Whether a cell's value draws anything: a missing one (`undefined`, `null`, `false` or empty) doesn't. */
const present = (value: ReactNode) => value !== undefined && value !== null && value !== false && value !== ''

/**
 * Whether a column's rendered content is plain text (a string or a number), data text drawn with the kit's
 * `BreakableText` (as a cell draws its own text, `wrapping`), or nothing (`present`), as a version without the value
 * renders: a cell sets each as it sets its own text, as a label, so its lines keep their room from the row's edges when
 * it wraps. Anything else a `render` returns (an element, a list) is content with lines of its own.
 */
export function plainText(content: ReactNode): boolean {
  if (isValidElement(content) && content.type === BreakableText) return true
  return typeof content === 'string' || typeof content === 'number' || !present(content)
}

/**
 * A version as a pill in its side's hue while its change is emphasized, in its own font; as `room`, the same box
 * unmarked, which a cell reserves unseen.
 */
export function ValuePill({
  at,
  code,
  room = false,
  children,
}: {
  at: 'before' | 'after'
  code: boolean
  room?: boolean
  /** The version; an exact number is drawn as its exact text (`shownValue`). */
  children: ValueNode
}) {
  const words = useValueWords()
  const spoken = at === 'before' ? words.was : words.now
  const label = (
    <span className="pk-label" {...(code ? identifierAttributes : {})}>
      {shownValue(children)}
    </span>
  )
  if (room) return <span className="pk-table-value pk-table-value-room">{label}</span>
  return (
    <span className="pk-change-pill pk-table-value" data-change={at === 'before' ? 'removed' : 'added'}>
      <span className="sr-only">{spoken[0]}</span>
      {label}
      {spoken[1] && <span className="sr-only">{spoken[1]}</span>}
    </span>
  )
}

/**
 * The version shown over the other, unseen, so the column keeps one width for the whole transition and nothing moves
 * when the value switches; and, for a changed cell, both versions as pills (`pills`), unseen, so marking it moves
 * nothing either. It is as tall as its cell, and each version in it is centred on whole pixels (status.css), so its
 * pill lands on them in a row a wrapped cell makes taller.
 */
export function CellReserve({
  shown,
  other,
  otherCode,
  label,
  pills,
}: {
  shown: ReactNode
  other: ReactNode
  otherCode: boolean
  /** Whether the versions are the cell's own text, set as a label as the shown one is. */
  label: boolean
  /** Both versions as the pills emphasis draws, each `undefined` where its version has no value. */
  pills?: readonly [ReactNode, ReactNode] | undefined
}) {
  return (
    <span className="pk-table-reserve">
      {shown}
      {/* A missing version (`undefined`) takes no room. */}
      {present(other) && (
        <span
          className={label ? 'pk-table-reserve-other pk-label' : 'pk-table-reserve-other'}
          aria-hidden="true"
          {...(otherCode ? identifierAttributes : {})}
        >
          {other}
        </span>
      )}
      {pills?.[0] !== undefined && (
        <span className="pk-table-reserve-other" aria-hidden="true">
          {pills[0]}
        </span>
      )}
      {pills?.[1] !== undefined && (
        <span className="pk-table-reserve-other" aria-hidden="true">
          {pills[1]}
        </span>
      )}
    </span>
  )
}

/**
 * How much of a changed value a cell shows (`ValueChange`'s `limit`): a column whose content wraps within it
 * (`DataTableColumn.wrap`) shows each version whole, as it shows an unchanged value, since it has the lines to; any other
 * holds its row to one line, and cuts a long one at `valueChangeLimit`, the whole value in its tooltip.
 */
export function cellChangeLimit(column: {wrap?: boolean | undefined}): {limit: number | false} {
  return {limit: column.wrap === true ? false : valueChangeLimit}
}

/**
 * A changed cell in the diff: its old and new versions, each in its own font (`codeCell`), whole in a wrapping column
 * (`cellChangeLimit`). When both are in one font, the pills' labels take it; when they differ, each version's code is
 * marked on its own. Its pills are centred on whole pixels (`pk-pixel-centred`, status.css), however tall the row.
 */
export function CellChange<T>({row, column, toned}: {row: TableRow<T>; column: DataTableColumn<T>; toned: (version: T) => ReactNode}) {
  if (row.before === undefined || row.after === undefined) return null
  const [codeBefore, codeAfter] = [codeCell(column, row.before), codeCell(column, row.after)]
  const one = codeBefore === codeAfter
  // A code side of its own is marked as code and broken between its words as `ValueChange` breaks its values; a missing
  // side stays missing, so no empty pill is drawn for it.
  const side = (value: ReactNode, code: boolean) =>
    one || !code || !present(value) ? value : <span {...identifierAttributes}>{breakable(value)}</span>
  return (
    <ValueChange
      layout="inline"
      code={one && codeBefore}
      before={side(toned(row.before), codeBefore)}
      after={side(toned(row.after), codeAfter)}
      {...cellChangeLimit(column)}
      className="pk-pixel-centred"
    />
  )
}

/** A cell's mark when its column's content wraps within it (`DataTableColumn.wrap`): its `data-wrap` (table.css). */
export function wrapMark(column: {wrap?: boolean | undefined}): {'data-wrap'?: ''} {
  return column.wrap === true ? {'data-wrap': ''} : {}
}

/** A column's divider at its leading edge (`DataTableColumn.divider`), on its heading and cells: none on the first. */
function dividerMark(column: {divider?: boolean | undefined}, index: number): {'data-divider'?: ''} {
  return column.divider === true && index > 0 ? {'data-divider': ''} : {}
}

/**
 * A column's own marks on its cells and heading (`DataTableColumn.tint`, `divider`): its tint and hairlines (`data-tint`,
 * the tint on body cells only),
 * marked `data-frame-end` where the column reaches the frame's right edge (`atEnd`), whose edge its cells then draw over
 * their tint (table-columns.css); and the line at its leading edge (`data-divider`). The first column draws no divider:
 * its leading edge is the frame's.
 */
export function columnMarks(column: {tint?: boolean | undefined; divider?: boolean | undefined}, index: number, atEnd: boolean) {
  const tint = column.tint === true ? {'data-tint': '', ...(atEnd ? {'data-frame-end': ''} : {})} : {}
  return {...tint, ...dividerMark(column, index)}
}
