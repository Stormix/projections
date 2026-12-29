import {test} from 'node:test'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {
  cardFooterHeight,
  cardSection,
  systemDisc,
  cardHeight,
  cardIconNames,
  cardIconRoom,
  cardLabelLines,
  cardLabelRunLines,
  cardLabelWidth,
  cardLabelWrapRoom,
  cardTextMetrics,
  cardTextWidth,
  cardWidthRange,
  comparisonModel,
  createGraphTransition,
  cutText,
  diffCardText,
  entityKindLine,
  extractionModel,
  isCardIconName,
  graphCardsWidth,
  graphCardWidth,
  kindText,
  labelRoom,
  labelRunLines,
  changedMethodRoom,
  methodLabel,
  methodLabelLines,
  methodLabelRunLines,
  methodRoom,
  methodRuns,
  scheduleSteps,
  titleLines,
  wrapCut,
  wrappedLabelRoom,
  wrapText,
  wrapTitle,
} from '../dist/index.js'
import {compare, entity, extraction, relationship} from './engine.mjs'

test('a card band compares all systems and flags before grouping, wrapping or choosing a name', () => {
  const before = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight']
  const after = ['eight', ...before.slice(0, 6), 'nine']
  const band = names => [
    {label: 'Reaches', icon: 'arrow-up-right', discs: names.map(name => systemDisc(name, 'database')), empty: 'None'},
    {label: 'Flags', icon: 'flag', items: names.map(name => ({name})), more: {singular: 'flag', plural: 'flags'}},
  ]
  const {lines} = cardSection({before, after}, band, 180, 1, true).after
  const discs = lines.flatMap(line => line.discs ?? [])
  assert.equal(discs.length, 9)
  assert.deepEqual(
    discs.filter(disc => disc.mark).map(disc => [disc.name, disc.mark]),
    [
      ['nine', 'added'],
      ['seven', 'removed'],
    ],
  )
  assert.deepEqual(
    lines.filter(line => line.label === 'Flags').map(line => line.whole),
    ['nine', '+7 more flags'],
  )
  assert.ok(lines.filter(line => line.discs).length > 1)
  assert.ok(cardSection({before}, band, 320, 1, true).after.lines.every(line => !line.mark))
})

const one = (fields = {}) => ({after: {id: 'a', kind: 'service', label: 'api', ...fields}})

test("a route's label is measured with its method's pill room in place of its method and space", () => {
  // The pill (its method, padding each side) and the gap after it, in characters of code: two more than the method.
  assert.equal(methodRoom('GET'), 5)
  assert.equal(methodRoom('OPTIONS'), 9)
  assert.equal(methodLabel('GET /api/orders', 'GET'), 'GET  /api/orders')
  // Not a route: no method, or a label that doesn't lead with it and a space.
  assert.equal(methodLabel('GET /api/orders', undefined), 'GET /api/orders')
  assert.equal(methodLabel('GETTER /x', 'GET'), 'GETTER /x')
  // A label cut to one line keeps its pill's room whole, and cuts only its path in what the room leaves.
  const room = labelRoom(cardWidthRange.max, false)
  const {
    lines: [cut],
    method: drawn,
  } = methodLabelLines('OPTIONS /api/representations/{representationId}', 'OPTIONS', room, 1)
  assert.ok(cut.startsWith('OPTIONS'.padEnd(methodRoom('OPTIONS'))))
  assert.ok(cut.length <= room && cut.includes('…'), cut)
  assert.equal(drawn, 'OPTIONS')
  assert.deepEqual(methodLabelLines('GET /a', 'GET', room, 1), {lines: ['GET  /a'], method: 'GET'})
  // A method too long for a pill (a route many methods share) stays text: no room is reserved, nothing is drawn over it.
  const many = 'GET|HEAD|POST|PUT|PATCH|DELETE'
  assert.equal(methodLabel(`${many} /orders`, many), `${many} /orders`)
  assert.deepEqual(methodLabelLines(`${many} /orders`, many, room, 1), {
    lines: cardLabelLines(`${many} /orders`, room, 1),
    method: undefined,
  })
  const sharedLine = diffCardText({after: {id: 'route', kind: 'route', label: `${many} /orders`}, method: () => many}).lines.find(
    line => line.className === 'node-label',
  )
  assert.equal(sharedLine?.method, undefined)
  // A label that only starts with the method's letters (`GETTER`) doesn't lead with it: no pill, nothing cut from it.
  const getter = diffCardText({after: {id: 'getter', kind: 'route', label: 'GETTER /x'}, method: () => 'GET'}).lines.find(
    line => line.className === 'node-label',
  )
  assert.equal(getter?.method, undefined)
  assert.equal(getter?.spans.map(span => span.text).join(''), 'GETTER /x')
  // At a larger text scale the pill's room can be the method and one space: the pill is drawn all the same.
  assert.equal(methodLabel('GET /a', 'GET', 2), 'GET /a')
  const scaled = diffCardText({after: {id: 'scaled', kind: 'route', label: 'GET /a'}, method: () => 'GET', textScale: 2}).lines.find(
    line => line.className === 'node-label',
  )
  assert.equal(scaled?.method?.name, 'GET')
  assert.equal(methodLabelLines('GET /api/representations/{representationId}', 'GET', 12, 1, 2).lines[0]?.slice(0, 4), 'GET ')
  // Where the pill would leave its path too little room, the label is text, method and all, and no pill is drawn: it
  // never runs past its line.
  const narrow = methodLabelLines('OPTIONS|HEAD /a', 'OPTIONS|HEAD', 12, 1, 2)
  assert.equal(narrow.method, undefined)
  assert.ok(
    narrow.lines.every(line => line.length <= 12),
    JSON.stringify(narrow),
  )
  // A card is never sized narrower than its pill and some of its path need, so the pill it draws in the diff it draws
  // in every mode, whatever width its graph's cards share.
  const sharedRoute = {after: {id: 'route:shared', kind: 'route', label: 'OPTIONS|HEAD /api/orders'}}
  const sharedWidth = graphCardWidth(sharedRoute, {method: () => 'OPTIONS|HEAD', labelLines: 3})
  assert.equal(methodLabelLines(sharedRoute.after.label, 'OPTIONS|HEAD', labelRoom(sharedWidth, false), 3).method, 'OPTIONS|HEAD')
  // A card sizes and lays out the label as it is drawn: a pilled label needs a character more than its text.
  const route = {after: {id: 'route:GET /api/orders/{id}/items/{itemId}', kind: 'route', label: 'GET /api/orders/{id}/items/{itemId}'}}
  const plain = graphCardWidth(route)
  assert.ok(graphCardWidth(route, {method: side => side.label.split(' ')[0]}) >= plain)
  // In the diff, its first line is the pill, the rest after its room; a label that wraps (as it would without the pill,
  // after its method) goes on under it.
  const card = diffCardText({after: route.after, method: () => 'GET'})
  const [first, ...rest] = card.lines.filter(line => line.className === 'node-label')
  assert.deepEqual(first.method, {name: 'GET', x: first.method.x, textScale: 1})
  assert.equal(first.x, first.method.x + methodRoom('GET') * cardTextMetrics.monoAdvance)
  assert.ok(rest.every(line => line.method === undefined && line.x === first.method.x))
  assert.equal([first, ...rest].flatMap(line => line.spans.map(span => span.text)).join(''), '/api/orders/{id}/items/{itemId}')
  // A relabeled route shows each revision's title with its own method: the old one's line is struck (`was`), and its
  // pill, where the methods differ, is the old method's change pill (`replaced`), the new one's the new method's.
  const titles = (before, after) =>
    diffCardText({
      before: {id: 'route', kind: 'route', label: before},
      after: {id: 'route', kind: 'route', label: after},
      method: side => side.label.split(' ')[0],
    })
      .lines.filter(line => line.className === 'node-label')
      .map(line => [line.method?.name, line.method?.was, line.method?.replaced, line.spans.map(span => [span.tone, span.text])])
  assert.deepEqual(titles('GET /orders', 'POST /orders/{id}'), [
    ['GET', undefined, 'removed', [['was', '/orders']]],
    ['POST', undefined, 'added', [['now', '/orders/{id}']]],
  ])
  assert.deepEqual(titles('GET /orders', 'GET /orders/{id}'), [
    ['GET', undefined, undefined, [['was', '/orders']]],
    ['GET', undefined, undefined, [['now', '/orders/{id}']]],
  ])
  // A route whose method alone changed is one line, as `HttpMethod` draws it with `was`: both pills and the arrow's room,
  // then its path, in no change's tone.
  assert.deepEqual(titles('GET /orders', 'POST /orders'), [['POST', 'GET', undefined, [[undefined, '/orders']]]])
  const changed = diffCardText({
    before: {id: 'route', kind: 'route', label: 'GET /orders'},
    after: {id: 'route', kind: 'route', label: 'POST /orders'},
    method: side => side.label.split(' ')[0],
  }).lines.find(line => line.className === 'node-label')
  assert.equal(changed.x, changed.method.x + changedMethodRoom('GET', 'POST') * cardTextMetrics.monoAdvance)
})

