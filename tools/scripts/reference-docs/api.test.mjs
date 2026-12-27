import assert from 'node:assert/strict'
import {test} from 'node:test'
import {apiPage} from './api.mjs'

test('documentation can be keyed by identity when members share a source line', () => {
  const evidence = [{source: 'generated.ex', location: {line: 1}}]
  const extraction = {
    entities: [
      {id: 'module', kind: 'module', label: 'Module', evidence},
      {id: 'read', kind: 'function', label: 'read', evidence},
      {id: 'write', kind: 'function', label: 'write', evidence},
    ],
    relationships: [
      {kind: 'contains', from: 'module', to: 'read'},
      {kind: 'contains', from: 'module', to: 'write'},
    ],
  }
  const page = apiPage({
    title: 'API',
    intro: '',
    sources: [],
    extraction,
    docs: new Map([
      ['read', 'Reads JSON.'],
      ['write', 'Writes JSON.'],
    ]),
    language: 'elixir',
    group: () => 'Modules',
    docKey: entity => entity.id,
  })
  assert.match(page, /\x60read\x60.*Reads JSON\./u)
  assert.match(page, /\x60write\x60.*Writes JSON\./u)
})
