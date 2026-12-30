import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {
  figuresSentence,
  fitSummary,
  rowInSummary,
  sameSummaryFilter,
  subjectRows,
  summaryFigures,
  summaryFilterable,
  summaryFilterOf,
  useProjection,
} from '../dist/index.js'
import {SummaryBar} from '../dist/ui/index.js'
import {summaryItems} from '@githubnext/projections-renderer-sdk/presentation'

const entity = (id, kind) => ({id, kind, label: id})
const relationship = (id, kind, from, to) => ({id, kind, from, to})
const extraction = (entities, relationships = []) => ({protocolVersion: 0, schema: 'graph/v0', entities, relationships})
const change = (id, status, collection, before, after) => ({id, status, collection, correspondence: 'exact', before, after})
const before = extraction(
  [entity('a', 'workspace'), entity('old', 'workspace'), entity('lib', 'external-package')],
  [relationship('a-lib', 'depends-on', 'a', 'lib')],
)
const after = extraction(
  [entity('a', 'workspace'), entity('new', 'workspace'), entity('lib', 'external-package')],
  [relationship('a-lib', 'depends-on', 'a', 'lib'), relationship('new-lib', 'devDependencies', 'new', 'lib')],
)
const comparison = {
  protocolVersion: 0,
  changes: [
    change('c-old', 'removed', 'entities', ['old'], []),
    change('c-new', 'added', 'entities', [], ['new']),
    change('c-edge', 'added', 'relationships', [], ['new-lib']),
    change('c-lib', 'modified', 'entities', ['lib'], ['lib']),
  ],
  steps: [{changes: ['c-old', 'c-new', 'c-edge', 'c-lib']}],
}
const subject = {mode: 'comparison', before, after, comparison}
const words = figures =>
  figures.map(figure => [figure.noun?.plural ?? figure.kinds[0]?.kind, figure.count, figure.added, figure.removed, figure.modified])

test('without a renderer summary, the bar counts every kind and writes it as written', () => {
  assert.deepEqual(words(summaryFigures(subject)), [
    ['workspace', 2, 1, 1, 0],
    ['external-package', 1, 0, 0, 1],
    ['depends-on', 1, 0, 0, 0],
    ['devDependencies', 1, 1, 0, 0],
  ])
  assert.equal(
    figuresSentence(summaryFigures(subject), true, 'en-US'),
    'workspace (2) +1 \u22121 · external-package (1) ~1 · depends-on (1) · devDependencies (1) +1',
  )
  assert.equal(
    figuresSentence(summaryFigures({mode: 'extraction', extraction: before}), false, 'en-US'),
    'workspace (2) · external-package (1) · depends-on (1)',
  )
})

test('a renderer summary gives the words and order; the host keeps its own counts and merges kinds named alike', () => {
  const noun = (singular, plural) => ({singular, plural})
  const figures = summaryFigures(subject, [
    {kind: 'depends-on', noun: noun('dependency', 'dependencies'), count: 999},
    {kind: 'devDependencies', noun: noun('dependency', 'dependencies'), count: 0},
    {kind: 'workspace', noun: noun('member', 'members'), count: 1},
    {kind: 'missing', noun: noun('ghost', 'ghosts'), count: 3},
  ])
  assert.deepEqual(words(figures), [
    ['dependencies', 2, 1, 0, 0],
    ['members', 2, 1, 1, 0],
  ])
  assert.deepEqual(figures[0].kinds, [{kind: 'depends-on'}, {kind: 'devDependencies'}])
})

test('a figure filters to its items, or to one change status of them', () => {
  const rows = subjectRows(subject)
  const [workspaces] = summaryFigures(subject)
  const ids = filter =>
    rows
      .filter(row => rowInSummary(row, filter))
      .map(row => row.id)
      .toSorted()
  assert.deepEqual(ids(summaryFilterOf(workspaces)), ['a', 'c-new', 'c-old'])
  assert.deepEqual(ids(summaryFilterOf(workspaces, 'added')), ['c-new'])
  assert.deepEqual(ids(summaryFilterOf(workspaces, 'removed')), ['c-old'])
  assert.ok(
    sameSummaryFilter(summaryFilterOf(workspaces, 'added'), {kinds: [{kind: 'workspace', collection: 'entities'}], status: 'added'}),
  )
  assert.ok(!sameSummaryFilter(summaryFilterOf(workspaces), summaryFilterOf(workspaces, 'added')))
  assert.ok(sameSummaryFilter(null, null))
})

