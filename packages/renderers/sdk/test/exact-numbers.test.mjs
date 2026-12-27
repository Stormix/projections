import {test} from 'node:test'
import assert from 'node:assert/strict'
import {isExactNumber, numberValue, unescapeReserved, valueText} from '../dist/index.js'

const big = {exactNumber: '9223372036854775807'}

test("an exact number is a one-key object holding a number's canonical text, never an escaped or malformed one", () => {
  for (const text of ['9223372036854775807', '-9223372036854775808', '1e+308', '-1e+308', '9.223372036854776e+18', '9007199254740992']) {
    assert.equal(isExactNumber({exactNumber: text}), true, text)
  }
  for (const value of [
    {'~exactNumber': '12'},
    {exactNumber: 12},
    {exactNumber: '12', unit: 'B'},
    {exactNumber: ''},
    {exactNumber: '0012'},
    {exactNumber: '1e308'},
    {exactNumber: '1.5'},
    {exactNumber: '9223372036854776000.0'},
    {exactNumber: '10e+20'},
    {exactNumber: '1.50e+20'},
    {exactNumber: '1e+0308'},
    {exactNumber: 'NaN'},
    '9223372036854775807',
    9007199254740991,
    [big],
    null,
  ]) {
    assert.equal(isExactNumber(value), false, JSON.stringify(value))
  }
})

test("valueText is a number's exact text, and numberValue its nearest double for sorting and scales", () => {
  assert.equal(valueText(big), '9223372036854775807')
  assert.equal(valueText({exactNumber: '1e+308'}), '1e+308')
  assert.equal(valueText({exactNumber: '9.223372036854776e+18'}), '9.223372036854776e+18')
  assert.equal(valueText(42), '42')
  assert.equal(valueText(1.5), '1.5')
  assert.equal(valueText('42'), undefined)
  assert.equal(valueText({'~exactNumber': '12'}), undefined)
  assert.equal(numberValue(big), 2 ** 63)
  assert.equal(numberValue({exactNumber: '-1e+308'}), -1e308)
  assert.equal(numberValue(7), 7)
  assert.equal(numberValue({exactNumber: '1e+400'}), undefined)
  assert.equal(numberValue('7'), undefined)
  assert.equal(numberValue({'~exactNumber': '7'}), undefined)
})

test('unescapeReserved strips exactly one ~ from an escaped reserved name, whatever its value, and nothing else', () => {
  assert.deepEqual(unescapeReserved({'~exactNumber': '12'}), {exactNumber: '12'})
  assert.deepEqual(unescapeReserved({'~~exactNumber': 5}), {'~exactNumber': 5})
  assert.deepEqual(unescapeReserved({'~exactNumber': {nested: true}}), {exactNumber: {nested: true}})
  for (const value of [big, {'~exactNumber': '12', other: 1}, {'~other': 1}, {'exactNumber~': '1'}, ['~exactNumber'], 'x', null]) {
    assert.equal(unescapeReserved(value), value, JSON.stringify(value))
  }
})
