// Protocol cases' native values (docs/contracts/extractors.md#conformance): `{"native": [type, text]}`, a number built
// as a TypeScript extractor holds it, since one read from the case's JSON would already have been rounded;
// `{"replayed": [path, model]}`, the value the generation store replays; and `{"input": name}`, an input as the
// extractor reads it.
import {basis, request} from '../src/extractor.ts'

/**
 * `value` with each `{"native": [type, text]}` in it the number a TypeScript extractor holds: a `double` as a
 * `number`, and an `int64`, `uint64` or any-size `integer` as a `bigint`, as an exact reader gives one; each
 * `{"replayed": [path, model]}` the value `store` holds for that path and a basis of that model alone; and each
 * `{"input": name}` that input as `request.inputs` reads it.
 */
export function native(value, store) {
  if (Array.isArray(value)) return value.map(item => native(item, store))
  if (typeof value !== 'object' || value === null) return value
  const keys = Object.keys(value)
  if (keys.length === 1 && keys[0] === 'native') {
    const [type, text] = value.native
    return type === 'double' ? Number(text) : BigInt(text)
  }
  if (keys.length === 1 && keys[0] === 'replayed') return store.get(value.replayed[0], basis({model: value.replayed[1]}))
  if (keys.length === 1 && keys[0] === 'input') return request.inputs[value.input]
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, native(item, store)]))
}
