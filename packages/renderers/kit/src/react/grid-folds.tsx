// A card grid's folds: a dozen or more of its cards removed (or added) together, of one kind, drawn as one card that
// counts them and opens in place, as a graph canvas folds them (`foldMassChanges`); and a run of a dozen or more
// unchanged cards drawn as one band across the grid, the Changes scope's `Fold`.
import {createContext, use, useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject} from 'react'
import type {SummaryNoun} from '@githubnext/projections-renderer-sdk/protocol'
import {entityAliasesAttribute} from '@githubnext/projections-renderer-sdk/interactions'
import {massFoldLabel, massFoldMinimum, massFoldPrefix, type MassStatus} from '../mass-fold.js'
import type {KitMessages} from '../messages.js'
import {useKitMessages} from './messages.js'
import {foldPrefix} from '../scope-parts.js'
import {changeMark} from '../diff/model.js'
import {cardMarks} from './card-marks.js'
import {useDrawnItem} from './drawn-report.js'
import {Interactive, useHeldPane, useMedium} from './shell/frame.js'
import {ChangeFooter} from './components.js'
import {bandWords, Fold, FoldGlyph, type FoldWords} from './fold.js'
import {TouchedRows, useKindNoun} from './kind-nouns.js'
import {cssPrecision} from '../constants.js'
import {ScopeLandingContext} from './shell/scope-glide.js'
import {
  readGrid,
  slotAttribute,
  statusAttribute,
  kindAttribute,
  presenceAttribute,
  emphasisAttribute,
  type GridCard,
  type GridEntry,
} from './grid-folds-read.js'

/** One fold of a grid's cards. */
export interface GridFold {
  /**
   * Its own `data-entity-id`: for a fold of removed or added cards, `massFoldPrefix`, the status, the kind and its
   * first card's ID; for a band of unchanged ones, `foldPrefix`, `grid:` and its first and last cards' IDs as a JSON pair, which IDs holding `:` can't confuse.
   */
  id: string
  /** `mass`: cards removed (or added) together, in their style; `unchanged`: a run of unchanged cards, as a band. */
  type: 'mass' | 'unchanged'
  /** Whether its cards were removed, added or left unchanged. */
  status: MassStatus | 'unchanged'
  /** The cards it folds, in the grid's order. */
  members: readonly string[]
  /** What it presents while closed (`data-entity-aliases`): its cards and every item drawn in them. */
  presents: readonly string[]
  /** A mass fold's label (`48 jobs removed`, or with no noun declared, `Removed: job (48)`). */
  label: string
  /** How a band names its cards (`FoldWords`), which `Fold` counts as unchanged: their plural noun, else their kind. */
  words: FoldWords
  open: boolean
  /** How present its cards are: the most present of them, so it shows from the first step that brings one. */
  presence: number
  /** Its cards' emphasis: the strongest of them. */
  emphasis: number
}

interface GridFolds {
  foldOf: (id: string) => GridFold | undefined
  toggle: (fold: string) => void
}

const GridFoldsContext = createContext<GridFolds | undefined>(undefined)

/** Provides a grid's folds to its cards. */
export const GridFoldsProvider = GridFoldsContext

