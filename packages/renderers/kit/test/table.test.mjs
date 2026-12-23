import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {parseControls} from '@githubnext/projections-renderer-sdk/protocol'
import {
  groupRows,
  nextSort,
  parseTableSort,
  scheduleSteps,
  sortTableRows,
  stepHolds,
  tableSortControls,
  tableSortOf,
  tableSortValue,
} from '../dist/index.js'
import {DataTable, useTableProps} from '../dist/react.js'
import {drawnBeyondScope, tableTracks} from '../dist/react/data-table.js'

const noop = () => undefined

const columns = [
  {id: 'name', label: 'Name', value: item => item.name},
  {id: 'lines', label: 'Lines', value: item => item.lines, sort: 'number'},
  {id: 'owner', label: 'Owner', value: item => item.owner},
]
const unchanged = (id, item) => ({id, before: item, after: item, status: 'unchanged'})
const rows = [
  unchanged('b', {name: 'beta', lines: 30, owner: 'x'}),
  {id: 'r', before: {name: 'gone', lines: 50, owner: 'y'}, status: 'removed'},
  {id: 'a', after: {name: 'alpha', lines: 10, owner: 'x'}, status: 'added'},
  {id: 'm', before: {name: 'mid', lines: 5, owner: 'y'}, after: {name: 'mid', lines: 40, owner: 'y'}, status: 'modified'},
  unchanged('n', {name: 'none', owner: 'z'}),
]
const ids = list => list.map(row => row.id)

test('a comparison sorts by After, Before for a removed row, with missing values last either way', () => {
  assert.deepEqual(ids(sortTableRows(rows, columns, {column: 'lines', direction: 'ascending'})), ['a', 'b', 'm', 'r', 'n'])
  assert.deepEqual(ids(sortTableRows(rows, columns, {column: 'lines', direction: 'descending'})), ['r', 'm', 'b', 'a', 'n'])
})

test('ties break by the row label, then the ID, and an unsorted table keeps its order', () => {
  const tied = [unchanged('2', {name: 'b', owner: 'x'}), unchanged('3', {name: 'a', owner: 'x'}), unchanged('1', {name: 'a', owner: 'x'})]
  assert.deepEqual(ids(sortTableRows(tied, columns, {column: 'owner', direction: 'descending'})), ['1', '3', '2'])
  assert.deepEqual(ids(sortTableRows(rows, columns, null)), ids(rows))
  assert.deepEqual(ids(sortTableRows(rows, columns, {column: 'unknown', direction: 'ascending'})), ids(rows))
})

test('strings sort naturally, and changes first keeps each part in the sort order', () => {
  const versions = ['v10', 'v2', 'V1'].map(name => unchanged(name, {name}))
  assert.deepEqual(ids(sortTableRows(versions, columns, {column: 'name', direction: 'ascending'})), ['V1', 'v2', 'v10'])
  assert.deepEqual(ids(sortTableRows(rows, columns, {column: 'name', direction: 'ascending'}, {changesFirst: true})), [
    'a',
    'r',
    'm',
    'b',
    'n',
  ])
})

test('a column with a comparison sorts by it; an unsortable one keeps the order', () => {
  const byOwnerThenName = {id: 'custom', label: 'Custom', sort: (x, y) => x.owner.localeCompare(y.owner)}
  assert.deepEqual(ids(sortTableRows(rows, [...columns, byOwnerThenName], {column: 'custom', direction: 'ascending'})), [
    'a',
    'b',
    'r',
    'm',
    'n',
  ])
  const fixed = [{...columns[0], sort: false}]
  assert.deepEqual(ids(sortTableRows(rows, fixed, {column: 'name', direction: 'ascending'})), ids(rows))
})

