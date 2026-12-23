import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {
  BreakableText,
  Chip,
  EntityCard,
  Fact,
  Facts,
  Field,
  Fields,
  Group,
  HeldPane,
  MatrixGrid,
  RelationshipItem,
  Tag,
  ValueChange,
  ValueList,
  ValueMark,
} from '../dist/react.js'
import {DiffEmphasis} from '../dist/react/shell/frame.js'
import {plain} from './markup.mjs'

const html = element => renderToStaticMarkup(element)
const noop = () => undefined

test('facts are human labels in the UI font, each with its value and an optional note beside it', () => {
  const markup = html(createElement(Facts, null, createElement(Fact, {label: 'Steps', meta: 'and 8 run steps'}, 'actions/checkout@v5')))
  assert.match(markup, /^<dl class="pk-facts" data-label-font="text"><div class="pk-fact"><dt class="pk-type-label">Steps<\/dt><dd>/u)
  assert.doesNotMatch(markup, /data-projections-identifier/u)
  assert.match(markup, /<span class="pk-fact-meta">and 8 run steps<\/span><\/dd>/u)
  assert.match(html(createElement(Fact, {label: 'Steps', meta: '1 run step'})), /<span class="pk-fact-meta" data-alone="">/u)
  // Raw data keys keep their code names, on the same rules.
  assert.match(
    html(createElement(Fields, null, createElement(Field, {name: 'timeoutMinutes'}, '40'))),
    /class="pk-fields pk-facts" data-label-font="code"/u,
  )
})

test("a font the caller gives is declared on the text it sets, and the default font isn't", () => {
  // Declared, the code-font check takes the text at its word; left to its default, the check still reads it.
  const fonts = markup => [...markup.matchAll(/data-projections-font="(\w+)"/gu)].map(match => match[1])
  const item = font => html(createElement(RelationshipItem, {id: 'r', selected: false, onSelect: noop, ...font}, 'auth:api'))
  assert.deepEqual(fonts(item({})), [])
  assert.deepEqual(fonts(item({font: 'text'})), ['text'])
  assert.deepEqual(fonts(item({font: 'code'})), ['code'])
  const card = given =>
    html(
      createElement(EntityCard, {
        id: 'c',
        label: 'GraphQL API',
        subtitle: 'audience: String',
        selected: false,
        onSelect: noop,
        ...given,
      }),
    )
  assert.deepEqual(fonts(card({})), [])
  assert.deepEqual(fonts(card({titleFont: 'text', subtitleFont: 'code'})), ['text', 'code'])
  const group = font => html(createElement(Group, {title: 'Settings', ...font}))
  assert.deepEqual(fonts(group({})), [])
  assert.deepEqual(fonts(group({titleFont: 'text'})), ['text'])
  // A changed value declares each value it draws, in pills, as text and as a list's members; the older `code` too.
  const change = props => html(createElement(ValueChange, {before: 'Pinned to v4', after: 'Pinned to v5', ...props}))
  assert.deepEqual(fonts(change({})), [])
  assert.deepEqual(fonts(change({font: 'text'})), ['text', 'text'])
  assert.deepEqual(fonts(change({font: 'code', variant: 'text'})), ['code', 'code'])
  assert.deepEqual(fonts(change({code: true})), ['code', 'code'])
  assert.deepEqual(fonts(change({before: ['region'], after: ['region', 'group'], font: 'code'})), ['code'])
  // Code drawn as text declares itself, staying the strike's own child so the strike keeps the code's height.
  assert.match(
    change({font: 'code', variant: 'text'}),
    /<del class="pk-value-mark"[^>]*>(?:<span class="sr-only">[^<]*<\/span>)?(?:<span class="pk-value-sign"[^>]*><\/span>)?<span class="pk-code-value"[^>]*data-projections-font="code"/u,
  )
  // A list's modified chip declares only a font the list was given.
  const modified = font =>
    html(
      createElement(ValueList, {
        label: 'x',
        display: 'chips',
        items: [{key: 'a', label: 'new_name', was: 'old_name', change: 'modified'}],
        ...font,
      }),
    )
  assert.deepEqual(fonts(modified({})), [])
  assert.ok(fonts(modified({font: 'code'})).length > 0)
  assert.ok(fonts(modified({font: 'code'})).every(font => font === 'code'))
  // A matrix axis's values, by their axis.
  const grid = axis =>
    html(createElement(MatrixGrid, {label: 'runs', rows: {name: 'os', values: [{key: 'linux'}], ...axis}, cell: () => ({title: 'linux'})}))
  assert.deepEqual(fonts(grid({})), [])
  assert.deepEqual(fonts(grid({font: 'code'})), ['code'])
  assert.deepEqual(fonts(grid({code: true})), ['code'])
})