test("a route's declared runs take its method's pill room as code, and keep their fonts after it", () => {
  const advance = cardTextMetrics.monoAdvance
  const widest = cardWidthRange.max - 2 * cardTextMetrics.inset
  const text = lines => lines.map(line => line.map(run => run.text).join(''))
  // A path in code lays out exactly as the label's text does with the pill's room (`methodLabelLines`), cut or not,
  // whether the method itself is declared in words or not.
  for (const label of ['GET /a', 'OPTIONS /api/representations/{representationId}', 'GET /api/orders/{id}/items/{itemId}']) {
    const [method, path] = label.split(' ')
    for (const runs of [
      [{text: label, format: 'code'}],
      [
        {text: `${method} `, format: 'text'},
        {text: path, format: 'code'},
      ],
    ]) {
      for (const max of [1, 3]) {
        const room = labelRoom(cardWidthRange.max, false)
        const laid = methodLabelRunLines(runs, label, method, room * advance, widest, max)
        const expected = methodLabelLines(label, method, room, max, 1, room)
        assert.deepEqual({lines: text(laid.lines), method: laid.method}, expected, `${label} on ${max}`)
        assert.ok(
          laid.lines.flat().every(run => run.format === 'code'),
          label,
        )
      }
    }
  }
  // A suffix in words stays in words after the pill's room, in a card and in a diff card alike.
  const label = 'POST newPet (webhook)'
  const runs = [
    {text: 'POST ', format: 'text'},
    {text: 'newPet', format: 'code'},
    {text: ' (webhook)', format: 'text'},
  ]
  const lead = 'POST'.padEnd(methodRoom('POST'))
  assert.deepEqual(methodRuns(runs, label, 'POST'), [
    {text: `${lead}newPet`, format: 'code'},
    {text: ' (webhook)', format: 'text'},
  ])
  assert.deepEqual(methodLabelRunLines(runs, label, 'POST', widest, widest), {
    lines: [
      [
        {text: `${lead}newPet`, format: 'code'},
        {text: ' (webhook)', format: 'text'},
      ],
    ],
    method: 'POST',
  })
  const line = diffCardText({after: {id: 'webhook', kind: 'route', label}, method: () => 'POST', labelRuns: () => runs}).lines.find(
    each => each.className === 'node-label',
  )
  assert.equal(line?.method?.name, 'POST')
  assert.deepEqual(
    line?.spans.map(span => [span.text, span.format]),
    [
      ['newPet', 'code'],
      [' (webhook)', 'text'],
    ],
  )
})

test("a card band item that leads with a request method draws its pill, then the rest, the pill's room taken", () => {
  const band = names => [{label: 'Runs in', icon: 'play', items: names.map(name => ({name, method: name.split(' ')[0]}))}]
  const {lines} = cardSection({before: ['GET /a'], after: ['POST /orders']}, band, 320, 1, true).after
  const [line] = lines
  assert.equal(line.method, 'POST')
  assert.equal(line.text, '/orders')
  assert.equal(line.mark, 'added')
  // Its tooltip lists the items whole, the one removed too.
  assert.equal(line.details, 'added POST /orders, removed GET /a')
  // On a narrow card the text is cut sooner for the pill's room.
  const long = names => [{label: 'Runs in', icon: 'play', items: names.map(name => ({name}))}]
  const path = '/api/v2/organizations/{organizationId}/projects'
  const [plain] = cardSection({after: [`GET ${path}`]}, long, 200, 1, false).after.lines
  const [pilled] = cardSection({after: [`GET ${path}`]}, band, 200, 1, false).after.lines
  assert.ok(pilled.text.length < plain.text.length - 'GET '.length + 1)
  // A pill that would leave its text too little room stays text too.
  const [tight] = cardSection({after: ['OPTIONS /a']}, band, 100, 1, false).after.lines
  assert.equal(tight.method, undefined)
  assert.ok(tight.text.startsWith('OPTIONS') || tight.text.startsWith('OPTI'), tight.text)
  // A method too long for a pill stays in the item's text.
  const [shared] = cardSection({after: ['GET|HEAD|POST|PUT|PATCH /orders']}, band, 320, 1, false).after.lines
  assert.equal(shared.method, undefined)
  assert.equal(shared.text, 'GET|HEAD|POST|PUT|PATCH /orders')
})

test('a card is as wide as its text needs, between the narrowest and widest card', () => {
  // Short text: the narrowest card.
  assert.equal(graphCardWidth(one()), cardWidthRange.min)
  // A label in monospace: 7.5 units a character at the default size, between 16-unit insets, rounded up to 4.
  assert.equal(graphCardWidth(one({label: 'payments-gateway-v2'})), Math.ceil((32 + 19 * 7.5) / 4) * 4)
  // A kind line with its note, and the detail at its right.
  const kindLine = () => ({text: 'Workspace', note: '+2'})
  const detail = () => '10.12.4'
  const width = graphCardWidth(one(), {kindLine, detail})
  assert.equal(width, Math.ceil((32 + 9 * 6.6 + ' · +2'.length * 6.6 + 8 + 7 * 7.5) / 4) * 4)
  // A file's text starts after its icon.
  assert.equal(graphCardWidth({after: {id: 'f', kind: 'file', label: 'src/gateway.ts'}}), Math.ceil((40 + 14 * 7.5 + 16) / 4) * 4)
  // Longer text is cut at the widest card.
  assert.equal(graphCardWidth(one({label: 'x'.repeat(60)})), cardWidthRange.max)
  // A smaller type size needs less room: VS Code's 11 px over the default 12.
  assert.ok(graphCardWidth(one({label: 'payments-gateway-v2'}), {textScale: 11 / 12}) < graphCardWidth(one({label: 'payments-gateway-v2'})))
})

test('in a comparison a card makes room for its status footer, and both revisions', () => {
  const status = () => [{status: 'modified', glyph: '~', icon: 'modified', label: 'Update in place'}]
  const row = {status: 'modified', before: {id: 'a', kind: 'service', label: 'db'}, after: {id: 'a', kind: 'service', label: 'db'}}
  assert.equal(graphCardWidth(row), cardWidthRange.min, 'one revision has no status')
  assert.equal(graphCardWidth(row, {comparing: true, status}), Math.ceil((32 + 12 + 2.5 + 15 * 6.5) / 4) * 4)
  // A renamed card is as wide as its longer name.
  const renamed = {
    status: 'unchanged',
    renamed: true,
    before: {id: 'a', kind: 'service', label: 'a'},
    after: {id: 'a', kind: 'service', label: 'a-much-longer-name'},
  }
  assert.equal(graphCardWidth(renamed), graphCardWidth({after: renamed.after}))
})