test('a heading flips its own sort and starts another column in its first direction', () => {
  const lines = {...columns[1], firstDirection: 'descending'}
  assert.deepEqual(nextSort(null, lines), {column: 'lines', direction: 'descending'})
  assert.deepEqual(nextSort({column: 'lines', direction: 'descending'}, lines), {column: 'lines', direction: 'ascending'})
  assert.deepEqual(nextSort({column: 'lines', direction: 'descending'}, columns[0]), {column: 'name', direction: 'ascending'})
})

test('the sort controls are valid declarations whose values round-trip', () => {
  const controls = tableSortControls({columns, default: {column: 'lines', direction: 'descending'}})
  assert.deepEqual(parseControls(controls), controls)
  assert.deepEqual(
    controls.map(control => control.id),
    ['sort', 'sortChangesFirst'],
  )
  assert.equal(controls[0].default, 'lines:descending')
  assert.equal(controls[0].choices.length, 1 + 2 * columns.length)
  assert.deepEqual(tableSortOf({sort: 'lines:descending', sortChangesFirst: true}), {
    sort: {column: 'lines', direction: 'descending'},
    changesFirst: true,
  })
  for (const sort of [null, {column: 'a.b-c', direction: 'ascending'}]) assert.deepEqual(parseTableSort(tableSortValue(sort)), sort)
  for (const value of ['none', 'lines', ':ascending', 'lines:up', 7]) assert.equal(parseTableSort(value), null)
  assert.throws(() => tableSortControls({columns: [{id: 'has space', label: 'X', value: () => 1}]}))
})

const table = props =>
  renderToStaticMarkup(createElement(DataTable, {label: 'Files', columns, rows, comparing: true, onSortChange: noop, ...props}))

test('the table is a labelled table whose sorted heading says its direction', () => {
  const markup = table({sort: {column: 'lines', direction: 'descending'}})
  assert.match(markup, /role="table" aria-label="Files"/u)
  assert.equal(markup.match(/aria-sort="descending"/gu)?.length, 1)
  assert.match(
    markup,
    /role="columnheader"[^>]*aria-sort="descending"[^>]*><button type="button" class="pk-table-sort"[^>]*><span class="pk-table-text pk-label">Lines/u,
  )
  assert.equal(markup.match(/role="rowheader"/gu)?.length, rows.length)
})

