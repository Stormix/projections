// A grid over two axes (a matrix's runs by OS and compiler, flags by environment): headings on each axis once, and in
// each cell only what its headings don't say, by default a mark that one exists there.
import {isValidElement, type ReactNode} from 'react'
import {declaredFont, identifier as identifierAttributes} from '@githubnext/projections-renderer-sdk/presentation'
import {paneChange, statusMessageIds, type ChangeClassification} from '../emphasis.js'
import {useKitMessage, useKitMessages} from './messages.js'
import {memberMark} from './changed-value.js'
import {useHeldPane, useSelectable} from './shell/frame.js'
import {useDrawnPart} from './drawn-report.js'
import {useSelectControl} from './select-control.js'
import type {TextFont} from './type.js'
import {BreakableText} from './breakable.js'
import {LineLimitedText} from './line-limit.js'
import {declaredFontOf} from './value-font.js'
import {tableHeadingLines} from '../constants/react.js'

/** Whether an axis sets its values as code: its `font`, or the older `code`. */
const codeAxis = (axis: MatrixAxis | undefined) => (axis?.font ?? (axis?.code ? 'code' : 'text')) === 'code'
/** The marks of an axis's values: an identifier's for code, and the font the renderer declared (`declaredFont`), if any. */
const axisMarks = (axis: MatrixAxis | undefined) => ({
  ...(codeAxis(axis) ? identifierAttributes : {}),
  ...declaredFont(declaredFontOf(axis?.font, axis?.code ?? false)),
})

/** One value along a `MatrixGrid` axis. */
export interface MatrixValue {
  /** Stable key: unique along its axis. */
  key: string
  /** What the heading says; the key when left out. */
  label?: ReactNode
  /** The value's own change: it arrives or leaves along with its row or column. */
  change?: ChangeClassification | undefined
  /**
   * A column's heading's most lines, over the grid's (`MatrixGrid`'s `headingLines`); `null` for no limit. Read of the
   * values headings run across, as `DataTableColumn.headingLines` is of a table's columns.
   */
  headingLines?: number | null
  /**
   * The ID of the item the heading names, when it is one (a reach grid's entry point): the heading is marked with it
   * (`data-entity-id`), so the host's filter and annotations find it, and with the grid's `onSelect` it is a unit the
   * host can select, as a cell with an `id` is.
   */
  id?: string | undefined
}

/** One axis of a `MatrixGrid`: its name, in words, and its values. */
export interface MatrixAxis {
  /** What the axis is ("os", "compiler"), in the label role. */
  name: ReactNode
  /** The axis's values, in the order their headings run. */
  values: readonly MatrixValue[]
  /**
   * `text` (the default) for values in words; `code` for values that are code (identifiers, versions), in monospace.
   * Given (or `code`), it is declared (`declaredFont`): the `code-font` check takes the values at their word.
   */
  font?: TextFont
  /** The older spelling of `font: 'code'`, kept for renderers written before `font`. */
  code?: boolean
}

/** What one cell holds: whether something is there, its change, and anything its headings don't say. */
export interface MatrixCell {
  /** What tells the cell apart beyond its headings; a mark is drawn when there is nothing to show. */
  content?: ReactNode
  /** The cell's own change: it arrives or leaves while its row and column stay. */
  change?: ChangeClassification | undefined
  /** The cell's whole name, for a pointer and assistive technology (its headings needn't repeat it on screen). */
  title?: string
  /**
   * The ID of the item the cell draws, when it is one (a matrix run that is an entity of its own): the cell is marked
   * with it (`data-entity-id`), so the host's filter and annotations find it and the diff checks see its change drawn,
   * and with the grid's `onSelect` it is a unit the host can select.
   */
  id?: string | undefined
}

/**
 * Whether a cell has content to show: anything React draws, so not nothing, a boolean, an empty string or a list of
 * those (an empty `.map()`). A `0` shows.
 */
const shows = (content: unknown): boolean =>
  Array.isArray(content) ? content.some(shows) : content !== undefined && content !== null && typeof content !== 'boolean' && content !== ''

/** Whether a cell's content is one label of the renderer's own (an element with the class `pk-label`) and nothing else. */
const labelOnly = (content: unknown): boolean =>
  isValidElement<{className?: unknown}>(content) &&
  typeof content.props.className === 'string' &&
  content.props.className.split(/\s+/u).includes('pk-label')

const change = (value: ChangeClassification | undefined) => (value !== undefined && value !== 'unchanged' ? {'data-change': value} : {})

/** A change worth saying: anything but unchanged. */
const said = (value: ChangeClassification | undefined): value is Exclude<ChangeClassification, 'unchanged'> =>
  value !== undefined && value !== 'unchanged'

