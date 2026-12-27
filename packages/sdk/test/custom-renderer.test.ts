// A custom renderer drawn with the public API alone, as a team outside this repository writes one: its components from
// `@githubnext/projections-sdk/kit/react`, its helpers from `/kit` and `/renderer`, its types from `/schemas`. An exact
// number straight from an extraction's data ("Exact numbers" in the extractions contract) is drawn as its exact text
// by every kit component that takes a value, never rounded and never as an object.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createElement as h, Fragment, type ReactNode} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {Chip, Fact, Facts, Field, Fields, SvgValueChange, ValueChange, ValueList, ValueText} from '@githubnext/projections-sdk/kit/react'
import {formatChange, formatValue, sortTableRows} from '@githubnext/projections-sdk/kit'
import {isExactNumber, numberValue, valueText} from '@githubnext/projections-sdk/renderer'
import type {ExactNumber} from '@githubnext/projections-sdk/schemas'

const int64Max: ExactNumber = {exactNumber: '9223372036854775807'}
const uint64Max: ExactNumber = {exactNumber: '18446744073709551615'}
const int64Min: ExactNumber = {exactNumber: '-9223372036854775808'}
const huge: ExactNumber = {exactNumber: '1e+308'}

/** A bound as a custom renderer reads it from an entity's data: a JSON number, or an exact one past the safe range. */
interface Bound {
  name: string
  max: number | ExactNumber
  min: number | ExactNumber
}

/** The renderer: each bound's values as they are now, and how they changed, with no formatting of its own. */
function Bounds({before, after}: {before: Bound; after: Bound}): ReactNode {
  return h(
    Fragment,
    null,
    h(Fields, null, h(Field, {name: 'max', children: after.max}), h(Field, {name: 'min', children: after.min})),
    h(Facts, null, h(Fact, {label: 'max', children: after.max})),
    h(ValueChange, {before: before.max, after: after.max}),
    h(ValueText, {before: before.min, after: after.min}),
    h(ValueList, {label: 'Limits', items: [{key: 'max', label: after.max, was: before.max, change: 'modified'}]}),
    h(Chip, {label: after.min}),
    h('svg', null, h(SvgValueChange, {before: before.max, after: after.max, x: 0, y: 10})),
  )
}

test('a custom renderer draws an exact number as its exact text with the public kit components', () => {
  const html = renderToStaticMarkup(
    h(Bounds, {before: {name: 'priority', max: int64Max, min: 0}, after: {name: 'priority', max: uint64Max, min: int64Min}}),
  )
  for (const text of ['9223372036854775807', '18446744073709551615', '-9223372036854775808']) {
    assert.ok(html.includes(text), `${text} is drawn`)
  }
  assert.ok(!html.includes('exactNumber'), 'no exact number is drawn as an object')
  assert.ok(!html.includes('[object Object]'))
  assert.ok(!html.includes('18446744073709552000'), 'never rounded to a double')
})

test('an exact number and its digits as a string still read as a change', () => {
  const html = renderToStaticMarkup(h(ValueChange, {before: int64Max, after: '9223372036854775807'}))
  assert.ok(html.includes('9223372036854775807'))
  assert.ok(html.includes('&quot;9223372036854775807&quot;'), 'the string is quoted, so the two read apart')
})

test("the SDK and the kit's helpers read exact numbers for a renderer's own drawing", () => {
  assert.equal(isExactNumber(huge), true)
  assert.equal(isExactNumber({'~exactNumber': '12'}), false)
  assert.equal(valueText(int64Max), '9223372036854775807')
  assert.equal(numberValue(huge), 1e308)
  assert.equal(formatValue(int64Min), '-9223372036854775808')
  assert.deepEqual(formatChange(int64Max, uint64Max), {before: '9223372036854775807', after: '18446744073709551615'})
  // A table column of exact numbers sorts as numbers.
  const rows = [uint64Max, 5, int64Min].map((max, index) => ({id: String(index), status: 'unchanged' as const, after: {max}}))
  const sorted = sortTableRows(rows, [{id: 'max', label: 'Max', value: (item: {max: number | ExactNumber}) => item.max}], {
    column: 'max',
    direction: 'ascending',
  })
  assert.deepEqual(
    sorted.map(row => valueText(row.after.max)),
    ['-9223372036854775808', '5', '18446744073709551615'],
  )
})
