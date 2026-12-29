import {test} from 'node:test'
import assert from 'node:assert/strict'
import {formatHostMessage, hostMessages} from '../dist/index.js'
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