test("each value's font is the caller's to choose: words by default, code with font, raw data as code", () => {
  const identifier = /data-projections-identifier/u
  // Values are words unless told otherwise; a list's valueFont sets its rows, a row's font its own, and the note stays sans.
  assert.doesNotMatch(html(createElement(Facts, null, createElement(Fact, {label: 'Cache'}, '5 minutes'))), identifier)
  const facts = html(
    createElement(
      Facts,
      {valueFont: 'code'},
      createElement(Fact, {label: 'Handler', meta: 'and 2 more'}, 'EmbedController@getPayload'),
      createElement(Fact, {label: 'Cache', font: 'text'}, '5 minutes'),
    ),
  )
  assert.match(
    facts,
    /<dd data-projections-font="code"><span data-projections-identifier=""><span class="pk-breakable">Embed<span class="pk-wbr">/u,
  )
  assert.match(facts, /<span class="pk-fact-meta">and 2 more<\/span>/u)
  assert.match(facts, /<dd data-projections-font="text">5 minutes<\/dd>/u)
  assert.match(
    html(createElement(Fact, {label: 'Path', font: 'code'}, 'api')),
    /<dd data-projections-font="code"><span data-projections-identifier=""><span class="pk-breakable">api<\/span><\/span><\/dd>/u,
  )
  // Raw data's values are code unless a row or the list says they are words.
  assert.match(
    html(createElement(Fields, null, createElement(Field, {name: 'runsOn'}, 'ubuntu'))),
    /<dd><span data-projections-identifier=""><span class="pk-breakable">ubuntu/u,
  )
  const declaredText = /<dd data-projections-font="text">A note<\/dd>/u
  assert.match(html(createElement(Fields, {valueFont: 'text'}, createElement(Field, {name: 'about'}, 'A note'))), declaredText)
  assert.match(html(createElement(Fields, null, createElement(Field, {name: 'about', font: 'text'}, 'A note'))), declaredText)
  // Value changes, value lists and tags take `font`, as `code` before it.
  const change = (props, ...args) => html(createElement(ValueChange, {variant: 'text', before: 'a.b', after: 'a.c', ...props}, ...args))
  assert.doesNotMatch(change({}), identifier)
  assert.equal((change({font: 'code'}).match(/data-projections-identifier/gu) ?? []).length, 2)
  assert.equal(change({font: 'code'}), change({code: true}))
  const list = props => html(createElement(ValueList, {label: 'x', items: [{key: 'a', label: 'throttle:60'}], ...props}))
  assert.doesNotMatch(list({}), identifier)
  assert.equal(list({font: 'code'}), list({code: true}))
  assert.match(list({font: 'code'}), identifier)
  assert.match(html(createElement(Tag, {font: 'code'}, 'scoped')), identifier)
  // A font the renderer gives is declared (`data-projections-font`), so the code-font check takes it at its word; the
  // kit's own defaults (words in `Facts`, code in `Fields`) are not.
  const declared = /data-projections-font/u
  assert.doesNotMatch(html(createElement(Facts, null, createElement(Fact, {label: 'Cache'}, '5 minutes'))), declared)
  assert.doesNotMatch(html(createElement(Fields, null, createElement(Field, {name: 'runsOn'}, 'ubuntu'))), declared)
  assert.doesNotMatch(list({}), declared)
  assert.match(list({font: 'text'}), /<ul class="pk-value-list" data-projections-font="text"/u)
  // As chips too: each chip's label is in the font declared, marked on the label itself, which is still data text.
  assert.match(
    list({font: 'text', display: 'chips'}),
    /<span class="pk-chip-label pk-label" data-projections-font="text"><span class="pk-breakable">throttle:/u,
  )
  assert.doesNotMatch(list({display: 'chips'}), declared)
  assert.match(html(createElement(Tag, {font: 'code'}, 'scoped')), /data-projections-font="code"/u)
  // A relationship's label and a card's subtitle, too.
  const item = props => html(createElement(RelationshipItem, {id: 'r', selected: false, onSelect: () => undefined, ...props}, 'auth:api'))
  assert.doesNotMatch(item({}), identifier)
  assert.match(
    item({font: 'code'}),
    /<span class="pk-label" data-projections-identifier="" data-projections-font="code"><span class="pk-breakable">auth:<span class="pk-wbr"><\/span>api<\/span><\/span>/u,
  )
  const card = props =>
    html(
      createElement(EntityCard, {
        id: 'c',
        label: 'Embeds',
        subtitle: 'GET /api/embeds',
        selected: false,
        onSelect: () => undefined,
        ...props,
      }),
    )
  assert.match(card({}), /<span class="pk-entity-card-subtitle pk-type-meta">GET \/api\/embeds<\/span>/u)
  assert.match(
    card({subtitleFont: 'code'}),
    /<span class="pk-entity-card-subtitle pk-type-meta" data-projections-identifier="" data-projections-font="code"><span class="pk-breakable">GET <span class="pk-wbr"><\/span><span class="pk-token">\/<span class="pk-wbr"><\/span>api\/<span class="pk-wbr"><\/span>embeds<\/span><\/span><\/span>/u,
  )
})

