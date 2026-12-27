import {useRef, type CSSProperties, type ReactNode} from 'react'
import {
  ChangeStatus,
  Fold,
  Group,
  Icon,
  Prose,
  SlantedHeading,
  useSlantedHeadings,
  useSelectControl,
  useDrawnItem,
} from '@githubnext/projections-renderer-kit/react'
import {changeMark, classifyChange, isChanged, isDrawn, statusIcons} from '@githubnext/projections-renderer-kit'
import {changedValue, changedValueOf} from '@githubnext/projections-renderer-sdk/presentation'
import {dataOf, sectionSpecs} from './sections.js'
import type {AgenticModel, Column, GroupView, MatrixCategory, WorkflowItem} from './model.js'
import type {Frame} from './frame.js'
import {useWorkflowFolds} from './folds.js'
import {RowChanges} from './row-changes.js'

type Cell = 'present' | 'added' | 'removed' | 'absent'

/**
 * Whether a workflow has a column's capability in the frame's revision. The diff marks a capability that arrives or
 * leaves with its sign, whatever the emphasis, and its hue follows the emphasis; a pane tints one that differs from
 * the other revision while emphasized, without a sign, so emphasis never moves anything.
 */
function cell(item: WorkflowItem, category: MatrixCategory, column: Column, frame: Frame): Cell {
  const spec = sectionSpecs.find(section => section.id === category.section)!
  const has = (revision: 'before' | 'after') => {
    const entity = item[revision]
    return entity !== undefined && spec.read(dataOf(entity)).some(value => value.key === column.key)
  }
  const [before, after] = [has('before'), has('after')]
  const both = item.before !== undefined && item.after !== undefined
  const differs = both && before !== after
  if (frame.side === 'diff') {
    if (differs) return after ? 'added' : 'removed'
    return after || before ? 'present' : 'absent'
  }
  const own = frame.side === 'before' ? before : after
  if (!own) return 'absent'
  if (differs && isDrawn(frame.strength(item.row))) return frame.side === 'after' ? 'added' : 'removed'
  return 'present'
}

/** A cell's mark: a dot for a capability it has, its change's icon for one it gained or lost (never a text `+` or `−`). */
const marks: Record<Cell, ReactNode> = {
  present: <span className="pk-label">●</span>,
  added: <Icon name={statusIcons.added} variant="bare" />,
  removed: <Icon name={statusIcons.removed} variant="bare" />,
  absent: <span className="pk-label" />,
}
const words: Record<Cell, string> = {present: 'yes', added: 'added', removed: 'removed', absent: 'no'}

function Row({item, view, frame, group}: {item: WorkflowItem; view: AgenticModel; frame: Frame; group?: string | undefined}) {
  const selectControl = useSelectControl()
  const strength = frame.strength(item.row)
  const selected = frame.props.selectedId === item.row.id
  // In the diff, a workflow that arrives or leaves is what changed in its group, whose heading is a row of its own.
  const member = frame.side === 'diff' && group !== undefined && ['added', 'removed'].includes(classifyChange(item.row))
  // Whether its cells show what changed: a capability it gained or lost.
  const cellChanges = view.categories.some(category =>
    category.columns.some(column => ['added', 'removed'].includes(cell(item, category, column, frame))),
  )
  // A workflow's row is one thing the matrix draws, a change when the workflow or its capabilities changed.
  useDrawnItem(isChanged(item.row) || cellChanges)
  return (
    <tr
      className={`aw-matrix-workflow${selected ? ' selected' : ''}`}
      data-entity-id={item.row.id}
      {...(frame.side === 'diff' && isChanged(item.row) ? changeMark(item.row) : {})}
      {...(member ? changedValueOf([group]) : {})}
      style={{'--emphasis': strength} as CSSProperties}
    >
      <th scope="row" className="aw-matrix-row">
        <button type="button" className="aw-matrix-select" {...selectControl(selected)} onClick={() => frame.props.onSelect(item.row.id)}>
          <code className="pk-code">{item.entity.label}</code>
        </button>
      </th>
      {view.categories.flatMap(category =>
        category.columns.map(column => {
          const value = cell(item, category, column, frame)
          return (
            <td
              key={`${category.section}:${column.key}`}
              className="aw-matrix-cell"
              data-cell={value}
              {...(value === 'added' || value === 'removed' ? {'data-change-hue': value, ...changedValue} : {})}
            >
              <span className="aw-matrix-glyph" aria-hidden="true">
                {marks[value]}
              </span>
              <span className="sr-only">{words[value]}</span>
            </td>
          )
        }),
      )}
      {frame.comparing && (
        <td className="aw-matrix-status">
          <ChangeStatus change={item.row} emphasis={strength} />
          {frame.side === 'diff' && item.row.status === 'modified' && !cellChanges && <RowChanges item={item} />}
        </td>
      )}
    </tr>
  )
}