/**
 * How a cell or heading that draws an item (`id`) presents it: with `onSelect`, a unit the host selects, a button
 * where anything can be selected. Its caller marks it with its ID (`data-entity-id`), so the host's filter and
 * annotations find it whether or not it can be selected.
 */
function unitOf(
  id: string | undefined,
  onSelect: ((id: string) => void) | undefined,
  selectedId: string | null | undefined,
  selectable: boolean,
  selectControl: ReturnType<typeof useSelectControl>,
) {
  const unit = id !== undefined && onSelect !== undefined ? {id, onSelect} : undefined
  const button = unit !== undefined && selectable
  const selected = id !== undefined && id === selectedId
  const attributes = {
    ...(unit && selectable ? {type: 'button' as const, onClick: () => unit.onSelect(unit.id)} : {}),
    ...(unit ? {'data-projections-unit': '', ...selectControl(selected)} : {}),
  }
  return {element: button ? ('button' as const) : ('span' as const), selected, attributes}
}

/**
 * A value's heading: its label, marked with its change (a kit change region, its status heard first); a unit the host
 * selects when it names an item (`id`), as a cell that draws one is.
 */
function Heading({
  value,
  axis,
  lines,
  onSelect,
  selectedId,
}: {
  value: MatrixValue
  /** The axis the value is on, whose font it is set in. */
  axis: MatrixAxis | undefined
  lines?: number | null
  onSelect?: ((id: string) => void) | undefined
  selectedId?: string | null | undefined
}) {
  const pane = useHeldPane()
  const shown = paneChange(value.change ?? 'unchanged', pane)
  const word = useKitMessage(statusMessageIds[shown])
  const status = said(shown) && <span className="sr-only">{word}: </span>
  const label = value.label ?? value.key
  const code = codeAxis(axis)
  const marks = axisMarks(axis)
  const {element: Value, selected, attributes} = unitOf(value.id, onSelect, selectedId, useSelectable(), useSelectControl())
  return (
    <Value
      className={['pk-matrix-value', said(shown) && 'pk-region', selected && 'selected'].filter(Boolean).join(' ')}
      {...attributes}
      {...(value.id !== undefined ? {'data-entity-id': value.id} : {})}
      {...change(shown)}
      {...memberMark(shown, pane)}
    >
      {lines !== undefined && typeof label === 'string' ? (
        <span className="pk-matrix-heading" {...marks}>
          {status}
          <LineLimitedText className="pk-diff-text" label text={label} lines={lines}>
            {code ? <BreakableText text={label} /> : label}
          </LineLimitedText>
        </span>
      ) : (
        <span className="pk-label pk-diff-text" {...marks}>
          {status}
          {label}
        </span>
      )}
    </Value>
  )
}

/**
 * What a grid draws (`DrawnSize`): each value along its axes once, a row read with its cells, so a row is a change when
 * its value or any of its cells is, and a column when its value is.
 */
export function matrixDrawn(
  rows: MatrixAxis,
  columns: MatrixAxis | undefined,
  changeOf: (row: string, column: string | undefined) => ChangeClassification | undefined,
): {items: number; changes: number} {
  const cells = columns?.values ?? [undefined]
  const rowChanges = rows.values.filter(row => said(row.change) || cells.some(column => said(changeOf(row.key, column?.key)))).length
  const columnChanges = (columns?.values ?? []).filter(column => said(column.change)).length
  return {items: rows.values.length + (columns?.values.length ?? 0), changes: rowChanges + columnChanges}
}

/**
 * A grid over two axes, as a table: the axes' names in its corner (`os × compiler`), each axis's values once along its
 * edge, and each cell what `cell(row, column)` returns: by default a small mark that something is there, with its whole
 * name (or `present`) as a tooltip and for assistive technology, so a cell never repeats its headings. A cell with nothing (`null`)
 * is vacant, on the kit's hatch. A value, row, column or cell that arrives or leaves is a kit change region, struck
 * through when it leaves, fading with `emphasis` (or the item's around it); a held pane marks only its side's changes
 * (`paneShows`), struck through nowhere. A cell that draws an item of its own carries its `id`, and with `onSelect`
 * is a unit the host selects (`selectedId`). Leave out `columns` for a single list of cells along `rows`: down the
 * side, or with `across`, in one row under the values. `caption` names the grid when several stand together (one per
 * further dimension). Headings across the top wrap onto at most `headingLines` lines.
 */