test('a fact that leaves is struck through and said', () => {
  const markup = html(createElement(Fact, {label: 'Container', change: 'removed', emphasis: 0.5}, 'node:22'))
  assert.match(
    markup,
    /<div class="pk-fact" style="--emphasis:0.5"><dt class="pk-type-label"><del class="pk-value-mark" data-change="removed" data-projections-changed-value="">/u,
  )
  assert.match(markup, /<dd><del class="pk-value-mark" data-change="removed">node:22<\/del><\/dd>/u)
  assert.equal(plain(markup), 'Removed: Containernode:22')
})

test('a value list is text: changed items marked inline with their sign, none boxed', () => {
  const markup = html(
    createElement(ValueList, {
      label: 'Steps',
      code: true,
      items: [
        {key: 'a', label: 'checkout@v5'},
        {key: 'b', label: 'setup-node@v5', change: 'added'},
        {key: 'c', label: 'cache@v3', change: 'removed'},
        {key: 'd', label: 'upload@v4', was: 'upload@v3', change: 'modified'},
      ],
    }),
  )
  assert.match(
    markup,
    /^<ul class="pk-value-list" data-projections-font="code" data-layout="inline" data-separator="comma" aria-label="Steps">/u,
  )
  assert.doesNotMatch(markup, /pk-chip|pk-change-pill/u)
  assert.match(
    markup,
    /<ins class="pk-value-mark" data-change="added" data-projections-changed-value=""><span class="sr-only">Added: <\/span><span class="pk-icon pk-value-sign" data-icon="added" data-icon-variant="bare" aria-hidden="true"><\/span>\u2060<span class="pk-code-value" data-projections-identifier=""><span class="pk-breakable">setup-<span class="pk-wbr"><\/span><span class="pk-unbreakable" title="setup-node@v5"><span class="pk-unbreakable-text">node@v5<\/span><span class="pk-value-separator" aria-hidden="true" data-projections-context="">,<\/span><\/span><\/span><\/span><\/ins>/u,
  )
  assert.match(markup, /<del class="pk-value-mark" data-change="removed">/u)
  assert.equal(plain(markup), 'checkout@v5,Added: \u2060setup-node@v5,Removed: \u2060cache@v3,Modified: was upload@v3, now upload@v4')
})

