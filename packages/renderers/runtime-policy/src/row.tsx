import type {ReactNode} from 'react'
import type {Entity} from '@githubnext/projections-schemas'
import {
  classifyChange,
  describeChange,
  isAnnounced,
  isChanged,
  isDrawn,
  statusIcons,
  statusLine,
  statusParts,
} from '@githubnext/projections-renderer-kit'
import {Icon, ValueChange, useDrawnItem, useSelectControl} from '@githubnext/projections-renderer-kit/react'
import {interpretationIcons, interpretationText, type Item} from './model.js'
import {warnings} from './prose.js'
import {emphasisStyle, markOf, runAttributes, type Frame, type Run} from './frame.js'
import {Prose} from './breaks.js'
import {effectRowCells} from './constants.js'

/**
 * Quiet column headers, for sighted readers; every row names its own parts. The status column's heading is laid out
 * whenever comparing and shows as its rows' statuses do (`status`, the strongest of them): a column whose rows inherit
 * their region's change, or don't change, is never headed, and at the endpoints nothing is.
 */
export function Head({frame, cells, status, as: Tag = 'li'}: {frame: Frame; cells: string[]; status: number; as?: 'div' | 'li'}) {
  const [main, ...rest] = cells
  const columns = cells.length === effectRowCells ? ['effect', 'side'] : ['side']
  return (
    <Tag className="rp-row rp-head" aria-hidden="true">
      {frame.side === 'diff' && <span className="rp-cell rp-sign" />}
      <span className="rp-cell rp-main pk-label">{main}</span>
      {rest.map((cell, index) => (
        <span key={cell} className={`rp-cell rp-${columns[index]} pk-label`}>
          {cell}
        </span>
      ))}
      {frame.comparing && (
        <span className="rp-cell rp-status pk-label">
          <span style={isDrawn(status) ? {opacity: Math.min(1, status)} : {opacity: 0, visibility: 'hidden'}}>Change</span>
        </span>
      )}
    </Tag>
  )
}

/** A sentence-case word lowered to continue a sentence (`New warning` → `new warning`). */
const continuing = (words: string) => words.charAt(0).toLowerCase() + words.slice(1)

/**
 * The status column: a stack of icon-led lines, the change first (`Added`), then one line per interpretation of the
 * comparator's (`New warning`, `Newly covered`), every line on one icon column, with no separators. Laid out on every
 * changed row and hidden until the change is emphasized, so it never moves anything. Assistive technology reads it as
 * one sentence (`Added, new warning, newly covered`). A row that inherits its region's change states it only for
 * assistive technology.
 */
export function Status({item, strength, inherited}: {item: Item; strength: number; inherited: boolean}) {
  // The change's line is one icon and one string (`statusLine`), as every status is.
  const line = statusLine(statusParts(item.row))
  if (!line) return <span className="rp-cell rp-status" />
  if (inherited) {
    return <span className="rp-cell rp-status">{isDrawn(strength) && <span className="sr-only">{describeChange(item.row)}</span>}</span>
  }
  const words = item.interpretations.filter(name => interpretationText[name])
  const shown = isDrawn(strength)
  const sentence = [describeChange(item.row), ...words.map(name => continuing(interpretationText[name]!))].join(', ')
  return (
    <span className="rp-cell rp-status" data-change-footer="">
      <span
        className="rp-status-text"
        style={shown ? {opacity: Math.min(1, strength)} : {opacity: 0, visibility: 'hidden'}}
        aria-hidden="true"
      >
        <span className={`pk-status-part ${line.status}`} data-change-status={line.status}>
          <Icon name={line.icon} className="rp-icon" />
          {line.label}
        </span>
        {words.map(name => (
          <span key={name} className="rp-interpretation">
            {interpretationIcons[name] && <Icon name={interpretationIcons[name]} className="rp-icon" />}
            {interpretationText[name]}
          </span>
        ))}
      </span>
      {isAnnounced(strength) && <span className="sr-only">{sentence}</span>}
    </span>
  )
}

/**
 * The diff's sign column: the change's icon (decision 0044: never a text glyph), and the change in words for assistive
 * technology while no status shows.
 */
export function Sign({item, frame, strength}: {item: Item; frame: Frame; strength: number}) {
  if (frame.side !== 'diff') return null
  const change = classifyChange(item.row)
  return (
    <span className="rp-cell rp-sign">
      {change !== 'unchanged' && <Icon name={statusIcons[change]} variant="bare" />}
      {strength <= 0 && isChanged(item.row) && <span className="sr-only">{describeChange(item.row)}</span>}
    </span>
  )
}