test("a graph's cards share the width its widest text needs", () => {
  const rows = ['api', 'payments-gateway-v2', 'db'].map(label => ({after: {id: label, kind: 'service', label}}))
  assert.equal(graphCardsWidth(rows), graphCardWidth(rows[1]))
  assert.equal(graphCardsWidth([]), cardWidthRange.min)
})

test('a label wraps after its dots onto as many lines as it may, on a card no wider than its widest line needs', () => {
  const name = 'Microsoft.Extensions.DependencyInjection.Abstractions'
  const widest = labelRoom(cardWidthRange.max, false)
  assert.equal(widest, 24)
  // Wrapped, whole, after its dots: onto up to `titleLines` (3) by default, the wrap-before-truncating rule.
  assert.equal(titleLines, 3)
  assert.deepEqual(cardLabelLines(name, widest), ['Microsoft.Extensions.', 'DependencyInjection.', 'Abstractions'])
  // Too few lines: the last is cut, keeping its end, where names that share a start differ.
  assert.deepEqual(cardLabelLines(name, widest, 2), ['Microsoft.Extensions.', 'Dependency…Abstractions'])
  // On one line (a file's path), cut the same way.
  assert.deepEqual(cardLabelLines(name, widest, 1), ['Microsoft.…Abstractions'])
  // A sentence-long task name wraps between its words on the widest card, whole.
  const task = 'Refresh upcoming and missing episodes'
  assert.deepEqual(cardLabelLines(task, labelRoom(cardWidthRange.max, true)), ['Refresh upcoming and ', 'missing episodes'])
  // A label that fits stays on one line.
  assert.deepEqual(cardLabelLines('Polly.Core', widest, 3), ['Polly.Core'])
  // The narrowest line that wraps it onto no more lines than the widest card does.
  assert.equal(wrappedLabelRoom(name, widest, 3), 21)
  assert.equal(wrappedLabelRoom('Azure.Messaging.ServiceBus', widest, 3), 16)
  assert.equal(wrappedLabelRoom('Polly.Core', widest, 3), 10)
  assert.equal(wrappedLabelRoom(name, widest, 1), widest)
  // So a card of long dotted names is narrower than the widest card, and one that may not wrap is the widest.
  const row = {after: {id: 'p', kind: 'package', label: name}}
  assert.equal(graphCardWidth(row), Math.ceil((32 + 21 * 7.5) / 4) * 4)
  assert.equal(graphCardWidth(row, {labelLines: 1}), cardWidthRange.max)
  // A file's path stays on one line.
  const file = {after: {id: 'f', kind: 'file', label: `src/${'nested/'.repeat(6)}gateway.ts`}}
  assert.equal(graphCardWidth(file, {labelLines: 3}), graphCardWidth(file))
})

test('a title with a word longer than its line breaks inside that word and keeps wrapping, whole, before it is cut', () => {
  const widest = labelRoom(cardWidthRange.max, false)
  // As the widest card draws it, at the card label wrap rule's room.
  const drawn = name => cardLabelLines(name, cardLabelWrapRoom(name, widest, widest))
  // A dotted name whose first word alone is longer than a line keeps its group, rather than ending in an ellipsis there.
  assert.deepEqual(drawn('tracingpoliciesnamespaced.cilium.io'), ['tracingpoliciesnamespace', 'd.cilium.io'])
  assert.deepEqual(drawn('tracingpolicies.cilium.io'), ['tracingpolicies.', 'cilium.io'])
  assert.deepEqual(drawn('zoneawarepoddisruptionbudgets.rollout-operator.grafana.com'), [
    'zoneawarepoddisruptionbu',
    'dgets.rollout-operator.',
    'grafana.com',
  ])
  // Past its lines it is cut as any title is, keeping its end.
  assert.deepEqual(cardLabelLines(`${'x'.repeat(80)}.io`, widest), ['x'.repeat(24), 'x'.repeat(24), `${'x'.repeat(21)}…io`])
  // A hash is still cut at its stable length (the hash rule), never broken across lines.
  const hash = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08'
  assert.deepEqual(cardLabelLines(hash, widest), wrapText(hash, widest))
  assert.ok(wrapCut(hash, cardLabelLines(hash, widest)))
  // What is left of a word once broken is never taken for a hash and cut: the word is classified whole.
  const word = `x${'a'.repeat(64)}`
  assert.deepEqual(cardLabelLines(word, widest), [word.slice(0, 24), word.slice(24, 48), word.slice(48)])
  // A word many lines long breaks at every line, whole, without a line splitting a grapheme.
  const long = 'é'.repeat(1000)
  const lines = wrapTitle(long, widest)
  assert.equal(lines.join(''), long)
  assert.equal(lines.length, Math.ceil(long.length / widest))
  assert.ok(lines.every(line => line.length <= widest))
  assert.deepEqual(wrapTitle(`a${'👍'.repeat(3)}`, 3), ['a👍', '👍', '👍'])
})

test("a diff card's title with a word longer than its line wraps whole, as the card draws it in the other modes", () => {
  const name = 'tracingpoliciesnamespaced.cilium.io'
  const side = {id: name, kind: 'resource', label: name, data: {type: 'CustomResourceDefinition'}}
  const card = diffCardText({
    before: side,
    after: side,
    kind: {text: 'CustomResourceDefinition'},
    fields: [{key: 'k', before: '1', after: '2'}],
  })
  const labels = card.lines.filter(line => line.className === 'node-label').map(line => line.spans.map(span => span.text).join(''))
  assert.deepEqual(labels, ['tracingpoliciesnamespace', 'd.cilium.io'])
  assert.deepEqual(card.cut, [])
})

test("the card label width rule: a long label's wrapped block, else its whole length", () => {
  const name = 'Microsoft.Extensions.DependencyInjection.Abstractions'
  const room = labelRoom(cardWidthRange.max, false)
  // Wrapping onto three lines, it needs only its widest line: 21 characters of code.
  assert.equal(cardLabelWidth(name, 'mono', room, 3), 21 * cardTextMetrics.monoAdvance)
  // On one line, or with a word longer than a line, it needs its whole length (and is cut short at the widest card).
  assert.equal(cardLabelWidth(name, 'mono', room, 1), cardTextWidth(name, 'mono'))
  assert.equal(cardLabelWidth('x'.repeat(60), 'mono', room, 3), cardTextWidth('x'.repeat(60), 'mono'))
  // A label that fits needs its own length, in its own style and type size.
  assert.equal(cardLabelWidth('Polly.Core', 'label', room, 3, 11 / 12), cardTextWidth('Polly.Core', 'label', 11 / 12))
})

test('the card label wrap rule: a label that may wrap breaks at its own block, whatever its card holds', () => {
  const label = '@rspack/plugin-react-refresh'
  const room = labelRoom(cardWidthRange.max, false)
  // On cards whose lines hold 18 or 21 characters, it breaks the same way: at its balanced block's 15.
  assert.equal(cardLabelWrapRoom(label, room, 21, 3), 15)
  assert.equal(cardLabelWrapRoom(label, room, 18, 3), 15)
  // A card narrower than the block still keeps its text within it.
  assert.equal(cardLabelWrapRoom(label, room, 12, 3), 12)
  // On one line, the card's own room.
  assert.equal(cardLabelWrapRoom(label, room, 18, 1), 18)
  // A word longer than a line has no narrower block: it takes all a wider card holds, rather than being cut at `room`.
  assert.equal(cardLabelWrapRoom('x'.repeat(25), room, 26, 3), 26)
})

