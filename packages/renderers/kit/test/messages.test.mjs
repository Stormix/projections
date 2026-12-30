import {test} from 'node:test'
import assert from 'node:assert/strict'
import {describeChange, kitMessages, shownStatusParts, statusLabels, statusLine, statusParts} from '../dist/index.js'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {ListChangeMark} from '../dist/react.js'
import {
  KitMessagesContext,
  RendererMessagesContext,
  defineMessages,
  rendererMessages,
  spokenGaps,
  statusRoom,
} from '../dist/react/messages.js'
import {
  formatKitMessage,
  kitCatalogProblems,
  kitMessageIds,
  kitWord,
  kitMessageProblems,
  resolveKitMessages,
  takesArguments,
} from '../dist/messages.js'
import {foldLabel} from '../dist/policy.js'
import {massFoldLabel} from '../dist/mass-fold.js'
import {identicalGroupLabel} from '../dist/change-groups.js'
import {messageArguments} from '@githubnext/projections-renderer-sdk/presentation'

/** Text without the isolates formatting wraps data arguments in (U+2068, U+2069). */
const plain = text => text.replaceAll(/[\u2068\u2069]/gu, '')

test("every one of the kit's words has a stable ID and an English default", () => {
  assert.ok(kitMessageIds.length > 0)
  for (const id of kitMessageIds) {
    assert.match(id, /^[a-z]+(?:-[a-z]+)*\.[a-z]+(?:-[a-z]+)*$/u, `${id} is a group and a name, in kebab case`)
    assert.equal(typeof kitMessages[id], 'string', `${id} has an English default`)
    assert.notEqual(kitMessages[id].trim(), '', `${id} has an English default`)
  }
})

test("a renderer's words replace the defaults it names, and every other ID keeps its English", () => {
  const messages = resolveKitMessages({'status.added': 'Añadido', 'table.change-heading': 'Cambio', 'status.removed': undefined})
  assert.equal(messages['status.added'], 'Añadido')
  assert.equal(messages['table.change-heading'], 'Cambio')
  assert.equal(messages['status.removed'], 'Removed')
  assert.equal(messages['absent.not-in-revision'], 'Not in this revision')
  assert.equal(resolveKitMessages(undefined), kitMessages)
  // The status helpers word a change in the messages given, and in English without them.
  assert.deepEqual(
    statusParts({status: 'added'}, messages).map(part => part.label),
    ['Añadido'],
  )
  assert.equal(describeChange({status: 'modified', renamed: true}), 'Renamed and modified')
  assert.equal(describeChange({status: 'added'}, messages), 'Añadido')
  // Passed straight to `map`, they take the index there for no words: English.
  assert.deepEqual([{status: 'added'}].map(describeChange), ['Added'])
  assert.deepEqual(
    [{status: 'removed'}].map(statusParts).map(parts => parts.map(part => part.label)),
    [['Removed']],
  )
})

test("a renamed and changed status is drawn as the kit's whole message in the renderer's words, never two words joined", () => {
  const messages = resolveKitMessages({'status.renamed-and-modified': 'Renombrado y modificado'})
  const change = {status: 'modified', renamed: true}
  assert.equal(statusLine(statusParts(change, messages), messages)?.label, 'Renombrado y modificado')
  // In English it says what joining the words says.
  assert.equal(statusLine(statusParts(change))?.label, 'Renamed and modified')
  // A domain's own words are joined by `status.joined`, in English where the renderer doesn't word it.
  const domain = [
    {status: 'renamed', glyph: '→', icon: 'moved', label: 'Moved'},
    {status: 'modified', glyph: '~', icon: 'modified', label: 'Superseded'},
  ]
  assert.equal(statusLine(domain, messages)?.label, 'Moved and superseded')
})

