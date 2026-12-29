import {test} from 'node:test'
import assert from 'node:assert/strict'
import {formatHostMessage, hostMessages, hostWord, resolveHostMessages, spokenAround} from '../dist/index.js'
import {messageArguments} from '@githubnext/projections-renderer-sdk/presentation'

test("every one of the host's words has a stable ID, an English default, and parses as MessageFormat 2", () => {
  for (const [id, english] of Object.entries(hostMessages)) {
    assert.match(id, /^[a-z]+(?:-[a-z]+)*\.[a-z]+(?:-[a-z]+)*$/u, `${id} is a group and a name, in kebab case`)
    assert.notEqual(english.trim(), '', `${id} has an English default`)
    assert.doesNotThrow(() => messageArguments(english), id)
  }
})

test("the host's messages with a count say today's English", () => {
  assert.equal(formatHostMessage('notices.dismiss', {count: 1}), 'Dismiss the notice')
  assert.equal(formatHostMessage('notices.dismiss', {count: 3}), 'Dismiss these 3 notices')
  assert.equal(formatHostMessage('notices.moved', {count: 1}), 'The notice moved to About this projection.')
  assert.equal(formatHostMessage('notices.moved', {count: 2}), 'The 2 notices moved to About this projection.')
  assert.equal(formatHostMessage('notices.dismiss-title', {count: 1}), 'Dismiss the notice. It stays in About this projection.')
  assert.equal(
    formatHostMessage('notices.dismiss-title', {count: 1000}),
    'Dismiss these 1,000 notices. They stay in About this projection.',
  )
  // Another wording keeps its own plurals.
  const words = {
    ...hostMessages,
    'notices.dismiss': '.input {$count :integer}\n.match $count\none {{Avis fermé}}\n* {{{$count} avis fermés}}',
  }
  assert.equal(formatHostMessage('notices.dismiss', {count: 2}, words), '2 avis fermés')
})

test("the host's messages with arguments say today's English, its own words unisolated and data isolated", () => {
  const plain = text => text.replaceAll(/[\u2068\u2069]/gu, '')
  assert.equal(formatHostMessage('pane.loading-renderer', {renderer: hostWord('Graph')}), 'Loading the Graph renderer…')
  assert.equal(formatHostMessage('mode.current', {mode: hostWord('Side by side')}), 'Comparison mode: Side by side')
  assert.equal(formatHostMessage('revisions.compare-from-label', {label: ''}), 'Compare from: nothing')
  assert.equal(formatHostMessage('revisions.compare-from-label', {label: 'main'}), 'Compare from: \u2068main\u2069')
  // Each picker isolates a revision's label, which may read right to left.
  assert.equal(formatHostMessage('revisions.to-label', {label: 'ענף'}), 'To: \u2068ענף\u2069')
  assert.equal(formatHostMessage('revisions.show-label', {label: 'main'}), 'Show: \u2068main\u2069')
  assert.equal(formatHostMessage('revisions.pair', {before: 'a', after: 'ענף'}), 'Revisions: \u2068a\u2069 → \u2068ענף\u2069')
  assert.equal(formatHostMessage('revisions.one', {label: 'main'}), 'Revision: \u2068main\u2069')
  assert.equal(formatHostMessage('details.properties-of', {id: 'job:build'}, hostMessages, {isolate: false}), 'Properties of job:build')
  assert.equal(
    formatHostMessage('view.showing-return', {view: 'table', renderer: hostWord('Graph')}),
    'Showing table; show the Graph renderer',
  )
  assert.equal(formatHostMessage('view.showing-return', {view: 'text', renderer: hostWord('')}), 'Showing text; show the renderer')
  assert.deepEqual(spokenAround('view.showing', 'view'), ['Showing ', ''])
  // A wording that says the value twice would drop words around one of them: the English is said instead.
  assert.deepEqual(spokenAround('view.showing', 'view', {...hostMessages, 'view.showing': '{$view} shown; {$view} is active'}), [
    'Showing ',
    '',
  ])
  assert.deepEqual(spokenAround('view.showing', 'view', {...hostMessages, 'view.showing': 'Vista: {$view}.'}), ['Vista: ', '.'])
  assert.equal(plain(formatHostMessage('rules.label-status', {status: 'Rules fail'})), 'Structural rules: Rules fail')
  assert.equal(formatHostMessage('summary.show-only', {things: 'tables'}), 'Show only the tables')
  assert.equal(formatHostMessage('summary.show-only-kind', {kind: ''}), 'Show only these items')
  // A kind is data, as written: isolated, so a right-to-left kind can't reorder the words around it.
  assert.equal(formatHostMessage('summary.show-only-kind', {kind: 'service'}), 'Show only \u2068service\u2069')
  assert.equal(
    formatHostMessage('summary.show-only-kind', {kind: '\u05e9\u05d9\u05e8\u05d5\u05ea'}),
    'Show only \u2068\u05e9\u05d9\u05e8\u05d5\u05ea\u2069',
  )
  assert.equal(formatHostMessage('summary.show-only-delta', {things: 'tables', delta: 'added'}), 'Show only the tables added')
  assert.equal(
    formatHostMessage('summary.show-only-kind-delta', {kind: 'service', delta: 'removed'}),
    'Show only \u2068service\u2069 removed',
  )
  assert.equal(formatHostMessage('summary.show-only-kind-delta', {kind: '', delta: 'modified'}), 'Show only these items modified')
})

test("a host's catalogs word the host in the viewer's chain, after any override, each in the locale it was found in", t => {
  t.mock.method(console, 'error', () => undefined)
  const catalogs = {
    fr: {
      'filter.label': '{{Filtrer}}',
      'notices.dismiss': '.input {$count :integer}\n.match $count\none {{Fermer l’avis}}\n* {{Fermer ces {$count} avis}}',
      'settings.label': 'Réglages {$oops}',
    },
    // A key that isn't a locale is left out, as the resolver leaves it out.
    'not a tag!': {'filter.label': 'Bad'},
  }
  const words = resolveHostMessages({'scope.changes': 'Delta'}, {locale: 'fr-CA', catalogs})
  // A word without arguments is MessageFormat 2 too, said as formatted.
  assert.equal(words['filter.label'], 'Filtrer')
  assert.equal(words['scope.changes'], 'Delta')
  // A wording with other arguments than its English is left out: English.
  assert.equal(words['settings.label'], 'Settings')
  // French plurals: 0 and 1 are `one` in French.
  assert.equal(formatHostMessage('notices.dismiss', {count: 0}, words), 'Fermer l’avis')
  assert.equal(formatHostMessage('notices.dismiss', {count: 1200}, words), 'Fermer ces 1\u202f200 avis')
  // A fallback is English, its numbers too.
  assert.equal(formatHostMessage('notices.moved', {count: 1200}, words), 'The 1,200 notices moved to About this projection.')
})