test('figures that do not fit collapse from the end, beside the overflow button', () => {
  assert.equal(fitSummary([100, 80, 60], 300, 20), 3)
  assert.equal(fitSummary([100, 80, 60], 239, 20), 2)
  assert.equal(fitSummary([100, 80, 60], 150, 20), 1)
  assert.equal(fitSummary([100, 80, 60], 50, 20), 0)
})

function probe(options) {
  let controller
  function Probe() {
    controller = useProjection({subject, projection: {id: 'p', title: 'P'}, ...options})
    return null
  }
  renderToStaticMarkup(createElement(Probe))
  return controller
}

test('the controller filters by a figure, within the scope rather than instead of it', () => {
  const all = probe({initialChangesOnly: false})
  const [workspaces] = all.summary
  const filtered = probe({initialChangesOnly: false, initialSummaryFilter: summaryFilterOf(workspaces, 'added')})
  assert.deepEqual(
    filtered.visibleRows.map(row => row.id),
    ['c-new'],
  )
  assert.deepEqual(filtered.stage.filter.ids, ['c-new'])
  // The Changes scope stays: the figure narrows it to its changes and their context.
  const scoped = probe({initialSummaryFilter: summaryFilterOf(workspaces)})
  assert.equal(scoped.scope, 'changes')
  assert.ok(scoped.visibleRows.every(row => row.status !== 'unchanged' || row.collection === 'entities'))
  const requests = []
  const record = name => value => requests.push([name, value])
  const controlled = probe({
    changesOnly: true,
    variedOnly: false,
    summaryFilter: null,
    onChangesOnlyChange: record('changesOnly'),
    onVariedOnlyChange: record('variedOnly'),
    onSummaryFilterChange: record('summaryFilter'),
  })
  controlled.setSummaryFilter(summaryFilterOf(workspaces))
  assert.deepEqual(requests, [['summaryFilter', summaryFilterOf(workspaces)]])
  requests.length = 0
  probe({
    changesOnly: false,
    summaryFilter: summaryFilterOf(workspaces),
    onChangesOnlyChange: record('changesOnly'),
    onSummaryFilterChange: record('summaryFilter'),
  }).setChangesOnly(true)
  assert.deepEqual(requests, [['changesOnly', true]])
})

test('the Default UI bar draws each figure with its changes as filter toggles', () => {
  const controller = probe({})
  const html = renderToStaticMarkup(createElement(SummaryBar, {projection: controller}))
  assert.match(html, /aria-label="Summary"/u)
  assert.match(
    html,
    /data-sentence="workspace \(2\) \+1 \u22121 · external-package \(1\) ~1 · depends-on \(1\) · devDependencies \(1\) \+1"/u,
  )
  // Each count is its change's drawn mark and the number, in the count's text.
  assert.match(
    html,
    /data-summary-delta="added"[^>]*><span class="ph-cap"><span aria-hidden="true" data-change-mark="added" data-icon="added"[^>]*><span style="[^"]*"><\/span><\/span>1<\/span>/u,
  )
  assert.match(html, /aria-label="workspace \(1\) removed"/u)
})