test("a row's status at the end of its heading takes no column, says its change in words and keeps its room on every row", () => {
  const markup = table({statusPlacement: 'heading', diff: true, emphasis: () => 1, onSelect: noop})
  assert.doesNotMatch(markup, /pk-table-status/u)
  assert.doesNotMatch(markup, />Change</u)
  assert.doesNotMatch(markup, /grid-template-columns:[^;"]*max-content"/u)
  assert.equal(markup.match(/role="columnheader"/gu)?.length, columns.length)
  // Every row's heading holds the icon's room, inside the button that selects it; only a changed row's says its change.
  assert.equal(markup.match(/data-status="heading"><button[^>]*>(?:(?!<\/button>).)*pk-table-glyph/gu)?.length, rows.length)
  const row = id => markup.slice(markup.indexOf(`data-entity-id="${id}"`)).split('role="row"')[0]
  assert.match(row('m'), /title="Modified"[^>]*>.*<span class="sr-only">Modified<\/span>/u)
  assert.match(row('a'), /<span class="sr-only">Added<\/span>/u)
  assert.doesNotMatch(row('b'), /sr-only/u)
  // The default keeps the Change column, and no heading icon.
  const column = table({diff: true, emphasis: () => 1})
  assert.match(column, /pk-table-status/u)
  assert.doesNotMatch(column, /pk-table-glyph|data-status="heading"/u)
  // An extraction says no change anywhere.
  assert.doesNotMatch(table({statusPlacement: 'heading', comparing: false}), /pk-table-glyph|pk-table-status/u)
})

test('the Changes scope shows a row whose alias it shows, and reports every ID a drawn row presents beyond it', () => {
  const ordered = ['a', 'b', 'c', 'd', 'e'].map(id => unchanged(id, {name: id, lines: 1, owner: 'x'}))
  const aliased = ordered.map(row => (row.id === 'c' ? {...row, aliases: ['c->d']} : row))
  const shown = new Set(['a', 'c->d', 'e'])
  const scoped = props => table({rows: aliased, comparing: true, scope: {changes: shown, context: new Set(), shown}, ...props})
  const markup = scoped()
  // Shown through its alias, "c" is a row of its own; "b" and "d" are each a lone row between shown ones.
  assert.match(markup, /data-entity-id="c" data-entity-aliases/u)
  assert.doesNotMatch(markup, /data-fold=/u)
  // Without the alias "b", "c" and "d" fold together.
  assert.match(table({rows: ordered, scope: {changes: shown, context: new Set(), shown}}), /data-fold="closed"/u)
  // What the host hears is drawn beyond its scope: the lone rows, and the shown row's own ID, but nothing in an opened
  // fold.
  const item = row => ({type: 'item', item: row})
  assert.deepEqual(drawnBeyondScope(aliased.map(item), shown), ['b', 'c', 'd'])
  const [a, b, c, d, e] = aliased
  assert.deepEqual(
    drawnBeyondScope([item(a), {type: 'fold', key: 'b', items: [b, c, d], open: true}, item(b), item(c), item(d), item(e)], shown),
    [],
  )
})

test('changes come first with the status in the heading too, as with the Change column', () => {
  const order = props =>
    [...table({sort: {column: 'name', direction: 'ascending'}, changesFirst: true, ...props}).matchAll(/data-entity-id="(\w+)"/gu)].map(
      match => match[1],
    )
  assert.deepEqual(order({statusPlacement: 'heading'}), ['a', 'r', 'm', 'b', 'n'])
  assert.deepEqual(order({statusPlacement: 'heading'}), order({}))
})

test("columns that share a width take the spare width between them; a column's alignment, tint and divider mark its cells", () => {
  const layout = [
    {...columns[0]},
    {...columns[1], width: 'equal', align: 'center', divider: true},
    {...columns[2], width: 'equal', tint: true},
  ]
  // The first column fits its content beside them, and no spare track follows: the shared columns take it.
  assert.equal(
    tableTracks(layout, false),
    'fit-content(var(--pk-table-fit-max)) minmax(var(--pk-table-equal-min, min-content), 1fr) minmax(var(--pk-table-equal-min, min-content), 1fr)',
  )
  assert.equal(
    tableTracks(layout, true),
    'fit-content(var(--pk-table-fit-max)) minmax(var(--pk-table-equal-min, min-content), 1fr) minmax(var(--pk-table-equal-min, min-content), 1fr) max-content',
  )
  const heading = table({columns: layout, statusPlacement: 'heading'})
  assert.equal(heading.match(/role="columnheader"[^>]*data-align="center"[^>]*data-divider=""/gu)?.length, 1)
  assert.equal(heading.match(/role="cell" class="pk-table-cell" data-align="center" data-divider=""/gu)?.length, rows.length)
  // The tinted column's cells and heading are marked (its hairlines edge both; the tint itself is the body's, table-
  // columns.css); it reaches the frame's right edge, with no Change column after it.
  assert.equal(heading.match(/data-tint="" data-frame-end=""/gu)?.length, rows.length + 1)
  assert.match(heading, /role="columnheader"[^>]*data-tint=""/u)
  assert.doesNotMatch(table({columns: layout}), /data-frame-end/u)
  // The first column's leading edge is the frame's: it draws no divider.
  assert.doesNotMatch(table({columns: [{...columns[0], divider: true}, columns[1]]}), /data-divider/u)
  // Where every column fits, a spare track follows the last, which then doesn't reach the frame's edge.
  const fitted = layout.map(column => ({...column, width: 'fit'}))
  assert.doesNotMatch(table({columns: fitted, statusPlacement: 'heading'}), /data-frame-end/u)
})

test('a row presents its aliases to the host, and a row without them draws as before', () => {
  const aliased = rows.map(row => (row.id === 'm' ? {...row, aliases: ['m->b', 'm->n']} : row))
  const markup = table({rows: aliased})
  assert.match(markup, /data-entity-id="m" data-entity-aliases="\[&quot;m-&gt;b&quot;,&quot;m-&gt;n&quot;\]"/u)
  assert.equal(markup.match(/data-entity-aliases/gu)?.length, 1)
  assert.equal(table({rows: rows.map(row => ({...row, aliases: []}))}), table())
})

test('the diff draws a changed cell as was and now, and marks only the innermost changes', () => {
  const markup = table({diff: true, emphasis: () => 1})
  const modified = markup.slice(markup.indexOf('data-entity-id="m"'), markup.indexOf('data-entity-id="n"'))
  assert.match(
    modified,
    /<del class="pk-change-pill" data-change="removed"><span class="sr-only">was <\/span><span class="pk-label"><span class="pk-breakable">5<\/span><\/span><\/del>/u,
  )
  assert.match(
    modified,
    /<ins class="pk-change-pill" data-change="added"><span class="sr-only">, now <\/span><span class="pk-label"><span class="pk-breakable">40<\/span><\/span><\/ins>/u,
  )
  const removed = markup.slice(markup.indexOf('data-entity-id="r"'), markup.indexOf('data-entity-id="a"'))
  assert.match(removed, /pk-region/u)
  assert.doesNotMatch(removed, /pk-change-pill/u)
  assert.match(removed, /pk-diff-text/u)
})

test('an added or removed row leaves its stripe only while its tint shows', () => {
  const striped = markup => [...markup.matchAll(/data-entity-id="(\w+)"[^>]*data-stripe=""/gu)].map(match => match[1])
  const tinted = id => id === 'r' || id === 'a'
  const off = striped(table({diff: true, emphasis: () => 0}))
  assert.ok(off.some(tinted))
  assert.deepEqual(
    striped(table({diff: true, emphasis: () => 1})),
    off.filter(id => !tinted(id)),
  )
})

test('the Changes scope folds each run of unshown rows, in the sorted order', () => {
  const markup = table({
    diff: true,
    emphasis: () => 1,
    sort: {column: 'lines', direction: 'ascending'},
    scope: {shown: new Set(['a', 'r'])},
    noun: 'files',
  })
  // Sorted a, b, m, r, n: b and m fold between a and r; n alone stays a row.
  assert.deepEqual(
    [...markup.matchAll(/data-entity-id="(\w)"|"pk-fold-label">(\d) unchanged files/gu)].map(match => match[1] ?? `fold ${match[2]}`),
    ['a', 'fold 2', 'r', 'n'],
  )
  assert.match(markup, /role="row" class="pk-table-row pk-table-fold"><div role="cell" class="pk-table-fold-cell">/u)
})

test('an unchanged row whose values vary within tolerance draws no change', () => {
  const varied = {id: 'v', before: {name: 'v', lines: 10, owner: 'x'}, after: {name: 'v', lines: 11, owner: 'x'}, status: 'unchanged'}
  const markup = renderToStaticMarkup(
    createElement(DataTable, {label: 'Files', columns, rows: [varied], comparing: true, diff: true, emphasis: () => 1}),
  )
  assert.doesNotMatch(markup, /pk-change-pill|data-change=/u)
})

test('a value only one version has is one pill, and a changed cell reserves both widths', () => {
  const grown = {id: 'g', before: {name: 'g', owner: 'x'}, after: {name: 'g', lines: 1000000, owner: 'x'}, status: 'modified'}
  const diff = renderToStaticMarkup(
    createElement(DataTable, {label: 'Files', columns, rows: [grown], comparing: true, diff: true, emphasis: () => 1}),
  )
  assert.doesNotMatch(diff, /<del/u)
  assert.match(
    diff,
    /<ins class="pk-change-pill" data-change="added"><span class="sr-only">now <\/span><span class="pk-label"><span class="pk-breakable">1,<span class="pk-wbr"><\/span>000,<span class="pk-wbr"><\/span>000<\/span><\/span><\/ins>/u,
  )
  const shrunk = {...grown, before: grown.after, after: {name: 'g', lines: 1, owner: 'x'}}
  const moving = renderToStaticMarkup(
    createElement(DataTable, {label: 'Files', columns, rows: [shrunk], comparing: true, progress: 0.8, emphasis: () => 0}),
  )
  // The version shown, the other unseen, and both as the pills emphasis draws them, unmarked, so marking the cell moves
  // nothing.
  assert.match(
    moving,
    /<span class="pk-table-reserve"><span class="pk-table-text pk-label">1<\/span><span class="pk-table-reserve-other pk-label" aria-hidden="true">1,000,000<\/span><span class="pk-table-reserve-other" aria-hidden="true"><span class="pk-table-value pk-table-value-room"><span class="pk-label">1<\/span><\/span><\/span><span class="pk-table-reserve-other" aria-hidden="true"><span class="pk-table-value pk-table-value-room"><span class="pk-label">1,000,000<\/span><\/span><\/span><\/span>/u,
  )
})

test('a column whose font differs between versions sets each side of a change in its own font', () => {
  const summary = [
    ...columns,
    {id: 'summary', label: 'Summary', value: item => item.summary, font: item => (item.summary === 'run()' ? 'code' : 'text')},
  ]
  const changed = {
    id: 's',
    before: {name: 's', owner: 'x', summary: 'Runs it'},
    after: {name: 's', owner: 'x', summary: 'run()'},
    status: 'modified',
  }
  const diff = renderToStaticMarkup(
    createElement(DataTable, {label: 'Jobs', columns: summary, rows: [changed], comparing: true, diff: true, emphasis: () => 1}),
  )
  // The old words in the text font, the new code marked as code.
  assert.match(
    diff,
    /<del class="pk-change-pill" data-change="removed"[^>]*><span class="sr-only">was <\/span><span class="pk-label"><span class="pk-breakable">Runs /u,
  )
  assert.match(
    diff,
    /<ins class="pk-change-pill" data-change="added"[^>]*>(?:(?!<\/ins>).)*<span data-projections-identifier="">(?:(?!<\/ins>).)*run(?:<[^>]+>)*\(\)/u,
  )
})

test("a column's font is declared on its cells, unless it gives none or a row's versions take different fonts", () => {
  // Declared, the `code-font` check takes a cell at its word: a list of parameters in a code column is code, and a
  // version mentioned in a text column's description is words.
  const declared = [{...columns[0], font: 'code'}, columns[1], {...columns[2], font: 'text'}]
  const markup = table({columns: declared})
  assert.equal(markup.match(/role="rowheader"[^>]*data-projections-font="code"/gu)?.length, rows.length)
  assert.equal(markup.match(/role="cell"[^>]*data-projections-font="text"/gu)?.length, rows.length)
  assert.equal(markup.match(/data-projections-font=/gu)?.length, rows.length * 2)
  // A font chosen per row is declared where the row's versions agree, and left to the check where they don't.
  const chosen = [columns[0], {...columns[2], font: item => (item.owner === 'y' ? 'code' : 'text')}]
  const mixed = {id: 'x', before: {name: 'x', owner: 'y'}, after: {name: 'x', owner: 'z'}, status: 'modified'}
  const per = table({columns: chosen, rows: [unchanged('c', {name: 'c', owner: 'y'}), unchanged('t', {name: 't', owner: 'z'}), mixed]})
  assert.match(per, /data-entity-id="c"(?:(?!role="row").)*data-projections-font="code"/u)
  assert.match(per, /data-entity-id="t"(?:(?!role="row").)*data-projections-font="text"/u)
  assert.doesNotMatch(per.slice(per.indexOf('data-entity-id="x"')), /data-projections-font/u)
  assert.doesNotMatch(table(), /data-projections-font/u)
})

test('a code side of a mixed-font change breaks between its words, and a missing code side draws no pill', () => {
  const summary = [
    ...columns,
    {id: 'summary', label: 'Summary', value: item => item.summary ?? '', font: item => (item.summary === 'Runs it' ? 'text' : 'code')},
  ]
  const long = {
    id: 'l',
    before: {name: 'l', owner: 'x', summary: 'Runs it'},
    after: {name: 'l', owner: 'x', summary: 'orderFulfillmentCoordinatorService.run()'},
    status: 'modified',
  }
  const gained = {id: 'g', before: {name: 'g', owner: 'x'}, after: {name: 'g', owner: 'x', summary: 'Runs it'}, status: 'modified'}
  const diff = renderToStaticMarkup(
    createElement(DataTable, {label: 'Jobs', columns: summary, rows: [long, gained], comparing: true, diff: true, emphasis: () => 1}),
  )
  // The code is marked as code and set as breakable text.
  assert.match(diff, /<span data-projections-identifier=""><span class="pk-breakable">/u)
  // The row that gains a summary in words, its missing old one in the code font, shows only the added pill.
  const row = diff.slice(diff.indexOf('data-entity-id="g"'))
  assert.doesNotMatch(row.slice(0, row.indexOf('pk-table-status')), /<del/u)
})

test('the progress modes show the version reached and nothing changed at the endpoints', () => {
  const before = table({progress: 0, emphasis: () => 0})
  assert.doesNotMatch(before, /data-change="/u)
  assert.match(before, /data-entity-id="a"[^>]*inert=""[^>]*aria-hidden="true" style="--emphasis:0;opacity:0"/u)
  assert.doesNotMatch(before, /data-entity-id="b"[^>]*inert/u)
  const moving = table({progress: 0.7, emphasis: row => (row.status === 'unchanged' ? 0 : 0.5)})
  const modified = moving.slice(moving.indexOf('data-entity-id="m"'), moving.indexOf('data-entity-id="n"'))
  assert.match(
    modified,
    /class="pk-change-pill pk-table-value" data-change="added"><span class="sr-only">now <\/span><span class="pk-label">40<\/span>/u,
  )
  const settled = table({progress: 1, emphasis: () => 0})
  assert.doesNotMatch(settled, /pk-change-pill/u)
})

test('useTableProps changes each row in its own step: nothing while the host holds, and the revisions at the ends', () => {
  const changed = [
    {id: 'm', before: {name: 'mid', lines: 5, owner: 'y'}, after: {name: 'mid', lines: 40, owner: 'y'}, status: 'modified'},
    {id: 'a', after: {name: 'alpha', lines: 10, owner: 'x'}, status: 'added'},
    {id: 'r', before: {name: 'gone', lines: 50, owner: 'y'}, status: 'removed'},
    // A change no step names (as a custom comparator may leave one).
    {id: 'u', before: {name: 'loose', lines: 1, owner: 'z'}, after: {name: 'loose', lines: 2, owner: 'z'}, status: 'modified'},
  ]
  const step = (index, entities, extra) => ({index, kind: 'modify', entities, relationships: [], ...extra})
  const schedule = scheduleSteps({
    // The removal is a relationship's step: a table may list relationships too.
    steps: [step(0, ['m']), step(1, ['a'], {adds: true}), {index: 2, kind: 'remove', entities: [], relationships: ['r'], removes: true}],
    reverse: 'mirror',
  })
  const View = ({progress}) =>
    createElement(DataTable, {
      ...useTableProps({
        comparing: true,
        diff: false,
        progress,
        emphasis: () => 0,
        selectedId: null,
        onSelect: noop,
        locale: 'en',
        controls: {},
        setControl: noop,
        schedule,
      }),
      label: 'Files',
      columns,
      rows: changed,
    })
  const at = progress => renderToStaticMarkup(createElement(View, {progress}))
  for (const {start, end} of stepHolds(schedule)) {
    // Forward and backward through each hold: the frame stays the same.
    const inside = [0.01, 0.5, 0.99].map(share => start + (end - start) * share)
    const frames = [...inside, ...inside.toReversed()].map(at)
    assert.ok(
      frames.every(frame => frame === frames[0]),
      `the hold ${start}–${end} draws one frame`,
    )
  }
  // The row's Lines cell: its second.
  const shown = (markup, id) => {
    const row = markup.slice(markup.indexOf(`data-entity-id="${id}"`)).split('data-entity-id=')[1] ?? ''
    return [...row.matchAll(/class="pk-table-text pk-label"[^>]*>([^<]*)</gu)][1]?.[1]
  }
  assert.equal(shown(at(0), 'm'), '5')
  assert.equal(shown(at(1), 'm'), '40')
  assert.equal(shown(at(0), 'u'), '1')
  assert.equal(shown(at(1), 'u'), '2', 'a change no step names shows After at the end')
  assert.match(at(1), /data-entity-id="r"[^>]*inert/u)
  // Gone from the hold after its own step, not only at the end.
  const last = stepHolds(schedule).at(-1)
  assert.match(at((last.start + last.end) / 2), /data-entity-id="r"[^>]*inert/u)
  assert.doesNotMatch(at(1), /data-entity-id="a"[^>]*inert/u)
})

test('a value a modified row gains, its column giving an empty string before, is one added pill', () => {
  // As a renderer's column gives a field one version lacks: an empty string.
  const login = [...columns, {id: 'login', label: 'Login method', value: item => item.login ?? ''}]
  const gained = {
    id: 'g',
    before: {name: 'app id', owner: 'x'},
    after: {name: 'app id', owner: 'x', login: 'instagram_login'},
    status: 'modified',
  }
  const diff = renderToStaticMarkup(
    createElement(DataTable, {label: 'Settings', columns: login, rows: [gained], comparing: true, diff: true, emphasis: () => 1}),
  )
  assert.doesNotMatch(diff, /<del/u, 'no empty was pill')
  assert.match(
    diff,
    // Its words break where an identifier may (`BreakableText`).
    /<ins class="pk-change-pill" data-change="added"><span class="sr-only">now <\/span><span class="pk-label"><span class="pk-breakable">instagram_<span class="pk-wbr"><\/span>login<\/span><\/span><\/ins>/u,
  )
})

test("a cell's own text is a label; a column's rendered content keeps its own lines", () => {
  const rendered = [
    ...columns.slice(0, 1),
    {id: 'owner', label: 'Owner', value: item => item.owner, render: item => createElement('div', {className: 'owner'}, item.owner)},
  ]
  const markup = table({columns: rendered, progress: 1})
  assert.match(markup, /<span class="pk-table-text pk-label">/u)
  assert.match(markup, /<span class="pk-table-text"><div class="owner">/u)
  assert.match(markup, /<span class="pk-table-reserve-other" aria-hidden="true"><div class="owner">/u)
})

test("a column's `render` runs once for each version a cell shows, whatever it reads that content for", () => {
  for (const diff of [false, true]) {
    let calls = 0
    const counted = [
      {
        id: 'name',
        label: 'Name',
        value: item => item.name,
        render: item => {
          calls += 1
          return item.name
        },
      },
    ]
    table({columns: counted, progress: 1, diff})
    // One call for each distinct version (an unchanged row's two are one item; a modified row has two).
    const versions = new Set(rows.flatMap(row => [row.before, row.after].filter(Boolean)))
    assert.equal(calls, versions.size, `diff: ${diff}`)
  }
})

test("a wrapping column's changed value is drawn whole in the diff; another column cuts a long one", () => {
  const long = 'HealthCheckCreateSecretWhenNotFound, HealthCheckCreateQueueWhenNotFound, HealthCheckRetryOnTransientFailure'
  const row = {
    id: 'a',
    before: {name: 'a', options: 'HealthCheckCreateSecretWhenNotFound'},
    after: {name: 'a', options: long},
    status: 'modified',
  }
  // What a cell shows, its tooltips (which hold a cut value whole) left out; a word drawn breaks between its parts.
  const draw = wrap =>
    renderToStaticMarkup(
      createElement(DataTable, {
        label: 'Options',
        columns: [
          {id: 'name', label: 'Name', value: item => item.name},
          {id: 'options', label: 'Options', value: item => item.options, ...(wrap ? {wrap: true} : {})},
        ],
        rows: [row],
        comparing: true,
        diff: true,
        emphasis: () => 1,
      }),
    ).replaceAll(/ title="[^"]*"/gu, '')
  assert.match(draw(true), /Transient/u)
  assert.doesNotMatch(draw(false), /Transient/u)
  assert.match(draw(false), /…/u)
})

test("a table's groups come where their first rows do, each its rows in order, rows of no group first", () => {
  const listed = ['merge:a', 'setup:b', 'merge:c', 'loose', 'setup:d', 'merge:e']
  const groups = groupRows(listed, row => (row.includes(':') ? row.split(':')[0] : undefined))
  assert.deepEqual(groups, [
    {key: undefined, rows: ['loose']},
    {key: 'merge', rows: ['merge:a', 'merge:c', 'merge:e']},
    {key: 'setup', rows: ['setup:b', 'setup:d']},
  ])
  assert.deepEqual(
    groupRows([], () => 'x'),
    [],
  )
})

test("a group's heading is as present as its rows: absent with them while all enter or all leave, and kept in the diff", () => {
  const entering = {id: 'e', after: {name: 'e', lines: 1, owner: 'x'}, status: 'added'}
  const leaving = {id: 'l', before: {name: 'l', lines: 1, owner: 'y'}, status: 'removed'}
  const ownerOf = row => (row.after ?? row.before).owner
  const grouped = props =>
    renderToStaticMarkup(
      createElement(DataTable, {
        label: 'Files',
        columns,
        rows: [entering, leaving],
        comparing: true,
        group: row => ({key: ownerOf(row), label: `Owner ${ownerOf(row)}`}),
        ...props,
      }),
    )
  // A heading's own attributes, before its cell.
  const heading = (markup, owner) =>
    markup.match(new RegExp(`<div role="row" class="pk-table-row pk-table-group"([^>]*)><div[^>]*><span[^>]*>Owner ${owner}<`, 'u'))?.[1]
  const absent = /aria-hidden="true".*opacity:0/u
  const whole = /aria-hidden|opacity/u
  // At the start the entering group is absent and the leaving one wholly there; at the end, the other way round.
  assert.match(heading(grouped({progress: 0}), 'x'), absent)
  assert.doesNotMatch(heading(grouped({progress: 0}), 'y'), whole)
  assert.doesNotMatch(heading(grouped({progress: 1}), 'x'), whole)
  assert.match(heading(grouped({progress: 1}), 'y'), absent)
  // Midway both fade in view; in the diff both are wholly there.
  const midway = heading(grouped({progress: 0.5}), 'x')
  assert.match(midway, /opacity:0\.5/u)
  assert.doesNotMatch(midway, /aria-hidden/u)
  for (const owner of ['x', 'y']) {
    assert.doesNotMatch(heading(grouped({diff: true, progress: 0}), owner), whole)
  }
})

test("a group's presence is its most present row's, for a group of any size", async () => {
  const {groupPresence} = await import('../dist/react/data-table-presence.js')
  // More rows than one call takes arguments: an extraction holds up to 250,000 entities.
  const presences = Array.from({length: 300_000}, (_, index) => index / 300_000)
  assert.equal(
    groupPresence(presences, row => row),
    299_999 / 300_000,
  )
  assert.equal(
    groupPresence([0, 1, 0.5], row => row),
    1,
  )
  assert.equal(
    groupPresence([], () => 1),
    0,
  )
})
