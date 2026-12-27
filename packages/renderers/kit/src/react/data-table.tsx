import {useCallback, useMemo, useRef, type ReactNode} from 'react'
import type {ControlValue} from '@githubnext/projections-renderer-sdk/protocol'
import {groupRows, isSortable, nextSort, sortTableRows, type SortableColumn, type TableRow, type TableSort} from '../table.js'
import {foldList, type ChangesScope, type Folded} from '../scope.js'
import {drawnBeyondScope, rowsShown} from './data-table-scope.js'
import {useScopeKept} from './shell/scope.js'
import {tableSortOf, tableSortValue} from '../table-controls.js'
import {Row} from './data-table-row.js'
import {columnMarks} from './data-table-cell.js'
import {equalColumns, firstColumnFits, reachesFrameEnd, tableTracks} from './data-table-tracks.js'
import {useEqualColumns} from './data-table-equal.js'
import {useSubgridRelayout} from './data-table-relayout.js'
import {absentAt, groupPresence, rowPresence} from './data-table-presence.js'
import {Fold, useFoldState} from './fold.js'
import {Interactive, useSelectable} from './shell/frame.js'
import {useDrawnItem, useDrawnPart} from './drawn-report.js'
import {nothingDrawn} from '../drawn.js'
import {unitProgress} from '../motion.js'
import {stepProgress, type ScheduledStep} from '../timeline.js'
import type {Tone} from '../tone.js'
import {surfaceMark} from '../surfaces.js'
import {LineLimitedText} from './line-limit.js'
import {tableHeadingLines} from '../constants/react.js'
import {useKitMessage} from './messages.js'

/** One column of a `DataTable`: its heading, what its cells show and how it sorts. */
export interface DataTableColumn<T> extends SortableColumn<T> {
  /** A cell's content for one version of a row; the formatted `value` by default. */
  render?: (item: T) => ReactNode
  /**
   * Whether the cell changed between a row's two versions: drawn as a value change (was, now) in the diff and tinted
   * in the progress modes. By default, whether `value` differs.
   */
  changed?: (before: T, after: T) => boolean
  /**
   * `code` for identifiers and other symbols (names, paths, versions), in the monospace font; `text` (default) for words.
   * A function chooses it per row, for a column whose rows hold code in some and words in others.
   */
  font?: 'text' | 'code' | ((item: T) => 'text' | 'code')
  /**
   * The cells' and heading's alignment: `end` for numbers (the default for a numeric `sort`), `center` for short marks
   * or values read down the column (a yes or no, a count of a few), else `start`.
   */
  align?: TableAlign
  /** This column's heading's most lines, over the table's (`DataTableProps.headingLines`); `null` for no limit. */
  headingLines?: number | null
  /**
   * `fill` takes the width the table has to spare (the first column's default); `fit` (the others') fits the content,
   * up to `--pk-table-fit-max` (24rem), past which its cells wrap between their words. Where the frame has less room, a
   * `fit` column of words or code narrows further, down to its longest word, so the table stays within its frame; a
   * numeric one (`align: 'end'`) never wraps, and only what can't narrow scrolls sideways. When every column fits, the
   * spare width is left blank before the Change column (`tableTracks`), so the table still fills its frame.
   *
   * `equal` columns share one width: peers (one per environment, one per platform) as wide as each other, whatever
   * their headings, at least as wide as the widest one's content. They take the width the table has to spare between
   * them, and the other `fill` columns fit their content instead, as beside a column that wraps.
   */
  width?: 'fill' | 'fit' | 'equal'
  /**
   * A quiet tint over the column's body cells, to set a column apart (the one a reader compares the others against,
   * say): the header band's surface, partly, over each row's own, so the column reads as one band down the table with
   * the stripes still showing through it, drawn under the row's lines and the frame's edges, and edged on both sides,
   * its heading included, by a hairline quieter than a `divider`, so the band never looks accidental. A row in a change's
   * hue (added, removed, renamed) takes no tint, so hues never stack on it, and the tint returns as the hue fades; a row
   * drawn neutral around its changed cells keeps it.
   */
  tint?: boolean
  /**
   * A line at the column's leading edge, in the frame's edge color and twice as thick as the lines between rows, to
   * divide the columns before it from those after: drawn in every row, its heading's included, under the frame's edges.
   * The first column's leading edge is the frame's, so it draws none.
   */
  divider?: boolean
  /**
   * Content that wraps within the column rather than widening the table: a list of values (`ValueList`), a passage. The
   * column takes the width the table has to spare, at least `--pk-table-wrap-min` (12rem), and its cells wrap there;
   * their content doesn't widen it (table.css), so the columns after it stay in view. Its `width` doesn't apply, and
   * the other `fill` columns fit their content instead (`wrapsTable`), as `fit` ones do.
   */
  wrap?: boolean
}