test('a value list follows the emphasis around it unless given its own, and can be chips', () => {
  assert.doesNotMatch(html(createElement(ValueList, {label: 'x', items: [{key: 'a', label: 'a', change: 'added'}]})), /--emphasis/u)
  assert.match(html(createElement(ValueList, {label: 'x', emphasis: 0, items: []})), /style="--emphasis:0"/u)
  const chips = html(
    createElement(ValueList, {
      label: 'x',
      display: 'chips',
      code: true,
      emphasis: 0.5,
      items: [{key: 'a', label: 'b', was: 'a', change: 'modified'}],
    }),
  )
  assert.match(
    chips,
    /class="pk-chip" data-projections-surface="chip" data-change="modified" data-chip-change="modified" style="--emphasis:0.5"/u,
  )
  assert.match(chips, /pk-value-change/u)
  assert.match(chips, /data-projections-identifier/u)
})

test("in the diff a value list marks its items at the host's emphasis, even inside an unchanged card", () => {
  const modified = [{key: 'a', label: 'b', was: 'a', change: 'modified'}]
  // An unchanged card sets its emphasis to 0; the list sets the host's own, so its modified item is marked.
  const inCard = html(
    createElement(
      DiffEmphasis,
      {value: 1},
      createElement('li', {className: 'pk-entity-card', style: {'--emphasis': 0}}, createElement(ValueList, {label: 'x', items: modified})),
    ),
  )
  assert.match(inCard, /<ul class="pk-value-list"[^>]*style="--emphasis:1"/u)
  assert.match(inCard, /data-change="removed"[\s\S]*data-change="added"/u)
  // Highlighting off draws it plain; a list's own emphasis wins; chips take it too.
  assert.match(
    html(createElement(DiffEmphasis, {value: 0}, createElement(ValueList, {label: 'x', items: modified}))),
    /style="--emphasis:0"/u,
  )
  assert.match(
    html(createElement(DiffEmphasis, {value: 1}, createElement(ValueList, {label: 'x', emphasis: 0.5, items: modified}))),
    /style="--emphasis:0.5"/u,
  )
  assert.match(
    html(createElement(DiffEmphasis, {value: 1}, createElement(ValueList, {label: 'x', display: 'chips', items: modified}))),
    /class="pk-chip"[^>]* data-change="modified"[^>]*style="--emphasis:1"/u,
  )
})

test('a selectable value is a part of its unit', () => {
  const markup = html(
    createElement(ValueList, {
      label: 'x',
      onSelect: () => undefined,
      selectedId: 'tool:a',
      items: [{key: 'a', label: 'a', entityId: 'tool:a'}],
    }),
  )
  assert.match(
    markup,
    // Last, it holds its separator's place all the same (`holdsSeparator`): its last word set whole, no separator drawn.
    /<button type="button" class="pk-value-select pk-part selected" data-entity-id="tool:a" aria-pressed="true"><span class="pk-breakable"><span class="pk-unbreakable" title="a"><span class="pk-unbreakable-text">a<\/span><\/span><\/span><\/button>/u,
  )
})

test('a value change as text has no pills', () => {
  const markup = html(createElement(ValueChange, {before: '8.x', after: '10.x', variant: 'text', code: true}))
  assert.match(
    html(createElement(ValueChange, {before: 'a', after: 'b', variant: 'text', className: 'x'})),
    /class="pk-replacement pk-value-change x"/u,
  )
  assert.match(
    markup,
    /^<span class="pk-replacement pk-value-change" data-replacement="text" data-variant="text" data-projections-changed-value=""><del class="pk-value-mark" data-change="removed">/u,
  )
  assert.doesNotMatch(markup, /pk-change-pill/u)
  assert.equal(plain(markup), 'was 8.x, now 10.x')
})

test('one value marks its own change, or is the value alone', () => {
  assert.equal(html(createElement(ValueMark, null, 'a')), 'a')
  assert.equal(
    html(createElement(ValueMark, {change: 'removed', sign: false, emphasis: 0.2}, 'a')),
    '<del class="pk-value-mark" data-change="removed" style="--emphasis:0.2" data-projections-changed-value=""><span class="sr-only">Removed: </span>a</del>',
  )
})