test('the card label wrap rule: a card wider than the widest keeps a label that fits on one line, in diff and every progress alike', async () => {
  const {cardLinesLayout} = await import('../dist/react/graph-canvas/card-lines.js')
  const {labelGrowth} = await import('../dist/react/graph-canvas/card-growth.js')
  const room = labelRoom(cardWidthRange.max, false)
  const flag = 'refund_ledger_keeps_history'
  assert.ok(flag.length > room)
  // On a card whose lines hold 39 characters (a graph's shared width, widened by another card's metrics), one line.
  assert.equal(cardLabelWrapRoom(flag, room, 39, 3), 39)
  // A label longer than that card holds balances on its width: two lines, not the three the widest card would take.
  const name = 'Microsoft.Extensions.DependencyInjection.Abstractions'
  assert.equal(cardLabelLines(name, cardLabelWrapRoom(name, room, 39, 3), 3).length, 2)
  assert.equal(cardLabelLines(name, cardLabelWrapRoom(name, room, room, 3), 3).length, 3)
  const drawing = {props: {textScale: 1}, kindOf: () => undefined}
  for (const label of [flag, name, '@rspack/plugin-react-refresh']) {
    const row = {id: 'a', after: {id: 'a', kind: 'flag', label}}
    for (const width of [148, 216, 260, 330]) {
      const diff = diffCardText({...row, kind: {text: 'Flag'}, width})
        .lines.filter(line => line.className.startsWith('node-label'))
        .map(line => line.spans.map(span => span.text).join(''))
      const text = cardLinesLayout({...row, local: 1, width, height: 60}, row.after, drawing, false)
      // A diff card wraps a label whole however many lines it takes; the other modes cut it after `titleLines`.
      if (diff.length > titleLines) continue
      // Diff and the other modes break the label alike, and the layout grows the card for exactly those lines.
      const shown = text.shown.map(line => line.map(run => run.text).join(''))
      assert.deepEqual(shown, diff, `${label} on a card ${width} wide`)
      const grown = labelGrowth([row], {}, new Map([['a', width]]), 1, () => 0)?.get('a') ?? 0
      assert.equal(grown, (diff.length - 1) * cardTextMetrics.labelLine)
      // Where a card holds it, one line.
      if (label.length <= labelRoom(width, false)) assert.deepEqual(diff, [label])
    }
  }
})

test('a declared label breaks by the card label wrap rule in its own font, and mixed runs as labelRunLines lays them out', () => {
  const widest = cardWidthRange.max - 2 * cardTextMetrics.inset
  const text = 'Refund the ledger and keep its whole history'
  const advance = cardTextWidth('x', 'label')
  assert.ok(text.length > Math.floor(widest / advance))
  const lines = room => cardLabelRunLines([{text, format: 'text'}], room, widest).map(line => line.map(run => run.text).join(''))
  // A card wider than the widest, whose line holds it, keeps it on one line; the widest card balances it on two.
  assert.deepEqual(lines((text.length + 1) * advance), [text])
  assert.deepEqual(lines(widest), ['Refund the ledger and ', 'keep its whole history'])
  const mixed = [
    {text: 'GET ', format: 'text'},
    {text: '/refunds/{refund_id}/ledger/history', format: 'code'},
  ]
  assert.deepEqual(cardLabelRunLines(mixed, 120, widest), labelRunLines(mixed, 120))
})

test('text cut short keeps its start, a kind line too', () => {
  assert.equal(cutText('payments', 20), 'payments')
  assert.equal(cutText('@typescript-eslint/eslint-plugin', 12), '@typescript…')
  assert.equal(kindText('Microsoft.Compute/virtualMachines/extensions', 22), 'Microsoft.Compute/vir…')
  assert.equal(kindText('aws_secretsmanager_secret_version', 12), 'aws_secrets…')
  assert.equal(kindText('Service', 12), 'Service')
})

test("a subtitle's lines keep the space each broke at, so read as one wrapped text they break between words", async () => {
  const {subtitleOf} = await import('../dist/react/graph-canvas/subtitle.js')
  const text = 'Splits any tokens a language model reads into one Rust crate each'
  const lines = subtitleOf({id: 'a', kind: 'crate', label: 'a'}, () => text, cardWidthRange.max, 1)
  assert.ok(lines.length > 1)
  assert.equal(lines.join(''), text)
  assert.ok(lines.slice(0, -1).every(line => line.endsWith(' ') && !line.endsWith('  ')))
  assert.doesNotMatch(lines.at(-1), /\s$/u)
})

test('cards keep one width through a transition, and one revision has no status footer', async () => {
  const before = extraction('graph/v0', [entity('api', 'service'), entity('db', 'database')], [relationship('api->db', 'api', 'db')])
  const after = extraction(
    'graph/v0',
    [entity('api', 'service'), entity('db', 'database'), entity('payments-gateway-v2', 'service')],
    [relationship('api->db', 'api', 'db'), relationship('pay->db', 'payments-gateway-v2', 'db')],
  )
  const model = comparisonModel(before, after, await compare(before, after))
  const width = graphCardsWidth(model.entities, {comparing: true})
  const widths = new Map(model.entities.map(row => [row.id, width]))
  const transition = await createGraphTransition(model, scheduleSteps(model), {widths})
  for (let index = 0; index <= 50; index++) {
    for (const node of transition(index / 50).nodes) {
      assert.equal(node.width, width, `${node.id} at ${index / 50}`)
      assert.equal(node.height, cardHeight(node.after?.kind ?? node.before.kind), `${node.id} has its footer`)
    }
  }
  const single = await createGraphTransition(extractionModel(after), [], {widths})
  for (const node of single(1).nodes) assert.equal(node.height, cardHeight(node.after.kind) - cardFooterHeight, `${node.id}: no footer`)
})

test('a caption starts a row its badges wrap under, indented past it, and words without a pill end their row', async () => {
  const {placeBadges, badgeMetrics} = await import('../dist/index.js')
  const placed = placeBadges(
    [
      {text: 'Reaches', tone: 'caption'},
      {text: 'Storage', prose: true},
      {text: 'GitHub', prose: true},
      {text: 'Payments', prose: true},
      {text: 'Flags', tone: 'caption'},
      'checkout_v2',
      {text: 'loop +6', prose: true, tone: 'note'},
      '+1',
    ],
    200,
  )
  const [reaches, storage, github, payments, flags, flag, note, more] = placed
  assert.deepEqual([reaches.x, reaches.row], [0, 0])
  assert.equal(storage.x, reaches.width + badgeMetrics.captionGap)
  assert.equal(github.row, 0)
  // Wrapped under its caption, past it.
  assert.deepEqual([payments.row, payments.x], [1, storage.x])
  assert.deepEqual([flags.row, flags.x], [2, 0])
  assert.equal(flag.row, 2)
  assert.equal(note.row, 2)
  // Nothing follows a note in words: its width is only estimated.
  assert.deepEqual([more.row, more.x], [3, flag.x])
  for (const badge of placed) assert.ok(badge.x + badge.width <= 200 + 1e-9, `${badge.text} fits its row`)
})

test('in the diff, a badge only the before revision has stays under its own caption, and only After has notes', async () => {
  const {unionBadges} = await import('../dist/graph-canvas/badges.js')
  const caption = text => ({text, tone: 'caption'})
  const united = unionBadges([caption('Reaches'), 'GitHub', caption('Flags'), 'a'], [caption('Reaches'), 'Storage', caption('Flags'), 'b'])
  assert.deepEqual(
    united.map(badge => (typeof badge === 'string' ? badge : badge.text)),
    ['Reaches', 'Storage', 'GitHub', 'Flags', 'b', 'a'],
  )
  const text = badges => badges.map(badge => (typeof badge === 'string' ? badge : badge.text))
  // Badges before any caption stay before every caption, so a lost one keeps its identity and is marked removed.
  assert.deepEqual(text(unionBadges(['x'], [caption('Flags'), 'y'])), ['x', 'Flags', 'y'])
  // A note describes its revision: the diff draws After's alone, or Before's when After has no badges.
  const note = value => ({text: value, tone: 'note'})
  assert.deepEqual(text(unionBadges([caption('Runs in'), 'a', note('+6')], [caption('Runs in'), 'a', note('+7')])), ['Runs in', 'a', '+7'])
  assert.deepEqual(text(unionBadges([caption('Runs in'), note('+6')], [])), ['Runs in', '+6'])
  // The same words under two captions are two badges.
  const {badgeKeys} = await import('../dist/graph-canvas/badges.js')
  const keys = badgeKeys([{text: 'GitHub', prose: true}, caption('Reaches'), {text: 'GitHub', prose: true}])
  assert.equal(new Set(keys).size, 3)
})