/** Each card's fold: a dozen or more cards of one kind removed (or added), and runs of a dozen or more unchanged ones. */
function gridFolds(
  read: {entries: readonly GridEntry[]; scoped: boolean},
  open: ReadonlySet<string>,
  noun: (kind: string) => SummaryNoun | undefined,
  messages: KitMessages,
): Map<string, GridFold> {
  const byCard = new Map<string, GridFold>()
  const fold = (
    id: string,
    type: GridFold['type'],
    status: GridFold['status'],
    cards: readonly GridCard[],
    label: string,
    words: FoldWords = {noun: label},
  ) => {
    const result: GridFold = {
      id,
      type,
      status,
      members: cards.map(card => card.id),
      presents: [...new Set(cards.flatMap(card => card.ids))],
      label,
      words,
      open: open.has(id),
      presence: Math.max(0, ...cards.map(card => card.presence)),
      emphasis: Math.max(0, ...cards.map(card => card.emphasis)),
    }
    for (const card of cards) byCard.set(card.id, result)
  }
  const groups = new Map<string, {status: MassStatus; kind: string; cards: GridCard[]}>()
  for (const entry of read.entries) {
    if (entry?.status !== 'removed' && entry?.status !== 'added') continue
    const key = `${entry.status}\n${entry.kind}`
    const group = groups.get(key) ?? {status: entry.status, kind: entry.kind, cards: []}
    group.cards.push(entry)
    groups.set(key, group)
  }
  for (const {status, kind, cards} of groups.values()) {
    const [first] = cards
    if (first === undefined || cards.length < massFoldMinimum) continue
    const id = `${massFoldPrefix}${status}:${kind}:${first.id}`
    fold(id, 'mass', status, cards, massFoldLabel(cards.length, status, kind, noun(kind), open.has(id), messages))
  }
  if (read.scoped) return byCard
  let run: GridCard[] = []
  const flush = () => {
    const [first] = run
    const last = run.at(-1)
    if (first !== undefined && last !== undefined && run.length >= massFoldMinimum) {
      const kinds = new Set(run.map(card => card.kind))
      // Named by the run it folds, its first and last cards: a band of other cards is another item, which an unchanged
      // comparison (where nothing holds a change, so its band runs longer) doesn't draw.
      fold(`${foldPrefix}grid:${JSON.stringify([first.id, last.id])}`, 'unchanged', 'unchanged', run, '', bandWords(kinds, noun))
    }
    run = []
  }
  for (const entry of read.entries) {
    if (entry?.status === 'unchanged') run.push(entry)
    else flush()
  }
  flush()
  return byCard
}

/**
 * A grid's folds, read from its children in order as they are drawn, after every render and before it is painted, so
 * a fold's presence and emphasis follow its cards' on the same frame (`attach` is the grid element's `ref`): a dozen or
 * more cards of one kind removed (or added) fold into one card in the place of the first (`GridFoldCard`), under the
 * Changes scope too; a run of a dozen or more unchanged cards, nothing else between them, folds into a band across the
 * grid (`GridBand`), but not under the Changes scope, which shows its unchanged cards as context. What the person
 * opened stays open.
 */
export function useGridFolds(): {folds: GridFolds; attach: RefObject<HTMLUListElement | null>} {
  const noun = useKindNoun()
  const report = use(ScopeLandingContext)
  const part = useId()
  const attach = useRef<HTMLUListElement>(null)
  const [read, setRead] = useState<{key: string; entries: readonly GridEntry[]; scoped: boolean}>({key: '', entries: [], scoped: false})
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set())
  // After every render, as the grid's cards may have changed with it: the read settles at once, as an unchanged grid
  // keeps its state.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- no dependencies: it reads the DOM this render committed
  useLayoutEffect(() => {
    const element = attach.current
    if (!element) return
    const next = readGrid(element)
    // A scope glide must measure the folds this read draws, not the previous scope's grid.
    report?.(part, read.key !== next.key)
    // What the grid draws decides its folds: reading it before the paint draws the folds on the same frame.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the grid's own DOM is the input, read before paint
    setRead(previous => (previous.key === next.key ? previous : next))
  })
  useLayoutEffect(() => () => report?.(part, false), [report, part])
  const toggle = useCallback(
    (fold: string) =>
      setOpen(previous => {
        const next = new Set(previous)
        if (next.has(fold)) next.delete(fold)
        else next.add(fold)
        return next
      }),
    [],
  )
  const messages = useKitMessages()
  const byId = useMemo(() => gridFolds(read, open, noun, messages), [read, open, noun, messages])
  const foldOf = useCallback((id: string) => byId.get(id), [byId])
  const folds = useMemo(() => ({foldOf, toggle}), [foldOf, toggle])
  return {folds, attach}
}

/** A card's place in its grid: the attributes of its slot, and the fold that takes it, if any. */
export interface GridSlot {
  /** Attributes for the card's element, or the hidden one that keeps its place while a fold takes it. */
  slot: Record<string, string>
  fold: GridFold | undefined
  /** Whether it is the fold's first card, which draws the fold. */
  leads: boolean
  toggle: () => void
}

/**
 * A card's place in its grid (undefined outside one): `row` is the card's change, its `before` or `after` entity giving
 * the kind; a card with no change (one revision) has no status, and no fold takes it.
 */