test("a renderer's lone status word is kept in layout while hidden, and the English one as before", () => {
  const messages = resolveKitMessages({'status.added': 'Añadido'})
  // Reserved while hidden: a word of its own may be wider than the room kept for a lone English word.
  assert.deepEqual(
    shownStatusParts({status: 'added'}, 0, true, undefined, messages).parts.map(part => part.label),
    ['Añadido'],
  )
  assert.deepEqual(shownStatusParts({status: 'added'}, 0, true).parts, [])
  // Passed straight to `map`, `statusLine` takes the index there for no words.
  assert.deepEqual(
    [statusParts({status: 'modified', renamed: true})].map(statusLine).map(line => line?.label),
    ['Renamed and modified'],
  )
})

test("only a renderer's own status words bound a table's Change column", () => {
  assert.deepEqual(statusRoom(kitMessages), {})
  assert.deepEqual(statusRoom(resolveKitMessages({})), {})
  assert.deepEqual(statusRoom(resolveKitMessages({'table.change-heading': 'Cambio'})), {})
  assert.equal(statusRoom(resolveKitMessages({'status.renamed-and-modified': 'Renombrado y modificado'}))['data-kit-words'], 'own')
})

test('a blank word keeps the English, but for a legend title, which blank leaves out', () => {
  const messages = resolveKitMessages({'status.added': '', 'table.change-heading': '  ', 'legend.entity-kinds': ''})
  assert.equal(messages['status.added'], 'Added')
  assert.equal(messages['table.change-heading'], 'Change')
  assert.equal(messages['legend.entity-kinds'], '')
})

test("the exported status words are the catalog's English", () => {
  assert.deepEqual(statusLabels, {
    added: kitMessages['status.added'],
    removed: kitMessages['status.removed'],
    modified: kitMessages['status.modified'],
    renamed: kitMessages['status.renamed'],
    unchanged: kitMessages['status.unchanged'],
  })
})

test("every one of the kit's messages parses as MessageFormat 2", () => {
  for (const id of kitMessageIds) assert.doesNotThrow(() => messageArguments(kitMessages[id]), id)
})