test('the bar draws a count of a subset of a kind directly after that kind, in the order the renderer sends', () => {
  // A workflow: the trigger (no figure of its own) starts three jobs; five needs join the rest.
  const job = name => entity(name, 'job')
  const jobs = ['lint', 'build', 'docs', 'test', 'ship', 'tag'].map(job)
  const triggers = ['lint', 'build', 'docs'].map(name => relationship(`on>${name}`, 'triggers', 'on', name))
  const needs = [
    ['build', 'test'],
    ['lint', 'test'],
    ['test', 'ship'],
    ['docs', 'ship'],
    ['ship', 'tag'],
  ].map(([from, to]) => relationship(`${from}>${to}`, 'precedes', from, to))
  const workflow = {mode: 'extraction', extraction: extraction([entity('on', 'trigger'), ...jobs], [...triggers, ...needs])}
  const noun = (singular, plural) => ({singular, plural})
  const items = summaryItems(workflow, {
    job: noun('job', 'jobs'),
    trigger: {...noun('trigger', 'triggers'), summary: false},
    'relationships:precedes': noun('need', 'needs'),
    'relationships:triggers': noun('triggered job', 'triggered jobs'),
  })
  let controller
  function Probe() {
    controller = useProjection({subject: workflow, projection: {id: 'p', title: 'P'}})
    return null
  }
  renderToStaticMarkup(createElement(Probe))
  const html = renderToStaticMarkup(createElement(SummaryBar, {projection: {...controller, summary: summaryFigures(workflow, items)}}))
  assert.match(html, /data-sentence="6 jobs · 3 triggered jobs · 5 needs"/u)
  // Kinds named alike are one figure: a subset of either follows it, whatever comes between them by count.
  const merged = {
    mode: 'extraction',
    extraction: extraction(
      [
        entity('on', 'trigger'),
        ...['p1', 'p2', 'p3', 'p4', 'p5', 'p6'].map(id => entity(id, 'public-job')),
        ...['s1', 's2', 's3', 's4'].map(id => entity(id, 'stage')),
        ...['j1', 'j2', 'j3'].map(job),
      ],
      [relationship('on>j1', 'triggers', 'on', 'j1')],
    ),
  }
  const placed = summaryItems(merged, {
    'public-job': noun('job', 'jobs'),
    job: noun('job', 'jobs'),
    stage: noun('stage', 'stages'),
    trigger: {...noun('trigger', 'triggers'), summary: false},
    triggers: {...noun('triggered job', 'triggered jobs'), parent: 'job'},
  })
  assert.equal(figuresSentence(summaryFigures(merged, placed), false, 'en-US'), '9 jobs · 1 triggered job · 4 stages')
})

test('a renderer fact is a figure of its own: its count as sent, its icon and tone, and a filter by the items it names', () => {
  const noun = {singular: 'new workspace', plural: 'new workspaces'}
  const figures = summaryFigures(subject, [
    {type: 'count', kind: 'workspace', noun: {singular: 'workspace', plural: 'workspaces'}, count: 2},
    {type: 'fact', id: 'fresh', icon: 'added', count: 1, noun, tone: 'added', ids: ['new']},
    {type: 'fact', id: 'note', count: 3, noun: {singular: 'note', plural: 'notes'}},
  ])
  assert.deepEqual(
    figures.map(figure => [figure.type, figure.key, figure.count]),
    [
      ['count', 'noun:workspaces', 2],
      ['fact', 'fact:fresh', 1],
      ['fact', 'fact:note', 3],
    ],
  )
  const [, fresh, note] = figures
  assert.equal(summaryFilterable(fresh), true)
  assert.equal(summaryFilterable(note), false)
  // The fact names item IDs; the row presenting `new` is the change `c-new`.
  const rows = subjectRows(subject)
  assert.deepEqual(
    rows.filter(row => rowInSummary(row, summaryFilterOf(fresh))).map(row => row.id),
    ['c-new'],
  )
  assert.equal(figuresSentence(figures, true, 'en-US'), '2 workspaces +1 \u22121 · 1 new workspace · 3 notes')
  const controller = probe({})
  const html = renderToStaticMarkup(createElement(SummaryBar, {projection: {...controller, summary: figures}}))
  assert.match(
    html,
    /data-summary-fact=""[\s\S]*?<button[^>]*data-tone="added"[^>]*>.*?data-icon="added".*?1 new workspace<\/span><\/button>/u,
  )
  assert.match(html, /data-summary-key="fact:note"[\s\S]*?<span[^>]*data-summary-total="3"[^>]*><span class="ph-cap">3 notes<\/span>/u)
})

