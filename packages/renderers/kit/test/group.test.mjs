import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createElement, Fragment} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {DataTable, Fold, Group, Stack} from '../dist/react.js'
import {plain} from './markup.mjs'

const noop = () => undefined

const html = (props, children = createElement('table', {className: 'body'})) => renderToStaticMarkup(createElement(Group, props, children))

test('a group is a titled panel: a heading inside its header band labels the section, then its body', () => {
  const markup = html({title: 'Policies'})
  const [, labelled] = markup.match(/^<section class="pk-group" aria-labelledby="([^"]+)" data-projections-surface="group">/u)
  assert.match(
    markup,
    new RegExp(
      `<header class="pk-group-header" data-projections-surface="band"><h2 class="pk-group-title pk-type-heading" id="${labelled}"><span class="pk-group-name"><span class="pk-group-label pk-label" title="Policies"><span class="pk-breakable">Policies</span></span></span></h2></header><table class="body"></table></section>$`,
    ),
  )
  // No status, actions, meta or entity without their props.
  assert.doesNotMatch(markup, /pk-change-status|pk-group-actions|pk-group-meta|data-entity-id|data-change=/u)
  assert.match(html({title: 'Rules', level: 3}), /<h3 class="pk-group-title pk-type-heading"/u)
})

test('a code title is an identifier in the monospace font; a title in words keeps the UI font', () => {
  assert.match(
    html({title: 'parcel report', titleFont: 'code'}),
    /<span class="pk-group-label pk-label" data-projections-identifier="" data-projections-font="code" title="parcel report">/u,
  )
  assert.doesNotMatch(html({title: 'Files'}), /data-projections-identifier/u)
})

test("the subject's icon leads the title, decorative, and only with the prop", () => {
  assert.match(
    html({title: 'Workloads', icon: 'workload'}),
    /<h2 class="pk-group-title pk-type-heading" id="[^"]+"><span class="pk-group-name"><span class="pk-group-icon"><span class="pk-icon" data-icon="workload" aria-hidden="true"><\/span><\/span><span class="pk-group-label pk-label" title="Workloads"><span class="pk-breakable">Workloads<\/span><\/span><\/span><\/h2>/u,
  )
  assert.doesNotMatch(html({title: 'Workloads'}), /data-icon/u)
})

test("meta is the band's line under the heading; actions and the reserved status cell end the title's line", () => {
  const markup = html({
    title: 'Files',
    meta: '3 hooks',
    actions: createElement('button', {type: 'button', className: 'pk-button'}, 'Expand'),
    change: {status: 'modified'},
    emphasis: 0,
  })
  assert.match(
    markup,
    /<\/h2><span class="pk-group-meta pk-group-aside pk-label" id="([^"]+)"><span class="pk-breakable">.*?<\/span><\/span><div class="pk-group-actions"><button type="button" class="pk-button">Expand<\/button><\/div><span class="pk-change-status pk-group-status" data-change-footer="" data-projections-surface="status">.*?<\/span><\/header>/u,
  )
  // Text meta breaks between its words, as the title does, rather than being cut on one line (wrap before truncating).
  // The meta describes the group, outside the heading that names it.
  const [, metaId] = markup.match(/<span class="pk-group-meta pk-group-aside pk-label" id="([^"]+)">/u)
  assert.match(markup, new RegExp(`^<section class="pk-group" aria-labelledby="[^"]+" aria-describedby="${metaId}"`, 'u'))
  assert.doesNotMatch(markup.match(/<h2.*?<\/h2>/u)[0], /pk-group-aside/u)
  const meta = markup.match(/<span class="pk-group-meta pk-group-aside pk-label" id="[^"]+">(.*?)<\/span><div/u)[1]
  assert.match(meta, /^<span class="pk-breakable">3 <span class="pk-wbr"/u)
  assert.equal(plain(meta), '3 hooks')
  // An empty value, as a condition gives it (`cond && text`), is no meta: no line under the title, no description.
  for (const empty of [null, false, '']) {
    assert.doesNotMatch(html({title: 'Files', meta: empty}), /pk-group-aside|aria-describedby/u)
  }
  // The meta is the band's aside, on a line under the title (layout.css); the count is not, and stays beside the title.
  const counted = html({title: 'Files', count: {entries: [{type: 'item', item: 'a'}]}})
  assert.doesNotMatch(counted, /pk-group-aside/u)
})