export function useGridSlot(
  id: string,
  row: {status?: string; before?: {kind?: unknown}; after?: {kind?: unknown}} | undefined,
  presence: number,
  emphasis: number,
): GridSlot | undefined {
  const grid = use(GridFoldsContext)
  const touched = use(TouchedRows)
  if (!grid) return undefined
  const entity = row?.status === 'removed' ? row.before : (row?.after ?? row?.before)
  const kind = typeof entity?.kind === 'string' ? entity.kind : ''
  // An unchanged card whose relationships change isn't unchanged to a band.
  const status = row?.status === 'unchanged' && touched.has(id) ? 'touched' : (row?.status ?? '')
  const slot = {
    [slotAttribute]: id,
    [statusAttribute]: status,
    [kindAttribute]: kind,
    [presenceAttribute]: String(Math.round(presence * cssPrecision) / cssPrecision),
    [emphasisAttribute]: String(Math.round(emphasis * cssPrecision) / cssPrecision),
  }
  const fold = grid.foldOf(id)
  const toggle = () => {
    if (fold) grid.toggle(fold.id)
  }
  return {slot, fold, leads: fold?.members[0] === id, toggle}
}

/** A band across the grid for a run of unchanged cards: `Fold`, presenting them to the host while closed. */
export function GridBand({fold, onToggle}: {fold: GridFold; onToggle: () => void}) {
  return (
    <Fold
      as="li"
      className="pk-grid-band"
      count={fold.members.length}
      {...fold.words}
      open={fold.open}
      onToggle={onToggle}
      id={fold.id}
      presents={fold.presents}
    />
  )
}

/**
 * The card a fold draws in the place of its first card: `48 jobs removed`, in the removed (or added) style its cards
 * share, a button that opens them in place; open, `Hide 48 removed jobs` before them, which folds them again. Closed,
 * it presents its cards to the host (`data-entity-aliases`), so selecting, hovering or finding one finds it.
 */
export function GridFoldCard({
  fold,
  onToggle,
  mark,
}: {
  fold: GridFold
  onToggle: () => void
  mark: Parameters<typeof changeMark>[0] | undefined
}) {
  const {presence, emphasis} = fold
  const style = {
    '--emphasis': emphasis,
    ...(presence < 1 ? {opacity: presence, visibility: presence > 0 ? ('visible' as const) : ('hidden' as const)} : {}),
  }
  const change = {status: fold.status}
  // Closed, it is one card drawn in the removed (or added) style for every card it folds; open, they are. Wholly faded
  // out (an added fold before its step), it isn't drawn.
  useDrawnItem(fold.status !== 'unchanged', !fold.open && presence > 0)
  // As `EntityCard` marks one card: a change region while emphasized, in a held pane only for a change on its side.
  const {region, footerEmphasis} = cardMarks(change, mark, emphasis, useHeldPane())
  // In a still image it says what it folds, in the card's place, with no glyph: nothing can open it there.
  const action = useMedium() === 'static' ? {} : {'data-projections-action': ''}
  const label = <span className="pk-entity-card-label pk-type-title pk-label">{fold.label}</span>
  return (
    <li
      className={`pk-entity-card pk-frame pk-mass-fold${region !== undefined ? ' pk-region' : ''}`}
      data-entity-id={fold.id}
      {...(fold.open ? {} : {[entityAliasesAttribute]: JSON.stringify(fold.presents)})}
      data-projections-unit=""
      data-fold={fold.open ? 'open' : 'closed'}
      {...action}
      data-status={mark === undefined && region !== undefined ? fold.status : undefined}
      {...(region !== undefined ? changeMark(region) : {})}
      style={style}
    >
      <Interactive
        still={
          <span className="pk-entity-card-select pk-mass-fold-button" data-still="">
            <span className="pk-entity-card-top">{label}</span>
          </span>
        }
      >
        <button
          type="button"
          className="pk-entity-card-select pk-mass-fold-button"
          aria-expanded={fold.open}
          title={fold.open ? fold.label : `Show ${fold.label}`}
          onClick={onToggle}
          data-projections-control=""
        >
          <span className="pk-entity-card-top">
            <FoldGlyph open={fold.open} />
            {label}
          </span>
        </button>
      </Interactive>
      <div className="pk-entity-card-foot">
        <ChangeFooter change={change} emphasis={footerEmphasis} />
      </div>
    </li>
  )
}