test('a fact carries its changes and a description: the bar draws the changes as a count does, without filters', () => {
  const figures = summaryFigures(subject, [
    {type: 'fact', id: 'rules', count: 1, noun: {singular: 'enforcing rule', plural: 'enforcing rules'}, added: 1},
    {
      type: 'fact',
      id: 'breaking',
      icon: 'breaking',
      count: 2,
      noun: {singular: 'breaking change', plural: 'breaking changes'},
      ids: ['new'],
      description: 'Classified by the shared rules',
    },
  ])
  assert.deepEqual(words(figures), [
    ['enforcing rules', 1, 1, 0, 0],
    ['breaking changes', 2, 0, 0, 0],
  ])
  assert.equal(figures[1].description, 'Classified by the shared rules')
  // The same sentence as the bar's, changes included in a comparison and left out for one revision.
  assert.equal(figuresSentence(figures, true, 'en-US'), '1 enforcing rule +1 · 2 breaking changes')
  assert.equal(figuresSentence(figures, false, 'en-US'), '1 enforcing rule · 2 breaking changes')
  const controller = probe({})
  const html = renderToStaticMarkup(createElement(SummaryBar, {projection: {...controller, summary: figures}}))
  assert.match(
    html,
    /data-summary-key="fact:rules"[\s\S]*?<span[^>]*data-summary-delta="added"[^>]*><span class="ph-cap" aria-hidden="true"><span aria-hidden="true" data-change-mark="added" data-icon="added"[^>]*><span style="[^"]*"><\/span><\/span>1<\/span><span class="pj:sr-only">1 added<\/span>/u,
  )
  assert.doesNotMatch(html, /<button[^>]*data-summary-delta="added"[\s\S]*?<\/button><\/li><li[^>]*data-summary-key="fact:breaking"/u)
  assert.match(
    html,
    /<button[^>]*aria-describedby="([^"]+)"[^>]*title="Classified by the shared rules\nShow only the breaking changes"[^>]*>.*?<span id="\1" hidden="">Classified by the shared rules<\/span><\/button>/u,
  )
})

test('a kind a renderer counts by key keeps its counts in the bar, and filters to the items it counts', () => {
  // Two workspaces share a team: counted by team, After has one team where Before had two.
  const team = (id, name) => ({id, kind: 'workspace', label: id, data: {team: name}})
  const was = extraction([team('a', 'web'), team('old', 'data'), entity('lib', 'external-package')])
  const now = extraction([team('a', 'web'), team('new', 'web'), entity('lib', 'external-package')])
  const keyed = {mode: 'comparison', before: was, after: now, comparison: {...comparison, steps: []}}
  const items = summaryItems(keyed, {workspace: {noun: {singular: 'team', plural: 'teams'}, distinct: item => item.data?.team}})
  const figures = summaryFigures(keyed, items)
  assert.deepEqual(words(figures), [
    ['teams', 1, 0, 1, 1],
    ['external-package', 1, 0, 0, 1],
  ])
  const rows = subjectRows(keyed)
  assert.deepEqual(
    rows
      .filter(row => rowInSummary(row, summaryFilterOf(figures[0])))
      .map(row => row.id)
      .toSorted(),
    ['a', 'c-new'],
  )
})

test('a comparison that adds or removes what the projection describes says so once, not as every item changed', () => {
  const missing = ['.github/workflows/ci.yml']
  const absent = {...extraction([]), presence: 'absent', missingInputs: missing}
  const present = {...after, presence: 'present'}
  const added = after.entities
    .map(item => change(`e-${item.id}`, 'added', 'entities', [], [item.id]))
    .concat(after.relationships.map(item => change(`r-${item.id}`, 'added', 'relationships', [], [item.id])))
  const adding = {
    mode: 'comparison',
    before: absent,
    after: present,
    comparison: {protocolVersion: 0, changes: added, steps: [{changes: added.map(item => item.id)}]},
  }
  // Every figure totals the side that has it, with no changes: the lead says the change added it.
  assert.deepEqual(words(summaryFigures(adding)), [
    ['workspace', 2, 0, 0, 0],
    ['external-package', 1, 0, 0, 0],
    ['depends-on', 1, 0, 0, 0],
    ['devDependencies', 1, 0, 0, 0],
  ])
  const controller = probe({subject: adding})
  assert.equal(controller.presence.change, 'added')
  assert.equal(
    figuresSentence(controller.summary, true, 'en-US', controller.presence),
    'Added in this change · workspace (2) · external-package (1) · depends-on (1) · devDependencies (1)',
  )
  const html = renderToStaticMarkup(createElement(SummaryBar, {projection: controller}))
  assert.match(html, /data-summary-presence="added"[^>]*><span class="[^"]*pj:text-added[^"]*"[^>]*>Added in this change</u)
  assert.doesNotMatch(html, /data-summary-delta=/u)
  // Removed: the before side's totals.
  const removed = added.map(item => ({...item, status: 'removed', before: item.after, after: []}))
  const removing = {mode: 'comparison', before: present, after: absent, comparison: {protocolVersion: 0, changes: removed, steps: []}}
  const gone = probe({subject: removing})
  assert.deepEqual(
    words(gone.summary).find(([noun]) => noun === 'workspace'),
    ['workspace', 2, 0, 0, 0],
  )
  assert.match(figuresSentence(gone.summary, true, 'en-US', gone.presence), /^Removed in this change · /u)
  assert.doesNotMatch(figuresSentence(gone.summary, true, 'en-US', gone.presence), /\u2212/u)
  // Reported presence wins: a present, empty side that lacks an auxiliary input counts its changes as before.
  const auxiliary = {...absent, presence: 'present'}
  const growing = {...adding, before: auxiliary}
  assert.equal(words(summaryFigures(growing))[0][2], 2)
  assert.equal(probe({subject: growing}).presence.change, 'present')
  // Omitted, presence is inferred as before: empty with missing inputs is absent.
  const {presence: _presence, ...legacy} = absent
  assert.equal(probe({subject: {...adding, before: legacy}}).presence.change, 'added')
  // Present throughout: no lead.
  assert.doesNotMatch(renderToStaticMarkup(createElement(SummaryBar, {projection: probe({})})), /data-summary-presence/u)
})