test("a counted group's header counts the entries its rows are drawn from, a closed fold's items included", () => {
  const entries = [
    {type: 'item', item: 'a'},
    {type: 'fold', key: 'b', items: ['b', 'c', 'd']},
    {type: 'fold', key: 'e', items: ['e', 'f'], open: true},
    {type: 'item', item: 'e'},
    {type: 'item', item: 'f'},
  ]
  const markup = html({title: 'Workflows', count: {entries, noun: count => (count === 1 ? 'workflow' : 'workflows')}})
  assert.match(markup, /^<section class="pk-group" aria-labelledby="[^"]+" data-projections-count="6"/u)
  assert.match(markup, /<span class="pk-group-meta pk-label" data-projections-count-label="">6 workflows<\/span>/u)
  assert.match(html({title: 'Declarations', count: {entries: entries.slice(0, 1)}}), /data-projections-count-label="">1<\/span>/u)
  // Cut short, it reads how many it lists of how many it is cut from, and names them; drawn whole, only the count.
  const cut = html({title: 'Workflows', count: {entries, source: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], noun: () => 'workflows'}})
  assert.match(
    cut,
    /data-projections-count="6" data-projections-count-total="8" data-projections-count-source="\[&quot;a&quot;,&quot;b&quot;,&quot;c&quot;,&quot;d&quot;,&quot;e&quot;,&quot;f&quot;,&quot;g&quot;,&quot;h&quot;\]"/u,
  )
  assert.match(cut, /data-projections-count-label="">6 of 8 workflows<\/span>/u)
  assert.match(
    html({title: 'Workflows', count: {entries, source: ['a', 'b', 'c', 'd', 'e', 'f']}}),
    /data-projections-count-label="">6<\/span>/u,
  )
})

test('in a comparison the status states the change in proportion to emphasis, and a removed group is marked', () => {
  const removed = {status: 'removed'}
  const shown = html({title: 'legacy', change: removed, emphasis: 1, mark: removed})
  assert.match(shown, /^<section class="pk-group" aria-labelledby="[^"]+" data-projections-surface="group" data-change="removed">/u)
  // The title is diff text, which the kit strikes through in a removed group.
  assert.match(shown, /class="pk-group-label pk-label pk-diff-text"/u)
  assert.equal(plain(shown.match(/<span class="pk-change-status pk-group-status".*?<\/header>/u)[0]), 'Removed')
  // At zero emphasis the cell stays reserved and empty, and nothing else changes.
  const quiet = html({title: 'legacy', change: removed, emphasis: 0, mark: removed})
  assert.match(quiet, /<span class="pk-change-status pk-group-status" data-change-footer="" data-projections-surface="status"><\/span>/u)
  // A status of two parts, which may wrap, is laid out unseen and unheard instead, so it keeps its height.
  const twice = html({title: 'legacy', change: {status: 'modified', renamed: true}, emphasis: 0})
  assert.match(twice, /<span class="pk-status-text" style="visibility:hidden" aria-hidden="true">/u)
  // An unchanged group carries no mark.
  assert.doesNotMatch(html({title: 'help', change: {status: 'unchanged'}, mark: {status: 'unchanged'}}), /data-change=|pk-diff-text/u)
  // The kit's React styles with the base styles and their partials (`styles/*.css`) inlined where they're imported.
  const inline = path =>
    readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replaceAll(/^@import '\.\/([a-z/-]+\.css)';$/gmu, (_, file) =>
      inline(file),
    )
  const css = inline('react.css')
  // Outside a held pane: a pane shows Before as it is, its removals in their hue, struck through nowhere.
  assert.match(css, /\.pk:not\(\[data-pane\]\) \[data-change='removed'\] \.pk-diff-text \{[^}]*text-decoration: line-through/u)
})

