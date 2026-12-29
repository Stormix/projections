import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {AbsentDomain} from '../dist/react.js'
import {subjectPresence} from '@githubnext/projections-renderer-sdk/presentation'
import {plain} from './markup.mjs'

const workflow = '.github/workflows/v2-router.yml'
/** The absent state's heading and sentence, as text, each path in the first-strong isolates that keep its direction its own. */
const isolated = props => {
  const markup = renderToStaticMarkup(createElement(AbsentDomain, props))
  const [, title, body] = /<h3>(.*)<\/h3><p>(.*)<\/p>/u.exec(markup) ?? []
  return [plain(title ?? ''), plain(body ?? '').replaceAll('&#x27;', "'")]
}
/** The absent state's heading and sentence, as text, without the isolates around each path (`isolated` checks them). */
const state = props => isolated(props).map(text => text.replaceAll(/[\u2068\u2069]/gu, ''))

test('a pane without what the projection describes says whether the change adds or removes it', () => {
  const added = {change: 'added', missing: {before: [workflow], after: []}}
  assert.deepEqual(state({presence: added, side: 'before', noun: 'workflow', label: 'Workflow'}), [
    'Workflow not added yet',
    "v2-router.yml doesn't exist at this revision. This change adds it.",
  ])
  assert.equal(isolated({presence: added, side: 'before', noun: 'workflow'})[1].slice(0, 15), '\u2068v2-router.yml\u2069')
  const removed = {change: 'removed', missing: {before: [], after: [workflow]}}
  assert.deepEqual(state({presence: removed, side: 'after', noun: 'workflow', label: 'Workflow'}), [
    'Workflow removed',
    "v2-router.yml doesn't exist at this revision. This change removes it.",
  ])
  // Without a declared label, the noun as written: no casing is derived from it.
  assert.equal(state({presence: removed, side: 'after', noun: 'workflow'})[0], 'workflow removed')
  const absent = {change: 'absent', missing: {before: [workflow], after: [workflow]}}
  for (const side of ['before', 'after', undefined]) {
    assert.deepEqual(state({presence: absent, side, noun: 'workflow'}), [
      'No workflow at this revision',
      "v2-router.yml doesn't exist at this revision.",
    ])
  }
  // The file is named by its last segment, its full path a tooltip.
  assert.match(
    renderToStaticMarkup(createElement(AbsentDomain, {presence: added, side: 'before'})),
    /title="\.github\/workflows\/v2-router\.yml"/u,
  )
})

test('without a noun the titles still say what happened, and several inputs are listed', () => {
  assert.deepEqual(state({presence: {change: 'added', missing: {before: ['a/b.yml'], after: []}}, side: 'before'})[0], 'Not added yet')
  assert.deepEqual(state({presence: {change: 'removed', missing: {before: [], after: ['a/b.yml']}}, side: 'after'})[0], 'Removed')
  assert.deepEqual(state({presence: {change: 'absent', missing: {after: ['a/b.yml']}}, side: undefined})[0], 'Not in this revision')
  assert.deepEqual(
    state({
      presence: {change: 'added', missing: {before: ['schema/', 'a/b.prisma', 'c.prisma', 'd.prisma'], after: []}},
      side: 'before',
      noun: 'API',
    }),
    ['API not added yet', "schema, b.prisma, c.prisma and 1 more don't exist at this revision. This change adds them."],
  )
})

test("each pane names only what its own revision lacks, not the other side's missing inputs", () => {
  const empty = missingInputs => ({entities: [], relationships: [], missingInputs})
  const presence = subjectPresence({before: empty(['policies/*.yaml', 'agent-values.yaml']), after: empty(['policies/*.yaml'])})
  assert.deepEqual(presence.missing, {before: ['agent-values.yaml', 'policies/*.yaml'], after: ['policies/*.yaml']})
  assert.deepEqual(state({presence, side: 'after', noun: 'policy set'}), [
    'No policy set at this revision',
    "*.yaml doesn't exist at this revision.",
  ])
  assert.match(state({presence, side: 'before'})[1], /^agent-values\.yaml and \*\.yaml don't exist/u)
})
