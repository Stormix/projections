// The opening reveal page's script (opening-reveal.spec.ts bundles it): a list of rows in a scroll container that opens
// on the one a host's focus names (`useOpeningReveal`), in a frame that starts short, as a hugging card's frame is before its renderer
// asks for its height, and grows when the test says (`globalThis.openingReveal.grow`); the host's messages to it are
// the test's (`send`).
import {createElement as h, useRef} from 'react'
import {flushSync} from 'react-dom'
import {createRoot} from 'react-dom/client'
import type {HostMessage} from '@githubnext/projections-renderer-sdk/protocol'
import {useOpeningReveal, type HostMessages} from '../src/react/shell/opening-reveal.js'

/**
 * What the page shows: how many rows, each `row` px tall, opened on the row `focus` names, in a frame `short` px tall,
 * the list scrolled to `start` px before it opens; the row `control` names holds a text field, which every engine tabs to.
 */
export interface RevealPage {
  rows: number
  row: number
  focus: number
  short: number
  start?: number
  control?: number
}

declare global {
  var openingReveal: {show: (page: RevealPage) => void; grow: (height: number) => void; send: (message: HostMessage) => void}
}

const listeners = new Set<(message: HostMessage) => void>()
const host: HostMessages = {
  subscribe(listener) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
}

function List({page}: {page: RevealPage}) {
  const root = useRef<HTMLDivElement>(null)
  const ids = new Set([`row:${page.focus}`])
  useOpeningReveal(root, ids, page, [], host)
  const rows = Array.from({length: page.rows}, (_, index) =>
    h(
      'div',
      {key: index, 'data-entity-id': `row:${index}`, style: {height: page.row, boxSizing: 'border-box', borderBottom: '1px solid'}},
      `Row ${index}`,
      index === page.control ? h('input', {id: 'control', 'aria-label': 'Control'}) : null,
    ),
  )
  return h('div', {ref: root, id: 'list', style: {height: '100%', overflowY: 'auto'}}, rows)
}

const frame = document.getElementById('frame')
const container = document.getElementById('root')
if (!frame || !container) throw new Error('The page has no #frame and #root')
const root = createRoot(container)
globalThis.openingReveal = {
  show(page) {
    frame.style.height = `${page.short}px`
    flushSync(() => root.render(h(List, {page})))
    const list = document.getElementById('list')
    if (list && page.start !== undefined) list.scrollTop = page.start
  },
  grow(height) {
    frame.style.height = `${height}px`
  },
  send(message) {
    for (const listener of listeners) listener(message)
  },
}