export function MatrixGrid({
  label,
  rows,
  columns,
  cell,
  caption,
  vacant: vacantSaid,
  present: presentSaid,
  across = false,
  emphasis,
  onSelect,
  selectedId,
  headingLines = tableHeadingLines,
}: {
  /** The grid's accessible name. */
  label: string
  rows: MatrixAxis
  columns?: MatrixAxis
  cell: (row: string, column: string | undefined) => MatrixCell | null
  caption?: ReactNode
  /** What assistive technology hears in a vacant cell. */
  vacant?: string
  /** What assistive technology hears in a marked cell without a `title`. */
  present?: string
  /**
   * With one axis (no `columns`), lays its values across in one row, its name before them and each cell under its
   * value, rather than down the side: two rows however many values, for a few short ones (versions). Long values
   * (runner labels) read better down the side.
   */
  across?: boolean
  emphasis?: number
  /** Selects the item a cell draws (its `id`): such a cell is a unit, a button that reports it. */
  onSelect?: ((id: string) => void) | undefined
  /** The item selected, whose cell is marked selected. */
  selectedId?: string | null | undefined
  /**
   * The most lines a heading across the top wraps onto (`tableHeadingLines`, 3, by default, as a `DataTable`'s), so a
   * long one (`global.rel.tunnels.api.visualstudio.com`) never widens the grid past its frame: past them it ends in an
   * ellipsis, its whole text its tooltip and its accessible name (`LineLimitedText`). Code breaks only where the kit's
   * line-break rule breaks it (`BreakableText`), words between them. `null` for no limit; a value's own `headingLines`
   * overrides it. A heading drawn by a label of the renderer's own (an element) is drawn as it is.
   */
  headingLines?: number | null
}) {
  const style = emphasis === undefined ? undefined : ({'--emphasis': emphasis} as Record<string, number>)
  const pane = useHeldPane()
  const messages = useKitMessages()
  const vacant = vacantSaid ?? messages['matrix.vacant']
  const present = presentSaid ?? messages['matrix.present']
  useDrawnPart(matrixDrawn(rows, columns, (row, column) => cell(row, column)?.change))
  const selectable = useSelectable()
  const selectControl = useSelectControl()
  const body = (row: MatrixValue, column: MatrixValue | undefined) => {
    const given = cell(row.key, column?.key)
    const found = given && {...given, change: paneChange(given.change ?? 'unchanged', pane)}
    if (!found) {
      return (
        <td key={column?.key ?? row.key}>
          <span className="pk-matrix-cell" data-vacant="">
            <span className="sr-only">{vacant}</span>
          </span>
        </td>
      )
    }
    const changed = said(found.change)
    const content = shows(found.content)
    // A cell that draws an item the host can select is a unit; one that can't be selected here is still the item the
    // host's filter and annotations find.
    const {element: Cell, selected, attributes} = unitOf(found.id, onSelect, selectedId, selectable, selectControl)
    return (
      <td key={column?.key ?? row.key}>
        <Cell
          className={['pk-matrix-cell', changed && 'pk-region', selected && 'selected'].filter(Boolean).join(' ')}
          {...attributes}
          data-marked={content ? undefined : ''}
          title={found.title}
          {...(found.id !== undefined ? {'data-entity-id': found.id} : {})}
          {...change(found.change)}
          {...memberMark(found.change, pane)}
        >
          {content && (
            <span className="pk-matrix-content pk-diff-text" data-label-only={labelOnly(found.content) ? '' : undefined}>
              {found.content}
            </span>
          )}
          <span className="sr-only">
            {said(found.change) ? `${messages[statusMessageIds[found.change]]}: ` : ''}
            {found.title ?? (content ? '' : present)}
          </span>
        </Cell>
      </td>
    )
  }
  const line = across && !columns
  return (
    <figure className="pk-matrix" aria-label={label} style={style}>
      {caption !== undefined && caption !== null && <figcaption className="pk-matrix-caption">{caption}</figcaption>}
      <table className="pk-matrix-grid" aria-label={label}>
        <thead>
          <tr>
            <th scope="col" className="pk-matrix-corner pk-type-label">
              {columns ? (
                <>
                  {rows.name} × {columns.name}
                </>
              ) : (
                rows.name
              )}
            </th>
            {(line ? rows : columns)?.values.map(value => (
              <th key={value.key} scope="col">
                <Heading
                  value={value}
                  axis={line ? rows : columns}
                  lines={value.headingLines === undefined ? headingLines : value.headingLines}
                  onSelect={onSelect}
                  selectedId={selectedId}
                />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {line && (
            <tr>
              {/* The row's heading is the grid itself: its name, heard but not shown, as the axis's is above it. */}
              <th scope="row">
                <span className="sr-only">{label}</span>
              </th>
              {rows.values.map(value => body(value, undefined))}
            </tr>
          )}
          {!line &&
            rows.values.map(row => (
              <tr key={row.key}>
                <th scope="row">
                  <Heading value={row} axis={rows} onSelect={onSelect} selectedId={selectedId} />
                </th>
                {columns ? columns.values.map(column => body(row, column)) : body(row, undefined)}
              </tr>
            ))}
        </tbody>
      </table>
    </figure>
  )
}
