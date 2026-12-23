// A data table's grid tracks: how wide each column is, and what takes the width to spare (`DataTable`).
import type {DataTableColumn} from './data-table.js'

/**
 * The widest a fitted column grows before its cells wrap between their words (`--pk-table-fit-max`, table.css): a long
 * cell (a list of a dozen middleware) takes more lines rather than pushing the columns after it, the Change column
 * among them, out of the frame.
 */
const longestCell = 'var(--pk-table-fit-max)'

/** The least width a column whose content wraps keeps (`--pk-table-wrap-min`, table.css), however narrow the frame. */
const wrapMinimum = 'var(--pk-table-wrap-min)'

/** Whether a table has a column whose content wraps within it (`DataTableColumn.wrap`), which takes the spare width. */
export const wrapsTable = <T>(columns: readonly DataTableColumn<T>[]) => columns.some(column => column.wrap === true)

/** Whether a table has columns that share one width (`width: 'equal'`), which take the spare width between them. */
const equalsTable = <T>(columns: readonly DataTableColumn<T>[]) => columns.some(column => column.width === 'equal')

/** A column's track: its `width`, or `wrap` for a column whose content wraps. */
type TrackWidth = 'fill' | 'fit' | 'equal' | 'wrap'

/**
 * How wide a column is: `wrap` for one whose content wraps; `equal` for one that shares its width; else `fill` for the
 * first column, `fit` for the others, unless it says, but only `fit` beside a column that wraps or columns that share
 * a width, which take the spare width themselves.
 */
function widthOf<T>(column: DataTableColumn<T>, index: number, spareTaken: boolean): TrackWidth {
  if (column.wrap === true) return 'wrap'
  if (column.width === 'equal') return 'equal'
  if (spareTaken) return 'fit'
  return column.width ?? (index === 0 ? 'fill' : 'fit')
}

/**
 * The custom property holding the least width `equal` columns share (`useEqualColumns`), where the frame is too narrow
 * for them to share one by themselves.
 */
export const equalMinimum = '--pk-table-equal-min'

/**
 * The grid track of each width: fill the spare width; fit the content, up to `longestCell`; wrap in the spare width;
 * or share it equally. Flexible tracks (`fr`) all take one size where the table is as wide as its content, the widest
 * one's content over its share (CSS grid's flex fraction), and divide the width to spare evenly where it is wider; so
 * `equal` columns are each as wide as the widest of them, and stay as wide as each other. Where the frame is narrower
 * than that, grid sizes each from its own content, so the table sets the widest one's as the least of all of them
 * (`equalMinimum`), and scrolls sideways instead.
 */
const tracks: Record<TrackWidth, string> = {
  fill: 'minmax(max-content, 1fr)',
  fit: `fit-content(${longestCell})`,
  wrap: `minmax(${wrapMinimum}, 1fr)`,
  equal: `minmax(var(${equalMinimum}, min-content), 1fr)`,
}

/** Whether the spare width is an empty track of its own (`tableTracks`): every column fits its content. */
const sparesTrack = (widths: readonly TrackWidth[]) => widths.every(width => width === 'fit')

/**
 * The table's grid tracks: a track per column, then, in a comparison, the Change column's. The table always fills its
 * frame, so its rows, their lines and the frame's edges end at the frame's right edge: a `fill` or `wrap` column takes
 * the width to spare, and when every column fits, an empty track takes it, before the Change column,
 * which stays at the right edge (table.css).
 */
export function tableTracks<T>(columns: readonly DataTableColumn<T>[], comparing: boolean): string {
  const widths = columnWidths(columns)
  const spare = sparesTrack(widths) ? ['minmax(0, 1fr)'] : []
  return [...widths.map(width => tracks[width]), ...spare, ...(comparing ? ['max-content'] : [])].join(' ')
}

/** Each column's track width (`widthOf`). */
function columnWidths<T>(columns: readonly DataTableColumn<T>[]): TrackWidth[] {
  const spareTaken = wrapsTable(columns) || equalsTable(columns)
  return columns.map((column, index) => widthOf(column, index, spareTaken))
}

/** Whether a table's last column reaches the frame's right edge: no Change column or empty spare track follows it. */
export function reachesFrameEnd<T>(columns: readonly DataTableColumn<T>[], statusColumn: boolean): boolean {
  return !statusColumn && !sparesTrack(columnWidths(columns))
}

/**
 * Whether a table's first column fits its content (`fit`, its own `width` or beside a column that takes the spare width):
 * its cells wrap past `longestCell`, as any fitted column's do, rather than widening the table past its frame.
 */
export const firstColumnFits = <T>(columns: readonly DataTableColumn<T>[]) => columnWidths(columns)[0] === 'fit'

/** The indexes of the columns that share one width (`width: 'equal'`, and not wrapping). */
export function equalColumns<T>(columns: readonly DataTableColumn<T>[]): number[] {
  return columnWidths(columns).flatMap((width, index) => (width === 'equal' ? [index] : []))
}
