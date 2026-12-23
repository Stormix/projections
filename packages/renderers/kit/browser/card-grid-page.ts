// The card grid page's script (card-grid.spec.ts bundles it): a `CardGrid` of job cards in a `Group`, a workflow that
// drops 14 jobs and keeps 2, or keeps 14 and adds 1, in the mode asked for, under the Changes scope or not, its
// unchanged jobs holding changes or not, drawn for a person or for a still image.
import {createElement as h} from 'react'
import {flushSync} from 'react-dom'
import {createRoot} from 'react-dom/client'
import {cardInsets, type CardInsets} from '@githubnext/projections-renderer-testing'
import {stillControls} from '../../testing/src/measure/still-controls.js'
import {CardGrid, ContentView, EntityCard, Group, RelationshipItem, RelationshipList} from '../src/react/layout-components.js'
import {Medium} from '../src/react/shell/frame.js'
import '../react.css'

export interface GridMode {
  diff: boolean
  emphasis: number
  /**
   * `removed`: 14 jobs dropped, 2 kept; `unchanged`: 14 kept, then 1 added; `after`: its After as an unchanged
   * comparison, the 15 kept.
   */
  rows: 'removed' | 'unchanged' | 'after'
  /** Under the Changes scope (`data-scope="changes"` on the kit's root). */
  scoped?: boolean
  /** The first removed job has already gone (presence 0) while the others are halfway (0.5). */
  staggered?: boolean
  /** The seventh unchanged step draws a changed relationship (marked in the diff). */
  touched?: boolean
  /**
   * Steps 13 and 14 each hold a changed item drawn inside them (`holdsChanges`), as a renderer draws an entity of the
   * card's: `marked` marks it (`data-change`), as a renderer marking its parts in every mode does; `quiet`, as at an
   * endpoint, doesn't. Left out, it is an unchanged comparison, in which nothing changes.
   */
  holding?: 'marked' | 'quiet'
  /** Drawn for a still image (`Medium` `static`), where nothing can be pressed. */
  still?: boolean
}

declare global {
  var showGrid: (mode: GridMode) => void
  var selected: string[]
  var cardInsets: () => CardInsets[]
  var stillControls: () => string[]
}

const job = (id: string) => ({id, kind: 'job', label: id})
const numbered = (prefix: string) => Array.from({length: 14}, (_, index) => `${prefix}-${String(index + 1).padStart(2, '0')}`)
const kept = (id: string) => ({id, before: job(id), after: job(id), status: 'unchanged' as const})
const sets = {
  removed: [...['build', 'test'].map(kept), ...numbered('legacy').map(id => ({id, before: job(id), status: 'removed' as const}))],
  unchanged: [...numbered('step').map(kept), {id: 'deploy', after: job('deploy'), status: 'added' as const}],
  after: [...numbered('step'), 'deploy'].map(kept),
}

const container = document.getElementById('root')
if (!container) throw new Error('The page has no #root')
const root = createRoot(container)
globalThis.selected = []
globalThis.cardInsets = cardInsets
globalThis.stillControls = stillControls
globalThis.showGrid = ({diff, emphasis, rows, scoped = false, staggered = false, touched = false, holding, still = false}) => {
  const holds = (id: string) => holding !== undefined && /^step-1[34]$/u.test(id)
  const cards = sets[rows].map(row =>
    h(EntityCard, {
      key: row.id,
      id: row.id,
      label: row.id,
      kind: 'Job',
      selected: false,
      onSelect: (id: string) => {
        globalThis.selected.push(id)
      },
      change: row,
      emphasis: row.status === 'unchanged' ? 0 : emphasis,
      ...(diff && row.status !== 'unchanged' ? {mark: row} : {}),
      ...(staggered && row.status === 'removed' ? {presence: row.id === 'legacy-01' ? 0 : 0.5} : {}),
      holdsChanges: holds(row.id),
      // Each job draws what it needs, a relationship of its own.
      children: h(
        RelationshipList,
        null,
        h(RelationshipItem, {
          id: `${row.id}:needs`,
          selected: false,
          onSelect: () => undefined,
          ...((touched && row.id === 'step-07') || (holding === 'marked' && holds(row.id)) ? {mark: {status: 'added' as const}} : {}),
          children: 'needs → setup',
        }),
      ),
    }),
  )
  flushSync(() => {
    root.render(
      h(
        'div',
        {className: 'pk', 'data-mode': 'comparison', ...(scoped ? {'data-scope': 'changes'} : {})},
        h(Medium, {
          value: still ? 'static' : 'interactive',
          children: h(ContentView, {children: h(Group, {title: 'Jobs', children: h(CardGrid, {label: 'Jobs', children: cards})})}),
        }),
      ),
    )
  })
}