test("a held pane shows each value as its side has it, in its change's hue, with no sign and nothing struck through", () => {
  const inPane = (pane, element) => html(createElement(HeldPane, {value: pane}, element))
  const items = [
    {key: 'a', label: 'checkout@v5'},
    {key: 'b', label: 'setup-node@v5', change: 'added'},
    {key: 'c', label: 'cache@v3', change: 'removed'},
    {key: 'd', label: 'upload@v4', was: 'upload@v3', change: 'modified'},
  ]
  const before = inPane('before', createElement(ValueList, {label: 'Steps', items}))
  const after = inPane('after', createElement(ValueList, {label: 'Steps', items}))
  for (const markup of [before, after]) assert.doesNotMatch(markup, /<del|<ins|pk-value-sign|→/u)
  // Before marks its removal and the change, After its addition and the change: each value as its side has it.
  assert.equal(plain(before), 'checkout@v5,setup-node@v5,Removed: cache@v3,Modified: upload@v3')
  assert.equal(plain(after), 'checkout@v5,Added: setup-node@v5,cache@v3,Modified: upload@v4')
  assert.match(
    after,
    /<span class="pk-value-mark" data-change="modified"><span class="sr-only">Modified: <\/span><span class="pk-breakable"><span class="pk-unbreakable" title="upload@v4"><span class="pk-unbreakable-text">upload@v4<\/span><\/span><\/span><\/span>/u,
  )
  assert.equal(
    inPane('before', createElement(ValueMark, {change: 'removed', sign: true}, 'a')),
    '<span class="pk-value-mark" data-change="removed"><span class="sr-only">Removed: </span>a</span>',
  )
  assert.equal(inPane('after', createElement(ValueMark, {change: 'removed'}, 'a')), 'a')
  assert.equal(
    plain(inPane('before', createElement(Fact, {label: 'Container', change: 'removed'}, 'node:22'))),
    'Removed: Containernode:22',
  )
  // A changed value shows its side's value only, in the modified hue; a side without one shows nothing.
  const text = inPane('before', createElement(ValueChange, {before: '8.x', after: '10.x', variant: 'text'}))
  assert.match(text, /<span class="pk-value-mark" data-change="modified">/u)
  assert.equal(plain(text), 'Modified: 8.x')
  assert.match(
    inPane('after', createElement(ValueChange, {before: '8.x', after: '10.x'})),
    /<span class="pk-change-pill" data-change="modified">/u,
  )
  assert.equal(inPane('before', createElement(ValueChange, {after: '10.x'})), '')
  const chip = inPane('before', createElement(Chip, {label: 'gone', change: 'removed', sign: true}))
  assert.match(chip, /data-change="removed" data-chip-change="removed" data-pane="before"/u)
  assert.doesNotMatch(chip, /pk-chip-sign/u)
  assert.doesNotMatch(inPane('before', createElement(Chip, {label: 'new', change: 'added'})), /data-change/u)
  // Its status tab and what assistive technology hears follow the pane too; the tab's room stays reserved.
  const tabbed = inPane('before', createElement(Chip, {label: 'new', change: 'added', status: {status: 'added'}, emphasis: 1}))
  assert.doesNotMatch(plain(tabbed.replace(/<span class="pk-chip-reserve".*?<\/span><\/span>/u, '')), /Added/u)
  assert.match(tabbed, /pk-chip-reserve/u)
  assert.match(
    plain(inPane('after', createElement(Chip, {label: 'new', change: 'added', status: {status: 'added'}, emphasis: 1}))),
    /Added/u,
  )
})

test('a card presents its aliases to the host beside its own ID, and one without them draws as before', () => {
  const card = aliases => html(createElement(EntityCard, {id: 'job', label: 'job', selected: false, onSelect: () => undefined, aliases}))
  assert.match(
    card(['job->deploy', 'needs:job']),
    /^<li class="pk-entity-card" data-entity-id="job" data-entity-aliases="\[&quot;job-&gt;deploy&quot;,&quot;needs:job&quot;\]"/u,
  )
  assert.equal(card([]), card(undefined))
  assert.doesNotMatch(card(undefined), /data-entity-aliases/u)
})

