import {test} from 'node:test'
import assert from 'node:assert/strict'
import {describeChange, kitMessages, shownStatusParts, statusLabels, statusLine, statusParts} from '../dist/index.js'
import {statusRoom} from '../dist/react/messages.js'
import {kitMessageIds, resolveKitMessages} from '../dist/messages.js'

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
  // A domain's own words are joined, in English, until the kit has a message format.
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
