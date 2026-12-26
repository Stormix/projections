import assert from 'node:assert/strict'
import test from 'node:test'
import {describe, describeDifferences, differences, disagreements, pairPaths, ratchet, recordedKnown, verdicts} from './verdicts.mjs'

const change = (id, status, collection = 'entities', correspondence = 'exact') => ({
  id,
  collection,
  status,
  correspondence,
  before: [id],
  after: [id],
})

/** api-compatibility's classification of a change: its level, and each finding's. */
const classified = (level, ...rules) => ({level, reason: 'r', findings: rules.map(rule => ({level, rule, reason: 'r'}))})

test('verdicts keep the changes that change, renames, and every finding the comparator classifies them by', () => {
  const document = {
    comparison: {
      changes: [
        change('a', 'unchanged'),
        change('b', 'modified'),
        change('c', 'unchanged'),
        change('d', 'unchanged', 'relationships', 'declared'),
        change('r', 'added', 'relationships'),
      ],
      metadata: {compatibility: {changes: {b: classified('unknown', 'printed', 'attributes'), c: classified('compatible', 'x')}}},
    },
  }
  const found = verdicts(document)
  assert.deepEqual(found, {
    'entities b': {status: 'modified', correspondence: 'exact', level: 'unknown', findings: ['unknown attributes', 'unknown printed']},
    'entities c': {status: 'unchanged', correspondence: 'exact', level: 'compatible', findings: ['compatible x']},
    'relationships d': {status: 'unchanged', correspondence: 'declared'},
    'relationships r': {status: 'added', correspondence: 'exact'},
  })
  assert.equal(describe(found['entities b']), 'modified (unknown: unknown attributes, unknown printed)')
})

test('a rule that changes under the same level is a disagreement', () => {
  const at = rule =>
    verdicts({comparison: {changes: [change('b', 'modified')], metadata: {compatibility: {changes: {b: classified('breaking', rule)}}}}})
  assert.deepEqual(
    disagreements(at('CP0002'), at('type-changed')).map(found => found.key),
    ['entities b'],
  )
})

test('disagreements name each change whose verdict differs, including one only a side has', () => {
  const expected = {'entities a': {status: 'modified', level: 'breaking'}, 'entities b': {status: 'added'}}
  const actual = {'entities a': {status: 'modified', level: 'unknown'}, 'entities b': {status: 'added'}, 'entities c': {status: 'modified'}}
  assert.deepEqual(
    disagreements(expected, actual).map(found => found.key),
    ['entities a', 'entities c'],
  )
})

test('differences find a fact one side lacks, and report it as absent', () => {
  const before = {data: {contract: {declaration: 'field', term: 'F'}}}
  const after = {data: {contract: {declaration: 'field', term: 'F', fieldRefKind: 'ref'}}}
  const found = differences(before, after)
  assert.deepEqual(found, [{path: 'data.contract.fieldRefKind', before: undefined, after: 'ref'}])
  assert.deepEqual(describeDifferences(found), ['data.contract.fieldRefKind: absent → "ref"'])
})

test('the ratchet wants every failure listed with a reason, and drops a listed one that passes', () => {
  const known = [
    {extractor: 'x', check: 'identity', reason: 'IDs changed'},
    {extractor: 'y', check: 'pair', reason: 'fixed since'},
    {extractor: 'z', check: 'pair', reason: ''},
    {extractor: 'skipped', check: 'pair', reason: 'needs .NET'},
  ]
  const failures = [
    {extractor: 'x', check: 'identity'},
    {extractor: 'new', check: 'pair'},
    {extractor: 'z', check: 'pair'},
    {extractor: 'x', check: 'pair', error: "the new CLI couldn't compare"},
  ]
  const known2 = [...known, {extractor: 'x', check: 'pair', reason: 'listed, yet it must run'}]
  const ran = new Set(['x identity', 'y pair', 'z pair', 'new pair', 'x pair'])
  assert.deepEqual(ratchet(failures, known2, ran), [
    "x pair didn't run: the new CLI couldn't compare",
    'known.json: z pair has no reason: say why it fails',
    "new pair fails and isn't in known.json",
    'y pair passes now: remove it from known.json (the list only shrinks)',
  ])
})

test("a pair disagreement's paths come from either comparison's before IDs, as when the mixed one calls the item added", () => {
  const extraction = data => ({extraction: {entities: [{id: 'S', data}], relationships: []}})
  const mixed = new Map([['entities S', []]])
  const reference = new Map([['entities S', ['S']]])
  assert.deepEqual(pairPaths('entities S', [mixed, reference], extraction({}), extraction({refLike: false})), [
    'S: data.refLike: absent → false',
  ])
})

test("--record keeps a listed failure whose check couldn't run, and drops one that passed", () => {
  const known = [
    {extractor: 'a', check: 'identity', reason: 'IDs changed'},
    {extractor: 'b', check: 'pair', reason: 'fixed since'},
    {extractor: 'c', check: 'pair', reason: 'skipped here'},
  ]
  const failures = [
    {extractor: 'a', check: 'identity', error: "the new CLI couldn't compare"},
    {extractor: 'd', check: 'identity'},
  ]
  const ran = new Set(['a identity', 'b pair', 'd identity'])
  assert.deepEqual(recordedKnown(failures, known, ran), [
    {extractor: 'a', check: 'identity', reason: 'IDs changed'},
    {extractor: 'c', check: 'pair', reason: 'skipped here'},
    {extractor: 'd', check: 'identity', reason: '', items: {}},
  ])
})

test('a known failure hides only the items it lists, with their verdicts', () => {
  const entry = {extractor: 'w', check: 'identity', reason: 'IDs changed', items: {'entities a': 'removed', 'entities b': 'added'}}
  const failing = details => [{extractor: 'w', check: 'identity', details}]
  const ran = new Set(['w identity'])
  const same = [
    {item: 'entities a', verdict: 'removed'},
    {item: 'entities b', verdict: 'added'},
  ]
  assert.deepEqual(ratchet(failing(same), [entry], ran), [])
  assert.deepEqual(ratchet(failing([...same, {item: 'entities c', verdict: 'modified (unknown)'}]), [entry], ran), [
    "w identity also fails for entities c (modified (unknown)), which known.json doesn't list",
  ])
  assert.deepEqual(ratchet(failing([{item: 'entities a', verdict: 'modified'}]), [entry], ran), [
    "w identity's entities a is now modified, where known.json lists removed",
    'w identity no longer fails for entities b: remove it from known.json (the list only shrinks)',
  ])
})