/** Props of `DataTable`. */
export interface DataTableProps<T> {
  /** The table's accessible name, such as what its rows are. */
  label: string
  /** The columns, in order; the first is the row's heading, frozen when the table scrolls sideways. */
  columns: readonly DataTableColumn<T>[]
  /** The rows, in their own order (kept while unsorted): the kit's model rows (`model.entities`) or rows like them. */
  rows: readonly TableRow<T>[]
  /** A comparison: each row says its change, in a status column by default (`statusPlacement`). */
  comparing?: boolean
  /**
   * Where a comparison says each row's change: `column` (the default), in words, in a Change column at the table's
   * right edge; `heading`, as its icon (`ChangeGlyph`) at the end of the row's heading cell, for a table with no room
   * for a column of words. The icon's words are its tooltip and what assistive technology hears, and its room is
   * reserved on every row, so nothing moves as it fades in or out.
   */
  statusPlacement?: TableStatusPlacement
  /** Diff mode: both versions at once, changed values as was/now pills and added and removed rows marked. */
  diff?: boolean
  /** The frame's progress, 0 (Before) to 1 (After), outside diff mode: each row shows the version it has reached. */
  progress?: number
  /** A row's progress through its own step (a staged timeline's `local`), for rows that change at different times. */
  rowProgress?: (row: TableRow<T>) => number
  /** A row's change emphasis (`RendererProps.emphasis`): 0 at both endpoints and before its step. */
  emphasis?: (row: TableRow<T>) => number
  /**
   * A row's tone (`Tone`), from the version it shows: `quiet` mutes a lesser row's text, `flag` sets a flagged row's
   * text semibold. A changed cell's value change keeps its own colors.
   */
  tone?: (item: T) => Tone
  /** The host's selection (`RendererProps.selectedId`). */
  selectedId?: string | null
  /** Selects a row (`RendererProps.onSelect`), when its heading is activated. */
  onSelect?: (id: string) => void
  /** The sort; the rows' own order when `null` or absent. */
  sort?: TableSort
  /** Changed rows before the rest. */
  changesFirst?: boolean
  /** A heading was activated: the sort it asks for. Without it, headings don't sort. */
  onSortChange?: (sort: Exclude<TableSort, null>) => void
  /** BCP 47 locale for numbers and comparing strings (`RendererProps.locale`). */
  locale?: string
  /** Keep the first column in view when the table scrolls sideways; on by default. */
  frozen?: boolean
  /**
   * Stripe every other row on the subtle canvas, for reading across a long table; on by default. Styling only: a stripe
   * says nothing about a row, and a row in a change's hue keeps its own surface.
   */
  striped?: boolean
  /**
   * The most lines a heading wraps onto before it ends in an ellipsis, its whole text its tooltip and, as ever, its
   * accessible name: three by default (`tableHeadingLines`); `null` for no limit, every heading whole however many
   * lines it takes. A column's own `headingLines` overrides it.
   */
  headingLines?: number | null
  /**
   * The Changes scope (`RendererProps.scope`): each run of rows it doesn't show, in the sorted order, folds into one row
   * that opens in place.
   */
  scope?: ChangesScope | undefined
  /** The rows' plural noun, for a fold's words ("12 unchanged languages"); `rows` by default. */
  noun?: string
  /**
   * The group a row belongs to (the grant a clause is part of): its `key`, and the `label` its heading row says once,
   * across the table, above its rows, so the rows don't repeat it in a column. Groups keep the order of their first rows
   * in `rows`; a sort orders the rows within each group, and the Changes scope folds each group's rows it doesn't show
   * on their own. A group's heading stays neutral: what changed in it is marked on its rows. Rows of no group
   * (`undefined`) come first, under no heading.
   */
  group?: (row: TableRow<T>) => TableRowGroup | undefined
}