test('a changed card is a change region in every mode: the diff, a transition and its side of a held pane', () => {
  const card = (change, pane, emphasis = 1) =>
    html(
      createElement(
        HeldPane,
        {value: pane},
        createElement(EntityCard, {id: 'job', label: 'job', selected: false, onSelect: () => undefined, change, emphasis}),
      ),
    )
  const added = {status: 'added'}
  assert.match(
    card(added, 'after'),
    /class="pk-entity-card pk-frame pk-region" data-entity-id="job"[^>]* data-status="added" data-change="added"/u,
  )
  // A transition's card is the same region, at its step's emphasis; at none (an endpoint) it is an unchanged card.
  assert.match(card(added, undefined, 0.5), /class="pk-entity-card pk-frame pk-region"[^>]* data-change="added" style="--emphasis:0.5"/u)
  assert.match(
    card(added, undefined, 0),
    /^<li class="pk-entity-card pk-frame" data-entity-id="job" data-projections-unit="" data-projections-surface="card" data-projections-listed="1" style="--emphasis:0">/u,
  )
  // A pane never marks the other side's change, and an unchanged card is no region.
  const opening = markup => /^<li[^>]*>/u.exec(markup)[0]
  assert.doesNotMatch(opening(card({status: 'removed'}, 'after')), /pk-region|data-change/u)
  assert.doesNotMatch(opening(card({status: 'unchanged'}, 'after')), /pk-region|data-change/u)
  assert.match(card({status: 'modified'}, 'before'), /data-change="modified"/u)
  // Nor does its footer state the other side's change, though the footer keeps its room.
  const removed = card({status: 'removed'}, 'after')
  assert.match(removed, /class="pk-entity-card-foot"/u)
  assert.doesNotMatch(plain(removed), /Removed/u)
  assert.match(plain(card({status: 'removed'}, 'before')), /Removed/u)
})

test("a held pane marks a value list's items as the diff does, even inside an unchanged card, on its side only", () => {
  const items = [
    {key: 'a', label: 'b', was: 'a', change: 'modified'},
    {key: 'c', label: 'c', change: 'added'},
  ]
  // The shell gives a held pane the host's emphasis, as it gives the diff; the card around the list is unchanged (0).
  const inPane = pane =>
    html(
      createElement(
        HeldPane,
        {value: pane},
        createElement(
          DiffEmphasis,
          {value: 1},
          createElement('li', {className: 'pk-entity-card', style: {'--emphasis': 0}}, createElement(ValueList, {label: 'x', items})),
        ),
      ),
    )
  const before = inPane('before')
  assert.match(before, /<ul class="pk-value-list"[^>]*style="--emphasis:1"/u)
  assert.equal(plain(before), 'Modified: a,c')
  assert.equal(plain(inPane('after')), 'Modified: b,Added: c')
})

test("a fold of added or removed cards marks itself as its cards do: a region while emphasized, on its pane's side", async () => {
  const {GridFoldCard} = await import('../dist/react/grid-folds.js')
  const fold = (status, emphasis) => ({
    id: 'fold',
    type: 'mass',
    status,
    members: ['a'],
    presents: ['a'],
    label: '12 jobs',
    open: false,
    presence: 1,
    emphasis,
  })
  const draw = (status, emphasis, pane) =>
    html(createElement(HeldPane, {value: pane}, createElement(GridFoldCard, {fold: fold(status, emphasis), onToggle: () => undefined})))
  const opening = markup => /^<li[^>]*>/u.exec(markup)[0]
  assert.match(opening(draw('added', 1, 'after')), /pk-region[^>]* data-status="added" data-change="added"/u)
  // At no emphasis (an endpoint of the transition) it is an unchanged card.
  assert.doesNotMatch(opening(draw('added', 0, undefined)), /pk-region|data-change/u)
  // A pane never marks, or states, the other side's change.
  const other = draw('removed', 1, 'after')
  assert.doesNotMatch(opening(other), /pk-region|data-change/u)
  assert.doesNotMatch(plain(other), /Removed/u)
})