test("a card's own content follows its step, and a card no step changes shows After's only at the transition's end", async () => {
  const {revisionMix} = await import('../dist/react/graph-canvas/revision-mix.js')
  assert.equal(revisionMix({status: 'modified', local: 0.4}, 0.2), 0.4)
  // A rename is a step of its own, though the row is otherwise unchanged.
  assert.equal(revisionMix({status: 'unchanged', renamed: true, local: 0.4}, 0.2), 0.4)
  assert.equal(revisionMix({status: 'unchanged', local: 0}, 0.99), 0)
  assert.equal(revisionMix({status: 'unchanged', local: 0}, 1), 1)
})

test('badges wrap into rows within the card, a lone overlong one ends in an ellipsis, and the card grows a row per row', async () => {
  const {placeBadges, badgeMetrics} = await import('../dist/index.js')
  const placed = placeBadges(['network', 'jsonValue', 'filesystem', 'x'], 160)
  assert.deepEqual(
    placed.map(badge => badge.row),
    [0, 0, 1, 1],
  )
  for (const badge of placed) assert.ok(badge.x + badge.width <= 160 + 1e-9, `${badge.text} fits its row`)
  const [long] = placeBadges(['a'.repeat(80)], 160)
  assert.ok(long.text.endsWith('…') && long.width <= 160)
  // A highlight's pill makes room for its icon; quiet tags have no pill and start a row of their own after the pills.
  const toned = placeBadges([{text: 'proved', tone: 'highlight'}, 'x', {text: 'cli', tone: 'quiet'}, {text: 'wasm', tone: 'quiet'}], 400)
  assert.deepEqual(
    toned.map(badge => [badge.tone, badge.row]),
    [
      ['highlight', 0],
      [undefined, 0],
      ['quiet', 1],
      ['quiet', 1],
    ],
  )
  assert.equal(toned[0].width, Math.round(6 * 7 * 1e6) / 1e6 + 2 * badgeMetrics.inset + badgeMetrics.icon + badgeMetrics.iconGap)
  assert.equal(toned[2].width, 3 * 7.5)
  // A card with two rows of badges is laid out two rows taller in every frame of a transition.
  const doc = tags =>
    extraction('graph/v0', [entity('a', 'service', {data: {tags}}), entity('b', 'service')], [relationship('r', 'a', 'b', 'calls')])
  const before = doc(['one']),
    after = doc(['one', 'two'])
  const model = comparisonModel(before, after, await compare(before, after))
  const grow = new Map([['a', 2 * badgeMetrics.row]])
  const transition = await createGraphTransition(model, scheduleSteps(model), {grow})
  for (const t of [0, 0.5, 1]) {
    const nodes = transition(t).nodes
    assert.equal(nodes.find(node => node.id === 'a').height, cardHeight('service') + 2 * badgeMetrics.row)
    assert.equal(nodes.find(node => node.id === 'b').height, cardHeight('service'))
  }
})

test('a kind reads as words in its case as written, with no casing derived from it', () => {
  assert.deepEqual(entityKindLine('data-source'), {text: 'data source'})
  assert.deepEqual(entityKindLine('npm-package'), {text: 'npm package'})
  assert.deepEqual(entityKindLine('pnpm_workspace'), {text: 'pnpm workspace'})
  assert.deepEqual(entityKindLine('Microsoft.Web/sites'), {text: 'Microsoft.Web/sites', identifier: true})
})

test("a kind's declared label is its kind line exactly as declared", () => {
  assert.deepEqual(entityKindLine('workspace', 'Workspace'), {text: 'Workspace'})
  assert.deepEqual(entityKindLine('app-host', 'AppHost'), {text: 'AppHost'})
  assert.deepEqual(entityKindLine('Microsoft.Web/sites', 'Web app'), {text: 'Web app'})
})

test("a card's kind line makes room for its icon, and only a known icon takes room", () => {
  assert.ok(isCardIconName('terminal') && cardIconNames.includes('git-compare'))
  for (const name of ['', 'Terminal', 'not-an-icon', '<svg>', 'constructor', 'toString', 42, null]) {
    assert.equal(isCardIconName(name), false, name)
  }
  const kindLine = () => ({text: 'Rust crate component'})
  const plain = graphCardWidth(one(), {kindLine})
  assert.equal(graphCardWidth(one(), {kindLine, icon: () => 'terminal'}), Math.ceil((32 + cardIconRoom + 20 * 6.6) / 4) * 4)
  assert.ok(graphCardWidth(one(), {kindLine, icon: () => 'terminal'}) > plain)
  assert.equal(graphCardWidth(one(), {kindLine, icon: () => 'no-such-icon'}), plain)
  // Either revision's icon keeps the room, so the card never resizes while scrubbing.
  const row = {before: {id: 'a', kind: 'service', label: 'api'}, after: {id: 'a', kind: 'service', label: 'api', data: {icon: 'cpu'}}}
  const icon = revision => revision.data?.icon
  assert.equal(graphCardWidth(row, {kindLine, icon}), graphCardWidth(one(), {kindLine, icon: () => 'cpu'}))
  // In the diff, the kind line starts after the icon.
  const card = diffCardText({after: row.after, kind: {text: 'Service'}, icon: true})
  assert.equal(card.lines[0].x, 16 + cardIconRoom)
  assert.equal(diffCardText({after: row.after, kind: {text: 'Service'}}).lines[0].x, 16)
})

test('header metrics reserve stable slots and show a struck old value, arrow and new value once in the diff', async () => {
  const {createElement} = await import('react')
  const {renderToStaticMarkup} = await import('react-dom/server')
  const {cardLinesLayout} = await import('../dist/react/graph-canvas/card-lines.js')
  const {HeaderMetrics} = await import('../dist/react/graph-canvas/header-metrics.js')
  const before = one({data: {lines: 1200, tests: 2}}).after
  const after = one({data: {lines: 8, tests: 2}}).after
  const metrics = item => [
    {value: item.data.lines, unit: 'lines'},
    {value: item.data.tests, unit: 'tests', icon: 'flask-conical'},
  ]
  const row = {before, after}
  const drawing = {props: {metrics, textScale: 1}, kindOf: () => undefined}
  const width = graphCardWidth(row, {metrics})
  assert.equal(width, graphCardWidth({before}, {metrics}))
  const layout = (local, diff, size) => cardLinesLayout({...row, local, width: size, height: 60}, local ? after : before, drawing, diff)
  const start = layout(0, false, width)
  assert.deepEqual(start.metrics, layout(1, false, width).metrics)
  const card = diffCardText({...row, metrics})
  assert.ok(card.width > width)
  const text = layout(1, true, card.width)
  assert.ok(text.textRight - text.kindLeft >= cardTextWidth('service', 'prose'))
  const markup = renderToStaticMarkup(createElement(HeaderMetrics, {text, diff: true, local: 1}))
  assert.match(markup, /data-card-icon="flask-conical"/u)
  assert.match(markup, /pk-svg-was[^>]*>1200<\/tspan><tspan[^>]*>\s*→\s*<\/tspan><tspan class="pk-svg-now"[^>]*>8<\/tspan> lines/u)
  assert.match(markup, /text-anchor="end">2 tests/u)
})

