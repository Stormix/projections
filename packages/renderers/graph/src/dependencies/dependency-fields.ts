import type {Relationship} from '@githubnext/projections-schemas'
import type {EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import {relationshipLines, type FieldLine} from '@githubnext/projections-renderer-kit'
import {dependencyKindsKey} from '../constants.js'

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * One of a dependency's kinds in words: `dev`, or `build for cfg(unix)` under a target condition; `undefined` for an item
 * with any field besides `kind` and `target`.
 */
function kindPhrase(item: unknown): string | undefined {
  // Only Cargo's two fields: words for any other would hide a change to it.
  if (!isRecord(item) || typeof item.kind !== 'string' || Object.keys(item).some(key => key !== 'kind' && key !== 'target')) {
    return undefined
  }
  if (item.target === null || item.target === undefined) return item.kind
  if (typeof item.target === 'string') return `${item.kind} for ${item.target}`
  return undefined
}

/**
 * A dependency's kinds as cargo-dependencies records them (`[{kind: 'dev', target: null}]`) in words, `dev` or
 * `normal, build for cfg(unix)`; `undefined` for any other value, which stays as extracted.
 */
export function kindsText(value: unknown): string | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined
  const phrases = value.map(kindPhrase)
  if (phrases.includes(undefined)) return undefined
  return phrases.join(', ')
}

/**
 * Diff mode: what changed in a dependency, on the card it points to (`relationshipLines`), its kinds in words
 * (`kindsText`) so a crate moved from `[dev-dependencies]` to `[dependencies]` reads `kinds dev → normal` rather than
 * naming the list's paths that changed (`[0].kind`). Kinds only one side can write stay as extracted. Presentation fields
 * (`context.presentation`) are left out.
 */
export function dependencyFields(row: EntityChange<Relationship>, context: {presentation?: ReadonlySet<string>} = {}): FieldLine[] {
  const {before, after} = row
  const was = before?.data?.[dependencyKindsKey]
  const now = after?.data?.[dependencyKindsKey]
  const writable = (value: unknown) => value === undefined || kindsText(value) !== undefined
  // Presentation fields (the canvas's `context`) are left out before a label repeating one gives way to it.
  const options = context.presentation ? {presentation: context.presentation} : {}
  if (!writable(was) || !writable(now)) return relationshipLines(row, options)
  const worded = (relationship: Relationship | undefined) => {
    const text = kindsText(relationship?.data?.[dependencyKindsKey])
    if (!relationship || text === undefined) return relationship
    return {...relationship, data: {...relationship.data, [dependencyKindsKey]: text}}
  }
  return relationshipLines({before: worded(before), after: worded(after)}, options)
}
