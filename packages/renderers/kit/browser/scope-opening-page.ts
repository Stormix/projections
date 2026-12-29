// The scope opening page's script (scope-opening.spec.ts bundles it): a renderer on the `ContentView` stage, as the
// shell draws it, opened on a changed item far down the page that a host's focus names (`useOpeningReveal`) and gliding across the host's
// switches between Changes and All (`useScopeGlide`). It draws one kit `DataTable` that folds what Changes leaves out,
// as wide as its frame or wider, or groups of cards drawn only for the items the scope holds (a subset layout). The
// host's messages are the test's (`send`), and `show` mounts the page anew, a scope the host replays before the first
// paint included.
import {createElement as h, useMemo, useRef} from 'react'
import {flushSync} from 'react-dom'
import {createRoot, type Root} from 'react-dom/client'
import type {RendererClient} from '@githubnext/projections-renderer-sdk/client'
import type {HostMessage} from '@githubnext/projections-renderer-sdk/protocol'
import {viewChangeAnimationId} from '@githubnext/projections-renderer-sdk/presentation'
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

/**
 * The same rows, but one Changes folds has a long name, one identifier with nowhere to break: restored in All, it
 * widens the name column to fit it, which, in a frame too narrow for every column to fit, narrows the descriptions
 * beside it, so they wrap onto more lines and the rows both scopes draw grow taller as they glide. A name with spaces
 * would wrap in its fitted column instead, by as much as its font's words happen to take.
 */
const longName = 'option5_has_one_long_identifier_with_nowhere_to_break'
const rewrapRows: TableRow<Option>[] = rows.map(row =>
  row.id === 'option:5' && row.before && row.after
    ? {...row, before: {...row.before, name: longName}, after: {...row.after, name: longName}}
    : row,
)

const shown = new Set([...changed].map(index => `option:${index}`))
const scope = {changes: shown, context: new Set<string>(), shown}
/** A short table instead: Changes shows only the row near the top, and folds every row after it into one trailing fold. */
const trailingShown = new Set(['option:1'])
const trailingScope = {changes: trailingShown, context: new Set<string>(), shown: trailingShown}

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

/**
 * What the page draws: a table, a table wider than its frame, a table whose Changes scope ends in a long fold (as wide
 * as its frame, or wider), a table whose rows rewrap when All restores a row, or groups of cards for the scope's items.
 */
export type ScopeOpeningPage =
  | 'table'
  | 'wide'
  | 'trailing'
  | 'wideTrailing'
  | 'rewrap'
  | 'rewrapBeside'
  | 'rewrapBesideLow'
  | 'rewrapScaled'
  | 'grouped'
  | 'groupedPair'
  | 'cards'

/** The items the page opens on, by what it draws. */
const focusOf: Record<ScopeOpeningPage, string> = {
  table: focused,
  wide: focusedWide,
  trailing: 'option:1',
  wideTrailing: 'option:1',
  rewrap: focused,
  rewrapBeside: focused,
  rewrapBesideLow: focused,
  rewrapScaled: focused,
  grouped: focused,
  groupedPair: focused,
  cards: focusedCard,
}
/** The scope of Changes, by what the page draws. */
const scopeOf: Record<ScopeOpeningPage, typeof scope> = {
  table: scope,
  wide: scope,
  trailing: trailingScope,
  wideTrailing: trailingScope,
  rewrap: scope,
  rewrapBeside: scope,
  rewrapBesideLow: scope,
  rewrapScaled: scope,
  grouped: scope,
  groupedPair: scope,
  cards: cardScope,
}
/**
 * The pages whose table rewraps: alone; at the frame's narrow width beside a tall column of blocks, which flow after it
 * in the document but not below it; or drawn at half its size, with what follows it at full size.
 */
const rewrapPages = new Set<ScopeOpeningPage>(['rewrap', 'rewrapBeside', 'rewrapBesideLow', 'rewrapScaled'])
/** How wide the rewrap table beside a column is, CSS px: narrower than its columns all fit. */
const besideTableWidth = 640
/** How many blocks the column beside the table holds, and how tall each is, CSS px: taller than the table in All. */
const besideBlocks = 160
const besideBlockHeight = 50
/** How tall the thin stage is laid out, CSS px: under half a pixel, so its rounded `offsetHeight` is 0. */
const thinStageHeight = 0.4
/** How tall each block on the thin stage is, CSS px. */
const thinBlockHeight = 40
/** How far down the low column beside the table starts, CSS px: below the table's end in either scope. */
const besideLowTop = 4000
/** How large the scaled page draws its table. */
const tableScale = 0.5

/**
 * Draws the page's table as `page` places it: beside a column of blocks (from its top, or from below it), at half its size, in a padded group (with a
 * second table, in the scope given), or alone.
 */
