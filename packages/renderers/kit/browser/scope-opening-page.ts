// The scope opening page's script (scope-opening.spec.ts bundles it): a renderer on the `ContentView` stage, as the
// shell draws it, opened on a changed item far down the page (`useOpeningReveal`) and gliding across the host's
// switches between Changes and All (`useScopeGlide`). It draws one kit `DataTable` that folds what Changes leaves out,
// as wide as its frame or wider, or groups of cards drawn only for the items the scope holds (a subset layout). The
// host's messages are the test's (`send`), and `show` mounts the page anew, a scope the host replays before the first
// paint included.
import {createElement as h, useMemo, useRef} from 'react'
import {flushSync} from 'react-dom'
import {createRoot, type Root} from 'react-dom/client'
import type {RendererClient} from '@githubnext/projections-renderer-sdk/client'
import type {HostMessage} from '@githubnext/projections-renderer-sdk/protocol'
import type {TableRow} from '../src/table.js'
import {DataTable, type DataTableColumn} from '../src/react/data-table.js'
import {CardGrid, ContentView, EntityCard, Group} from '../src/react/layout-components.js'
import {useOpeningReveal} from '../src/react/shell/opening-reveal.js'
import {ScopeLandingContext, useScopeGlide} from '../src/react/shell/scope-glide.js'
import {captureGlide, playGlide} from '../src/react/scope-glide.js'
import '../react.css'

interface Option {
  name: string
  type: string
  description: string
}

/**
 * How many options the table lists; the ones the comparison changes, one near the top and the last half, so All draws
 * a long run of unchanged rows the Changes scope folds; and the one the page opens on, far down the page in both.
 */
const count = 40
const changed = new Set([1, ...Array.from({length: count / 2}, (_, index) => count / 2 + index)])
const focused = 'option:30'
/** The row a wide table's page opens on: nearer its end, so the page can't scroll it a fifth of the way down. */
const focusedWide = 'option:36'

const columns: DataTableColumn<Option>[] = [
  {id: 'name', label: 'Option', value: item => item.name, font: 'code', width: 'fit'},
  {id: 'type', label: 'Type', value: item => item.type, font: 'code', width: 'fit'},
  {id: 'description', label: 'Description', value: item => item.description},
]

/**
 * A wide table instead: its options' names and types, then a column for each of many declarers, each a code value the
 * table can't wrap, so its box scrolls across as well as the page down.
 */
const declarers = 18
const wideColumns: DataTableColumn<Option>[] = [
  ...columns.slice(0, 2),
  ...Array.from({length: declarers}, (_, index): DataTableColumn<Option> => ({
    id: `declarer${index}`,
    label: `Declarer${index}`,
    value: item => `${item.type}_${index}`,
    font: 'code',
    align: 'center',
  })),
]

const option = (index: number, type: string): Option => ({
  name: `option${index}`,
  type,
  description: `What option ${index} sets, when the configuration leaves it out, and where it is allowed.`,
})

const rows: TableRow<Option>[] = Array.from({length: count}, (_, index) =>
  changed.has(index)
    ? {id: `option:${index}`, before: option(index, 'boolean'), after: option(index, 'string'), status: 'modified' as const}
    : {id: `option:${index}`, before: option(index, 'boolean'), after: option(index, 'boolean'), status: 'unchanged' as const},
)

const shown = new Set([...changed].map(index => `option:${index}`))
const scope = {changes: shown, context: new Set<string>(), shown}

/**
 * The subset page's cards, by group, in its order. Changes holds the languages (context around the change) and the
 * changed grammar; All draws, besides, a group of language servers between them and the other grammars, so the page
 * grows above the changed card.
 */
const languages = Array.from({length: 59}, (_, index) => `language:${index}`).concat('language:haskell')
const servers = Array.from({length: 40}, (_, index) => `server:${index}`)
const grammars = ['grammar:haskell', ...Array.from({length: 12}, (_, index) => `grammar:${index}`)]
/** The changed card the subset page opens on. */
const focusedCard = 'grammar:haskell'
const cardScope = {changes: new Set([focusedCard]), context: new Set(languages), shown: new Set([...languages, focusedCard])}

/** What the page draws: a table, a table wider than its frame, or groups of cards for the scope's items. */
export type ScopeOpeningPage = 'table' | 'wide' | 'cards'

/** The items the page opens on, by what it draws. */
const focusOf: Record<ScopeOpeningPage, string> = {table: focused, wide: focusedWide, cards: focusedCard}
/** The scope of Changes, by what the page draws. */
const scopeOf: Record<ScopeOpeningPage, typeof scope> = {table: scope, wide: scope, cards: cardScope}

declare global {
  var scopeOpening: {
    /**
     * Mounts the page anew in the scope given, drawing `page` (default `table`); the host's scope sent before the first
     * paint, as a host replays it, if `replay`.
     */
    show: (scoped: boolean, replay: boolean, page?: ScopeOpeningPage) => void
    /** The host switches to the scope given: its filter, then the renderer drawing it. */
    switchTo: (scoped: boolean) => void
    /** A departing block visible outside its narrow, positioned root. */
    showOutsideGhost: (scale: number) => {left: number; right: number; top: number; bottom: number}
  }
}

