import type {ReactNode} from 'react'
import {fieldLines, type ChangeClassification, type ComparisonModel} from '@githubnext/projections-sdk/kit'
import {
  ChangeStatus,
  Fact,
  Identifier,
  RelationshipList,
  ValueChange,
  ValueMark,
  useDrawnItem,
  useSelectControl,
} from '@githubnext/projections-sdk/kit/react'
import {LABELS, PATH_FIELDS, YES_NO} from './constants.js'
import {pathId, type DecisionRecord} from './data.js'
import {members, reordered} from './members.js'
import type {CardProps} from './card.js'

type Row = ComparisonModel['entities'][number]

/** A path a card lists: its row in the comparison, if the extraction has one, and whether this card presents it. */
export interface GovernedPath {
  row?: Row | undefined
  /** This card is the one that carries the path's ID (the first drawn record that governs it), selectable on it. */
  presents: boolean
}

/**
 * The paths a record governs, one row each. The card that presents a path carries its ID, so selecting the path
 * selects that row. A path whose entity changed states its change: newly governed, no longer governed, or (modified)
 * whether it names a file or folder, or matches a file, old and new.
 */
export function Paths(
  props: CardProps & {
    was?: DecisionRecord | undefined
    now?: DecisionRecord | undefined
    comparing: boolean
    pane: 'before' | 'after' | undefined
  },
) {
  const items = members(props.was?.paths, props.now?.paths, value => value, props.comparing, props.pane)
  if (!items.length) return null
  return (
    <Fact label={LABELS.paths}>
      <RelationshipList label={LABELS.paths}>
        {items.map(item => {
          const path = props.paths(item.value)
          const changed = props.changes && path.row !== undefined && path.row.status !== 'unchanged' ? path.row : undefined
          const content = (
            <>
              <span className="dc-path">
                <GlobMark glob={item.value} change={item.change} />
                {changed && <ChangeStatus change={changed} emphasis={props.emphasis(changed)} />}
              </span>
              {changed?.status === 'modified' && <PathChange row={changed} />}
            </>
          )
          if (!path.presents || !path.row) {
            return <li key={item.key}>{content}</li>
          }
          const id = pathId(item.value)
          return (
            <PathRow key={item.key} id={id} changed={changed !== undefined} selected={props.selectedId === id} onSelect={props.onSelect}>
              {content}
            </PathRow>
          )
        })}
      </RelationshipList>
      {reordered(items, props.was?.paths, props.now?.paths, props.comparing, props.pane) && (
        <span className="dc-path-change">
          <ValueChange variant="text" font="code" before={props.was?.paths} after={props.now?.paths} />
        </span>
      )}
    </Fact>
  )
}

/**
 * A path row the card presents: an item of its own, marked with the path's ID, that selects it, reported as drawn (a
 * change where the path changed), so a path that changed on an unchanged record's card still counts as a change drawn.
 */
function PathRow({
  id,
  changed,
  selected,
  onSelect,
  children,
}: {
  id: string
  changed: boolean
  selected: boolean
  onSelect: (id: string) => void
  children: ReactNode
}) {
  const selectControl = useSelectControl()
  useDrawnItem(changed)
  return (
    <li className={selected ? 'pk-relationship selected' : 'pk-relationship'} data-entity-id={id} data-projections-unit="">
      <button type="button" {...selectControl(selected)} onClick={() => onSelect(id)}>
        {children}
      </button>
    </li>
  )
}

/**
 * A glob, marked as gained or lost where the record's list changed: struck through in the diff, and in a held pane
 * only in its hue, on its own side (`ValueMark`), since that pane's revision still has it.
 */
function GlobMark({glob, change}: {glob: string; change: ChangeClassification}) {
  return (
    <ValueMark change={change} sign={false}>
      <Identifier>{glob}</Identifier>
    </ValueMark>
  )
}

/** How a modified governed path changed: whether it names a file or folder, or matches a file, old and new. */
function PathChange({row}: {row: Row}) {
  const lines = fieldLines(row).filter(line => line.key in PATH_FIELDS)
  const answer = (value: string | undefined) => (value === undefined ? undefined : (YES_NO[value] ?? value))
  return (
    <span className="dc-path-change">
      {lines.map(line => (
        <span key={line.key} className="dc-path-fact">
          <span className="dc-path-label">{PATH_FIELDS[line.key]}</span>
          <ValueChange variant="text" before={answer(line.before)} after={answer(line.after)} />
        </span>
      ))}
    </span>
  )
}
