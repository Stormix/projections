import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {joinStatusLabels, statusLine, svgStatusWidth} from '../dist/index.js'
import {Badge, ChangeFooter, ChangeGlyph, Chip, StatusTab, SvgChangeStatus} from '../dist/react.js'

const status = props => renderToStaticMarkup(createElement('svg', null, createElement(SvgChangeStatus, {emphasis: 1, y: 30, ...props})))
const words = markup => [...markup.matchAll(/<text[^>]*>([^<]*)<\/text>/gu)].map(match => match[1])
const textX = markup => [...markup.matchAll(/<text x="([-\d.]+)"/gu)].map(match => Number(match[1]))
const upgrade = [{status: 'modified', glyph: '↑', icon: 'upgraded', label: 'Minor upgrade'}]

test('an explanation fits the ordinary status reservation without widening neighboring cards', () => {
  const parts = [{...upgrade[0], label: 'Implementation modified', explainsChange: true}]
  const room = svgStatusWidth([{...upgrade[0], label: 'Modified'}])
  assert.equal(svgStatusWidth(parts), room)
  assert.ok(svgStatusWidth(upgrade) > room)
  const markup = status({change: {status: 'modified'}, parts, x: 0, room})
  assert.match(markup, /data-projections-surface="status"/u)
  assert.match(markup, /<title>Implementation modified<\/title>/u)
})

test("a card's status centres its icon and word together on the band's middle", () => {
  // Outside a browser words are estimated (6.5 a character): an icon (12), its gap (2.5) and the word, centred on x.
  const total = svgStatusWidth(upgrade)
  const centred = status({change: {status: 'modified'}, parts: upgrade, x: 0, anchor: 'middle', room: 168})
  assert.deepEqual(words(centred), ['Minor upgrade'])
  assert.equal(textX(centred)[0], -total / 2 + 12 + 2.5)
  // Two parts stay one centred line.
  const two = [{status: 'renamed', glyph: '→', icon: 'moved', label: 'Moved'}, ...upgrade]
  const both = status({change: {status: 'modified', renamed: true}, parts: two, x: 100, anchor: 'middle', room: 400})
  assert.equal(textX(both)[0], 100 - svgStatusWidth(two) / 2 + 14.5)
  // The default still starts at x.
  assert.equal(textX(status({change: {status: 'added'}, x: 16}))[0], 16 + 14.5)
})

test('a status wider than its band ends in an ellipsis, whole in its tooltip', () => {
  const room = 12 + 2.5 + 6 * 6.5
  const cut = status({change: {status: 'modified'}, parts: upgrade, x: 0, anchor: 'middle', room})
  const [word] = words(cut)
  assert.ok(word.endsWith('…') && 'Minor upgrade'.startsWith(word.slice(0, -1).trimEnd()), word)
  assert.ok(12 + 2.5 + word.length * 6.5 <= room, `${word} fits ${room}`)
  assert.match(cut, /<title>Minor upgrade<\/title>/u)
  // Two parts are one line, one icon and one string, cut after a whole word like any other.
  const two = [{status: 'renamed', glyph: '→', icon: 'moved', label: 'Moved'}, ...upgrade]
  const joined = status({change: {status: 'modified', renamed: true}, parts: two, x: 0, anchor: 'middle', room: 12 + 2.5 + 11 * 6.5})
  assert.deepEqual(words(joined), ['Moved and…'])
  assert.match(joined, /<title>Moved and minor upgrade<\/title>/u)
  // Whole words carry no tooltip of their own.
  assert.doesNotMatch(status({change: {status: 'added'}, x: 0, anchor: 'middle', room: 200}), /<title>/u)
})

test('a fitting status breaks its explanation only between words, its icon on the first line', () => {
  const ported = [{status: 'modified', glyph: '~', icon: 'modified', label: 'Modified · ported to Go, same API', explainsChange: true}]
  const baselines = markup => [...markup.matchAll(/<text[^>]* y="([-\d.]+)"/gu)].map(match => Number(match[1]))
  // Estimated at 6.5 a character: 126 holds 14.5 for the icon and 17 characters a line.
  const two = status({change: {status: 'modified'}, parts: ported, x: 0, room: 126, lines: 2})
  assert.deepEqual(words(two), ['Modified · ported', 'to Go, same API'])
  assert.deepEqual(baselines(two), [16, 30])
  // Every line starts after the icon.
  assert.equal(new Set(textX(two)).size, 1)
  assert.doesNotMatch(two, /<title>/u)
  // One line where it fits, in the middle of a band laid out for two.
  assert.deepEqual(baselines(status({change: {status: 'modified'}, parts: ported, x: 0, room: 400, lines: 2})), [23])
  // Out of lines, the last keeps whole words before an ellipsis; a word wider than a line ends the text before it.
  const flag = [{...ported[0], label: 'Modified · behind flag enable_experimental_bulk_processing'}]
  const cut = status({change: {status: 'modified'}, parts: flag, x: 0, room: 170, lines: 2})
  assert.deepEqual(words(cut), ['Modified · behind flag…'])
  assert.match(cut, /<title>Modified · behind flag enable_experimental_bulk_processing<\/title>/u)
  // A last word that fits but leaves no room for the ellipsis isn't cut inside: the line before it ends instead.
  const alphabet = [{...ported[0], label: 'Modified · abcdefghijklmnopqrstuvwxyz more'}]
  assert.deepEqual(words(status({change: {status: 'modified'}, parts: alphabet, x: 0, room: 184.5, lines: 2})), ['Modified…'])
  const one = status({change: {status: 'modified'}, parts: ported, x: 0, room: 140, lines: 1})
  assert.deepEqual(words(one), ['Modified · ported…'])
})

