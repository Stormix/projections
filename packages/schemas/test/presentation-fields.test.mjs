import assert from 'node:assert/strict'
import {test} from 'node:test'
import {presentationFields} from '../dist/index.js'

const extraction = presentation => ({protocolVersion: 0, schema: 'graph/v0', entities: [], relationships: [], presentation})
const service = {kind: 'service'}

test("an extraction's declared field is presentation only when both sides declare it", () => {
  const both = presentationFields({
    before: extraction([{field: 'display'}, {field: 'before-only'}]),
    after: extraction([{field: 'display'}, {field: 'after-only'}]),
  })
  assert.deepEqual([...both.of('entities', service, service)], ['display'])
  const one = presentationFields({before: extraction([{field: 'display'}]), after: extraction(undefined)})
  assert.deepEqual([...one.of('entities', service, service)], [])
})

test('a declaration applies to its kinds and collection', () => {
  const scoped = presentation => {
    const sides = {before: extraction(presentation), after: extraction(presentation)}
    return [...presentationFields(sides).of('entities', service, service)]
  }
  assert.deepEqual(scoped([{field: 'display', kinds: ['service']}]), ['display'])
  assert.deepEqual(scoped([{field: 'display', kinds: ['queue']}]), [])
  assert.deepEqual(scoped([{field: 'display', collection: 'relationships'}]), [])
})

test('a field is presentation for a pair only when it is for both versions', () => {
  const sides = {before: extraction([{field: 'display', kinds: ['service']}]), after: extraction([{field: 'display', kinds: ['service']}])}
  assert.deepEqual([...presentationFields(sides).of('entities', {kind: 'service'}, {kind: 'queue'})], [])
})

test('an item on one side only has no presentation fields', () => {
  const sides = {before: extraction([{field: 'display'}]), after: extraction([{field: 'display'}])}
  assert.deepEqual([...presentationFields(sides).of('entities', undefined, service)], [])
})

test("a field the schema marks is presentation on its own: api/v0's written", () => {
  const api = {protocolVersion: 0, schema: 'api/v0', entities: [], relationships: []}
  const fields = presentationFields({before: api, after: api})
  assert.deepEqual([...fields.of('entities', {kind: 'function'}, {kind: 'function'})], ['written'])
  assert.deepEqual([...fields.of('relationships', {kind: 'contains'}, {kind: 'contains'})], [])
})
