import assert from 'node:assert/strict'
import {test} from 'node:test'
import {deprecatedPointers, jsonLines, ledgerProblems} from './removed-in-v1.mjs'

const schema = {
  $defs: {
    volatile: {properties: {path: {type: 'string'}, generated: {type: 'boolean', deprecated: true}}},
    'a/b': {anyOf: [{type: 'string'}, {type: 'object', deprecated: true}]},
  },
}
const entry = (pointer, fields = {}) => ({
  schema: 'extraction/v0',
  pointer,
  replacement: 'The top-level list.',
  upgrade: 'Moves there.',
  decision: '0083',
  ...fields,
})

test('deprecated nodes are found as escaped pointers, in document order', () => {
  assert.deepEqual(deprecatedPointers(schema), ['/$defs/volatile/properties/generated', '/$defs/a~1b/anyOf/1'])
})

test('a deprecated node without a ledger entry fails, and one with an entry passes', () => {
  const both = {removals: [entry('/$defs/volatile/properties/generated'), entry('/$defs/a~1b/anyOf/1')]}
  assert.deepEqual(ledgerProblems({'extraction/v0': schema}, both), [])
  const problems = ledgerProblems({'extraction/v0': schema}, {removals: [entry('/$defs/volatile/properties/generated')]})
  assert.deepEqual(
    problems.map(problem => problem.pointer),
    ['/$defs/a~1b/anyOf/1'],
  )
  assert.match(problems[0].message, /no entry/u)
  // A later major's deprecations aren't removed in v1, so this ledger doesn't list them.
  assert.deepEqual(ledgerProblems({'extraction/v0': schema, 'comparison/v1': schema}, both), [])
})

test('an entry may precede its mark, but must name a node of a v0 schema and say what replaces it', () => {
  const schemas = {'extraction/v0': schema, 'comparison/v1': {}}
  const listed = [entry('/$defs/volatile/properties/generated'), entry('/$defs/a~1b/anyOf/1')]
  assert.deepEqual(ledgerProblems(schemas, {removals: [...listed, entry('/$defs/volatile/properties/path')]}), [])
  const messages = removals => ledgerProblems(schemas, {removals: [...listed, ...removals]}).map(problem => problem.message)
  assert.match(messages([entry('/$defs/volatile/properties/basis')])[0], /no node at/u)
  assert.match(messages([entry('/$defs/volatile/properties/path', {schema: 'comparison/v0'})])[0], /no schema/u)
  assert.match(messages([entry('/$defs', {schema: 'comparison/v1'})])[0], /only a v0 schema/u)
  assert.match(messages([entry('/$defs/volatile/properties/path', {upgrade: ' '})])[0], /lacks upgrade/u)
  assert.match(messages([entry('/$defs/volatile/properties/generated')])[0], /listed twice/u)
})

test('literal values are not deprecations, and a deprecated root is listed with the empty pointer', () => {
  const literal = {default: {deprecated: true}, examples: [{deprecated: true}], properties: {a: {const: {deprecated: true}}}}
  assert.deepEqual(deprecatedPointers(literal), [])
  // A field or definition named like a literal keyword is still a schema.
  const named = {properties: {default: {deprecated: true}}, $defs: {enum: {deprecated: true}}}
  assert.deepEqual(deprecatedPointers(named), ['/properties/default', '/$defs/enum'])
  const root = {deprecated: true}
  assert.deepEqual(ledgerProblems({'extraction/v0': root}, {removals: [entry('')]}), [])
})

test('a removal is done only when the ledger moves it to removed, never by where v1 put its nodes', () => {
  const pending = {removals: [entry('/$defs/volatile/properties/generated'), entry('/$defs/a~1b/anyOf/1')]}
  const done = {removals: [], removed: pending.removals}
  // v1 relocated or replaced the nodes: their entries stay pending until moved by hand.
  assert.deepEqual(ledgerProblems({'extraction/v0': schema, 'extraction/v1': {}}, pending), [])
  assert.equal(ledgerProblems({'extraction/v0': schema, 'extraction/v1': schema}, {removals: []}).length, 2)
  // Moved to removed: done once v1 exists, whatever its structure.
  assert.deepEqual(ledgerProblems({'extraction/v0': schema, 'extraction/v1': {}}, done), [])
  assert.deepEqual(ledgerProblems({'extraction/v0': schema, 'extraction/v1': schema}, done), [])
  // Moved to removed before v1 shipped: still pending.
  assert.match(ledgerProblems({'extraction/v0': schema}, done)[0].message, /hasn't shipped/u)
})

test('diagnostic lines come from where each node is, not the first matching text', () => {
  const text = [
    '{',
    '  "examples": [{"deprecated": true}],',
    '  "properties": {',
    '    "old": {"type": "string",',
    '      "deprecated": true}',
    '  },',
    '  "removals": [',
    '    {"schema": "a/v0", "pointer": "/x"},',
    '    {"schema": "b/v0", "pointer": "/x"}',
    '  ]',
    '}',
  ].join('\n')
  const lines = jsonLines(text)
  assert.equal(lines.get('/properties/old/deprecated'), 5)
  assert.equal(lines.get('/removals/1'), 9)
  assert.equal(lines.get(''), 1)
})