const listeners = new Set<(message: HostMessage) => void>()
const ignore = () => undefined
/** A client that tells the shell only what the test sends, and reports nothing. */
const client: RendererClient = {
  channel: 'scope-opening',
  subscribe(listener) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
  rendered: ignore,
  select: ignore,
  annotation: ignore,
  legend: ignore,
  summary: ignore,
  scope: ignore,
  drawn: ignore,
  details: ignore,
  height: ignore,
  aspect: ignore,
  width: ignore,
  steps: ignore,
  open: ignore,
  error: ignore,
  hover: ignore,
  anchor: ignore,
  viewport: ignore,
  declareOptions: ignore,
  setControl: ignore,
  requestDocument: () => Promise.resolve(''),
  observeHeight: () => ignore,
  dispose: ignore,
}

const send = (message: HostMessage) => {
  for (const listener of listeners) listener(message)
}
const filter = (changesOnly: boolean): HostMessage => ({type: 'filter', query: '', changesOnly, ids: null, scope: null})

/** One group of the subset page's cards, the changed one marked modified. */
function CardGroup({title, ids}: {title: string; ids: readonly string[]}) {
  return h(Group, {
    title,
    children: h(CardGrid, {
      children: ids.map(id =>
        h(EntityCard, {
          key: id,
          id,
          label: id.slice(id.indexOf(':') + 1),
          kind: title,
          selected: false,
          onSelect: ignore,
          ...(id === focusedCard ? {mark: 'modified' as const, emphasis: 1} : {}),
        }),
      ),
    }),
  })
}

/** The subset page: only the scope's items, in groups; All draws the language servers and the other grammars too. */
function Cards({scoped}: {scoped: boolean}) {
  if (scoped) {
    return [
      h(CardGroup, {key: 'languages', title: 'Languages', ids: languages}),
      h(CardGroup, {key: 'grammars', title: 'Grammars', ids: [focusedCard]}),
    ]
  }
  return [
    h(CardGroup, {key: 'languages', title: 'Languages', ids: languages}),
    h(CardGroup, {key: 'servers', title: 'Language servers', ids: servers}),
    h(CardGroup, {key: 'grammars', title: 'Grammars', ids: grammars}),
  ]
}

/** The page's table, as wide as its frame or, `wide`, wider. */
function Table({scoped, wide}: {scoped: boolean; wide: boolean}) {
  return h(DataTable<Option>, {
    label: 'Options',
    noun: 'options',
    columns: wide ? wideColumns : columns,
    rows,
    comparing: true,
    diff: true,
    progress: 1,
    emphasis: () => 1,
    selectedId: null,
    onSelect: ignore,
    ...(scoped ? {scope} : {}),
  })
}

/** The shell around the page: its glide across a switch of scope, and its opening on the focused item. */
function Shell({scoped, page}: {scoped: boolean; page: ScopeOpeningPage}) {
  const root = useRef<HTMLDivElement>(null)
  const environment = useMemo(() => ({reducedMotion: false}), [])
  const {reportLanding, subscribeSwitch} = useScopeGlide(root, client, scoped ? scopeOf[page] : undefined, environment)
  const ids = useMemo(() => new Set([focusOf[page]]), [page])
  useOpeningReveal(root, ids, page, [], client, subscribeSwitch)
  const content = page === 'cards' ? h(Cards, {scoped}) : h(Table, {scoped, wide: page === 'wide'})
  return h(
    ScopeLandingContext,
    {value: reportLanding},
    h(
      'div',
      {ref: root, className: 'pk', 'data-mode': 'comparison', ...(scoped ? {'data-scope': 'changes'} : {})},
      h(ContentView, {children: content}),
    ),
  )
}

const container = document.getElementById('root')
if (!container) throw new Error('The page has no #root')
let root: Root | undefined
let drawn: ScopeOpeningPage = 'table'
globalThis.scopeOpening = {
  show(scoped, replay, page = 'table') {
    root?.unmount()
    root = createRoot(container)
    drawn = page
    flushSync(() => root?.render(h(Shell, {scoped: false, page})))
    // The host's scope arrives right after its documents, before anything is painted.
    if (replay) send(filter(scoped))
    if (scoped) flushSync(() => root?.render(h(Shell, {scoped, page})))
  },
  switchTo(scoped) {
    send(filter(scoped))
    flushSync(() => root?.render(h(Shell, {scoped, page: drawn})))
  },
  showOutsideGhost(scale) {
    const stage = document.createElement('div')
    Object.assign(stage.style, {
      position: 'relative',
      marginLeft: '100px',
      width: '200px',
      height: '80px',
      transform: `scale(${scale})`,
      transformOrigin: '0 0',
    })
    const item = document.createElement('div')
    item.dataset.entityId = 'outside'
    Object.assign(item.style, {
      position: 'absolute',
      left: '150px',
      top: '0',
      width: '90px',
      height: '40px',
      background: 'rgb(255, 0, 255)',
    })
    stage.appendChild(item)
    document.body.appendChild(stage)
    const {left, right, top, bottom} = item.getBoundingClientRect()
    const capture = captureGlide(stage)
    if (!capture) throw new Error('Could not capture the departing block')
    item.remove()
    playGlide(stage, capture)
    return {left, right, top, bottom}
  },
}
