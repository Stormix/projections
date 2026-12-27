// One row of a `DataTable`: a selectable unit, its cells in the version the frame shows (both in the diff), its
// changed cells as value changes and, in a comparison, its change in words.
import type {ReactNode} from 'react'
import {declaredFont, identifier as identifierAttributes, stripeAttribute} from '@githubnext/projections-renderer-sdk/presentation'
import {shownSide} from '@githubnext/projections-renderer-sdk/crossover'
import {changeMark} from '../diff/model.js'
import {isChanged} from '../emphasis.js'
import {useDrawnItem} from './drawn-report.js'
import {sameTableValue, sortedVersion, tableValueText, type TableRow, type TableValue} from '../table.js'
import {toneAttributes, type Tone} from '../tone.js'
import {ChangeGlyph, ChangeStatus} from './components.js'
import {aliasesMark} from './aliases-mark.js'
import type {DataTableColumn, TableAlign} from './data-table.js'
import {codeCell, declaredCellFont, wrapping} from './data-table-font.js'
import {absentAt, rowPresence} from './data-table-presence.js'
import {CellChange, CellReserve, ValuePill, columnMarks, plainText, wrapMark} from './data-table-cell.js'

const join = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(' ')

const shown = (value: ReactNode) => value !== undefined && value !== null && value !== false

/**
 * A cell value in words: numbers in the locale; a missing value stays missing, so a value change shows only the other
 * side. An empty string, as a column gives for a field one version lacks, is missing too.
 */
function formatted(value: TableValue, locale: string | undefined): string | undefined {
  if (value === undefined || value === null || value === '' || (typeof value === 'number' && Number.isNaN(value))) return undefined
  if (typeof value === 'number') return value.toLocaleString(locale)
  if (typeof value === 'boolean') return value ? 'yes' : 'no'
  return tableValueText(value)
}

/** Whether a row's cell is a change: only a changed row's are, as an unchanged one may differ within a volatile value's tolerance. */
function cellDiffers<T>(row: TableRow<T>, column: DataTableColumn<T>): boolean {
  return (
    isChanged(row) &&
    row.before !== undefined &&
    row.after !== undefined &&
    (column.changed
      ? column.changed(row.before, row.after)
      : column.value !== undefined && !sameTableValue(column.value(row.before), column.value(row.after)))
  )
}

