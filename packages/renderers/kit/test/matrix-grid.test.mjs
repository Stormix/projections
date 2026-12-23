import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {MatrixGrid, matrixDrawn} from '../dist/react.js'
import {plain} from './markup.mjs'

const grid = props =>
  renderToStaticMarkup(
    createElement(MatrixGrid, {
      label: 'build runs',
      rows: {name: 'os', code: true, values: [{key: 'windows'}, {key: 'macos', change: 'added'}]},
      columns: {name: 'compiler', values: [{key: 'Transparent'}, {key: 'Background'}]},
      cell: (row, column) =>
        row === 'macos' && column === 'Background' ? null : {title: `${row} · ${column}`, ...(row === 'macos' ? {change: 'added'} : {})},
      ...props,
    }),
  )

test('a matrix names its axes once and marks each cell without repeating its headings', () => {
  const markup = grid()
  assert.match(markup, /<th scope="col" class="pk-matrix-corner pk-type-label">os × compiler<\/th>/u)
  // The table carries the grid's name too, for moving between tables.
  assert.match(markup, /<table class="pk-matrix-grid" aria-label="build runs">/u)
  assert.match(
    markup,
    /<span class="pk-matrix-cell" data-marked="" title="windows · Transparent"><span class="sr-only">windows · Transparent<\/span><\/span>/u,
  )
  // The row that arrives is a change region, said in words; the excluded combination is vacant.
  assert.match(
    markup,
    /<span class="pk-matrix-value pk-region" data-change="added" data-projections-changed-value=""><span class="pk-label pk-diff-text" data-projections-identifier="" data-projections-font="code"><span class="sr-only">Added: <\/span>macos/u,
  )
  assert.match(markup, /<span class="pk-matrix-cell" data-vacant=""><span class="sr-only">None<\/span><\/span>/u)
  // On screen the cells say nothing their headings say.
  const visible = plain(markup.replaceAll(/<span class="sr-only">.*?<\/span>/gu, ''))
  assert.equal(visible, 'os × compilerTransparentBackgroundwindowsmacos')
})

test('a cell with content of its own shows it, and the grid takes its own emphasis', () => {
  const markup = grid({emphasis: 0.5, cell: () => ({content: 'node 22'})})
  assert.match(markup, /^<figure class="pk-matrix" aria-label="build runs" style="--emphasis:0.5">/u)
  assert.match(markup, /<span class="pk-matrix-cell"><span class="pk-matrix-content pk-diff-text">node 22<\/span>/u)
})

test('a cell with nothing to show is marked and said present, and a zero is content', () => {
  const markup = renderToStaticMarkup(
    createElement(MatrixGrid, {
      label: 'flags',
      rows: {name: 'flag', values: ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(key => ({key}))},
      cell: row =>
        ({a: {content: null}, b: {content: ''}, c: {}, d: {content: 0}, e: {content: true}, f: {content: []}, g: {content: [null, false]}})[
          row
        ],
      present: 'On',
    }),
  )
  assert.equal(markup.match(/<span class="pk-matrix-cell" data-marked=""><span class="sr-only">On<\/span><\/span>/gu)?.length, 6)
  assert.match(
    markup,
    /<span class="pk-matrix-cell"><span class="pk-matrix-content pk-diff-text">0<\/span><span class="sr-only"><\/span><\/span>/u,
  )
})

test('a single axis laid across is one row of cells under its values, its name before them', () => {
  const markup = renderToStaticMarkup(
    createElement(MatrixGrid, {
      label: 'test runs',
      across: true,
      rows: {name: 'node', code: true, values: [{key: '22'}, {key: '24', change: 'added'}]},
      cell: row => ({title: `node ${row}`, ...(row === '24' ? {change: 'added'} : {})}),
    }),
  )
  const text = plain(markup)
  assert.equal(markup.match(/<tr>/gu)?.length, 2)
  assert.match(markup, /<thead><tr><th scope="col" class="pk-matrix-corner pk-type-label">node<\/th><th scope="col">/u)
  assert.match(
    markup,
    /<tbody><tr><th scope="row"><span class="sr-only">test runs<\/span><\/th><td><span class="pk-matrix-cell" data-marked="" title="node 22">/u,
  )
  assert.match(text, /Added: node 24/u)
})

test("a cell holding one of the renderer's labels lays it out alone; content mixing words and labels stays as it is", () => {
  const label = text => createElement('span', {className: 'pk-label'}, text)
  const only = grid({cell: () => ({content: label('x64')})})
  assert.match(only, /<span class="pk-matrix-content pk-diff-text" data-label-only=""><span class="pk-label">x64<\/span>/u)
  const mixed = grid({cell: () => ({content: createElement('span', null, label('Node'), ' ', label('20'))})})
  assert.doesNotMatch(mixed, /data-label-only/u)
  assert.doesNotMatch(grid({cell: () => ({content: 'node 22'})}), /data-label-only/u)
})

test('a grid draws each value along its axes once, a row a change when it or any of its cells is', () => {
  const rows = {name: 'os', values: [{key: 'windows'}, {key: 'linux'}, {key: 'macos', change: 'added'}]}
  const columns = {name: 'compiler', values: [{key: 'gcc'}, {key: 'clang', change: 'removed'}]}
  const change = (row, column) => (row === 'linux' && column === 'gcc' ? 'modified' : 'unchanged')
  assert.deepEqual(matrixDrawn(rows, columns, change), {items: 5, changes: 3})
  // One axis: each value with its one cell.
  assert.deepEqual(
    matrixDrawn(rows, undefined, () => undefined),
    {items: 3, changes: 1},
  )
})

test("a cell that draws an item carries its ID; one that doesn't carries none", () => {
  const markup = grid({cell: (row, column) => ({id: `run:${row}:${column}`, change: row === 'macos' ? 'added' : undefined})})
  assert.match(markup, /<span class="pk-matrix-cell" data-marked="" data-entity-id="run:windows:Transparent">/u)
  assert.match(markup, /<span class="pk-matrix-cell pk-region" data-marked="" data-entity-id="run:macos:Transparent" data-change="added"/u)
  assert.doesNotMatch(grid(), /data-entity-id/u)
})

test('with onSelect, a cell that draws an item is a unit the host selects, marked when selected', () => {
  const selected = []
  const markup = grid({
    cell: (row, column) => ({id: `run:${row}:${column}`}),
    onSelect: id => selected.push(id),
    selectedId: 'run:windows:Background',
  })
  assert.match(
    markup,
    /<button class="pk-matrix-cell" type="button" data-projections-unit="" data-projections-select="" aria-pressed="false" data-marked="" data-entity-id="run:windows:Transparent">/u,
  )
  assert.match(
    markup,
    /<button class="pk-matrix-cell selected" type="button" data-projections-unit="" data-projections-select="" aria-pressed="true"/u,
  )
})