/** A group's heading row, across the capabilities, selectable, with its change in words in the change column. */
function GroupRow({group, span, frame}: {group: GroupView; span: number; frame: Frame}) {
  const selectControl = useSelectControl()
  const row = group.row
  const selected = frame.props.selectedId === row?.id
  // A heading that presents a group entity is one thing the matrix draws, a change when the group changed; one that only
  // titles the workflows no group holds isn't.
  useDrawnItem(row !== undefined && isChanged(row), row !== undefined)
  return (
    <tr className="aw-matrix-group" {...(row ? {'data-entity-id': row.id} : {})}>
      <th scope="rowgroup" colSpan={span} className="aw-matrix-group-title">
        {row ? (
          <button type="button" className="aw-matrix-select" {...selectControl(selected)} onClick={() => frame.props.onSelect(row.id)}>
            <code className="pk-code">{group.title}</code>
          </button>
        ) : (
          group.title
        )}
      </th>
      {frame.comparing && <td className="aw-matrix-status">{row && <ChangeStatus change={row} emphasis={frame.strength(row)} />}</td>}
    </tr>
  )
}

/**
 * Workflows against what they load, the tools they use, what they write and the network they reach: a row per
 * workflow under its group, a column per capability any workflow has in the revisions drawn, gates (classified
 * imports and skills) first, and in a comparison each workflow's change in words.
 */
/** A group's rows: its heading, then its workflows, those the Changes scope doesn't show folded into one row. */
function GroupRows({group, view, frame, span}: {group: GroupView; view: AgenticModel; frame: Frame; span: number}) {
  const {entries, toggle} = useWorkflowFolds(group.workflows, frame.props.scope)
  return (
    <tbody>
      {(view.groups.length > 1 || group.row) && <GroupRow group={group} span={span} frame={frame} />}
      {entries.map(entry =>
        entry.type === 'fold' ? (
          <Fold
            key={`fold:${entry.key}`}
            as="tr"
            columns={span + (frame.comparing ? 1 : 0)}
            count={entry.items.length}
            noun={entry.items.length === 1 ? 'workflow' : 'workflows'}
            open={entry.open}
            onToggle={() => toggle(entry.key)}
          />
        ) : (
          <Row key={entry.item.row.id} item={entry.item} view={view} frame={frame} group={group.row?.id} />
        ),
      )}
    </tbody>
  )
}

export function Matrix({view, frame}: {view: AgenticModel; frame: Frame}) {
  const span = 1 + view.categories.reduce((sum, category) => sum + category.columns.length, 0)
  const table = useRef<HTMLTableElement>(null)
  useSlantedHeadings(table)
  return (
    <Group title="Capabilities" icon="agent" className="aw-matrix-panel" flush>
      <div className="aw-matrix-scroll">
        <table className="aw-matrix" ref={table}>
          <thead>
            <tr>
              <th rowSpan={2} scope="col" className="aw-matrix-corner">
                Workflow
              </th>
              {view.categories.map(category => (
                <th key={category.section} colSpan={category.columns.length} scope="colgroup" className="aw-matrix-category">
                  <span className="aw-matrix-category-title">{category.title}</span>
                </th>
              ))}
              {frame.comparing && (
                <th rowSpan={2} scope="col" className="aw-matrix-status">
                  Change
                </th>
              )}
            </tr>
            <tr>
              {view.categories.flatMap(category =>
                category.columns.map(column => (
                  <th
                    key={`${category.section}:${column.key}`}
                    scope="col"
                    className="aw-matrix-column pk-slanted-column"
                    data-gate={column.gate ? '' : undefined}
                  >
                    <SlantedHeading>
                      <Prose>{column.label}</Prose>
                    </SlantedHeading>
                  </th>
                )),
              )}
            </tr>
          </thead>
          {view.groups
            .filter(group => group.workflows.length > 0 || !!group.row)
            .map(group => (
              <GroupRows key={group.row?.id ?? group.title} group={group} view={view} frame={frame} span={span} />
            ))}
        </table>
      </div>
    </Group>
  )
}