function placed(page: ScopeOpeningPage, table: ReturnType<typeof h>, scoped: boolean) {
  if (page === 'rewrapBeside' || page === 'rewrapBesideLow') {
    // Low, the column starts below where the table ends, though beside it.
    const top = page === 'rewrapBesideLow' ? besideLowTop : 0
    return h(
      'div',
      {style: {display: 'flex', alignItems: 'flex-start'}},
      h('div', {style: {flex: `0 0 ${besideTableWidth}px`, minWidth: 0}}, table),
      h(
        'div',
        {'data-entity-id': 'test:beside', style: {flex: '1 1 0', marginTop: `${top}px`}},
        Array.from({length: besideBlocks}, (_, index) =>
          h('div', {key: index, 'data-entity-id': `test:beside:${index}`, style: {height: `${besideBlockHeight}px`}}, `Beside ${index}`),
        ),
      ),
    )
  }
  if (page === 'rewrapScaled') return h('div', {style: {scale: String(tableScale), transformOrigin: '0 0'}}, table)
  // A padded group holds the table in its body, so, unlike a group whose body is the table, it clips it.
  if (page === 'grouped') return h(Group, {title: 'Options', padded: true, children: table})
  // Two tables side by side in one padded group, shrinking from one height to different ones: the second (its Changes
  // scope one row) ends far shorter than the first.
  if (page === 'groupedPair') {
    const second = h(Table, {scoped, wide: false, tableScope: trailingScope, tableRows: rows})
    return h(Group, {
      title: 'Options',
      padded: true,
      children: h(
        'div',
        {style: {display: 'flex', alignItems: 'flex-start', gap: '8px'}},
        h('div', {style: {flex: '1 1 0', minWidth: 0}}, table),
        h('div', {style: {flex: '1 1 0', minWidth: 0}}, second),
      ),
    })
  }
  return table
}

/** The tables drawn wider than their frame. */
const widePages = new Set<ScopeOpeningPage>(['wide', 'wideTrailing'])

