import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {Chip, Chips, Fold} from '../dist/react.js'
import {plain} from './markup.mjs'

const html = element => renderToStaticMarkup(element)
const chip = props => html(createElement(Chip, props))

test('a chip is a dot, a monospace label and trailing content, in that order', () => {
  const markup = chip({label: 'bash', dot: 'var(--projections-chart-1)', children: '×3', tone: 'quiet'})
  assert.match(
    markup,
    /^<span class="pk-chip" data-projections-surface="chip"><span class="pk-chip-body"><span class="pk-chip-dot" data-projections-category="var\(--projections-chart-1\)" style="background:var\(--projections-chart-1\)" aria-hidden="true"><\/span><span class="pk-chip-label pk-label" data-projections-identifier="" data-projections-tone="quiet"><span class="pk-breakable">bash<\/span><\/span><span class="pk-chip-trailing pk-label">×3<\/span><\/span><\/span>$/u,
  )
  assert.doesNotMatch(chip({label: 'Reads files', font: 'text'}), /data-projections-identifier/u)
  // Without its own emphasis a chip follows the item around it.
  assert.doesNotMatch(chip({label: 'x', change: 'added'}), /--emphasis/u)
})

test('a changed chip is painted in its hue, or only signed and said when it leaves with its owner', () => {
  assert.match(
    chip({label: 'x', change: 'modified', emphasis: 0.4}),
    /data-change="modified" data-chip-change="modified" style="--emphasis:0.4"/u,
  )
  const unpainted = chip({label: 'x', change: 'removed', paint: false, sign: true})
  assert.doesNotMatch(unpainted, /data-change=/u)
  assert.match(unpainted, /data-chip-change="removed"/u)
  assert.equal(plain(unpainted), 'Removed: x')
  assert.match(unpainted, /<span class="pk-icon pk-chip-sign" data-icon="removed" data-icon-variant="bare" aria-hidden="true"><\/span>/u)
})

test('a selectable chip is a part, or a unit of its own', () => {
  assert.match(
    chip({label: 'x', id: 'tool:x', onSelect: () => undefined}),
    /^<button type="button" class="pk-chip pk-part" data-projections-surface="chip" data-entity-id="tool:x"/u,
  )
  const unit = chip({label: 'x', id: 'tool:x', onSelect: () => undefined, unit: true, selected: true})
  assert.match(
    unit,
    /^<button type="button" class="pk-chip selected" data-projections-surface="chip" data-entity-id="tool:x" data-projections-unit="" aria-pressed="true">/u,
  )
})

test("a chip with a status reserves its tab's width and hangs the tab under it, fading with emphasis", () => {
  const status = {status: 'added'}
  const shown = chip({label: 'ls', change: 'added', status, emphasis: 1})
  assert.match(
    shown,
    /^<span class="pk-chip"[^>]*><span class="pk-chip-reserve" aria-hidden="true"><span class="pk-status-tab-room" aria-hidden="true" data-projections-surface="status"><span class="pk-status-tab pk-region" data-change="added"/u,
  )
  assert.match(
    shown,
    /<\/span><span class="pk-status-tab-room" aria-hidden="true" data-projections-surface="status"><span class="pk-status-tab pk-region" data-change="added" style="opacity:1">/u,
  )
  // At an endpoint the tab is gone but its width is still reserved, so the chip keeps one width.
  const settled = chip({label: 'ls', change: 'added', status, emphasis: 0, paint: false})
  assert.match(settled, /pk-chip-reserve.*pk-status-tab pk-region/su)
  assert.match(settled, /<span class="pk-status-tab-room" aria-hidden="true" data-projections-surface="status"><\/span><\/span>$/u)
})

test('chips are a list, with room for status tabs when asked', () => {
  const markup = html(
    createElement(Chips, {label: 'Tools', tabs: true}, createElement(Chip, {label: 'a'}), null, createElement(Chip, {label: 'b'})),
  )
  assert.match(markup, /^<ul class="pk-chips" aria-label="Tools" data-tabs=""><li class="pk-chip-item"><span class="pk-chip"/u)
  assert.equal(markup.match(/<li /gu).length, 2)
  const css = readFileSync(new URL('../styles/chips.css', import.meta.url), 'utf8')
  // On the space scale (the spacing check), a step above a tab's 18px.
  assert.match(
    css,
    /\.pk-chips\[data-tabs\] \{[^}]*row-gap: var\(--projections-space-5\);[^}]*padding-block-end: var\(--projections-space-5\);/u,
  )
  // The tab squares the chip's own corner, not the card radius.
  const regions = readFileSync(new URL('../styles/regions.css', import.meta.url), 'utf8')
  assert.match(regions, /--pk-tab-corner: calc\(var\(--pk-chip-radius, var\(--projections-radius\)\)/u)
})

