/* eslint-disable logical/inline-styles -- layout coordinates: the database layout places each card, and each row in it, at computed pixel positions. */
import type {CSSProperties, MouseEvent, ReactNode} from 'react'
import type {Entity} from '@githubnext/projections-schemas'
import {changedValue, identifier, type EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import {
  changeMark,
  classifyChange,
  describeChange,
  isAnnounced,
  isChanged,
  isDrawn,
  isFold,
  isMassFold,
} from '@githubnext/projections-renderer-kit'
import {
  ChangeStatus,
  Icon,
  StatusNotice,
  ValueChange,
  type RendererProps,
  useSelectControl,
  useSelectable,
  Interactive,
} from '@githubnext/projections-renderer-kit/react'
import {Breakable, RowText} from './measure.js'
import {textMetrics} from './text.js'
import type {ChangeLine} from './change-lines.js'
import {baseType, columnType, declaredType, typeFont} from './types.js'
import type {FrameColumn, SchemaFrame} from './frame.js'
import {ChangeLines, describeColumn, GlyphStatus, oneLine, type Wrap} from './row-parts.js'
import {placeAttributes, rowPlaces, runAttributes, type RowPlace} from './row-edges.js'
import {presentsChange} from './drawn.js'
import {FoldIcon, isOpenFold, useFoldAttributes} from './mass-folds.js'
import {pixelTolerance} from './constants.js'
import {placingAliases} from './placing.js'

/** What every row of one card is drawn with. */
interface Card {
  props: RendererProps
  diff: boolean
  wrap: Wrap
  /** The card's own change. */
  change: EntityChange<Entity>
  /** Rows of a wholly added or removed table share its status rather than repeating it; the diff marks every row. */
  survives: boolean
  rowBadges: boolean
  /** The top of the card's first key row. */
  firstKey: number
  /** `pk-diff-text` in the diff, so text takes the diff's colours. */
  text: string
  /** Each row's place in the card (`rowPlaces`). */
  places: Map<string, RowPlace>
}

const select = (props: RendererProps, id: string) => (event: MouseEvent) => {
  event.stopPropagation()
  props.onSelect(id)
}

/**
 * A row's change mark in the diff: tinted as a region in a card of both revisions (a wholly added or removed
 * card is tinted itself), and as tall as its change lines.
 */
function mark(card: Card, row: EntityChange<Entity>, lines: readonly ChangeLine[] | undefined, rowEmphasis: number) {
  const {diff, survives} = card
  const place = placeAttributes(card.places.get(row.id))
  return diff
    ? {
        attributes: {...changeMark(row), ...place, ...(survives && isChanged(row) ? runAttributes(card.places.get(row.id)) : {})},
        className: `${survives && isChanged(row) ? ' pk-region pk-region-run' : ''}${lines ? ' database-spanning' : ''}`,
        style: {'--emphasis': rowEmphasis} as CSSProperties,
      }
    : {attributes: place, className: '', style: {}}
}

/** A row's own slot, then its change lines, each in its slot. */
function content(
  {wrap}: Card,
  inner: ReactNode,
  lines: readonly ChangeLine[] | undefined,
  shown: readonly string[],
  slots: readonly number[] | undefined,
) {
  return lines ? (
    <>
      <span className="database-slot">{inner}</span>
      <ChangeLines lines={lines} shows={value => shown.includes(value)} slots={slots?.slice(1) ?? []} wrap={wrap} />
    </>
  ) : (
    inner
  )
}

/** A row with change lines lays its slots out at the heights the layout gave them. */
const grid = (slots: readonly number[] | undefined, lines: readonly ChangeLine[] | undefined): CSSProperties =>
  // The row's own slot takes what its top border leaves; each change line its own height.
  lines && slots ? {gridTemplateRows: ['minmax(0, 1fr)', ...slots.slice(1).map(slot => `${slot}px`)].join(' ')} : {}

/**
 * The emphasis an enum value's change mark takes: the diff marks it in its own step; a pane that badges rows marks it in
 * its enum's step, as its card's badge is; otherwise it is unmarked.
 */
function valueEmphasisOf({props, diff, rowBadges, change}: Card, column: FrameColumn['change']): number {
  if (diff) return props.emphasis(column)
  return rowBadges ? props.emphasis(column, change.id) : 0
}

/** An enum's value: a row of its card, added or removed with the enum's own change. */
function ValueRow({card, row}: {card: Card; row: FrameColumn}) {
  const {props, diff, change, wrap, text} = card
  const {change: column, entity: version, top, height, opacity} = row
  const fits = oneLine(row.slots?.[0] ?? height)
  const valueEmphasis = valueEmphasisOf(card, column)
  const marked = mark(card, column, undefined, valueEmphasis)
  // Where nothing can be selected (a read-only view, a still image), it is only the value, with no click to take.
  const selectable = useSelectable()
  return (
    // A row is a click target as wide as the card; the keyboard reaches its card's or its own button.
    <div
      role="presentation"
      {...(selectable ? {onClick: select(props, change.id)} : {})}
      className={`database-column database-row database-value${marked.className}`}
      style={{top, height, opacity, ...marked.style}}
      {...marked.attributes}
      {...(diff && ['added', 'removed'].includes(classifyChange(column)) ? changedValue : {})}
    >
      <span className="database-key" />
      <RowText fits={fits}>
        <code className={`database-value-name pk-label${text}`} {...identifier}>
          <Breakable lines={wrap('value', version.label, fits)} text={version.label} />
        </code>
      </RowText>
      <GlyphStatus change={column} emphasis={valueEmphasis} comparing={props.comparing} />
    </div>
  )
}

/** A key or index of the table: its kind marker, the columns it covers and its own name, whole. */
function KeyRow({card, row, keyRow}: {card: Card; row: FrameColumn; keyRow: NonNullable<FrameColumn['key']>}) {
  const selectControl = useSelectControl()
  const {props, rowBadges, firstKey, wrap, text} = card
  const {change: column, top, height, opacity, lines, slots} = row
  const fits = oneLine(slots?.[0] ?? height)
  const emphasis = props.emphasis(column)
  const selected = props.selectedId === column.id
  const marked = mark(card, column, lines, emphasis)
  const title = keyRow.name ? `${keyRow.text} (${keyRow.name})` : keyRow.text
  const classes = `database-column database-row database-keyrow pk-part${top === firstKey ? ' first' : ''}${selected ? ' selected' : ''}`
  return (
    <div
      role="presentation"
      data-entity-id={column.id}
      {...placingAliases(props.model, card.change.id, column.id)}
      onClick={select(props, column.id)}
      className={`${classes}${marked.className}`}
      style={{top, height, opacity, ...marked.style, ...grid(slots, lines)}}
      {...marked.attributes}
    >
      {content(
        card,
        <>
          <span className="database-key" title={keyRow.title}>
            <span className="pk-label" aria-hidden="true">
              {keyRow.marker}
            </span>
            <span className="sr-only">{keyRow.title}</span>
          </span>
          {/* Data whole, never truncated: the columns and the name wrap, and the row is laid out tall enough for them. */}
          <RowText fits={fits}>
            <button type="button" className={`entity-link${text}`} {...selectControl(selected)} title={title} {...identifier}>
              <span className="pk-label">
                <Breakable lines={wrap('key', keyRow.text, fits)} text={keyRow.text} />
              </span>
            </button>
            {keyRow.name && (
              <code className={`pk-label${text}`} {...identifier}>
                <Breakable lines={wrap('key', keyRow.name, fits)} text={keyRow.name} />
              </code>
            )}
          </RowText>
          <GlyphStatus change={column} emphasis={rowBadges ? emphasis : 0} comparing={props.comparing} />
          {!rowBadges && isAnnounced(emphasis) && isChanged(column) && <span className="sr-only">{describeChange(column)}</span>}
        </>,
        lines,
        [keyRow.text, ...(keyRow.name ? [keyRow.name] : [])],
        slots,
      )}
    </div>
  )
}

/** A column's key marker: the single-column key or foreign-key constraint it stands for, selectable, with its own status. */
function Marker({
  card,
  marker,
  tint,
  emphasis,
  part = false,
}: {
  card: Card
  marker: FrameColumn['marker']
  tint: number
  emphasis: number
  /** The key's change is its column's: drawn as a part of the row's change, in its text color, not a change of its own. */
  part?: boolean
}) {
  const {props} = card
  const markerChange = marker?.change
  const changed = isDrawn(tint) ? classifyChange(markerChange!) : undefined
  return (
    <span
      className={`database-key${marker?.key ? ' database-marker' : ''}${part && changed ? ' database-marker-part' : ''}${marker?.key && props.selectedId === marker.key ? ' selected' : ''}`}
      title={marker?.title}
      {...(marker?.key
        ? {'data-entity-id': marker.key, ...placingAliases(props.model, card.change.id, marker.key), onClick: select(props, marker.key)}
        : {})}
      data-change={part ? undefined : changed}
      style={{'--emphasis': tint} as CSSProperties}
    >
      {marker && (
        <>
          <span aria-hidden="true">{marker.label}</span>
          <span className="sr-only">
            {marker.title}
            {isAnnounced(emphasis) ? `, ${describeChange(markerChange!)}` : ''}
          </span>
        </>
      )}
    </span>
  )
}

/**
 * A fold's control: its icon and what it folds, a button that opens or closes it. In a still image (`Interactive`),
 * only what it folds, as text in the button's place, the icon's room given to the text: nothing opens it there.
 */
function FoldButton({
  open,
  title,
  onClick,
  children,
}: {
  open: boolean
  title: string
  onClick: (event: MouseEvent) => void
  children: ReactNode
}) {
  return (
    <Interactive
      still={
        <span className="database-fold-button" data-still="">
          {children}
        </span>
      }
    >
      <button
        type="button"
        className="database-fold-button"
        aria-expanded={open}
        title={title}
        onClick={onClick}
        data-projections-control=""
      >
        <FoldIcon open={open} />
        {children}
      </button>
    </Interactive>
  )
}

/**
 * The columns the Changes scope leaves out of a shown table, folded into one row: a button that opens them in place (the
 * table grows to hold them, and the schema lays out again around it). Once open, the row stays below them as "Hide 7
 * unchanged columns", which folds them again.
 */
function FoldRow({card, row}: {card: Card; row: FrameColumn}) {
  const {change: fold, entity: version, top, height, opacity} = row
  const label = version.label
  const open = version.data?.open === true
  return (
    <div
      className="database-row database-fold"
      style={{top, height, opacity}}
      data-fold={open ? 'open' : 'closed'}
      {...placeAttributes(card.places.get(fold.id))}
    >
      <FoldButton
        open={open}
        onClick={event => {
          event.stopPropagation()
          // After the click is handled: the new layout replaces this button, and the shell would read a click on a
          // detached element as one on the table.
          setTimeout(() => (open ? card.props.scope?.collapse([fold.id]) : card.props.scope?.expand([fold.id])))
        }}
        title={open ? label : `Show ${label[0]!.toLowerCase()}${label.slice(1)}`}
      >
        <span>{label}</span>
      </FoldButton>
    </div>
  )
}

/**
 * Rows of a table that stays, removed (or added) together, folded into one row in their style (`useMassFolds`):
 * "14 columns removed", a button that opens them in place; open, "Hide 14 removed columns" below them, which folds
 * them again. Closed, it presents them to the host.
 */
function MassFoldRow({card, row}: {card: Card; row: FrameColumn}) {
  const {props, rowBadges} = card
  const {change: fold, entity: version, top, height, opacity} = row
  const open = isOpenFold(version)
  const emphasis = props.emphasis(fold)
  const marked = mark(card, fold, undefined, emphasis)
  return (
    // As wide as the card, the whole row opens or closes the fold, as its button does.
    <div
      role="presentation"
      onClick={select(props, fold.id)}
      data-entity-id={fold.id}
      {...useFoldAttributes(version)}
      className={`database-column database-row database-mass-fold-row${props.selectedId === fold.id ? ' selected' : ''}${marked.className}`}
      style={{top, height, opacity, ...marked.style}}
      {...marked.attributes}
    >
      <FoldButton open={open} title={open ? version.label : `Show ${version.label}`} onClick={select(props, fold.id)}>
        <span className="pk-label">{version.label}</span>
      </FoldButton>
      <GlyphStatus change={fold} emphasis={rowBadges ? emphasis : 0} comparing={props.comparing} />
    </div>
  )
}

/** A column: its key marker, then its name and type whole, on one line when the card has room. */
function ColumnRow({card, row}: {card: Card; row: FrameColumn}) {
  const selectControl = useSelectControl()
  const {props, rowBadges, wrap, text} = card
  const {change: column, entity: version, top, height, opacity, marker, lines, slots, roleSource} = row
  const fits = oneLine(slots?.[0] ?? height)
  const selected = props.selectedId === column.id
  const type = columnType(version)
  // A column's key marker is the single-column key or foreign-key constraint it stands for: selectable, with its own status.
  const markerChange = marker?.change
  const markerChanged = markerChange !== undefined && isChanged(markerChange)
  const markerEmphasis = markerChanged ? props.emphasis(markerChange) : 0
  const markerTint = rowBadges ? markerEmphasis : 0
  // A key that arrives or leaves with its column is part of the column's change, which the row's fill shows: marked as a
  // change of its own, it would make the row one holding changes, drawn neutral (the kit never nests change colors), so an
  // added foreign-key column would read as unchanged. It is drawn at the row's text strength instead.
  // Only an arrival or departure: a key modified or renamed beside its column's own change keeps its own mark.
  const withColumn =
    markerChanged &&
    (column.status === 'added' || column.status === 'removed') &&
    markerChange.status === column.status &&
    classifyChange(markerChange) === classifyChange(column)
  // A column that stays while its key changes, or it gains or loses a key role, is modified: the row never claims the
  // key's own arrival or departure (that is the marker's), and its lines say what changed (`Now a foreign key to Order`).
  const keyed = !isChanged(column) && presentsChange(row)
  const shown: EntityChange<Entity> = keyed ? {...column, status: 'modified'} : column
  // In the step of the key that changed: its marker's, else the change that gives or takes the role.
  const keyEmphasis = () => (markerChanged ? markerEmphasis : props.emphasis(shown, roleSource))
  const emphasis = keyed ? keyEmphasis() : props.emphasis(column)
  const marked = mark(card, shown, lines, emphasis)
  const glyph = {change: shown, emphasis: rowBadges ? emphasis : 0}
  return (
    <div
      role="presentation"
      data-entity-id={column.id}
      {...placingAliases(props.model, card.change.id, column.id)}
      onClick={() => props.onSelect(column.id)}
      className={`database-column database-row pk-part${selected ? ' selected' : ''}${marked.className}`}
      style={{top, height, opacity, ...marked.style, ...grid(slots, lines)}}
      {...marked.attributes}
    >
      {content(
        card,
        <>
          <Marker card={card} marker={marker} tint={markerTint} emphasis={markerEmphasis} part={withColumn} />
          {/* Name and type whole: on one line when the card has room, else each wraps and the type goes under the name. */}
          <RowText fits={fits}>
            <button type="button" className={`entity-link${text}`} {...selectControl(selected)} {...identifier}>
              <span className="pk-label">
                <Breakable lines={wrap('column', version.label, fits)} text={version.label} />
              </span>
            </button>
            <code
              className={`pk-label${text}`}
              title={declaredType(version) ? `${type} (${declaredType(version)})` : undefined}
              {...identifier}
            >
              <Breakable lines={wrap('type', type, fits)} text={type} font={typeFont} />
            </code>
          </RowText>
          <GlyphStatus change={glyph.change} emphasis={glyph.emphasis} comparing={props.comparing} />
          {/* A row of a wholly added or removed table shows its table's status; assistive technology still hears its own. */}
          {!rowBadges && isAnnounced(emphasis) && isChanged(shown) && <span className="sr-only">{describeColumn(shown)}</span>}
        </>,
        lines,
        [version.label, baseType(version)],
        slots,
      )}
    </div>
  )
}

/**
 * The subject a card is, as the icon before its name: a table, or a view, which is queried as one (its kind word says
 * which), or an enum, a type.
 */
export function cardIcon(entity: Entity): 'table' | 'symbol' {
  return entity.kind === 'enum' ? 'symbol' : 'table'
}

/** A card's header: its subject icon and its name whole (wrapping where the frame is too narrow), its kind and its status. */
function CardHeader({card, entity, header, status}: {card: Card; entity: Entity; header: number; status: number}) {
  const selectControl = useSelectControl()
  const {props, diff, wrap, change, text} = card
  const headerFits = header <= textMetrics.header + pixelTolerance
  const view = entity.kind === 'view'
  const enumCard = entity.kind === 'enum'
  const renamed = diff && change.before && change.after && change.before.label !== change.after.label ? change.before.label : undefined
  return (
    <header
      role="presentation"
      className={`database-row${headerFits ? '' : ' wrapped'}`}
      // The header's height includes the card's top edge, which it lies inside.
      style={{height: `calc(${header}px - var(--projections-border-width))`, '--database-status-width': `${status}px`} as CSSProperties}
      onClick={() => props.onSelect(change.id)}
    >
      <button
        type="button"
        className={`entity-link${text}`}
        {...selectControl(props.selectedId === change.id)}
        {...(renamed ? {title: `${entity.label} (was ${renamed})`} : {})}
        {...identifier}
      >
        <Icon name={cardIcon(entity)} className="database-header-icon" />
        {renamed ? (
          <ValueChange
            layout={headerFits ? 'inline' : 'stacked'}
            before={<Breakable lines={wrap('type', renamed, headerFits, 'header-pill')} text={renamed} />}
            after={<Breakable lines={wrap('type', entity.label, headerFits, 'header-pill')} text={entity.label} />}
            className="database-change-values"
          />
        ) : (
          <span className="database-name pk-label">
            <Breakable lines={wrap('name', entity.label, headerFits)} text={entity.label} />
          </span>
        )}
      </button>
      {(view || enumCard) && <span className="database-kind pk-label">{view ? 'view' : 'enum'}</span>}
      <ChangeStatus change={change} emphasis={props.emphasis(change)} className={`database-status${status ? '' : ' empty'}`} />
    </header>
  )
}

/**
 * Cards removed (or added) together, folded into one card in their style (`useMassFolds`): its header alone, "48
 * tables removed", a button that opens them in place; open, "Hide 48 removed tables", which folds them again. Closed, it
 * presents them, their rows and their links to the host.
 */
function MassFoldCard({table, props, diff}: {table: SchemaFrame['tables'][number]; props: RendererProps; diff: boolean}) {
  const {change, entity, box, header, status, opacity} = table
  const open = isOpenFold(entity)
  const emphasis = props.emphasis(change)
  return (
    <section
      className={`database-table pk-frame database-mass-fold${props.selectedId === change.id ? ' selected' : ''}`}
      aria-label={entity.label}
      data-entity-id={change.id}
      {...useFoldAttributes(entity)}
      style={{left: box.x, top: box.y, width: box.width, height: box.height, opacity, ...(diff ? {'--emphasis': emphasis} : {})}}
      {...(diff ? changeMark(change) : {})}
    >
      {/* The card is its header: a click anywhere on it opens or closes the fold, as its button does. */}
      <header
        role="presentation"
        onClick={select(props, change.id)}
        className="database-row"
        style={{height: `calc(${header}px - var(--projections-border-width))`, '--database-status-width': `${status}px`} as CSSProperties}
      >
        <FoldButton open={open} title={open ? entity.label : `Show ${entity.label}`} onClick={select(props, change.id)}>
          <span className="database-name pk-label">{entity.label}</span>
        </FoldButton>
        <ChangeStatus change={change} emphasis={emphasis} className={`database-status${status ? '' : ' empty'}`} />
      </header>
    </section>
  )
}

/** What a card is called to assistive technology: a view, an enum, or else a table. */
const cardNouns: Partial<Record<string, string>> = {view: 'View', enum: 'Enum'}
const cardNoun = (entity: Entity) => cardNouns[entity.kind] ?? 'Table'

/** The component that draws a card's row, by what the row is: a fold of rows, a fold, an enum value, a key or a column. */
function tableRow(card: Card, row: FrameColumn) {
  if (isMassFold(row.change.id)) return <MassFoldRow key={row.change.id} card={card} row={row} />
  if (isFold(row.change.id)) return <FoldRow key={row.change.id} card={card} row={row} />
  if (row.kind === 'value') return <ValueRow key={row.change.id} card={card} row={row} />
  if (row.kind === 'key' && row.key) return <KeyRow key={row.change.id} card={card} row={row} keyRow={row.key} />
  return <ColumnRow key={row.change.id} card={card} row={row} />
}
export function Table({table, props, diff, wrap}: {table: SchemaFrame['tables'][number]; props: RendererProps; diff: boolean; wrap: Wrap}) {
  if (isMassFold(table.change.id)) return <MassFoldCard table={table} props={props} diff={diff} />
  return <SchemaCard table={table} props={props} diff={diff} wrap={wrap} />
}

function SchemaCard({table, props, diff, wrap}: {table: SchemaFrame['tables'][number]; props: RendererProps; diff: boolean; wrap: Wrap}) {
  const {change, entity, box, header, status, opacity, columns} = table
  // Rows of a wholly added or removed table share its status rather than repeating it; the diff marks every row.
  const survives = change.before !== undefined && change.after !== undefined
  const card: Card = {
    props,
    diff,
    wrap,
    change,
    survives,
    rowBadges: survives || diff,
    firstKey: Math.min(...columns.filter(row => row.kind === 'key').map(row => row.top)),
    text: diff ? ' pk-diff-text' : '',
    places: rowPlaces(columns),
  }
  const view = entity.kind === 'view'
  const enumCard = entity.kind === 'enum'
  const classes = `database-table pk-frame${view ? ' database-view-card' : ''}${enumCard ? ' database-enum-card' : ''}`
  return (
    <section
      className={`${classes}${props.selectedId === change.id ? ' selected' : ''}`}
      aria-label={`${cardNoun(entity)} ${entity.label}`}
      data-entity-id={change.id}
      style={{
        left: box.x,
        top: box.y,
        width: box.width,
        height: box.height,
        opacity,
        ...(diff ? {'--emphasis': props.emphasis(change)} : {}),
      }}
      {...(diff ? changeMark(change) : {})}
    >
      {/* The name is data, shown whole: the card is sized for it, and where the frame is too narrow it wraps, with the kind and status under it. */}
      <CardHeader card={card} entity={entity} header={header} status={status} />
      {columns.map(row => tableRow(card, row))}
      {!columns.length && (
        <div className="database-empty" style={{top: header}}>
          <StatusNotice className="database-empty-note">{enumCard ? 'No values at this point.' : 'No columns at this point.'}</StatusNotice>
        </div>
      )}
    </section>
  )
}