export function Row<T>({
  row,
  columns,
  statusColumn,
  headingStatus,
  framed,
  fitsFirst,
  diff,
  progress,
  emphasis,
  tone,
  selected,
  onSelect,
  locale,
  striped,
  stripe,
}: {
  row: TableRow<T>
  columns: readonly DataTableColumn<T>[]
  /** The row says its change in the Change column, after its cells (`DataTableProps.statusPlacement`). */
  statusColumn: boolean
  /** The row says its change as an icon at the end of its heading cell (`statusPlacement: 'heading'`). */
  headingStatus: boolean
  /** Its last column reaches the frame's right edge: no Change column or spare track follows it (`tableTracks`). */
  framed: boolean
  /** Its first column fits its content (`firstColumnFits`): its heading cell wraps as a fitted column's cells do. */
  fitsFirst: boolean
  diff: boolean
  progress: number
  emphasis: number
  tone: ((item: T) => Tone) | undefined
  selected: boolean
  onSelect: ((id: string) => void) | undefined
  locale: string | undefined
  /** The table stripes its rows (`DataTableProps.striped`): this row's surface follows its place. */
  striped: boolean
  /** This row falls on a stripe (every other row of a striped table). */
  stripe: boolean
}) {
  const changed = isChanged(row)
  // The diff marks every change, its hue following emphasis; the progress modes mark one only while it is emphasized.
  const marked = changed && (diff || emphasis > 0)
  const side = shownSide(row, progress)
  const item = diff ? sortedVersion(row) : (row[side] ?? sortedVersion(row))
  // An entering or leaving row keeps its slot, fading in or out with its step.
  const presence = rowPresence(row, progress, diff)
  // A row absent from the revision shown (wholly faded out) isn't drawn.
  useDrawnItem(changed, presence > 0)
  const struck = marked && row.status === 'removed'
  // A row in a change's hue keeps the raised surface under its tint, so a stripe never shows through a change's fill; one
  // drawn neutral around its changed cells, or whose tint is off (no emphasis), is striped as any other.
  const hued = marked && emphasis > 0 && !columns.some(column => cellDiffers(row, column))
  const onStripe = stripe && !hued
  const style = {'--emphasis': emphasis, ...(presence < 1 ? {opacity: Math.max(0, presence)} : {})}
  // A row absent from the revision shown keeps its slot but is out of the tab order and the accessibility tree.
  const absent = absentAt(presence)
  return (
    <div
      role="row"
      className={join('pk-table-row', marked && 'pk-region', selected && 'selected')}
      data-entity-id={row.id}
      {...aliasesMark(row.aliases)}
      data-projections-unit=""
      {...(striped ? {[stripeAttribute]: ''} : {})}
      {...(onStripe ? {'data-stripe': ''} : {})}
      {...(marked ? changeMark(row) : {})}
      {...(absent ? {inert: true, 'aria-hidden': true} : {})}
      style={style}
    >
      {columns.map((column, index) => {
        // A code column's font is the font of the element its text is trimmed to the capitals of (the cell's text, a
        // pill's label), so the capitals it centres are the ones drawn.
        const code = codeCell(column, item)
        const identifier = code ? identifierAttributes : {}
        // Each version's content, rendered once for the cell: what it is, what it shows and what it reserves read it.
        const rendered = new Map<T, ReactNode>()
        const read = (version: T): ReactNode => {
          if (!rendered.has(version)) {
            rendered.set(version, column.render ? column.render(version) : formatted(column.value?.(version), locale))
          }
          return rendered.get(version)
        }
        // A cell's own text is a label, centred on its capitals with whole line heights (table.css): its value, or the
        // plain text, `BreakableText` or nothing its column's `render` returns for every version (`plainText`). Rendered content (a `ValueList`, a
        // link) keeps its own lines, which a label would set with none.
        const textLabel =
          column.render === undefined || [row.before, row.after].every(version => version === undefined || plainText(read(version)))
        // Each version in its own tone, so a cell's reserved width holds when the tone changes with the version.
        // Shown as plain text, a pill or a reserve, it wraps as a changed value does (`wrapping`); in the diff,
        // `ValueChange` breaks it itself.
        const toned = (version: T, wraps = false) => {
          const content = wraps ? wrapping(column, read(version)) : read(version)
          const attributes = toneAttributes(tone?.(version))
          return attributes['data-projections-tone'] && shown(content) ? <span {...attributes}>{content}</span> : content
        }
        // A version as a pill in its side's hue, in its own font.
        const pill = (version: T, at: 'before' | 'after', room = false) => (
          <ValuePill at={at} code={codeCell(column, version)} room={room}>
            {toned(version, true)}
          </ValuePill>
        )
        const differs = cellDiffers(row, column)
        let content: ReactNode
        if (differs && diff) {
          content = <CellChange row={row} column={column} toned={toned} />
        } else if (differs && emphasis > 0)
        // The version shown, as a pill in its side's hue while the change is emphasized; at the endpoints, plain text
        // exactly as an unchanged cell draws it.
        {
          content = pill(item, side)
        } else {
          content = (
            <span className={join('pk-table-text', textLabel && 'pk-label', struck && 'pk-diff-text')} {...identifier}>
              {toned(item, true)}
            </span>
          )
        }
        // Outside the diff a cell shows one version at a time; the other is laid out under it, unseen, so the column
        // keeps one width for the whole transition and nothing moves when the value switches. Every cell has the same
        // structure, changed or not. Each version is in its own font, and a changed cell also reserves both as the pills
        // emphasis draws them, so a value that wraps keeps the row's height whether or not it is marked.
        if (!diff) {
          const other = (side === 'before' ? row.after : row.before) ?? item
          // A version with no value reserves nothing: an empty label isn't trimmed to capitals it lacks, so it would
          // stand taller than the text and make its row taller, off the whole pixels its pills are centred on.
          const has = (version: T) => {
            const value = read(version)
            return shown(value) && value !== ''
          }
          content = (
            <CellReserve
              shown={content}
              other={has(other) ? toned(other, true) : undefined}
              otherCode={codeCell(column, other)}
              label={textLabel}
              pills={
                differs
                  ? [
                      has(item) ? pill(item, side, true) : undefined,
                      has(other) ? pill(other, side === 'before' ? 'after' : 'before', true) : undefined,
                    ]
                  : undefined
              }
            />
          )
        }
        const align = column.align ?? (column.sort === 'number' ? 'end' : 'start')
        // A font the column gives is declared (`declaredFont`): the `code-font` check takes its cells at their word.
        const marks = {
          ...wrapMark(column),
          ...columnMarks(column, index, framed && index === columns.length - 1),
          ...declaredFont(declaredCellFont(column, row)),
        }
        if (index === 0) {
          return (
            <HeadingCell
              key={column.id}
              row={row}
              align={align}
              marks={{...marks, ...(fitsFirst ? {'data-fit': ''} : {})}}
              status={headingStatus}
              emphasis={emphasis}
              selected={selected}
              onSelect={onSelect}
            >
              {content}
            </HeadingCell>
          )
        }
        return (
          <div key={column.id} role="cell" className="pk-table-cell" data-align={align} {...marks}>
            {content}
          </div>
        )
      })}
      {statusColumn && (
        <div role="cell" className="pk-table-cell pk-table-status">
          {/* Centred on whole pixels in a row as tall as its wrapped lines. */}
          <ChangeStatus change={row} emphasis={emphasis} className="pk-pixel-centred" />
        </div>
      )}
    </div>
  )
}

/**
 * A row's heading cell, its first: the button that selects the row (with `onSelect`) around its content and, when the
 * row says its change there (`status`), the change's icon at its end, its room reserved on every row and centred on
 * whole pixels however tall the row, as the Change column's status is.
 */
function HeadingCell<T>({
  row,
  align,
  marks,
  status,
  emphasis,
  selected,
  onSelect,
  children,
}: {
  row: TableRow<T>
  align: TableAlign
  /** The column's marks on its cells: `data-wrap`, `data-fit`, `data-tint`, `data-divider` and its declared font. */
  marks: Record<string, string>
  status: boolean
  emphasis: number
  selected: boolean
  onSelect: ((id: string) => void) | undefined
  children: ReactNode
}) {
  const heading = status ? (
    <>
      {children}
      <ChangeGlyph change={row} emphasis={emphasis} className="pk-table-glyph pk-pixel-centred" />
    </>
  ) : (
    children
  )
  return (
    <div
      role="rowheader"
      className="pk-table-cell pk-table-first"
      data-align={align}
      {...(status ? {'data-status': 'heading'} : {})}
      {...marks}
    >
      {onSelect ? (
        <button type="button" className="pk-table-select" aria-pressed={selected} onClick={() => onSelect(row.id)}>
          {heading}
        </button>
      ) : (
        heading
      )}
    </div>
  )
}
