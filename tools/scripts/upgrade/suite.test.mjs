import assert from 'node:assert/strict'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {applicableKnown, coverage, missingSources, unknownSelectors} from './suite.mjs'

const suite = {cases: [{extractor: 'kubernetes-resources'}], uncovered: [{extractor: 'command-output', reason: 'r'}]}

test('a selector that names no case is refused, rather than selecting nothing', () => {
  assert.deepEqual(unknownSelectors(suite, ['kubernetes-resources', 'command-output', 'kubernetes-resource']), [
    '--extractor kubernetes-resource names no case in cases.yaml',
  ])
  assert.deepEqual(unknownSelectors(suite), [])
})

test('every built-in the CLI lists has a case or an uncovered entry, and every entry is a built-in', () => {
  assert.deepEqual(coverage(suite, ['kubernetes-resources', 'openapi-spec']), [
    'cases.yaml: the built-in openapi-spec has no case; add one, or list it as uncovered with a reason',
    "cases.yaml: command-output isn't a built-in this CLI lists",
  ])
})

test('known failures belong to the release they were recorded against: none for another CLI, and a moved pin is re-recorded', () => {
  const file = {from: 'v0.12.0', known: [{extractor: 'a', check: 'identity', reason: 'r'}]}
  assert.deepEqual(applicableKnown(file, 'v0.12.0'), {known: file.known, problems: []})
  assert.deepEqual(applicableKnown(file, 'v0.12.0', {given: true}), {known: [], problems: []})
  assert.deepEqual(applicableKnown(file, 'v0.13.0').problems, [
    'known.json was recorded against v0.12.0, but release.json pins v0.13.0: run with --record',
  ])
  assert.deepEqual(applicableKnown(file, 'v0.13.0', {record: true}).problems, [])
})

test('a case source that moved is named before anything runs', () => {
  const root = fileURLToPath(new URL('../../..', import.meta.url))
  const moved = {
    cases: [{extractor: 'x', after: {a: 'tools/scripts/upgrade/cases.yaml'}, before: {a: 'tools/scripts/upgrade/gone'}}],
    uncovered: [],
  }
  assert.deepEqual(missingSources(moved, root), ["cases.yaml: x's before copies tools/scripts/upgrade/gone, which doesn't exist"])
})