export {drawnBeyondScope} from './data-table-scope.js'

/** How a `DataTable` column aligns its cells and heading (`DataTableColumn.align`). */
export type TableAlign = 'start' | 'center' | 'end'

export {tableTracks, wrapsTable} from './data-table-tracks.js'

/** Where a `DataTable` says each row's change in a comparison (`statusPlacement`). */
export type TableStatusPlacement = 'column' | 'heading'

/** A row's group in a `DataTable` (`group`). */
export interface TableRowGroup {
  /** Stable within the table: the rows with one key are one group. */
  key: string
  /** The group's heading, in words or code. */
  label: ReactNode
}

/** One entry of a grouped table: a group's heading, or one of its rows or folds (`Folded`). */
type TableEntry<T> = Folded<TableRow<T>> | {type: 'group'; key: string; label: ReactNode; rows: readonly TableRow<T>[]}

/**
 * The table's entries: its rows, each run the Changes scope doesn't show folded (`foldList`); with `group`, each
 * group's heading then its rows, folded within the group (`groupRows`).
 */
function tableEntries<T>(
  rows: readonly TableRow<T>[],
  group: DataTableProps<T>['group'],
  shown: ReadonlySet<string> | undefined,
  folds: ReadonlySet<string>,
): TableEntry<T>[] {
  const shownRows = rowsShown(rows, shown)
  const fold = (part: readonly TableRow<T>[]) => foldList(part, row => row.id, shownRows, folds)
  if (!group) return fold(rows)
  const labels = new Map<string, ReactNode>()
  const keyOf = (row: TableRow<T>) => {
    const found = group(row)
    if (found && !labels.has(found.key)) labels.set(found.key, found.label)
    return found?.key
  }
  return groupRows(rows, keyOf).flatMap(({key, rows: part}): TableEntry<T>[] =>
    key === undefined ? fold(part) : [{type: 'group', key, label: labels.get(key), rows: part}, ...fold(part)],
  )
}

/**
 * An entry's React key: rows, folds and group headings each in their own namespace, so no row's ID (`group:merge`) can
 * be another entry's key.
 */
const entryKeys: Record<TableEntry<unknown>['type'], (key: string) => string> = {
  item: id => `row:${id}`,
  fold: key => `fold:${key}`,
  group: key => `group:${key}`,
}

/** The table's columns as assistive technology counts them: its own, and the Change column when it has one. */
const columnCount = (columns: readonly unknown[], statusColumn: boolean) => columns.length + Number(statusColumn)

/**
 * The rows a striped table draws on the stripe's surface: every other item row in the order drawn, the second first,
 * counted among item rows alone (not a group's heading or a fold), so the pattern holds in any sort.
 */
function stripedRows<T>(entries: readonly TableEntry<T>[]): Set<string> {
  const striped = new Set<string>()
  let index = 0
  for (const entry of entries) {
    if (entry.type !== 'item') continue
    if (index % 2 === 1) striped.add(entry.item.id)
    index += 1
  }
  return striped
}