test("the kit's messages with arguments say today's English, isolates aside", () => {
  const noun = {singular: 'workflow', plural: 'workflows'}
  const english = [
    ['absent.noun-not-added-yet', {label: 'Workflow'}, 'Workflow not added yet'],
    ['absent.noun-removed', {label: 'Workflow'}, 'Workflow removed'],
    ['absent.noun-not-in-revision', {noun: 'workflow'}, 'No workflow at this revision'],
    ['absent.missing', {count: 1, change: 'adds', names: ['a.yml']}, "a.yml doesn't exist at this revision. This change adds it."],
    ['absent.missing', {count: 2, change: 'removes', names: ['a', 'b']}, "a and b don't exist at this revision. This change removes them."],
    ['absent.missing', {count: 9, change: 'none', names: ['a', 'b', '7 more']}, "a, b and 7 more don't exist at this revision."],
    ['absent.more', {count: 7}, '7 more'],
    ['fold.unchanged', {count: 1, noun}, '1 unchanged workflow'],
    ['fold.hide-unchanged', {count: 12, noun}, 'Hide 12 unchanged workflows'],
    ['fold.unchanged-kind', {count: 3, kind: 'service'}, 'service (3) unchanged'],
    ['fold.hide-unchanged-kind', {count: 3, kind: 'service'}, 'Hide unchanged service (3)'],
    ['fold.unchanged-kinds', {counts: ['6 columns', '1 primary key', 'index (2)']}, 'Unchanged: 6 columns, 1 primary key and index (2)'],
    ['fold.hide-kinds', {counts: ['6 columns', 'index (2)']}, 'Hide 6 columns and index (2)'],
    ['fold.changed', {count: 48, noun, status: 'removed'}, '48 workflows removed'],
    ['fold.hide-changed', {count: 48, noun, status: 'added'}, 'Hide 48 added workflows'],
    ['fold.changed-kind', {count: 5, kind: 'job', status: 'modified'}, 'job (5) modified'],
    ['fold.hide-changed-kind', {count: 5, kind: 'job', status: 'modified'}, 'Hide modified job (5)'],
    ['fold.show', {label: '12 unchanged workflows'}, 'Show 12 unchanged workflows'],
    ['fold.hide', {label: '95 more tools'}, 'Hide 95 more tools'],
    ['count.noun', {count: 1, noun}, '1 workflow'],
    ['count.kind', {count: 40, kind: 'route'}, 'route (40)'],
    ['no-changes.noun', {noun}, 'No workflow changes'],
    ['no-changes.title', {title: 'CI'}, 'No changes tracked by “CI”'],
    ['graph.label', {count: 3}, 'Graph, 3 entities'],
    ['graph.inspect-shared', {count: 4}, 'Inspect 4 shared dependencies'],
    ['graph.labels-without-room', {count: 1}, '1 edge label had no room: hover an edge for its kinds.'],
    ['graph.labels-without-room', {count: 2}, '2 edge labels had no room: hover an edge for its kinds.'],
    ['graph.status-count', {count: 40, status: 'added'}, 'Added · 40'],
    ['generated.same-wording', {why: 'Regenerated'}, 'Regenerated; the wording is the same'],
    ['status.joined', {parts: ['Moved', 'Replace', 'MCP import']}, 'Moved, replace and MCP import'],
    ['graph.card', {action: 'inspect', kind: 'job', label: 'build'}, 'Inspect job build'],
    ['graph.card', {action: 'inspect', kind: '', label: 'build'}, 'Inspect build'],
    ['graph.card', {action: 'none', kind: '', label: 'build'}, 'build'],
    ['graph.relationship', {action: 'inspect', name: 'needs'}, 'Inspect relationship needs'],
    ['graph.relationship', {action: 'none', name: 'needs'}, 'Relationship needs'],
    ['graph.clauses', {clauses: ['Inspect job build', 'Modified', 'was compile']}, 'Inspect job build, Modified, was compile'],
    ['graph.was', {label: 'compile'}, 'was compile'],
    ['graph.tray-change', {count: 3, change: 'added'}, '3 added'],
    ['field.modified', {field: 'version', before: '1.6', after: '1.7'}, 'version 1.6 to 1.7'],
    ['field.added', {field: 'aliases', value: 'localLink'}, 'aliases localLink added'],
    ['field.removed', {field: 'indirect', value: 'true'}, 'indirect true removed'],
    ['field.members', {field: 'platforms', removed: ['ruby'], added: ['jruby'], change: 'both'}, 'platforms ruby removed and jruby added'],
    ['field.members', {field: 'platforms', removed: [], added: ['a', 'b', 'c'], change: 'added'}, 'platforms a, b and c added'],
    ['value.was-now', {before: '1.6', after: '1.7'}, 'was 1.6, now 1.7'],
    ['value.was', {before: '1.6'}, 'was 1.6'],
    ['value.now', {after: '1.7'}, 'now 1.7'],
    ['value.added', {value: 'jruby'}, 'added jruby'],
    ['value.removed', {value: 'ruby'}, 'removed ruby'],
    ['route.method-changed', {before: 'GET', after: 'POST'}, 'Modified: method GET to POST, '],
  ]
  for (const [id, args, text] of english) assert.equal(plain(formatKitMessage(id, args)), text, id)
  // Every message with arguments is said here.
  assert.deepEqual(new Set(english.map(([id]) => id)), new Set(kitMessageIds.filter(takesArguments)))
  // Nouns, kinds and numbers are words: only data is isolated, so a fold's label keeps its length.
  assert.equal(formatKitMessage('fold.unchanged-kind', {count: 3, kind: 'service'}), 'service (3) unchanged')
  assert.equal(formatKitMessage('fold.show', {label: 'x'}), 'Show \u2068x\u2069')
  // Its own words given to another of its messages are words too.
  assert.equal(formatKitMessage('fold.show', {label: kitWord('3 unchanged packages')}), 'Show 3 unchanged packages')
})

