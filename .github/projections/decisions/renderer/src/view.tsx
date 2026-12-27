import './styles.css'
import {useCallback, useMemo, useState} from 'react'
import {diffModel, type ChangeClassification, type ComparisonModel, type Entity} from '@githubnext/projections-sdk/kit'
import {
  ContentView,
  EmptyDomain,
  Fold,
  useHeldPane,
  useScopeKept,
  type RendererProps,
  type ViewOptions,
} from '@githubnext/projections-sdk/kit/react'
import {DecisionCard} from './card.js'
import type {GovernedPath} from './paths.js'
import {FOLD_WORDS, GRID_LABEL, NO_RECORDS} from './constants.js'
import {isRecord, pathId, recordOf} from './data.js'
import {declaredNouns} from './nouns.js'

type Row = ComparisonModel['entities'][number]

/** The globs a record governs in either revision, or in a held pane's own. */
function globsOf(row: Row, pane?: 'before' | 'after'): string[] {
  const sides = pane ? [row[pane]] : [row.before, row.after]
  return [...new Set(sides.flatMap(entity => (entity ? recordOf(entity).paths : [])))]
}

/** The records that govern a changed path: the Changes scope shows them, the path's change on their cards. */
function* governing(model: ComparisonModel, changes: ReadonlySet<string>): Iterable<string> {
  for (const row of model.entities) {
    if (isRecord(row.after ?? row.before) && globsOf(row).some(glob => changes.has(pathId(glob)))) yield row.id
  }
}

export const options: ViewOptions = {nouns: declaredNouns, scope: {layout: 'fold'}}

/** One drawn card: a record's row and, in diff mode, its change. */
interface Item {
  row: Row
  record: Entity
  mark?: ChangeClassification | undefined
}

const recordId = (item: Item) => recordOf(item.record).id
const byId = (a: Item, b: Item) => recordId(a).localeCompare(recordId(b), undefined, {numeric: true}) || a.row.id.localeCompare(b.row.id)

/**
 * The decision records as a grid of cards, one per record in ID order: up to four across a wide view, one on a phone.
 * Each card holds the record's Decision text and all of its front matter. Diff mode draws every record of either
 * revision, an added, removed or changed one marked, its changed values old and new and its Decision a word diff;
 * side by side draws each revision's own. The Changes scope draws the records that changed and those that govern a
 * path that changed (`governing`), the path's change on its row, and folds the rest. Nothing is drawn between
 * cards: each names the records it supersedes, is superseded by and links to, in words.
 */
