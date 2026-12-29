// A lookup a value's reading makes: what it looks up, its key among those made, and an enum member's initializer.
import type {Scanned} from '../scan.ts'

/** The lookups a value's reading is in the middle of or has made, each a module and what it looks up there. */
export type Seen = Set<string>

/** What a lookup of `names` in a module looks up, inside the enum `within` when it is in a member's initializer. */
export function lookup(names: readonly string[], within: string | undefined): string {
  const joined = names.join('.')
  return within === undefined ? joined : `${within} ${joined}`
}

/** A lookup's key in `Seen`: its module and what it looks up there. */
export const seenKey = (file: string, looked: string) => `${file}\0${looked}`

/**
 * The initializer of the member `name` of the enum `declared` in `module` (merged declarations included), when it has
 * that member: `{value: undefined}` for one without an initializer.
 */
export function member(module: Scanned, declared: string, name: string): {readonly value: string | undefined} | undefined {
  for (const candidate of module.enums) {
    if (candidate.name !== declared) continue
    const found = candidate.members.find(([each]) => each === name)
    if (found) return {value: found[1]}
  }
  return undefined
}