test("the kit's fold labels say the messages, as the renderer words them", () => {
  const row = (id, kind) => ({after: {id, kind, label: id}})
  const nouns = kind => (kind === 'column' ? {singular: 'column', plural: 'columns'} : undefined)
  assert.equal(foldLabel([row('a', 'column'), row('b', 'column')], undefined, nouns), '2 unchanged columns')
  assert.equal(
    foldLabel([row('a', 'column'), row('b', 'column'), row('c', 'index')], undefined, nouns, true),
    'Hide 2 columns and index (1)',
  )
  assert.equal(massFoldLabel(48, 'removed', 'table', undefined), 'table (48) removed')
  assert.equal(
    identicalGroupLabel({collection: 'relationships', status: 'added', kind: 'route', count: 40}, undefined, true),
    'Hide route (40)',
  )
  const messages = resolveKitMessages({
    'fold.unchanged': '.input {$count :integer}\n.local $n = {$noun :kit:noun count=$count}\n{{{$n} sin cambios: {$count}}}',
  })
  assert.equal(foldLabel([row('a', 'column'), row('b', 'column')], undefined, nouns, false, messages), 'columns sin cambios: 2')
})

test('spoken words around values drawn on their own fall between them, without isolates', () => {
  assert.deepEqual(spokenGaps('value.was-now', ['before', 'after'], kitMessages), ['was ', ', now ', ''])
  assert.deepEqual(spokenGaps('value.added', ['value'], kitMessages), ['added ', ''])
  const messages = resolveKitMessages({'value.was-now': 'antes {$before}; ahora {$after}.'})
  assert.deepEqual(spokenGaps('value.was-now', ['before', 'after'], messages), ['antes ', '; ahora ', '.'])
  // Said twice, or after the value drawn after it, a value would be misheard: the English is said instead.
  const twice = resolveKitMessages({'value.was-now': 'was {$before} ({$before}), now {$after}', 'value.now': '{$after}, was'})
  assert.deepEqual(spokenGaps('value.was-now', ['before', 'after'], twice), ['was ', ', now ', ''])
  const reversed = resolveKitMessages({'value.was-now': 'now {$after}, was {$before}'})
  assert.deepEqual(spokenGaps('value.was-now', ['before', 'after'], reversed), ['was ', ', now ', ''])
  // Spoken, not drawn: a graph card's name isn't isolated.
  assert.equal(formatKitMessage('graph.card', {action: 'inspect', kind: '', label: 'x'}, kitMessages, {isolate: false}), 'Inspect x')
})

test("a replacement whose arguments aren't the English's keeps the English, and says why once", t => {
  const errors = t.mock.method(console, 'error', () => undefined)
  const overrides = {'fold.show': 'Mostrar {$etiqueta}', 'fold.hide': '{oops', 'graph.label': 'Grafo, {$count :integer} entidades'}
  assert.deepEqual(
    kitMessageProblems(overrides).map(({id}) => id),
    ['fold.show', 'fold.hide'],
  )
  const messages = resolveKitMessages(overrides)
  assert.equal(messages['fold.show'], kitMessages['fold.show'])
  assert.equal(messages['fold.hide'], kitMessages['fold.hide'])
  assert.equal(formatKitMessage('graph.label', {count: 2}, messages), 'Grafo, 2 entidades')
  resolveKitMessages(overrides)
  assert.equal(errors.mock.callCount(), 2)
})

test("a list member's words go before its first part and after its last, however a line break splits it", () => {
  const messages = resolveKitMessages({'value.added': '{$value} added'})
  const mark = props =>
    createElement(KitMessagesContext, {value: messages}, createElement(ListChangeMark, {change: 'added', ...props}, 'part'))
  const spoken = html => [...html.matchAll(/class="sr-only">([^<]*)</gu)].map(match => match[1])
  assert.deepEqual(spoken(renderToStaticMarkup(mark({end: false}))), [''])
  assert.deepEqual(spoken(renderToStaticMarkup(mark({sign: false}))), [' added'])
})