test('a kind without words never shares a figure with a kind whose declared plural reads like its key', () => {
  const one = {mode: 'extraction', extraction: extraction([entity('a', 'workspace'), entity('lib', 'external-package')])}
  const figures = summaryFigures(one, [
    {type: 'count', collection: 'entities', kind: 'workspace', count: 1},
    {type: 'count', kind: 'external-package', noun: {singular: 'odd', plural: 'kind:entities:workspace'}, count: 1},
  ])
  assert.deepEqual(
    figures.map(figure => [figure.key, figure.count]),
    [
      ['kind:entities:workspace', 1],
      ['noun:kind:entities:workspace', 1],
    ],
  )
})

test("a figure that names the definition's noun says its form for each count in the viewer's language", async () => {
  const {definitionNouns} = await import('../dist/summary-nouns.js')
  const {figureText} = await import('../dist/index.js')
  const {initMessage} = await import('../dist/frame/replay.js')
  const noun = {singular: 'workflow', plural: 'workflows', definition: '/presentation/kinds/workflow/noun'}
  const catalogs = {
    pl: {'/presentation/kinds/workflow/noun': {forms: {one: 'przepływ', few: 'przepływy', many: 'przepływów', other: 'przepływu'}}},
  }
  const workflows = {
    mode: 'extraction',
    extraction: {
      protocolVersion: 0,
      schema: 'graph/v0',
      entities: [
        {id: 'a', kind: 'workflow'},
        {id: 'b', kind: 'job'},
      ],
      relationships: [],
    },
  }
  // Two kinds the renderer words alike are one figure, whichever of them the viewer's language words.
  const items = [
    {type: 'count', kind: 'workflow', count: 1, noun},
    {type: 'count', kind: 'job', count: 1, noun: {singular: 'workflow', plural: 'workflows'}},
  ]
  const figures = summaryFigures(workflows, items)
  assert.equal(figures.length, 1)
  const [polish] = definitionNouns(figures, catalogs, 'pl-PL')
  const say = count => figureText(polish, count)
  assert.deepEqual([say(1), say(2), say(5)], ['1 przepływ', '2 przepływy', '5 przepływów'])
  // The sentence for labels and the text view says what the bar draws.
  assert.equal(figuresSentence([{...polish, count: 2}], false), '2 przepływy')
  // Without a catalog of the viewer's chain, and from a renderer before extended nouns, the renderer's English.
  assert.equal(definitionNouns(figures, catalogs, 'de')[0].noun, figures[0].noun)
  assert.equal(figureText({noun: {singular: 'table', plural: 'tables'}, kinds: [{kind: 'table'}]}, 1234), '1,234 tables')
  const init = {projection: {id: 'p', title: 'P', renderer: 'graph'}, mode: 'extraction', extraction: {}}
  assert.equal(initMessage(init, undefined, 1).extendedNouns, true)
  // An embedder's payload can't unset what the host reads.
  assert.equal(initMessage({...init, extendedNouns: undefined}, undefined, 1).extendedNouns, true)
})