/** The element a warning's text is, by its change: struck through when resolved, inserted when new. */
const warningTags = {removed: 'del', added: 'ins'} as const
/** What a warning is called, by its change. */
const warningLabels = {removed: 'Resolved', added: 'New warning'} as const

/**
 * The warnings that hold for the presented revision. In the diff (`was`, the item's Before), a warning the change
 * brought is marked new, and one it resolved follows, struck through: what changed in the item's findings.
 */
export function Warnings({entity, was}: {entity: Entity; was?: Entity | undefined}) {
  const notes = warnings(entity)
  const before = was ? warnings(was) : undefined
  const resolved = before?.filter(note => !notes.includes(note)) ?? []
  if (!notes.length && !resolved.length) return null
  const warning = (note: string, change: 'added' | 'removed' | undefined) => {
    const Text = change ? warningTags[change] : 'span'
    return (
      <span key={`${change ?? ''}:${note}`} className="rp-warning" data-warning-change={change}>
        <span className="rp-warning-label">
          <Icon name="warning" className="rp-icon" />
          <span className="pk-label">{change ? warningLabels[change] : 'Warning'}</span>
        </span>
        <Text className="pk-label rp-warning-text">
          <Prose>{note}</Prose>
        </Text>
      </span>
    )
  }
  return (
    <span className="rp-cell rp-warnings">
      {notes.map(note => warning(note, before && !before.includes(note) ? 'added' : undefined))}
      {resolved.map(note => warning(note, 'removed'))}
    </span>
  )
}

/**
 * One row of a table, with a selection button that covers the row,
 * its sign, cells and status. Changed rows are filled and edged in their hue,
 * joined with marked neighbours into one run, unless they inherit their
 * region's change.
 */
export function Row({
  item,
  frame,
  className,
  inherited = false,
  regionFill = false,
  part = false,
  run,
  main,
  cells,
  as = 'li',
  presentsChanges = false,
}: {
  item: Item
  frame: Frame
  className: string
  inherited?: boolean
  /** The region around the row is filled for its change, so the row isn't. */
  regionFill?: boolean
  /** A part of an enclosing item (a rule in a hook lane), rather than an item of its own. */
  part?: boolean
  /** Its place in a run of rows marked the same way; a run of its own by default. */
  run?: Run | undefined
  main: ReactNode
  cells?: ReactNode
  as?: 'div' | 'li'
  /** Its chips draw a change (`chipsChange`), which the row is read with. */
  presentsChanges?: boolean
}) {
  const selectControl = useSelectControl()
  // Each row is one thing drawn, a change when its item changed or it presents one.
  useDrawnItem(isChanged(item.row) || presentsChanges)
  const strength = frame.strength(item)
  const selected = frame.props.selectedId === item.row.id
  const mark = regionFill ? undefined : markOf(item, frame, inherited)
  const Tag = as
  return (
    <Tag
      className={`rp-row${part ? ' pk-part' : ''} ${className}${mark ? ' pk-region pk-region-run' : ''}${selected ? ' selected' : ''}${frame.side === 'diff' && item.row.status === 'removed' ? ' departed' : ''}`}
      data-entity-id={item.row.id}
      data-change={mark}
      {...(mark ? runAttributes(run) : {})}
      style={emphasisStyle(strength)}
    >
      <Sign item={item} frame={frame} strength={strength} />
      <button
        type="button"
        className="rp-cell rp-main rp-select"
        {...selectControl(selected)}
        onClick={() => frame.props.onSelect(item.row.id)}
      >
        {main}
      </button>
      {cells}
      <Warnings entity={item.entity} was={frame.side === 'diff' && item.row.after ? item.row.before : undefined} />
      {frame.comparing && <Status item={item} strength={strength} inherited={inherited} />}
    </Tag>
  )
}

/**
 * A value that changed in the diff: the old one struck in a removed pill, an arrow, then the new one in an added pill
 * (the kit's `ValueChange`, inline), each padded and centred on its capitals.
 */
export function Changed({before, after}: {before: ReactNode; after: ReactNode}) {
  return <ValueChange className="rp-change" layout="inline" before={before} after={after} />
}

/** A field as this frame reads it: old and new in the diff, otherwise the frame's revision. */
export function field(item: Item, frame: Frame, read: (entity: Entity) => string) {
  if (frame.side === 'diff' && item.before && item.after) {
    const before = read(item.before),
      after = read(item.after)
    if (before !== after) return <Changed before={<Prose>{before}</Prose>} after={<Prose>{after}</Prose>} />
  }
  return <Prose>{read(item.entity)}</Prose>
}

export const data = (entity: Entity, key: string) => {
  const value = entity.data?.[key]
  return typeof value === 'string' ? value : ''
}