test("catalogs word the kit in the frame's language, each word in the locale it was found in, after any override", t => {
  t.mock.method(console, 'error', () => undefined)
  const catalogs = {
    es: {'status.added': 'Añadido', 'fold.unchanged': '{$count :integer} {$noun :kit:noun count=$count} sin cambios'},
    'es-MX': {'status.added': 'Agregado', 'table.change-heading': 'Cambio'},
  }
  const messages = resolveKitMessages({'table.change-heading': 'Difference'}, {locale: 'es-MX', catalogs})
  // The most specific locale first, then the language, then English.
  assert.equal(messages['status.added'], 'Agregado')
  assert.equal(messages['status.removed'], 'Removed')
  // An override beats a catalog, message by message.
  assert.equal(messages['table.change-heading'], 'Difference')
  const noun = {singular: 'flujo', plural: 'flujos', locale: 'es'}
  assert.equal(formatKitMessage('fold.unchanged', {count: 1234, noun}, messages), '1234 flujos sin cambios')
  // A word that falls back is formatted in English: its numbers too.
  assert.equal(formatKitMessage('fold.hide-unchanged', {count: 1234, noun}, messages), 'Hide 1,234 unchanged flujos')
  // A catalog entry whose arguments aren't the English's is left out, so the next one in the chain is used.
  const wrong = resolveKitMessages(undefined, {locale: 'es', catalogs: {es: {'fold.show': 'Mostrar {$etiqueta}'}}})
  assert.equal(wrong['fold.show'], kitMessages['fold.show'])
})

test("a definition's catalogs the host sends reword the kit and the renderer before the renderer's catalogs, after its overrides", t => {
  t.mock.method(console, 'error', () => undefined)
  const definition = {
    es: {
      'status.added': 'Incorporado',
      'tools.heading': 'Utensilios',
      '/title': 'Flujos',
      '/presentation/noun': {forms: {other: 'flujos'}},
    },
    en: {'table.change-heading': 'Delta'},
  }
  const catalogs = {'es-MX': {'status.removed': 'Quitado'}, es: {'status.added': 'Añadido', 'status.removed': 'Eliminado'}}
  const messages = resolveKitMessages({'status.modified': 'Changed'}, {locale: 'es-MX', catalogs, definition})
  // Each locale of the chain in turn, and within it the definition before the renderer.
  assert.equal(messages['status.removed'], 'Quitado')
  assert.equal(messages['status.added'], 'Incorporado')
  // English is the chain's last locale: a definition rewords the kit's English for its projection.
  assert.equal(messages['table.change-heading'], 'Delta')
  assert.equal(messages['status.modified'], 'Changed')
  const {words} = defineMessages({'tools.heading': 'Tools'})
  const resolved = rendererMessages(words, {}, {es: {'tools.heading': 'Herramientas'}}, 'es', definition)
  assert.deepEqual(resolved('tools.heading'), {source: 'Utensilios', locale: 'es'})
  assert.deepEqual(rendererMessages(words, {'tools.heading': 'Kit'}, undefined, 'es', definition)('tools.heading'), {
    source: 'Kit',
    locale: 'en',
  })
})

test("a catalog's word without arguments is MessageFormat 2 too, said as formatted, and one that adds an argument keeps the English", t => {
  t.mock.method(console, 'error', () => undefined)
  const catalogs = {
    'not a tag!': {'status.added': 'Bad'},
    fr: {'status.added': '{{Ajouté}}', 'status.removed': 'Supprimé {$oops}', 'table.change-heading': '{{Changement'},
  }
  const messages = resolveKitMessages(undefined, {locale: 'fr', catalogs})
  assert.equal(messages['status.added'], 'Ajouté')
  assert.equal(messages['status.removed'], kitMessages['status.removed'])
  assert.equal(messages['table.change-heading'], kitMessages['table.change-heading'])
  // An override of a word without arguments is still said as written.
  assert.equal(resolveKitMessages({'status.added': '{{New}}'})['status.added'], '{{New}}')
})