export function View(props: RendererProps) {
  const {model, diff, selectedId, onSelect, scope} = props
  const pane = useHeldPane()
  const items = useMemo(() => itemsOf(model, diff, pane), [model, diff, pane])
  const rows = useMemo(() => new Map(model.entities.map(row => [row.id, row])), [model])
  const titles = useMemo(() => new Map(items.map(item => [recordId(item), recordOf(item.record).title] as const)), [items])
  const files = useMemo(() => new Map(items.map(item => [recordOf(item.record).file, recordId(item)] as const)), [items])
  // The Changes scope shows what it holds and the records that govern a changed path, which the host reads as kept.
  const governed = useMemo(() => (scope ? [...governing(model, scope.changes)].filter(id => !scope.shown.has(id)) : []), [model, scope])
  const shown = useMemo(() => scope && new Set([...scope.shown, ...governed]), [scope, governed])
  const {entries, toggle} = useRecordFold(items, shown)
  // Each path's ID is carried by the first drawn card that lists it, so selecting the path finds one row.
  const presenters = useMemo(() => {
    const first = new Map<string, string>()
    for (const entry of entries) {
      if (entry.type !== 'item') continue
      for (const glob of globsOf(entry.item.row, pane)) if (!first.has(glob)) first.set(glob, entry.item.row.id)
    }
    return first
  }, [entries, pane])
  // What the Changes scope draws beyond what the host shows: the governing records, and the paths their cards list. A
  // card the person opened from the fold isn't kept by the scope, so neither are its paths.
  const kept = useMemo(() => {
    if (!scope || !shown) return []
    const listed = [...presenters].filter(([, card]) => shown.has(card)).map(([glob]) => pathId(glob))
    return [...governed, ...listed.filter(id => rows.has(id) && !scope.shown.has(id))]
  }, [scope, shown, governed, presenters, rows])
  useScopeKept(scope, kept)

  if (!items.length) return <EmptyDomain>{NO_RECORDS}</EmptyDomain>
  const changes = diff || pane !== undefined
  const paths =
    (owner: string) =>
    (glob: string): GovernedPath => ({
      row: rows.get(pathId(glob)),
      presents: presenters.get(glob) === owner,
    })
  const card = (item: Item) => (
    <DecisionCard
      key={item.row.id}
      row={item.row}
      mark={diff ? item.mark : undefined}
      changes={changes}
      titles={titles}
      files={files}
      paths={paths(item.row.id)}
      emphasis={props.emphasis}
      selectedId={selectedId}
      onSelect={onSelect}
    />
  )
  return (
    <ContentView>
      <div className="dc-grid">
        {/* The kit's card grid without `CardGrid`'s own bands: All draws every record, and the Changes scope folds. */}
        <ul className="pk-card-grid" aria-label={GRID_LABEL}>
          {entries.map(entry =>
            entry.type === 'item' ? (
              card(entry.item)
            ) : (
              <Fold
                key={`fold:${entry.key}`}
                as="li"
                className="dc-fold"
                count={entry.items.length}
                {...FOLD_WORDS}
                open={entry.open}
                onToggle={toggle}
              />
            ),
          )}
        </ul>
      </div>
    </ContentView>
  )
}

/** A record drawn, or the fold of those the Changes scope leaves out. */
type Entry = {type: 'item'; item: Item} | {type: 'fold'; key: string; items: Item[]; open: boolean}

/**
 * The Changes scope's records: those it shows, in ID order, then one fold of the rest, so the shown cards fill the grid
 * together; opened, the rest follow it. The fold closes again when the scope shows other records. Every record
 * without the scope.
 */
function useRecordFold(items: readonly Item[], shown: ReadonlySet<string> | undefined) {
  const key = shown ? [...shown].toSorted().join('\n') : ''
  const [opened, setOpened] = useState<string | undefined>(undefined)
  const open = opened === key
  const toggle = useCallback(() => setOpened(previous => (previous === key ? undefined : key)), [key])
  const entries = useMemo((): Entry[] => {
    const listed = (list: readonly Item[]) => list.map((item): Entry => ({type: 'item', item}))
    if (!shown) return listed(items)
    const hidden = items.filter(item => !shown.has(item.row.id))
    const kept = listed(items.filter(item => shown.has(item.row.id)))
    if (hidden.length === 0) return kept
    return [...kept, {type: 'fold', key: hidden[0].row.id, items: hidden, open}, ...(open ? listed(hidden) : [])]
  }, [items, shown, open])
  return {entries, toggle}
}

/** Every record to draw, in ID order: the union in diff mode, a held pane's own side, else every record. */
function itemsOf(model: ComparisonModel, diff: boolean, pane: 'before' | 'after' | undefined): Item[] {
  if (diff) {
    return diffModel(model)
      .entities.filter(entry => isRecord(entry.entity))
      .map(entry => ({row: entry.row, record: entry.entity, mark: entry.change}))
      .toSorted(byId)
  }
  return model.entities
    .flatMap(row => {
      const record = sideOf(row, pane)
      return record && isRecord(record) ? [{row, record}] : []
    })
    .toSorted(byId)
}

/** The version of a row a view draws: a held pane's own side, else After's, or Before's for a removed row. */
function sideOf(row: Row, pane: 'before' | 'after' | undefined): Entity | undefined {
  if (pane === 'before') return row.before
  if (pane === 'after') return row.after
  return row.after ?? row.before
}