test("the last header metric ends at the card's right text inset, with or without a glyph, in the diff and while scrubbing", async () => {
  const {createElement} = await import('react')
  const {renderToStaticMarkup} = await import('react-dom/server')
  const {cardLinesLayout} = await import('../dist/react/graph-canvas/card-lines.js')
  const {HeaderMetrics} = await import('../dist/react/graph-canvas/header-metrics.js')
  const {placeMetrics} = await import('../dist/card-metrics.js')
  const before = one({data: {lines: '1K', tests: 0}}).after
  const after = one({data: {lines: '1.1K', tests: 0}}).after
  const row = {before, after}
  const glyphs = {lines: undefined, tests: 'flask-conical'}
  for (const last of ['tests', 'lines']) {
    const order = last === 'tests' ? ['lines', 'tests'] : ['tests', 'lines']
    const metrics = item => order.map(field => ({value: item.data[field], unit: field, icon: glyphs[field]}))
    const drawing = {props: {metrics, textScale: 1}, kindOf: () => undefined}
    const width = 320
    const inset = width / 2 - cardTextMetrics.inset
    for (const [diff, local] of [
      [true, 1],
      [false, 0],
      [false, 0.5],
      [false, 1],
    ]) {
      const text = cardLinesLayout({...row, local, width, height: 60}, after, drawing, diff)
      const markup = renderToStaticMarkup(createElement(HeaderMetrics, {text, diff, local}))
      const groups = markup.split('<g data-card-metric=').slice(1)
      const anchors = [...groups.at(-1).matchAll(/<text[^>]* x="([^"]+)"[^>]* text-anchor="([^"]+)"/gu)]
      assert.ok(anchors.length > 0, `${last}: no text in ${groups.at(-1)}`)
      for (const [, x, anchor] of anchors) assert.deepEqual([Number(x), anchor], [inset, 'end'], `${last} last, diff ${diff}, ${local}`)
    }
    // Measured widths place the slots, the glyph just before its text, each slot a detail gap from the next.
    const {slots} = cardLinesLayout({...row, local: 0, width: 320, height: 60}, after, drawing, false).metrics
    const placed = placeMetrics(slots, 100, [30, 40])
    assert.equal(placed[1].textRight, 100)
    assert.equal(placed[1].glyphX, 100 - (40 + (slots[1].glyph ? cardIconRoom : 0)))
    assert.equal(placed[0].textRight, placed[1].glyphX - cardTextMetrics.detailGap)
    assert.equal(placed[0].glyphX, placed[0].textRight - (30 + (slots[0].glyph ? cardIconRoom : 0)))
  }
})

test('sparse metrics sharing a unit retain their field identity and tolerant changes stay neutral', async () => {
  const {createElement} = await import('react')
  const {renderToStaticMarkup} = await import('react-dom/server')
  const {metricLayout} = await import('../dist/card-metrics.js')
  const {HeaderMetrics} = await import('../dist/react/graph-canvas/header-metrics.js')
  const before = one({data: {code: 10, generated: 20}}).after
  const after = one({data: {generated: 20}}).after
  const read = item => Object.entries(item.data).map(([field, value]) => ({path: `/data/${field}`, unit: 'lines', value}))
  const sparse = metricLayout({before, after}, read, true, 1)
  assert.deepEqual(
    sparse.slots.filter(slot => slot.changed).map(slot => [slot.was, slot.now]),
    [['10', undefined]],
  )
  const varied = [{path: '/data/generated', within: true}]
  const metrics = metricLayout({before: after, after: one({data: {generated: 21}}).after, varied}, read, true, 1)
  const text = {metrics, textRight: 0, kindY: 0}
  const markup = renderToStaticMarkup(createElement(HeaderMetrics, {text, diff: true, local: 1}))
  assert.doesNotMatch(markup, /pk-svg-was|pk-svg-now|data-projections-changed-value/u)
  assert.match(markup, />20<\/tspan>/u)
  assert.match(markup, />21<\/tspan> lines/u)
})