test('a growing sign takes its growth in 64ths; a chip list, not the chip, keeps the room it has yet to take', () => {
  const growing = chip({label: 'x', change: 'added', sign: 0.3, emphasis: 0.5})
  assert.match(growing, /data-projections-grows="" data-chip-alone="" style="--emphasis:0.5;--projections-grow:0.296875"/u)
  assert.match(growing, /<span class="pk-icon pk-chip-sign" data-icon="added" data-icon-variant="bare" aria-hidden="true"><\/span>/u)
  // At an endpoint the sign is there, grown to nothing: the chip is drawn as an unchanged one (chips.css).
  assert.match(chip({label: 'x', change: 'removed', sign: 0}), /--projections-grow:0".*data-icon="removed"/u)
  // A whole sign, for a static comparison, doesn't grow; an unchanged chip has none to grow.
  assert.doesNotMatch(chip({label: 'x', change: 'added', sign: true}), /data-projections-grows/u)
  assert.doesNotMatch(chip({label: 'x', sign: 0.5}), /data-projections-grows|pk-chip-sign/u)
  const listed = html(createElement(Chips, {label: 'Functions'}, createElement(Chip, {label: 'x', change: 'added', sign: 0.5})))
  assert.match(listed, /data-projections-grows=""/u)
  assert.doesNotMatch(listed, /data-chip-alone/u)
})

test('a chip says its status tab in words, and without its own emphasis fades the tab with the item around it', () => {
  const renamed = chip({label: 'x', change: 'modified', status: {status: 'modified', renamed: true}})
  assert.match(renamed, /<span class="sr-only" data-change-status="modified">Renamed and modified: <\/span>/u)
  assert.match(renamed, /data-chip-inherits=""/u)
  assert.match(
    chip({label: 'x', status: {status: 'added'}}),
    /<span class="sr-only" data-change-status="added">Added: <\/span>/u,
    'a status says itself without a change',
  )
  assert.doesNotMatch(chip({label: 'x', change: 'added', status: {status: 'added'}, emphasis: 0.5}), /data-chip-inherits/u)
  const css = readFileSync(new URL('../styles/chips.css', import.meta.url), 'utf8')
  assert.match(css, /\.pk-chip\[data-chip-inherits\] > \.pk-status-tab-room \{\n {2}opacity: var\(--emphasis, 1\);/u)
})

test("a chip's dot is marked with its category, as a Swatch is, so the checks read it as a category's color", () => {
  assert.match(
    chip({label: 'bash', dot: 'var(--projections-chart-2)', category: 'shell'}),
    /<span class="pk-chip-dot" data-projections-category="shell"/u,
  )
})

test('a chip draws no trailing label when its children render nothing', () => {
  for (const children of [[false, false], [null, undefined], false, [], '', ['', false]]) {
    assert.doesNotMatch(chip({label: 'x', children}), /pk-chip-trailing/u)
  }
  assert.match(chip({label: 'x', children: [false, '×2']}), /<span class="pk-chip-trailing pk-label">×2<\/span>/u)
  assert.match(chip({label: 'x', children: 0}), /<span class="pk-chip-trailing pk-label">0<\/span>/u)
})

test('an unchanged status reserves no tab and draws none, so every chip in a comparison can carry one', () => {
  const unchanged = chip({label: 'x', status: {status: 'unchanged'}})
  assert.doesNotMatch(unchanged, /pk-status-tab pk-region/u)
  assert.equal(plain(unchanged), plain(chip({label: 'x'})))
})

test('a fold says "unchanged" itself, and warns once about a noun that already does', () => {
  const warnings = []
  const warn = console.warn
  console.warn = message => warnings.push(message)
  try {
    const fold = noun => plain(html(createElement(Fold, {count: 3, noun, onToggle: () => undefined})))
    assert.equal(fold('tools'), '3 unchanged tools')
    assert.equal(warnings.length, 0)
    fold('unchanged tools')
    fold('unchanged tools')
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /noun "unchanged tools" starts with "unchanged"/u)
  } finally {
    console.warn = warn
  }
})

test("a fold is one of the kit's marked bands, in a list and as a grid's band alike, so the surface check sees it", () => {
  for (const as of ['div', 'li', 'tr']) {
    const markup = html(createElement(Fold, {as, count: 28, noun: 'middleware', onToggle: () => undefined, className: 'pk-grid-band'}))
    assert.match(markup, new RegExp(`^<${as} class="pk-fold pk-grid-band"[^>]* data-projections-surface="band"`, 'u'))
  }
})

test("a chip's plain-string label wraps only between its words; any other label is drawn as given", () => {
  const label = markup => /<span class="pk-chip-label[^"]*"[^>]*>(.*?)<\/span><\/span>/u.exec(markup)?.[1] ?? markup
  const named = renderToStaticMarkup(createElement(Chip, {label: 'notify_on_held_login', change: 'added', font: 'text'}))
  assert.match(
    named,
    /<span class="pk-breakable">notify_<span class="pk-wbr"><\/span>on_<span class="pk-wbr"><\/span>held_<span class="pk-wbr"><\/span>login<\/span>/u,
  )
  const element = renderToStaticMarkup(createElement(Chip, {label: createElement('em', null, 'v1.2'), change: 'added'}))
  assert.doesNotMatch(label(element), /pk-breakable/u)
})
