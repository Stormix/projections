// What changed in a modified declaration's `data` besides its signature and attributes, which its row draws itself.

import type {Entity} from '@githubnext/projections-schemas'
import {changedDetails, sameValue} from '@githubnext/projections-renderer-kit'
import {isExactNumber, unescapeReserved} from '@githubnext/projections-renderer-sdk/presentation'
import {contractChanges} from './contract-changes.js'
import {isRecord, readableValue} from './contract-shapes.js'

/**
 * One `data` value that differs between two versions of a declaration, nested objects named by dotted path, or a
 * contract fact named in the renderer's own terms (`parameter runtime · union member`). A value absent from one side
 * was added or removed. `details` instead lists the contract's fields that changed but can't be shown as values (`path`
 * is then `contract`), or the paths within any other field's two values too deep or long to write (the kit's
 * `changedDetails`), so they are named rather than drawn as JSON. Scalars and lists of strings are always values.
 */
export interface DataChange {
  path: string
  before: unknown
  after: unknown
  details?: string[]
  /** How many more paths changed than `details` names. */
  more?: number
}

/**
 * Whether a value is an object of fields, or absent: an object only one side has is compared with an empty one, field by
 * field. An exact number is a value, never an object of fields.
 */
const record = (value: unknown): value is Record<string, unknown> | undefined =>
  value === undefined || (isRecord(value) && !isExactNumber(value))

/** An object of fields as its document wrote it (a real one escaped because it looks like a reserved form, unescaped), or empty. */
function plainRecord(value: Record<string, unknown> | undefined): Record<string, unknown> {
  const plain = unescapeReserved(value)
  return isRecord(plain) ? plain : {}
}

/** The `data` fields a row draws itself. */
const drawnByRow: ReadonlySet<string> = new Set(['signature', 'attributes'])

/**
 * What changed in a modified declaration's `data` besides its signature and attributes, which the row draws itself: every other field
 * (a `description`), and the `contract` facts too when the signature is the same, since then nothing else shows the
 * change (an attribute added, `contract.attributes`; a union a parameter's alias names gaining a member,
 * `contract.signatures`). Nested objects are compared field by field, in path order, an object only one side has (a
 * contract added whole) against an empty one. Structured contract fields are told
 * apart fact by fact (`contractChanges`); any other contract value that isn't a scalar or a list of strings is only named, in one
 * last `contract` change's `details`, never drawn as JSON.
 */
export function dataChanges(before: Entity, after: Entity, presentation: ReadonlySet<string> = new Set()): DataChange[] {
  const signatureChanged = !sameValue(before.data?.signature, after.data?.signature)
  const changes: DataChange[] = []
  const details: string[] = []
  const walk = (path: string, a: unknown, b: unknown) => {
    // A declaration printed on one side only (an older extraction, or an extractor that leaves its stage out) says nothing.
    if (sameValue(a, b) || (path === 'contract.printed' && (a === undefined || b === undefined))) return
    const field = path.startsWith('contract.') ? path.slice('contract.'.length) : undefined
    const facts = field === undefined ? [] : contractChanges(field, a, b)
    if (facts.length) changes.push(...facts)
    else if (record(a) && record(b)) {
      // A real object escaped because it looks like a reserved form is compared as its document wrote it.
      const [x, y] = [plainRecord(a), plainRecord(b)]
      for (const key of [...new Set([...Object.keys(x), ...Object.keys(y)])].toSorted()) walk(`${path}.${key}`, x[key], y[key])
    } else if (field !== undefined && !(readableValue(a) && readableValue(b))) details.push(field)
    else {
      // Two values too deep or long to write (a list of objects) name the paths that changed within them. Lists of
      // strings are always written, joined however long (a route's parameters), so a changed item shows its old and new value.
      const within = readableValue(a) && readableValue(b) ? undefined : changedDetails(a, b)
      changes.push(within ? {path, before: a, after: b, details: within.paths, more: within.more} : {path, before: a, after: b})
    }
  }
  const a = before.data ?? {},
    b = after.data ?? {}
  for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].toSorted()) {
    // The row draws its signature and its attributes itself, and a presentation field (its written form) is never a change
    // of its own.
    if (drawnByRow.has(key) || presentation.has(key) || (key === 'contract' && signatureChanged)) continue
    walk(key, a[key], b[key])
  }
  if (details.length) changes.push({path: 'contract', before: undefined, after: undefined, details})
  return changes
}