test('a held pane of side by side or swipe emphasizes every change it shows by the host highlighting, unscheduled', async () => {
  const {stepEmphasis} = await import('../dist/index.js')
  const schedule = [{id: 's', entities: ['gone', 'new'], relationships: [], time: 0.5, radius: 0.2, hold: 0.1, travel: 1}]
  const gone = {id: 'gone', status: 'removed'}
  const fresh = {id: 'new', status: 'added'}
  // Animated: at either endpoint a step's change shows no emphasis before (or after) its window.
  assert.equal(stepEmphasis(schedule, 0, 1)(gone), 0)
  // Side by side: Before marks its removals and After its additions, as the host's highlighting says.
  assert.equal(stepEmphasis(schedule, 0, 1, 'before')(gone), 1)
  assert.equal(stepEmphasis(schedule, 1, 1, 'after')(fresh), 1)
  assert.equal(stepEmphasis(schedule, 0, 0, 'before')(gone), 0)
})

test("a change's sign grows on the progress clock, whatever the highlighting; it is whole in the diff and absent in a held pane", async () => {
  const {stepSigns} = await import('../dist/index.js')
  const schedule = [{id: 's', entities: ['gone'], relationships: [], time: 0.5, radius: 0.2, hold: 0.1, travel: 1}]
  const gone = {id: 'gone', status: 'removed'}
  const kept = {id: 'kept', status: 'unchanged'}
  const at = progress => stepSigns(schedule, progress)(gone)
  // Nothing at either endpoint or before the step; whole through the middle of the step, and back to nothing.
  assert.equal(at(0), 0)
  assert.equal(at(1), 0)
  assert.equal(at(0.25), 0)
  assert.equal(at(0.6), 1)
  for (let step = 0; step <= 100; step++) assert.ok(at(step / 100) >= 0 && at(step / 100) <= 1)
  assert.equal(stepSigns(schedule, 0.6)(kept), 0)
  assert.equal(stepSigns(schedule, 1, 'diff')(gone), 1)
  assert.equal(stepSigns(schedule, 0, 'before')(gone), 0)
})

test("each held pane marks only its side's changes: Before removals and changes, After additions and changes", async () => {
  const {paneChange, paneShows, stepEmphasis} = await import('../dist/index.js')
  const changed = {id: 'changed', status: 'modified'}
  const renamed = {id: 'renamed', status: 'unchanged', renamed: true}
  const kept = {id: 'kept', status: 'unchanged'}
  const before = stepEmphasis([], 0, 1, 'before')
  const after = stepEmphasis([], 1, 1, 'after')
  assert.deepEqual(
    [{status: 'removed'}, changed, renamed, {status: 'added'}, kept].map(change => [before(change), after(change)]),
    [
      [1, 0],
      [1, 1],
      [1, 1],
      [0, 1],
      [0, 0],
    ],
  )
  assert.equal(paneShows('removed', 'after'), false)
  assert.equal(paneShows('added', 'after'), true)
  assert.equal(paneChange('added', 'before'), 'unchanged')
  assert.equal(paneChange('modified', 'before'), 'modified')
  // Outside a pane (the diff, a transition) every change is its own.
  assert.equal(paneChange('removed', undefined), 'removed')
})

test('a single extraction reserves no room for change status: no card footer band, no group status cell', async () => {
  const {Comparing, EntityCard, Group} = await import('../dist/react.js')
  const row = {id: 'a', status: 'unchanged'}
  const card = comparing =>
    renderToStaticMarkup(
      createElement(
        Comparing,
        {value: comparing},
        createElement('ul', null, createElement(EntityCard, {id: 'a', label: 'A', onSelect: () => undefined, change: row})),
      ),
    )
  const group = comparing =>
    renderToStaticMarkup(createElement(Comparing, {value: comparing}, createElement(Group, {title: 'G', change: row}, 'body')))
  // In a comparison the band and cell are reserved even while unchanged, so status appearing never moves anything.
  assert.match(card(true), /pk-entity-card-foot/u)
  assert.match(group(true), /pk-group-status/u)
  // An extraction has no status to show: its cards end at their content.
  assert.doesNotMatch(card(false), /pk-entity-card-foot|data-change-footer/u)
  assert.doesNotMatch(card(false), /pk-frame/u)
  assert.doesNotMatch(group(false), /pk-group-status/u)
})