/** The sort mark after a sortable heading: both ways unsorted, else the direction, in a box that never changes size. */
function SortMark({direction}: {direction: 'ascending' | 'descending' | undefined}) {
  return (
    <svg className="pk-table-sort-mark" viewBox="0 0 8 12" aria-hidden="true" data-direction={direction ?? 'none'}>
      {direction !== 'descending' && <path d="M1 5 4 2l3 3" />}
      {direction !== 'ascending' && <path d="M1 7l3 3 3-3" />}
    </svg>
  )
}

/**
 * A data table: a row per item and a column per property, the first column frozen when it scrolls sideways, every
 * heading a button that sorts by its column. In a comparison each row keeps one place for the whole transition
 * (sorted by After's version, Before's for a removed row), a status column says its change in words, and changed cells
 * are value changes: was and now pills in the diff, tinted by emphasis in the progress modes. An added or removed row
 * is marked as a whole; a row around changed cells stays neutral. Every boundary is one line, which takes the change's
 * hue when the row on either side of it is changed. Rows are selectable units (`data-entity-id`). Pass the sort and
 * `onSortChange` from `useTableProps` to keep it in the host's controls (`tableSortControls`), or leave them out for a
 * table that doesn't sort.
 */
export function DataTable<T>({
  label,
  columns,
  rows,
  comparing = false,
  statusPlacement = 'column',
  diff = false,
  progress = 1,
  rowProgress,
  emphasis,
  tone,
  selectedId = null,
  onSelect,
  sort = null,
  changesFirst = false,
  onSortChange,
  locale,
  frozen = true,
  striped = true,
  headingLines = tableHeadingLines,
  scope,
  noun = 'rows',
  group,
}: DataTableProps<T>) {
  // The table reports a picture of nothing as its baseline, so an empty table says what it draws; its rows and folds
  // report themselves.
  useDrawnPart(nothingDrawn)
  const changeHeading = useKitMessage('table.change-heading')
  // Where nothing can be selected, row headings are text, not buttons; sorting stays.
  const selectable = useSelectable()
  const ordered = useMemo(
    () => sortTableRows(rows, columns, sort, {changesFirst: comparing && changesFirst, locale}),
    [rows, columns, sort, comparing, changesFirst, locale],
  )
  const {folds, expand, collapse} = useFoldState(scope)
  const entries = useMemo(() => tableEntries(ordered, group, scope?.shown, folds), [ordered, group, scope, folds])
  const stripes = useMemo(() => (striped ? stripedRows(entries) : new Set<string>()), [striped, entries])
  // A lone row kept between two shown ones is drawn, and so is a shown row's every alias, so the host doesn't count
  // them hidden.
  const kept = useMemo(() => {
    if (!scope) return []
    const listed = entries.filter((entry): entry is Folded<TableRow<T>> => entry.type !== 'group')
    return drawnBeyondScope(listed, scope.shown)
  }, [entries, scope])
  useScopeKept(scope, kept)
  // A comparison says each row's change in the Change column, or at the end of the row's heading.
  const statusColumn = comparing && statusPlacement === 'column'
  const headingStatus = comparing && statusPlacement === 'heading'
  const template = tableTracks(columns, statusColumn)
  // The last column reaches the frame's right edge when no Change column or spare track follows it.
  const framed = reachesFrameEnd(columns, statusColumn)
  // A first column that fits its content wraps past its widest, as the other fitted columns do.
  const fitsFirst = firstColumnFits(columns)
  // Columns that share one width keep it however narrow the frame.
  const table = useRef<HTMLDivElement>(null)
  const equal = useMemo(() => equalColumns(columns), [columns])
  useEqualColumns(table, equal, entries)
  // Its rows laid out again at the columns' new widths, in WebKit too, before anything reads them.
  useSubgridRelayout(table, entries)
  const sorted = sort && columns.some(column => column.id === sort.column && isSortable(column)) ? sort : null
  // In a still image a heading is its text (`Interactive`): nothing can sort the table there, so no button and no sort
  // mark.
  const sorts = onSortChange !== undefined
  return (
    <div className="pk-table-frame">
      <div className="pk-table-scroll">
        <div
          ref={table}
          role="table"
          aria-label={label}
          className="pk-table"
          {...surfaceMark('table')}
          data-frozen={frozen ? '' : undefined}
          data-striped={striped ? '' : undefined}
          style={{gridTemplateColumns: template}}
        >
          <div role="row" className="pk-table-row pk-table-head">
            {columns.map((column, index) => {
              const direction = sorted?.column === column.id ? sorted.direction : undefined
              const align = column.align ?? (column.sort === 'number' ? 'end' : 'start')
              const heading = (
                <LineLimitedText
                  className="pk-table-text"
                  label
                  text={column.label}
                  lines={column.headingLines === undefined ? headingLines : column.headingLines}
                />
              )
              return (
                <div
                  key={column.id}
                  role="columnheader"
                  className="pk-table-cell pk-table-heading"
                  data-align={align}
                  aria-sort={direction}
                  {...columnMarks(column, index, framed && index === columns.length - 1)}
                >
                  {sorts && isSortable(column) ? (
                    <Interactive still={heading}>
                      <button
                        type="button"
                        className="pk-table-sort"
                        onClick={() => onSortChange(nextSort(sorted, column))}
                        data-projections-control=""
                      >
                        {heading}
                        <SortMark direction={direction} />
                      </button>
                    </Interactive>
                  ) : (
                    heading
                  )}
                </div>
              )
            })}
            {statusColumn && (
              <div role="columnheader" className="pk-table-cell pk-table-heading pk-table-status">
                <span className="pk-table-text pk-label">{changeHeading}</span>
              </div>
            )}
          </div>
          {entries.map(entry => {
            if (entry.type === 'group') {
              const presence = groupPresence(entry.rows, row => rowPresence(row, rowProgress ? rowProgress(row) : progress, diff))
              return (
                <GroupHeading
                  key={entryKeys.group(entry.key)}
                  label={entry.label}
                  span={columnCount(columns, statusColumn)}
                  presence={presence}
                />
              )
            }
            if (entry.type === 'fold') {
              return (
                <div key={entryKeys.fold(entry.key)} role="row" className="pk-table-row pk-table-fold">
                  <div role="cell" className="pk-table-fold-cell">
                    <Fold
                      count={entry.items.length}
                      noun={noun}
                      open={entry.open}
                      onToggle={() => (entry.open ? collapse : expand)(entry.key)}
                    />
                  </div>
                </div>
              )
            }
            return (
              <Row
                key={entryKeys.item(entry.item.id)}
                row={entry.item}
                columns={columns}
                statusColumn={statusColumn}
                headingStatus={headingStatus}
                framed={framed}
                fitsFirst={fitsFirst}
                diff={diff}
                progress={rowProgress ? rowProgress(entry.item) : progress}
                emphasis={emphasis ? emphasis(entry.item) : 0}
                tone={tone}
                selected={selectedId === entry.item.id}
                onSelect={selectable ? onSelect : undefined}
                locale={locale}
                striped={striped}
                stripe={stripes.has(entry.item.id)}
              />
            )
          })}
        </div>
      </div>
    </div>
  )
}

