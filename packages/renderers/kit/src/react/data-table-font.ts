// The font a data table's cell is set in.
import type {ReactNode} from 'react'
import {breakable} from './breakable.js'
import type {TableRow} from '../table.js'
import type {DataTableColumn} from './data-table.js'

/** The font a column gives a row's cell (`font`, fixed or chosen per row), or none when it gives none. */
function cellFont<T>(column: DataTableColumn<T>, item: T): 'text' | 'code' | undefined {
  if (typeof column.font === 'function') return column.font(item)
  else return column.font
}

/**
 * The font a column declares for a row's cell (`declaredFont`): the one it gives every version the row has, or none
 * when it gives none or its versions' fonts differ, each then judged by its own text.
 */
export function declaredCellFont<T>(column: DataTableColumn<T>, row: TableRow<T>): 'text' | 'code' | undefined {
  const versions = [row.before, row.after].filter(version => version !== undefined)
  const fonts = new Set(versions.map(version => cellFont(column, version)))
  if (fonts.size === 1) return [...fonts][0]
  else return undefined
}

/** Whether a column sets a row's cell in the code font (`cellFont`). */
export const codeCell = <T>(column: DataTableColumn<T>, item: T) => cellFont(column, item) === 'code'

/**
 * A cell's text as it wraps in its column: between words and identifier segments (`BreakableText`), as a changed
 * value's is, so a long identifier wraps rather than widening its column past its limit. Numbers stay whole.
 */
export const wrapping = <T>(column: DataTableColumn<T>, content: ReactNode): ReactNode =>
  column.sort === 'number' ? content : breakable(content)
