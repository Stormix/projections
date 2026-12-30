// The architecture's reach view: what each entry point reaches, as a grid per kind of entry point, rows the entry
// points and columns the outside systems their flows reach. A comparison lists the entry points whose reach changed
// and folds the rest.
import {useEffect, useMemo, useState} from 'react'
import type {RendererControl, SummaryNoun} from '@githubnext/projections-renderer-sdk/protocol'
import {
  ContentView,
  Fold,
  Group,
  MatrixGrid,
  Stack,
  useKindNoun,
  useKitMessages,
  type MatrixAxis,
  type MatrixCell,
  ValueChange,
  type RendererProps,
} from '@githubnext/projections-renderer-kit/react'
import {kindCountWords, type KitMessages} from '@githubnext/projections-renderer-kit'
import {reachRowLimit} from '../constants.js'
import {comparisonSide} from '@githubnext/projections-renderer-sdk/crossover'
import {reachOnSide, reachTable, type ReachCell, type ReachRow, type ReachTable, type Side} from './reach.js'
import {moreNoun} from './more-noun.js'

/** Draws `table` (`reachTable` of the document), declaring `controls` (the presentation's, which switch back). */
export function ReachView({
  props,
  table: whole,
  controls,
}: {
  props: RendererProps
  table: ReachTable
  controls: readonly RendererControl[]
}) {
  const {comparing, onSelect, selectedId, declareControls} = props
  useEffect(() => declareControls(controls), [declareControls, controls])
  // A pane, or a moment of the transition, draws its own revision; the diff draws both.
  const side = comparisonSide({comparing, diff: props.diff, progress: props.progress})
  const table = useMemo(() => reachOnSide(whole, side), [whole, side])
  const noun = useKindNoun()
  const messages = useKitMessages()
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set())
  const columns: MatrixAxis = useMemo(
    () => ({name: 'reaches', values: table.columns.map(column => ({key: column.key, label: column.label, change: column.change}))}),
    [table],
  )
  return (
    <ContentView>
      <Stack>
        {table.groups.map(([kind, rows]) => {
          const words = noun(kind)
          const opened = open.has(kind)
          const toggle = () => setOpen(toggled(open, kind))
          // A comparison draws the entry points whose reach changed and folds the rest; one revision, the first
          // `reachRowLimit` of them. Either opens whole.
          const changed = rows.filter(row => row.changed)
          const first = comparing ? changed : rows.slice(0, reachRowLimit)
          const shown = opened ? rows : first
          const rest = rows.length - first.length
          return (
            <Group key={kind} title={words?.plural ?? kind} meta={kindCountWords(rows.length, kind, words, messages)}>
              {shown.length > 0 && (
                <MatrixGrid
                  label={`What each ${words?.singular ?? kind} reaches`}
                  rows={{
                    name: words?.singular ?? kind,
                    font: 'code',
                    values: shown.map(row => ({key: row.id, id: row.id, label: row.label, change: row.change})),
                  }}
                  columns={columns}
                  cell={(key, column) => cellOf(shown, key, column, side)}
                  emphasis={props.highlighting}
                  onSelect={onSelect}
                  selectedId={selectedId}
                />
              )}
              {rest > 0 && (
                <Fold
                  count={rest}
                  {...(words ? {noun: words.plural, singular: words.singular, nounData: words} : {kind})}
                  // One revision's rest isn't unchanged: it is more of the same, in the kind's declared words or as
                  // written, as the kit counts it (`kindCountText`).
                  label={comparing ? undefined : moreText(rest, kind, words, messages)}
                  open={opened}
                  onToggle={toggle}
                />
              )}
            </Group>
          )
        })}
      </Stack>
    </ContentView>
  )
}

/** Which revision a cell is drawn from: a pane's own; in the diff, After's, unless the reach left. */
function drawnFrom(side: 'diff' | Side, cell: ReachCell): Side {
  if (side !== 'diff') return side
  return cell.change === 'removed' ? 'before' : 'after'
}

/** How a cell says it reaches its system, in the revision `writes` is from: it writes to it, or it calls it. */
const reachWord = (writes: boolean) => (writes ? 'writes' : 'calls')

/**
 * A cell: a mark where the entry point calls the system, the word where it writes to it, each as the revision drawn says
 * (`drawnFrom`); in the diff, a reach that starts or stops writing says both. `metadata.reaches` doesn't say what is
 * written, so its cells are marks, and names no relationship to select.
 */
function cellOf(rows: readonly ReachRow[], key: string, column: string | undefined, side: 'diff' | Side): MatrixCell | null {
  const row = rows.find(entry => entry.id === key)
  const cell = column === undefined ? undefined : row?.cells.get(column)
  if (!row || !cell || column === undefined) return null
  const from = drawnFrom(side, cell)
  const writes = cell.writes[from]
  const id = cell.ids[from]
  const {before, after} = cell.writes
  if (side === 'diff' && cell.change === 'modified' && before !== undefined && after !== undefined) {
    return {
      change: cell.change,
      title: `${row.label} ${reachWord(before)} → ${reachWord(after)} ${column}`,
      content: <ValueChange before={reachWord(before)} after={reachWord(after)} layout="inline" variant="text" />,
      ...(id === undefined ? {} : {id}),
    }
  }
  return {
    change: cell.change,
    title: `${row.label} ${writes === true ? 'writes to' : 'reaches'} ${column}`,
    ...(writes === true ? {content: <span className="pk-label">{reachWord(true)}</span>} : {}),
    ...(id === undefined ? {} : {id}),
  }
}

/** `95 more tools` in a kind's declared words; else the kind as written, as the kit counts it: `tool (95) more`. */
/**
 * `count` more of `kind`, in its words' form for the count (`22 more relacje`), each of its forms after `more`, else
 * the kind as written (`tool (12) more`), in the kit's `messages`.
 */
function moreText(count: number, kind: string, words: SummaryNoun | undefined, messages: KitMessages): string {
  if (!words) return `${kindCountWords(count, kind, undefined, messages)} more`
  else return kindCountWords(count, kind, moreNoun(words), messages)
}

function toggled(set: ReadonlySet<string>, key: string): ReadonlySet<string> {
  const next = new Set(set)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  return next
}

/**
 * The reach table of a document, or undefined when it says nothing of reach (see `reachTable`). Pass the whole model
 * (`RendererProps.scope.all` when there is one): a scope's model holds only the items it lays out, so a revision whose
 * `reaches` are all unchanged would have none and fall back to its `metadata.reaches`.
 */
export function useReachTable(model: RendererProps['model']): ReachTable | undefined {
  return useMemo(() => reachTable(model), [model])
}