/**
 * A group's heading row (`DataTable`'s `group`): one cell across the table, a quiet band that names the group once, its
 * words in view when the table scrolls sideways, and across every column (`span`) for assistive technology too. It is
 * no item and holds no change mark of its own, and is drawn once as a band (`drawn`). It is as present as its most
 * present row (`presence`, `rowPresence`): a group whose rows all enter or all leave fades with them, keeping its slot,
 * and while they are all absent it is too, out of the accessibility tree and not drawn.
 */
function GroupHeading({label, span, presence}: {label: ReactNode; span: number; presence: number}) {
  const absent = absentAt(presence)
  // A band drawn once, which says no change of its own (`drawn`), while any of its rows is drawn.
  useDrawnItem(false, !absent)
  return (
    <div
      role="row"
      className="pk-table-row pk-table-group"
      {...surfaceMark('band')}
      {...(absent ? {inert: true, 'aria-hidden': true} : {})}
      {...(presence < 1 ? {style: {opacity: Math.max(0, presence)}} : {})}
    >
      <div role="rowheader" aria-colspan={span} className="pk-table-group-cell">
        <span className="pk-table-group-label pk-label pk-type-label">{label}</span>
      </div>
    </div>
  )
}

/** What `useTableProps` reads from a kit renderer's props. */
export interface TablePropsSource {
  /** Whether this is a comparison (`RendererProps.comparing`). */
  comparing: boolean
  /** Whether the host shows the comparison in diff mode (`RendererProps.diff`). */
  diff: boolean
  /** The frame's progress, 0 (Before) to 1 (After) (`RendererProps.progress`). */
  progress: number
  /** A row's change emphasis (`RendererProps.emphasis`). */
  emphasis: (row: TableRow<unknown> & {id?: string}) => number
  /** The host's selection (`RendererProps.selectedId`). */
  selectedId: string | null
  /** Selects an item (`RendererProps.onSelect`). */
  onSelect: (id: string | null) => void
  /** BCP 47 locale for numbers and comparing strings (`RendererProps.locale`). */
  locale: string
  /** The declared controls' values, the sort among them (`RendererProps.controls`). */
  controls: Record<string, ControlValue>
  /** Sets a control from the content, as a heading does the sort (`RendererProps.setControl`). */
  setControl: (id: string, value: ControlValue) => void
  /** The Changes scope, which the table folds by (`RendererProps.scope`). */
  scope?: ChangesScope | undefined
  /** The comparison's steps (`RendererProps.schedule`): each row changes in its own. */
  schedule?: readonly ScheduledStep[] | undefined
}

