import assert from 'node:assert/strict'
import test from 'node:test'
import {ExtractorError, failureOf} from '../src/report.ts'

test('a wrapped failure keeps its summary, location and explanation with the wrapper context', () => {
  const first = {message: 'Missing owner', path: 'shop.ts', line: 1}
  const cause = new ExtractorError('A service needs an owner', first, 'Add an owner to the service')
  const error = new Error('Pass "house-rules" failed', {cause})
  const failure = failureOf(error)
  assert.equal(failure.summary, 'A service needs an owner')
  assert.deepEqual(failure.first, first)
  assert.equal(failure.message, 'Pass "house-rules" failed\nAdd an owner to the service')
  assert.equal(failure.cause, error)
  assert.equal(failureOf(cause), cause)
})

test('nested ordinary errors keep their context and the underlying reason', () => {
  const error = new Error('Pass "house-rules" failed', {
    cause: new Error('Cannot read owners', {cause: new Error('File missing\ndetails')}),
  })
  const failure = failureOf(error)
  assert.equal(failure.summary, 'File missing')
  assert.equal(failure.message, 'Pass "house-rules" failed\nCannot read owners\nFile missing\ndetails')
})

test('cyclic error causes terminate without losing their messages', () => {
  const first = new Error('First')
  const second = new Error('Second', {cause: first})
  first.cause = second
  assert.equal(failureOf(first).summary, 'Second')
})

test('multiline contexts and causes stay in the explanation, not the one-line summary', () => {
  const first = {message: 'Missing owner', path: 'shop.ts', line: 1}
  const cause = new ExtractorError('Missing owner\r\nCause details', first, 'Full explanation')
  const failure = failureOf(new Error('Pass failed\nPass details', {cause}))
  assert.equal(failure.summary, 'Missing owner')
  assert.deepEqual(failure.first, first)
  assert.equal(failure.message, 'Pass failed\nPass details\nMissing owner\r\nCause details\nFull explanation')
  assert.equal(failureOf(new Error('Ordinary reason\rMore details')).summary, 'Ordinary reason')
})

test('very long contexts and causes leave a bounded report and a complete explanation', () => {
  const context = 'context'.repeat(50_000)
  const reason = '\u{1f642}'.repeat(150_000)
  const failure = failureOf(new Error(context, {cause: new Error(reason)}))
  assert.equal(failure.summary, `${'\u{1f642}'.repeat(1000)}\u2026`)
  assert.ok(Buffer.byteLength(failure.report()) < 256 * 1024)
  assert.ok(failure.message.includes(context))
  assert.ok(failure.message.includes(reason))
})