test('a status cut short keeps each character whole, a letter with its accent', async () => {
  const {fitWords} = await import('../dist/react/fit-words.js')
  // Three accented letters, each a letter and a combining accent: measured in code units, 4 fits one with the ellipsis.
  const accented = 'e\u0301'.repeat(3)
  assert.deepEqual(
    fitWords([accented], 4, parts => parts.join('').length),
    ['e\u0301…'],
  )
})

test('a status word whose next part is left out stays whole, however short, with an ellipsis for that part', async () => {
  const {fitWords} = await import('../dist/react/fit-words.js')
  const width = parts => parts.join(' ').length
  // Room for one word and the ellipsis, but not for any of the second word.
  assert.deepEqual(fitWords(['改', '変更'], 2, width), ['改…'])
  assert.deepEqual(fitWords(['Renamed', 'Modified'], 9, width), ['Renamed…'])
})

test("a footer words a change in its domain's words, one icon and one string, the generic word in its tooltip", () => {
  const footer = props => renderToStaticMarkup(createElement(ChangeFooter, {emphasis: 1, ...props}))
  const labels = markup => [...markup.matchAll(/pk-status-word pk-label">([^<]*)</gu)].map(match => match[1])
  const superseded = {status: 'modified', glyph: '~', icon: 'modified', label: 'Superseded'}
  const one = footer({change: {status: 'modified'}, status: superseded})
  assert.deepEqual(labels(one), ['Superseded'])
  assert.match(one, /title="Modified, Superseded"/u)
  assert.match(one, /class="pk-status-part modified" data-change-status="modified"/u)
  // A domain's words that hold the generic one already aren't prefixed with it again.
  const both = footer({change: {status: 'modified'}, status: {...superseded, label: joinStatusLabels(['Superseded', 'Modified'])}})
  assert.deepEqual(labels(both), ['Superseded and modified'])
  assert.match(both, /title="Superseded and modified"/u)
  // Without a domain's words, the generic words and tooltip.
  const generic = footer({change: {status: 'modified'}})
  assert.deepEqual(labels(generic), ['Modified'])
  assert.match(generic, /title="Modified"/u)
})

test("no status draws more than one icon: parts are joined into one string with the last part's icon and hue", () => {
  const icons = markup => [...markup.matchAll(/data-icon="([^"]+)"|<svg[^>]*class="pk-svg-icon[^"]*"[^>]*data-icon="([^"]+)"/gu)].length
  const svgIcons = markup => (markup.match(/class="pk-status-part /gu) ?? []).length
  const renamed = {status: 'modified', renamed: true}
  // A renamed and modified item, in a footer, a pill's tab and a glyph cell.
  for (const component of [ChangeFooter, StatusTab]) {
    const markup = renderToStaticMarkup(createElement(component, {change: renamed, emphasis: 1}))
    assert.equal(icons(markup), 1, component.name)
    assert.match(markup, />Renamed and modified</u, component.name)
    assert.match(markup, /data-change-status="modified"/u, component.name)
  }
  assert.equal(icons(renderToStaticMarkup(createElement(ChangeGlyph, {change: renamed, emphasis: 1}))), 1)
  // An SVG status given several parts draws one of them.
  const parts = [
    {status: 'renamed', glyph: '→', icon: 'moved', label: 'Moved'},
    {status: 'modified', glyph: '↑', icon: 'upgraded', label: 'Minor upgrade'},
    {status: 'modified', glyph: '~', icon: 'modified', label: 'Superseded'},
  ]
  const drawn = status({change: renamed, parts, x: 0, room: 1000})
  assert.equal(svgIcons(drawn), 1)
  assert.deepEqual(words(drawn), ['Moved, minor upgrade and superseded'])
  assert.deepEqual(statusLine(parts), {status: 'modified', glyph: '~', icon: 'modified', label: 'Moved, minor upgrade and superseded'})
  // A later word keeps an acronym's capitals, and a repeated word is said once.
  assert.equal(joinStatusLabels(['Added', 'MCP tool', 'Added']), 'Added and MCP tool')
})

test('a badge, a glyph cell and a chip mark the element that holds their status words, so a check reads them in any language', () => {
  const marked = markup => [...markup.matchAll(/data-change-status="([a-z]+)"[^>]*>([^<]*)/gu)].map(match => [match[1], match[2].trim()])
  assert.deepEqual(marked(renderToStaticMarkup(createElement(Badge, {status: 'modified', renamed: true}))), [
    ['renamed', ''],
    ['modified', ''],
  ])
  assert.match(
    renderToStaticMarkup(createElement(Badge, {status: 'added'})),
    /data-change-status="added"[^>]*><span class="pk-label">Added</u,
  )
  assert.match(
    renderToStaticMarkup(createElement(ChangeGlyph, {change: {status: 'removed'}, emphasis: 1})),
    /class="pk-status-text" data-change-status="removed".*<span class="sr-only">Removed<\/span>/u,
  )
  assert.match(
    renderToStaticMarkup(createElement(Chip, {label: 'a', id: 'a', change: 'added'})),
    /<span class="sr-only" data-change-status="added">Added:/u,
  )
})