test('the diff never marks a presentation field shown as a badge, a header number or a detail, folded cards included', async () => {
  const {createElement} = await import('react')
  const {renderToStaticMarkup} = await import('react-dom/server')
  const {foldIdenticalChanges} = await import('../dist/index.js')
  const {cardLinesLayout} = await import('../dist/react/graph-canvas/card-lines.js')
  const {HeaderMetrics} = await import('../dist/react/graph-canvas/header-metrics.js')
  const {CardBadges} = await import('../dist/react/graph-canvas/facts.js')
  const {diffBadges} = await import('../dist/index.js')
  const {metricLayout} = await import('../dist/card-metrics.js')
  // `display` and `size` are presentation in both revisions; `tier` and `lines` are data.
  const presentation = [{field: 'display'}, {field: 'size'}]
  const service = (id, display, size, tier) => entity(id, 'service', {data: {display, size, tier, lines: size * 2}})
  const before = {
    ...extraction(
      'graph/v0',
      ['a', 'b'].map(id => service(id, 'v1', 10, 'gold')),
    ),
    presentation,
  }
  const after = {
    ...extraction(
      'graph/v0',
      ['a', 'b'].map(id => service(id, 'v2', 12, 'silver')),
    ),
    presentation,
  }
  const model = comparisonModel(before, after, await compare(before, after))
  const badges = item => [
    {text: item.data.display, field: 'display'},
    {text: item.data.tier, field: 'tier'},
  ]
  const badgeMarks = (shown, row) => {
    const node = {...row, width: 240, height: 80, local: 1}
    const drawing = {props: {model: shown, badges, badgeGrowth: new Map([[row.id, 40]]), textScale: 1, comparing: true}, diff: true}
    const markup = renderToStaticMarkup(createElement(CardBadges, {node, drawing}))
    return [...markup.matchAll(/class="node-badge( (added|removed))?".*?<text[^>]*>([^<]+)</gsu)].map(match => [match[3], match[2] ?? ''])
  }
  // A presentation field's badge shows the after revision's value, unmarked; a data field's change is marked.
  const [row] = model.entities
  assert.deepEqual(badgeMarks(model, row), [
    ['v2', ''],
    ['silver', 'added'],
    ['gold', 'removed'],
  ])
  // Without the declarations, `display` is data: its change is marked as before.
  const undeclared = {...model, before: {...before, presentation: []}, after: {...after, presentation: []}}
  assert.deepEqual(
    badgeMarks(undeclared, row).filter(([, mark]) => mark),
    [
      ['v2', 'added'],
      ['silver', 'added'],
      ['v1', 'removed'],
      ['gold', 'removed'],
    ],
  )
  // A card drawn for a group of identical changes holds its members' presentation fields by their kind.
  const folded = foldIdenticalChanges(model, [{id: 'same', changes: ['a', 'b'], summary: 'Moved to silver'}]).model
  const card = folded.entities.find(item => item.id.endsWith('same'))
  assert.deepEqual(badgeMarks(folded, card), [
    ['v2', ''],
    ['silver', 'added'],
    ['gold', 'removed'],
  ])
  // A header number showing a presentation field reads as the after revision's, unmarked; a data field's changes.
  const metrics = item => [
    {path: '/data/size', unit: 'KB', value: item.data.size},
    {path: '/data/lines', unit: 'lines', value: item.data.lines},
  ]
  const numbers = (shown, local, diff) => {
    const drawing = {props: {model: shown, metrics, textScale: 1}, kindOf: () => undefined}
    const text = cardLinesLayout({...row, local, width: 320, height: 60}, row.after, drawing, diff)
    return renderToStaticMarkup(createElement(HeaderMetrics, {text, diff, local}))
  }
  const diffed = numbers(model, 1, true)
  assert.match(diffed, /text-anchor="end">12 KB/u)
  assert.match(diffed, /pk-svg-was[^>]*>20<\/tspan>.*pk-svg-now[^>]*>24<\/tspan> lines/su)
  assert.match(numbers(undeclared, 1, true), /pk-svg-was[^>]*>10<\/tspan>/u)
  // While scrubbing, each revision still shows its own value.
  assert.match(numbers(model, 0.5, false), />10<tspan visibility="hidden"> KB<.*>12<tspan visibility="hidden"> KB<.*>KB<\/text>/su)
  // A detail showing a presentation field reads as the after revision's, with no transition.
  const detail = item => String(item.data.size)
  const kindLine = (presented = new Set(['display', 'size'])) =>
    diffCardText({
      before: row.before,
      after: row.after,
      kind: {text: 'Service'},
      detail,
      detailField: 'size',
      presentation: presented,
    }).lines.find(line => line.className === 'node-detail')
  assert.deepEqual(
    kindLine().spans.map(span => span.text),
    ['12'],
  )
  assert.notDeepEqual(
    kindLine(new Set()).spans.map(span => span.text),
    ['12'],
  )
  // A presentation value only the before revision has isn't shown as current in the diff: not as a badge, a number
  // (nor one within the field, `/data/size/…`) or the detail.
  const dropped = {...row.after, data: {tier: 'silver', lines: 24}}
  const gone = {...row, after: dropped}
  assert.deepEqual(
    diffBadges(
      badges(row.before),
      badges(dropped).filter(badge => badge.text !== undefined),
      new Set(['display']),
    ).badges.map(badge => badge.text),
    ['silver', 'gold'],
  )
  // The same words from a presentation field and a data field are two badges: a data field's change still shows.
  const marks = ({badges: shown, changes}) => shown.map((badge, index) => [badge.text ?? badge, changes[index] ?? ''])
  assert.deepEqual(
    marks(
      diffBadges(
        [
          {text: 'gold', field: 'display'},
          {text: 'bronze', field: 'tier'},
        ],
        [
          {text: 'silver', field: 'display'},
          {text: 'gold', field: 'tier'},
        ],
        new Set(['display']),
      ),
    ),
    [
      ['silver', ''],
      ['gold', 'added'],
      ['bronze', 'removed'],
    ],
  )
  // A caption over presentation badges alone is never marked, nor drawn where they are all the before revision's.
  const reaches = {text: 'Reaches', tone: 'caption'}
  assert.deepEqual(marks(diffBadges([reaches, {text: 'x', field: 'display'}], [], new Set(['display']))), [])
  assert.deepEqual(marks(diffBadges([], [reaches, {text: 'y', field: 'display'}], new Set(['display']))), [
    ['Reaches', ''],
    ['y', ''],
  ])
  // Nor is one whose section keeps only a note, and a caption showing a presentation field keeps the badges under it.
  const more = {text: '+6', tone: 'note'}
  assert.deepEqual(marks(diffBadges([reaches, {text: 'x', field: 'display'}, more], [], new Set(['display']))), [])
  const heading = name => ({text: name, tone: 'caption', field: 'display'})
  assert.deepEqual(
    marks(diffBadges([heading('v1'), {text: 'gold', field: 'tier'}], [heading('v2'), {text: 'gold', field: 'tier'}], new Set(['display']))),
    [
      ['v2', ''],
      ['gold', ''],
    ],
  )
  // Without presentation fields, a caption that came or went with its badges is marked as they are.
  assert.deepEqual(marks(diffBadges([], [reaches, {text: 'y', field: 'tier'}])), [
    ['Reaches', 'added'],
    ['y', 'added'],
  ])
  // Cards are as tall whichever way the comparison runs, though the diff draws only one revision's presentation badges.
  const {badgeGrowth} = await import('../dist/graph-canvas/badges.js')
  const many = {...row.before, data: {...row.before.data, display: ['v1', 'v1.0.0-long-name', 'v1.0.0-longer-name']}}
  const listed = item => [...[item.data.display].flat().map(text => ({text, field: 'display'})), {text: item.data.tier, field: 'tier'}]
  const grown = (first, second) =>
    badgeGrowth([{id: 'a', before: first, after: second}], listed, new Map([['a', 232]]), 1, () => new Set(['display'])).get('a')
  assert.equal(grown(many, row.after), grown(row.after, many))
  const nested = item => [{path: '/data/size/value', unit: 'KB', value: item.data.size}].filter(metric => metric.value !== undefined)
  assert.deepEqual(
    metricLayout({...gone, presentation: new Set(['size'])}, nested, true, 1).slots.map(slot => slot.unit),
    [],
  )
  assert.deepEqual(
    metricLayout({...row, presentation: new Set(['size'])}, nested, true, 1).slots.map(slot => [slot.now, slot.changed]),
    [['12', false]],
  )
  assert.equal(
    diffCardText({
      before: row.before,
      after: dropped,
      kind: {text: 'Service'},
      detail: item => item.data.size?.toString(),
      detailField: 'size',
      presentation: new Set(['size']),
    }).lines.find(line => line.className === 'node-detail'),
    undefined,
  )
})

test('a changing number gives way to the other, never drawn over it, and its unit holds still', async () => {
  const {createElement} = await import('react')
  const {renderToStaticMarkup} = await import('react-dom/server')
  const {metricLayout} = await import('../dist/card-metrics.js')
  const {HeaderMetrics} = await import('../dist/react/graph-canvas/header-metrics.js')
  const {valueSwap} = await import('../dist/react/graph-canvas/revision-mix.js')
  const read = item => [{path: '/data/files', unit: 'files', value: item.data.files}]
  const row = {before: one({data: {files: '2.893K'}}).after, after: one({data: {files: '2.89K'}}).after}
  const text = {metrics: metricLayout(row, read, false, 1), textRight: 0, kindY: 0}
  for (let step = 0; step <= 100; step++) {
    const local = step / 100
    const [before, after] = valueSwap(local)
    assert.ok(before === 0 || after === 0, `at ${local} only one value is drawn: ${before}, ${after}`)
    const markup = renderToStaticMarkup(createElement(HeaderMetrics, {text, diff: false, local}))
    const units = [...markup.matchAll(/<text[^>]*>files<\/text>/gu)]
    if (local > 0 && local < 1) {
      // While the step plays, each value's text carries its unit's room hidden; the unit is drawn once, holding still.
      assert.equal(units.length, 1, `at ${local}: ${markup}`)
      assert.ok(!/opacity/u.test(units[0][0]), `at ${local} the unit holds still`)
    } else {
      // At Before and After the value carries its unit, as an unchanged slot draws it.
      assert.equal(units.length, 0, `at ${local}: ${markup}`)
      assert.match(markup, local ? /opacity="1"[^>]*>2\.89K files</u : /opacity="1"[^>]*>2\.893K files</u)
    }
  }
  assert.deepEqual(valueSwap(0), [1, 0])
  assert.deepEqual(valueSwap(1), [0, 1])
  // Two details cut to the same text stay drawn, once, mid-step.
  const {CardLines, cardLinesLayout} = await import('../dist/react/graph-canvas/card-lines.js')
  const long = (end, id = 'a') => ({id, kind: 'package', label: 'p', data: {version: `1.0.0-${'x'.repeat(40)}${end}`}})
  const pair = {before: long('1'), after: long('2')}
  const drawing = {props: {textScale: 1, detail: item => item.data.version, labelLines: 1}, kindOf: () => undefined}
  const node = {...pair, id: 'a', x: 0, y: 0, width: 200, height: 60, opacity: 1, local: 0.5, group: false, status: 'modified'}
  const lines = cardLinesLayout(node, pair.after, drawing, false)
  assert.equal(lines.shownDetails[0], lines.shownDetails[1])
  const markup = renderToStaticMarkup(createElement(CardLines, {node, text: lines}))
  const details = [...markup.matchAll(/<text[^>]*class="node-detail"[^>]*>/gu)].map(([tag]) => tag)
  assert.equal(details.length, 1, markup)
  assert.ok(!/opacity/u.test(details[0]), details[0])
})