/**
 * A `DataTable`'s props from a kit renderer's (`RendererProps`): the comparison, mode, progress (each row's through its
 * own step of the comparison's `schedule`), emphasis, selection, locale and Changes scope, and the sort held in the controls `tableSortControls` declares under `id` (`sort` by default), which a
 * heading's activation sets through the host, so the host remembers it, shows it in its settings and lets agents read
 * and set it. Spread them: `<DataTable {...useTableProps(props)} label columns rows />`.
 */
export function useTableProps(props: TablePropsSource, id = 'sort') {
  // Parsed once per value, so the table's order isn't sorted again on every frame of a transition.
  const [sortValue, firstValue] = [props.controls[id], props.controls[`${id}ChangesFirst`]]
  const {sort, changesFirst} = useMemo(
    () => tableSortOf({[id]: sortValue, [`${id}ChangesFirst`]: firstValue} as Record<string, ControlValue>, id),
    [id, sortValue, firstValue],
  )
  const {setControl, emphasis, onSelect, schedule, progress} = props
  const onSortChange = useCallback((next: Exclude<TableSort, null>) => setControl(id, tableSortValue(next)), [setControl, id])
  // Each row switches versions in its own step, so nothing changes while the host holds between steps. A row no step
  // changes shows Before until the end and After there, as the revisions are.
  const stepOf = useMemo(() => {
    const steps = new Map<string, ScheduledStep>()
    for (const step of schedule ?? []) for (const changed of [...step.entities, ...step.relationships]) steps.set(changed, step)
    return steps
  }, [schedule])
  const rowProgress = useMemo(() => {
    if (schedule === undefined || schedule.length === 0) return undefined
    const t = unitProgress(progress)
    return (row: TableRow<unknown>) => {
      const step = stepOf.get(row.id)
      if (step) return stepProgress(step, t)
      return t < 1 ? 0 : 1
    }
  }, [schedule, stepOf, progress])
  return {
    ...(rowProgress ? {rowProgress} : {}),
    comparing: props.comparing,
    diff: props.diff,
    progress: props.progress,
    emphasis,
    selectedId: props.selectedId,
    onSelect: onSelect as (id: string) => void,
    locale: props.locale,
    sort,
    changesFirst,
    onSortChange,
    scope: props.scope,
  }
}