test("a merged figure finds any of its kinds' definition nouns, and a named locale says its digits", async () => {
  const {definitionNouns} = await import('../dist/summary-nouns.js')
  const {figureText} = await import('../dist/index.js')
  const catalogs = {
    pl: {'/presentation/kinds/workflow/noun': {forms: {one: 'przepływ', few: 'przepływy', many: 'przepływów', other: 'przepływu'}}},
  }
  const workflows = {
    mode: 'extraction',
    extraction: {
      protocolVersion: 0,
      schema: 'graph/v0',
      entities: [
        {id: 'a', kind: 'workflow'},
        {id: 'b', kind: 'job'},
      ],
      relationships: [],
    },
  }
  const items = [
    {type: 'count', kind: 'job', count: 1, noun: {singular: 'workflow', plural: 'workflows'}},
    {
      type: 'count',
      kind: 'workflow',
      count: 1,
      noun: {singular: 'workflow', plural: 'workflows', definition: '/presentation/kinds/workflow/noun'},
    },
  ]
  const [polish] = definitionNouns(summaryFigures(workflows, items), catalogs, 'pl')
  assert.equal(figureText(polish, 2), '2 przepływy')
  // A translated noun's count is in its language's digits, unless the caller names a locale.
  assert.equal(figureText(polish, 12345), `12${'\u00a0'}345 przepływów`)
  // The viewer's locale before the kinds' order: a Polish noun of the second kind beats an English one of the first.
  const both = {...catalogs, en: {'/presentation/kinds/job/noun': {forms: {one: 'task', other: 'tasks'}}}}
  const jobs = [{...items[0], noun: {...items[0].noun, definition: '/presentation/kinds/job/noun'}}, items[1]]
  assert.equal(figureText(definitionNouns(summaryFigures(workflows, jobs), both, 'pl')[0], 5), '5 przepływów')
  assert.equal(figureText({noun: {singular: 'table', plural: 'tables'}, kinds: [{kind: 'table'}]}, 1234, 'de-DE'), '1.234 tables')
  // Wording of the host's own, English included, keeps its plurals under a named locale.
  const {hostMessages, resolveHostMessages} = await import('../dist/index.js')
  const own = resolveHostMessages({
    'summary.count':
      '.input {$count :integer}\n.match $count\none {{just one {$noun :kit:noun}}}\n* {{{$count} {$noun :kit:noun count=$count}}}',
  })
  assert.equal(figureText({noun: {singular: 'table', plural: 'tables'}, kinds: [{kind: 'table'}]}, 1, 'ja', own), 'just one table')
  // Wording given directly, spread over the built-in words, keeps its plurals too.
  const spread = {...hostMessages, 'summary.count': own['summary.count']}
  assert.equal(figureText({noun: {singular: 'table', plural: 'tables'}, kinds: [{kind: 'table'}]}, 1, 'ja', spread), 'just one table')
  // An English wording that repeats the built-in one is a wording all the same: its own digits, not the caller's.
  const repeated = resolveHostMessages({'summary.count': '{$count :integer} {$noun :kit:noun count=$count}'})
  assert.equal(figureText({noun: {singular: 'table', plural: 'tables'}, kinds: [{kind: 'table'}]}, 1234, 'de-DE', repeated), '1,234 tables')
  // A count message worded in another language than the definition's noun says the renderer's words, never a mix.
  assert.equal(figureText(polish, 5, 'pl', own), '5 workflows')
  const polishCount = resolveHostMessages(undefined, {
    locale: 'pl',
    catalogs: {pl: {'summary.count': '{$count :integer} {$noun :kit:noun count=$count}'}},
  })
  assert.equal(figureText(polish, 5, 'pl', polishCount), '5 przepływów')
  // The definition's English catalog words that English count, before the renderer's own words.
  const reworded = {...catalogs, en: {'/presentation/kinds/workflow/noun': {forms: {one: 'pipeline', other: 'pipelines'}}}}
  const [renamed] = definitionNouns(summaryFigures(workflows, items), reworded, 'pl')
  assert.equal(figureText(renamed, 5, 'pl', own), '5 pipelines')
})

test("a ProjectionView passes the definition's catalogs on to the view it runs", async () => {
  const {viewOptions} = await import('../dist/ui/view/options.js')
  const definitionCatalogs = {pl: {'/title': 'Przepływy'}}
  const shown = {mode: 'extraction', extraction: {protocolVersion: 0, schema: 'graph/v0', entities: [], relationships: []}}
  const props = {subject: shown, projection: {id: 'p', title: 'P', renderer: 'graph'}, definitionCatalogs}
  assert.equal(viewOptions(props, 'light', {}).definitionCatalogs, definitionCatalogs)
  assert.equal('definitionCatalogs' in viewOptions({...props, definitionCatalogs: undefined}, 'light', {}), false)
})