test('the graph renderer docs list exactly the card icons', () => {
  const docs = readFileSync(new URL('../../../../docs/builtins/renderers/graph/options.md', import.meta.url), 'utf8')
  const listed = /<!-- card-icons -->([\s\S]*?)<!-- end card-icons -->/u.exec(docs)?.[1] ?? ''
  assert.deepEqual(
    [...listed.matchAll(/\x60([a-z0-9-]+)\x60/gu)].map(match => match[1]),
    cardIconNames,
  )
})

test("a card's kind line and note never run into a long detail at its right", async () => {
  const {cardLinesLayout} = await import('../dist/react/graph-canvas/card-lines.js')
  const leftPad = {id: 'package:left-pad', kind: 'external-package', label: 'left-pad'}
  const layout = (note, detail, width = cardWidthRange.max) => {
    const node = {id: leftPad.id, after: leftPad, x: 0, y: 0, width, height: 60, opacity: 1, local: 1, group: false, status: 'unchanged'}
    const drawing = {props: {textScale: 1, detail: () => detail, labelLines: 1}, kindOf: () => ({text: 'Package', identifier: false, note})}
    return cardLinesLayout(node, leftPad, drawing, false)
  }
  for (const [note, detail] of [
    ['+12 dependents', '1.0.0-alpha.20240101+build'],
    ['+3 dependents', '10.0.0-preview.7.25380.108'],
    ['', '0.0.0-insiders.20250101.abcdef'],
    ['+1 dependent', '2.1.0'],
  ]) {
    const text = layout(note, detail)
    const kindLine = cardTextWidth(text.kindShown, 'prose') + (text.note ? cardTextWidth(` · ${text.note}`, 'prose') : 0)
    const detailWidth = cardTextWidth(text.shownDetails[1], 'mono')
    assert.ok(
      text.kindLeft + kindLine + cardTextMetrics.detailGap + detailWidth <= text.textRight + 0.01,
      `${note} beside ${detail}: ${text.kindShown}${text.note ? ` · ${text.note}` : ''} | ${text.shownDetails[1]}`,
    )
    // What is cut short is whole in the card's tooltip.
    if (text.note !== note) assert.ok(text.whole.includes(note), note)
  }
  // A version that leaves room keeps the kind line whole.
  const roomy = layout('+1 dependent', '1.0')
  assert.deepEqual([roomy.kindShown, roomy.note, roomy.shownDetails[1]], ['Package', '+1 dependent', '1.0'])
})

test("a kind line's note marks as context only the renderer's note about the view, never Inferred", () => {
  const kind = {text: 'Package', note: '+3 dependents', context: true}
  const notes = card =>
    card.lines
      .filter(line => line.className === 'node-kind')
      .map(line => line.spans.filter(span => span.tone === 'note').map(span => [span.text, Boolean(span.context)]))
  const inferred = {id: 'p', kind: 'package', label: 'react', confidence: 'inferred'}
  assert.deepEqual(notes(diffCardText({after: inferred, kind, width: 400})), [
    [
      [' · +3 dependents', true],
      [' · Inferred', false],
    ],
  ])
  // A kind cut short puts its note on a line of its own: a line of context alone.
  const long = {...kind, text: 'Package'.repeat(20)}
  const own = diffCardText({after: {...inferred, confidence: undefined}, kind: long}).lines.findLast(line => line.className === 'node-kind')
  assert.deepEqual(own.spans, [{text: '+3 dependents', tone: 'note', context: true}])
  // With Inferred, which fits beside the kind as it would without the count, the count alone goes below.
  assert.deepEqual(notes(diffCardText({after: inferred, kind: long})).slice(-2), [[[' · Inferred', false]], [['+3 dependents', true]]])
  // What isn't context reads as the same card's note without the count, in either layout.
  const kept = card =>
    notes(card).map(line =>
      line
        .filter(([, context]) => !context)
        .map(([text]) => text)
        .join(''),
    )
  // A kind that fills its line puts the note on a line of its own with or without the count.
  const full = {...kind, text: 'P'.repeat(17)}
  assert.deepEqual(kept(diffCardText({after: inferred, kind: full})), kept(diffCardText({after: inferred, kind: {text: full.text}})))
  assert.deepEqual(
    kept(diffCardText({after: inferred, kind, width: 400})),
    kept(diffCardText({after: inferred, kind: {text: kind.text}, width: 400})),
  )
})

test("a kind line's count about the view moves nothing else on the card, at any width", () => {
  // `Inferred` and the detail sit where they would without the count: the count follows them where it fits, else takes
  // a line of its own, so a count that comes and goes between views changes nothing but itself.
  const inferred = {id: 'p', kind: 'package', label: 'react', confidence: 'inferred', data: {version: '18.2.0'}}
  const kept = card =>
    card.lines
      .filter(line => line.className === 'node-kind' || line.className === 'node-detail')
      .map(line => ({
        y: line.y,
        text: line.spans
          .filter(span => !span.context)
          .map(span => span.text)
          .join(''),
      }))
      .filter(line => line.text)
  const detail = item => item.data?.version
  for (const width of [160, 184, 200, 216, 232, 248, 280, 320, 400]) {
    for (const extra of [{}, {detail}]) {
      const counted = diffCardText({after: inferred, kind: {text: 'Package', note: '+3 dependents', context: true}, width, ...extra})
      const plain = diffCardText({after: inferred, kind: {text: 'Package'}, width, ...extra})
      assert.deepEqual(kept(counted), kept(plain), `width ${width}${extra.detail ? ', with a detail' : ''}`)
    }
  }
})

test("in a progress mode, a kind line's count about the view leaves the rest of its note as it is without the count", async () => {
  const {cardLinesLayout} = await import('../dist/react/graph-canvas/card-lines.js')
  const inferred = {id: 'p', kind: 'package', label: 'react', confidence: 'inferred'}
  const layout = (kind, width) => {
    const node = {id: inferred.id, after: inferred, x: 0, y: 0, width, height: 60, opacity: 1, local: 1, group: false, status: 'unchanged'}
    const drawing = {props: {textScale: 1, detail: () => '18.2.0', labelLines: 1}, kindOf: () => kind}
    return cardLinesLayout(node, inferred, drawing, false)
  }
  // What the checks read of the note: what isn't context.
  const kept = text => text.note.slice(text.noteContext && text.noteContext + 3)
  for (let width = cardWidthRange.min; width <= cardWidthRange.max; width += 8) {
    const counted = layout({text: 'Package', note: '+3 dependents', context: true}, width)
    const plain = layout({text: 'Package'}, width)
    assert.equal(kept(counted), plain.note, `width ${width}: ${counted.note}`)
    assert.deepEqual(counted.whole, plain.whole, `width ${width}`)
  }
})

test('a fitting status widens a diff card for its explanation on one line, then breaks it onto two', () => {
  const service = data => ({id: 'api', kind: 'service', label: 'api', data})
  const explained = label => [{status: 'modified', glyph: '~', icon: 'modified', label, explainsChange: true}]
  const card = label =>
    diffCardText({before: service({}), after: service({}), kind: {text: 'Service'}, status: explained(label), statusFit: 'fit'})
  const short = card('Code changed')
  assert.equal(short.statusLines, 1)
  // Cut short by default, the card keeps the width its text needs.
  const cutCard = diffCardText({before: service({}), after: service({}), kind: {text: 'Service'}, status: explained('Code changed')})
  assert.equal(cutCard.statusLines, undefined)
  assert.ok(short.width >= cutCard.width)
  const long = card('Modified · ported to Go, same API')
  assert.equal(long.width, cardWidthRange.max)
  assert.equal(long.statusLines, 2)
  // Its footer grows a line, the card with it.
  assert.equal(long.height - short.height, 14)
  // A word too wide for the estimate's line still gets the second line, which the narrower drawn font may fit it on.
  assert.equal(card('Modified · enable_bulk_processing_flag').statusLines, 2)
})