test('code breaks only at its break opportunities, and a long word is cut without its spaces and line breaks', () => {
  const markup = html(createElement(BreakableText, {text: 'f(): abcdefghijkl\nf(x: number): abcdefghijkl'}))
  // The line break stays outside the nonwrapping word, so a `pre-wrap` signature keeps its lines, with no break
  // opportunity after it: CSS would remove a collapsible line break beside its zero-width space.
  assert.match(
    markup,
    /<span class="pk-unbreakable" title="[^"]*"><span class="pk-unbreakable-text">abcdefghijkl<\/span><\/span>\n(?:<span class="pk-token">)?f/u,
  )
  assert.equal(plain(markup), 'f(): abcdefghijkl\nf(x: number): abcdefghijkl')
  // Nor after a short word's line break, or at the end of a run that ends in one.
  assert.doesNotMatch(html(createElement(BreakableText, {text: 'follows the\nteam'})), /\n<span class="pk-wbr">/u)
  assert.doesNotMatch(html(createElement(BreakableText, {text: 'the\n  ', next: 'team'})), /pk-wbr/u)
  // A short word is still in its element, which turns off breaking anywhere.
  assert.equal(html(createElement(BreakableText, {text: 'abcdefghij'})), '<span class="pk-breakable">abcdefghij</span>')
  // A long word's title is the whole text, or what the text stands for where it shows less.
  assert.match(html(createElement(BreakableText, {text: 'GET /notifications'})), /title="GET \/notifications"/u)
  const scoped = html(createElement(BreakableText, {text: 'GET /notifications', title: 'GET (/locale/:locale)/notifications'}))
  assert.match(scoped, /<span class="pk-unbreakable" title="GET \(\/locale\/:locale\)\/notifications">/u)
  assert.equal(plain(scoped), 'GET /notifications')
  // A hash in mixed case is set whole as a hash, not split at its capitals.
  assert.match(html(createElement(BreakableText, {text: 'aAbB'.repeat(16)})), /pk-hash/u)
})

test("a hash in a list keeps room beside it for its separator's characters, and none after the last item", () => {
  const hash = 'aAbB'.repeat(16)
  const items = [
    {key: 'a', label: hash},
    {key: 'b', label: hash},
  ]
  const suffixes = separator =>
    [...html(createElement(ValueList, {label: 'x', separator, items})).matchAll(/--pk-hash-suffix:(\d+)ch/gu)].map(([, length]) => length)
  assert.deepEqual(suffixes('comma'), ['1', '0'])
  assert.deepEqual(suffixes('dot'), ['2', '0'])
})

test('the token rule: a token of several segments moves to the next line whole, breaking inside only alone', () => {
  // pydantic trial F-9c5358ce04be: `function: WithInfoValidatorFunction` broke at its hump, not before it.
  const markup = html(createElement(BreakableText, {text: 'function: WithInfoValidatorFunction, schema: CoreSchema'}))
  assert.match(markup, /<span class="pk-token">With<span class="pk-wbr"><\/span>Info<span class="pk-wbr"><\/span>Validator/u)
  // The space after a token is outside it, where the line may break.
  assert.match(markup, /Function,<\/span> <span class="pk-wbr"><\/span>schema: /u)
  assert.equal(plain(markup), 'function: WithInfoValidatorFunction, schema: CoreSchema')
  // Text of one token keeps its break opportunities as they were, with no token around them.
  assert.doesNotMatch(html(createElement(BreakableText, {text: 'WithInfoValidatorFunction'})), /pk-token/u)
})

test('a run of a longer value breaks after itself only where the whole value may', () => {
  const breaks = (text, next) => html(createElement(BreakableText, {text, next})).endsWith('<span class="pk-wbr"></span></span>')
  // `fn(a_` then `)`: no break before the closing bracket, across runs too.
  assert.equal(breaks('fn(a_', ')'), false)
  assert.equal(breaks('fn(a_', 'b'), true)
  // `fn` then `(x)`: before the bracket that opens its arguments.
  assert.equal(breaks('fn', '(x)'), true)
  // Nothing follows: no break; no `next` at all: wherever the text ends in a separator.
  assert.equal(breaks('a_', ''), false)
  assert.equal(breaks('a_', undefined), true)
})