test('a group that presents an item is its unit, and its title is the button that selects it', () => {
  const element = createElement(Group, {title: 'parcel --version', titleFont: 'code', id: 'version', selected: true, onSelect: noop}, null)
  const markup = renderToStaticMarkup(element)
  assert.match(markup, /^<section class="pk-group" aria-labelledby="[^"]+" data-entity-id="version" data-projections-surface="group">/u)
  assert.match(
    markup,
    /<button type="button" class="pk-group-label pk-label" data-projections-identifier="" data-projections-font="code" title="parcel --version" aria-pressed="true"><span class="pk-breakable">.*?<\/span><\/button>/u,
  )
  // Without onSelect the title is not a button.
  assert.doesNotMatch(html({title: 'Policies', id: 'policies'}), /<button/u)
})

test('bare captions keep their inset without insetting a table or fold in the same group', () => {
  const table = createElement(DataTable, {label: 'Runs', columns: [], rows: []})
  const fold = createElement(Fold, {noun: 'runs', count: 3, onToggle: noop})
  const children = createElement(Fragment, null, 'Runs on ', createElement('code', null, 'ubuntu-latest'), '.', table, fold, 'Three runs.')
  const markup = html({title: 'Test matrix'}, children)
  assert.match(markup, /<\/header><div class="pk-group-body">Runs on <code>ubuntu-latest<\/code>\.<\/div><div class="pk-table-frame">/u)
  assert.match(markup, /class="pk-fold[^"]*".*<div class="pk-group-body">Three runs\.<\/div><\/section>$/u)
  assert.match(html({title: 'Test matrix', padded: true}, children), /<div class="pk-group-body">Runs on .*<div class="pk-table-frame">/u)
  assert.doesNotMatch(html({title: 'Test matrix', flush: true}, children), /pk-group-body/u)
})

test('a table composed in a stack or element of its own stays outside the caption beside it', () => {
  const table = createElement(DataTable, {label: 'Runs', columns: [], rows: []})
  const stacked = createElement(Stack, {gap: 3}, table)
  const wrapped = createElement('div', {className: 'own'}, table)
  for (const holder of [stacked, wrapped]) {
    const markup = html(
      {title: 'Test matrix'},
      createElement(Fragment, null, 'Runs on ', createElement('code', null, 'ubuntu'), '.', holder),
    )
    assert.match(markup, /<\/header><div class="pk-group-body">Runs on <code>ubuntu<\/code>\.<\/div><div class="(pk-stack|own)/u)
  }
})

test("a padded group insets its body by the band's inset; a flush one runs the renderer's rows edge to edge", () => {
  assert.match(
    html({title: 'Notes', padded: true}),
    /<\/header><div class="pk-group-body"><table class="body"><\/table><\/div><\/section>$/u,
  )
  assert.match(html({title: 'Notes'}), /<\/header><table class="body"><\/table><\/section>$/u)
  assert.match(html({title: 'Notes', flush: true}), /^<section class="pk-group pk-group-flush" /u)
  // Words alone have no box for CSS to set in, so the group gives them its padded body, unless it is flush.
  assert.match(html({title: 'Ledger'}, 'GET /v1/orders'), /<\/header><div class="pk-group-body">GET \/v1\/orders<\/div><\/section>$/u)
  assert.match(html({title: 'Ledger', flush: true}, 'GET /v1/orders'), /<\/header>GET \/v1\/orders<\/section>$/u)
  // So do words interpolated beside a value, or in a fragment, which arrive as arrays.
  const count = renderToStaticMarkup(createElement(Group, {title: 'Count'}, 'Count: ', 3))
  assert.match(count, /<\/header><div class="pk-group-body">Count: 3<\/div><\/section>$/u)
  const fragment = renderToStaticMarkup(
    createElement(Group, {title: 'Note'}, createElement(Fragment, null, 'held ', createElement('code', null, 'v2'))),
  )
  assert.match(fragment, /<\/header><div class="pk-group-body">held <code>v2<\/code><\/div><\/section>$/u)
  const css = readFileSync(new URL('../styles/layout.css', import.meta.url), 'utf8')
  assert.match(
    css,
    /\.pk \.pk-group > :is\(\.pk-card-grid, \.pk-group-body\),\n\.pk \.pk-group > \.pk-stack > \.pk-card-grid \{\n {2}padding: var\(--projections-space-3\);/u,
  )
  assert.match(
    css,
    /\.pk \.pk-group-header \{[^}]*padding-block: var\(--projections-space-1\);\n {2}padding-inline: var\(--projections-space-3\);/u,
  )
})
