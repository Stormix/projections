// A value as the kit's components draw it: any React node, or an exact number ("Exact numbers" in the extractions
// contract), which they draw as its exact text, as the built-in renderers do.
import type {ReactNode} from 'react'
import type {ExactNumber} from '@githubnext/projections-schemas'
import {isExactNumber} from '@githubnext/projections-renderer-sdk/presentation'
import {formatChange} from '../diff/values.js'

/**
 * What a kit component takes as a value: any React node, or an exact number (`{exactNumber: "9223372036854775807"}`)
 * straight from an extraction's data, which it draws as its exact text (`shownValue`).
 */
export type ValueNode = ReactNode | ExactNumber

/**
 * A value as the kit draws it: an exact number as its exact text (`9223372036854775807`, `1e+308`), never rounded to
 * a double; anything else as it is.
 */
export function shownValue(value: ValueNode): ReactNode {
  if (isExactNumber(value)) return value.exactNumber
  else return value
}

/** Whether a value is data text the kit can tell apart from an exact number: a string, a number or a boolean. */
const plainData = (value: unknown) => typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'

/**
 * A change's two values as the kit draws them (`shownValue`). Where either is an exact number and the other is one too,
 * or a string, number or boolean, the pair is written as `formatChange` writes it, so an exact number and its digits as
 * a string still read as a change (`9223372036854775807 → "9223372036854775807"`).
 */
export function shownChange(before: ValueNode, after: ValueNode): [ReactNode, ReactNode] {
  const exact = isExactNumber(before) || isExactNumber(after)
  const comparable = (value: ValueNode) => isExactNumber(value) || plainData(value)
  if (!exact || !comparable(before) || !comparable(after)) return [shownValue(before), shownValue(after)]
  const written = formatChange(before, after)
  return [written.before, written.after]
}

/**
 * `shownChange` for a line of text, as `SvgValueChange` draws it: two strings as they are; a number or an exact number
 * as `formatChange` writes the pair (an exact number as its exact text).
 */
export function shownTextChange(before: string | number | ExactNumber, after: string | number | ExactNumber): [string, string] {
  if (typeof before === 'string' && typeof after === 'string') return [before, after]
  const written = formatChange(before, after)
  return [written.before, written.after]
}