test('an empty value list item keeps its separator', () => {
  const markup = html(
    createElement(ValueList, {
      label: 'x',
      items: [
        {key: 'a', label: ''},
        {key: 'b', label: 'b'},
      ],
    }),
  )
  assert.equal(plain(markup), ',b')
})

test("a list's separator is marked as context, so checks comparing an item across revisions leave it out", () => {
  const markup = html(
    createElement(ValueList, {
      label: 'x',
      items: [
        {key: 'a', label: 'a', entityId: 'a'},
        {key: 'b', label: 'b'},
      ],
      onSelect: () => undefined,
    }),
  )
  assert.match(markup, /<span class="pk-value-separator" aria-hidden="true" data-projections-context="">,<\/span>/u)
})

test('an unpainted item says its change in its sign and words, with no change of its own to nest in its container', () => {
  const list = html(
    createElement(ValueList, {
      label: 'Graders',
      items: [
        {key: 'a', label: 'judge-asks-first', change: 'added', paint: false},
        {key: 'b', label: 'no-push', change: 'removed', paint: false},
        {key: 'c', label: 'confirms', was: 'asks', change: 'modified', paint: false},
        {key: 'd', label: 'replies', change: 'added'},
      ],
    }),
  )
  // Unpainted marks carry no `data-change`, so the card around them keeps its own mark and fill (nesting.css).
  const unpainted = list.split('</li>').slice(0, 3).join('</li>')
  assert.doesNotMatch(unpainted, /data-change=/u)
  assert.equal(unpainted.match(/data-paint="false"/gu)?.length, 4, 'two marks, and both sides of the modified value')
  // The sign, the strike and the words remain.
  assert.match(
    unpainted,
    /<ins class="pk-value-mark" data-paint="false"[^>]*><span class="sr-only">Added: <\/span><span class="pk-icon pk-value-sign" data-icon="added" data-icon-variant="bare" aria-hidden="true"><\/span>/u,
  )
  assert.match(unpainted, /<del class="pk-value-mark" data-paint="false"/u)
  // A painted item beside them is marked as before.
  assert.match(list, /<ins class="pk-value-mark" data-change="added"/u)
})

test('an unpainted chip that changed says its old and new values in words, with no pills in their hues', () => {
  const chips = html(
    createElement(ValueList, {
      label: 'Graders',
      display: 'chips',
      items: [
        {key: 'x', label: 'new', was: 'old', change: 'modified', paint: false},
        {key: 'y', label: 'kept', was: 'held', change: 'modified'},
      ],
    }),
  )
  const [unpainted, painted] = chips.split('</li>')
  assert.doesNotMatch(unpainted, /data-change=|pk-change-pill/u)
  assert.match(unpainted, /<del class="pk-value-mark" data-paint="false"[^>]*><span class="sr-only">was <\/span>.*old.*<\/del>/u)
  assert.match(unpainted, /<ins class="pk-value-mark" data-paint="false"[^>]*>.*new.*<\/ins>/u)
  // A painted chip beside it keeps its pills.
  assert.match(painted, /<del class="pk-change-pill" data-change="removed"/u)
})

test("an inline item's parts don't depend on whether a separator follows it: the last holds its place too", () => {
  // The markup of `b` with nothing after it and with an item after it, its separator (context, not compared) left out.
  const item = following => {
    const items = [{key: 'b', label: 'accountId', entityId: 'b'}, ...following]
    const list = html(createElement(ValueList, {label: 'x', onSelect: () => undefined, selectedId: null, items}))
    const found = /<li class="pk-value-item">[\s\S]*?<\/li>/u.exec(list)?.[0]
    assert.ok(found, 'the list draws the item')
    return found.replace(/<span class="pk-value-separator"[^>]*>,<\/span>/u, '')
  }
  const last = item([])
  assert.equal(item([{key: 'c', label: 'sessionToken', change: 'removed'}]), last)
  assert.equal(item([{key: 'c', label: 'createdAt', change: 'added'}]), last)
  assert.equal(item([{key: 'c', label: 'createdAt'}]), last)
})