declare global {
  /**
   * A table of plain rows, each a given height, glided by hand from one list of rows to the next (`captureGlide`,
   * `playGlide`), for heights no DataTable lays out on cue.
   */
  var plainTable: {
    show: (plain: readonly (readonly [id: string, height: number])[]) => void
    switchTo: (plain: readonly (readonly [id: string, height: number])[]) => void
  }
  /**
   * Two blocks on a stage under half a pixel tall, drawn at `scale`, the first then dropped, glided by hand
   * (`captureGlide`, `playGlide`): where the second was, and where the glide's first frame draws it, on screen.
   */
  var thinStage: (scale: number) => {was: number; first: number}
  var scopeOpening: {
    /**
     * Mounts the page anew in the scope given, drawing `page` (default `table`); the host's scope sent before the first
     * paint, as a host replays it, if `replay`; under the host's reduced motion, so a switch draws the new scope at once,
     * if `still`.
     */
    show: (scoped: boolean, replay: boolean, page?: ScopeOpeningPage, withTail?: boolean, still?: boolean) => void
    /** The host switches to the scope given: its filter, then the renderer drawing it. */
    switchTo: (scoped: boolean) => void
    /** The renderer draws the page again as it is, as it does each frame of playback. */
    redraw: () => void
    /**
     * Resolves once `least` ms have passed and every glide has ended, then a frame later, so a test reading frames sees
     * each one's last. A glide is clocked by the frames drawn (`playGlide`), so where each takes long to paint, it lasts
     * longer than its duration.
     */
    glideOver: (least: number) => Promise<void>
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
function Table({
  scoped,
  wide,
  tableScope,
  tableRows,
}: {
  scoped: boolean
  wide: boolean
  tableScope: typeof scope
  tableRows: TableRow<Option>[]
}) {
  return h(DataTable<Option>, {
    label: 'Options',
    noun: 'options',
    columns: wide ? wideColumns : columns,
    rows: tableRows,
    comparing: true,
    diff: true,
    progress: 1,
    emphasis: () => 1,
    selectedId: null,
    onSelect: ignore,
    ...(scoped ? {scope: tableScope} : {}),
  })
}

/** The scope the page last drew, which it draws again (`redraw`). */
let shownScoped = false
/** Whether the page is drawn under the host's reduced motion (`show`'s `still`). */
let stillMotion = false

/** The shell around the page: its glide across a switch of scope, and its opening on the focused item. */
function Shell({scoped, page, withTail}: {scoped: boolean; page: ScopeOpeningPage; withTail: boolean}) {
  const root = useRef<HTMLDivElement>(null)
  const environment = useMemo(() => ({reducedMotion: stillMotion}), [])
  const {reportLanding, subscribeSwitch} = useScopeGlide(root, client, scoped ? scopeOf[page] : undefined, environment, true)
  const ids = useMemo(() => new Set([focusOf[page]]), [page])
  useOpeningReveal(root, ids, page, [], client, subscribeSwitch)
  const table = h(Table, {
    scoped,
    wide: widePages.has(page),
    tableScope: scopeOf[page],
    tableRows: rewrapPages.has(page) ? rewrapRows : rows,
  })
  const content = page === 'cards' ? h(Cards, {scoped}) : placed(page, table, scoped)
  return h(
    ScopeLandingContext,
    {value: reportLanding},
    h(
      'div',
      {ref: root, className: 'pk', 'data-mode': 'comparison', ...(scoped ? {'data-scope': 'changes'} : {})},
      h(ContentView, {
        children: withTail ? h('div', null, content, h('div', {'data-entity-id': 'test:tail'}, 'After the table')) : content,
      }),
    ),
  )
}

const container = document.getElementById('root')
if (!container) throw new Error('The page has no #root')
let root: Root | undefined
let drawn: ScopeOpeningPage = 'table'
let tail = false
globalThis.scopeOpening = {
  show(scoped, replay, page = 'table', withTail = false, still = false) {
    root?.unmount()
    stillMotion = still
    shownScoped = scoped
    root = createRoot(container)
    drawn = page
    tail = withTail
    flushSync(() => root?.render(h(Shell, {scoped: false, page, withTail})))
    // The host's scope arrives right after its documents, before anything is painted.
    if (replay) send(filter(scoped))
    if (scoped) flushSync(() => root?.render(h(Shell, {scoped, page, withTail})))
  },
  switchTo(scoped) {
    send(filter(scoped))
    shownScoped = scoped
    flushSync(() => root?.render(h(Shell, {scoped, page: drawn, withTail: tail})))
  },
  redraw() {
    flushSync(() => root?.render(h(Shell, {scoped: shownScoped, page: drawn, withTail: tail})))
  },
  async glideOver(least) {
    await new Promise(resolve => {
      setTimeout(resolve, least)
    })
    const playing = () =>
      document
        .getAnimations()
        .filter(animation => animation.id === viewChangeAnimationId && animation.playState !== 'finished' && animation.playState !== 'idle')
    // A glide that starts as another ends (a reversed switch) is waited for too.
    for (let running = playing(); running.length; running = playing()) {
      await Promise.allSettled(running.map(animation => animation.finished))
    }
    await new Promise(resolve => {
      requestAnimationFrame(resolve)
    })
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

/**
 * The plain table's rows, drawn into the table under `plainRoot`, each its height and nothing else: a row it already
 * draws keeps its element, so the glide moves it.
 */
function drawPlainRows(table: Element, plain: readonly (readonly [string, number])[]) {
  const kept = new Map([...table.children].map(row => [row.getAttribute('data-entity-id'), row]))
  table.replaceChildren(
    ...plain.map(([id, height]) => {
      const row = kept.get(id) ?? document.createElement('div')
      row.className = 'pk-table-row'
      row.setAttribute('data-entity-id', id)
      if (row instanceof HTMLElement) row.style.cssText = `display: block; height: ${height}px; margin: 0; border: 0`
      row.textContent = id
      return row
    }),
  )
}
let plainRoot: HTMLElement | undefined
globalThis.plainTable = {
  show(plain) {
    root?.unmount()
    root = undefined
    plainRoot = document.createElement('div')
    plainRoot.className = 'pk'
    plainRoot.innerHTML =
      '<div class="pk-table-frame"><div class="pk-table-scroll"><div class="pk-table" style="display: block"></div></div></div>' +
      '<div data-entity-id="test:tail">After the table</div>'
    container.replaceChildren(plainRoot)
    const table = plainRoot.querySelector('.pk-table')
    if (table) drawPlainRows(table, plain)
  },
  switchTo(plain) {
    const table = plainRoot?.querySelector('.pk-table')
    if (!plainRoot || !table) throw new Error('No plain table is shown')
    const captured = captureGlide(plainRoot)
    drawPlainRows(table, plain)
    if (captured) playGlide(plainRoot, captured)
  },
}

globalThis.thinStage = scale => {
  const stage = document.createElement('div')
  stage.className = 'pk'
  Object.assign(stage.style, {height: `${thinStageHeight}px`, width: '200px', transform: `scale(${scale})`, transformOrigin: '0 0'})
  const blocks = ['first', 'second'].map(id => {
    const block = document.createElement('div')
    block.dataset.entityId = id
    Object.assign(block.style, {height: `${thinBlockHeight}px`})
    stage.appendChild(block)
    return block
  })
  container.replaceChildren(stage)
  const second = blocks[1]
  if (!second) throw new Error('The stage has no second block')
  const was = second.getBoundingClientRect().top
  const captured = captureGlide(stage)
  if (!captured) throw new Error('Could not capture the stage')
  const clock = globalThis.requestAnimationFrame
  globalThis.requestAnimationFrame = () => 0
  blocks[0]?.remove()
  playGlide(stage, captured)
  globalThis.requestAnimationFrame = clock
  return {was, first: second.getBoundingClientRect().top}
}