test("a renderer's own words say an override, else the frame's chain of catalogs, else their English", t => {
  t.mock.method(console, 'error', () => undefined)
  const {words, useMessage} = defineMessages({'tools.heading': 'Tools', 'tools.count': '{$count :integer} tools'})
  const catalogs = {
    'pt-BR': {'tools.heading': 'Ferramentas', 'tools.count': '{$n :integer} ferramentas'},
    pt: {'tools.count': '{$count :integer} ferramentas'},
  }
  const resolved = rendererMessages(words, {}, catalogs, 'pt-BR')
  assert.deepEqual(resolved('tools.heading'), {source: 'Ferramentas', locale: 'pt-BR'})
  // A translation whose arguments aren't the English's is left out: the next locale's is said.
  assert.deepEqual(resolved('tools.count'), {source: '{$count :integer} ferramentas', locale: 'pt'})
  const say = (resolve, id, args) =>
    renderToStaticMarkup(
      createElement(
        RendererMessagesContext,
        {value: resolve},
        createElement(() => useMessage(id, args)),
      ),
    )
  assert.equal(say(resolved, 'tools.heading'), 'Ferramentas')
  assert.equal(say(rendererMessages(words, {'tools.heading': 'Instruments'}, catalogs, 'pt-BR'), 'tools.heading'), 'Instruments')
  // In English, numbers are English's; outside a renderer, its words are their English.
  assert.equal(say(rendererMessages(words, {}, catalogs, 'ja'), 'tools.count', {count: 1234}), '1,234 tools')
  assert.equal(renderToStaticMarkup(createElement(() => useMessage('tools.heading'))), 'Tools')
  // An ID that names an object's own property, such as `toString`, is a word like any other.
  const named = defineMessages({toString: 'Tools'}).words
  assert.deepEqual(rendererMessages(named, {}, undefined, 'fr')('toString'), {source: 'Tools', locale: 'en'})
})

test("an ID neither the kit nor the renderer has, or a locale that isn't BCP 47, fails as it would type-check", () => {
  assert.deepEqual(kitCatalogProblems({fr: {'status.added': 'Ajouté', 'tools.heading': 'Outils'}}, {}, {'tools.heading': 'Tools'}), [])
  assert.deepEqual(kitCatalogProblems({'en-u-nu-latn': {}, 'en-x-house': {}}), [])
  assert.deepEqual(kitCatalogProblems({fr: {'status.adde': 'x'}, 'not a tag!': {}}, {'tools.headng': 'x'}, {'tools.heading': 'Tools'}), [
    "messages['tools.headng'] is neither the kit's message nor the renderer's (words)",
    "catalogs['fr']['status.adde'] is neither the kit's message nor the renderer's (words)",
    "catalogs['not a tag!'] isn't a BCP 47 locale",
  ])
})

test("a band's fold of a localized noun says its form for the count, as a catalog gave it", async () => {
  const {Fold} = await import('../dist/react.js')
  const {bandWords} = await import('../dist/react/fold.js')
  const relation = {
    singular: 'relacja',
    plural: 'relacji',
    forms: {one: 'relacja', few: 'relacje', many: 'relacji', other: 'relacji'},
    locale: 'pl',
  }
  const words = bandWords(new Set(['table']), () => relation)
  const html = renderToStaticMarkup(createElement(Fold, {count: 22, onToggle: () => undefined, ...words}))
  assert.match(html, /22 unchanged relacje/u)
})

test("the graph canvas's counts and a list's more say their digits as before, without grouping", () => {
  assert.equal(formatKitMessage('graph.label', {count: 1234}), 'Graph, 1234 entities')
  assert.equal(formatKitMessage('graph.inspect-shared', {count: 1234}), 'Inspect 1234 shared dependencies')
  assert.equal(formatKitMessage('graph.labels-without-room', {count: 1234}), '1234 edge labels had no room: hover an edge for its kinds.')
  assert.equal(formatKitMessage('absent.more', {count: 1234}), '1234 more')
})

test('a translated count inside an English fallback is a word of its own language, isolated', async () => {
  const messages = resolveKitMessages(undefined, {locale: 'ar', catalogs: {ar: {'fold.unchanged-kind': '{$kind} ({$count :integer})'}}})
  const {kitMessageWord} = await import('../dist/messages.js')
  const word = kitMessageWord('\u0623\u0644\u0641 (3)', messages, 'fold.unchanged-kind')
  assert.equal(word.locale, 'ar')
  assert.equal(formatKitMessage('fold.show', {label: word}, messages), 'Show \u2067\u0623\u0644\u0641 (3)\u2069')
})
