import type {ChangeClassification} from '@githubnext/projections-sdk/kit'
import {same} from './data.js'

/** One member of a list field as both revisions have it: in both, only one, or (`was`) changed in place. */
export interface Member<T> {
  key: string
  value: T
  change: ChangeClassification
  was?: T
}

/**
 * A list field's members as the card shows them. Members are matched by `key`; one both revisions have but changed (a
 * reworded alternative) is modified, with its old value. The diff shows After's in order, then those only Before had;
 * a held pane shows only its own revision's, in its order, each marked with its change.
 */
export function members<T>(
  was: readonly T[] | undefined,
  now: readonly T[] | undefined,
  key: (value: T) => string,
  comparing: boolean,
  pane: 'before' | 'after' | undefined,
): Member<T>[] {
  const shown = now ?? was ?? []
  if (!comparing || !was || !now) return shown.map(value => ({key: key(value), value, change: 'unchanged'}))
  const before = new Map(was.map(value => [key(value), value]))
  const after = new Map(now.map(value => [key(value), value]))
  const both = (old: T, value: T): Member<T> => {
    if (same(old, value)) return {key: key(value), value, change: 'unchanged'}
    return {key: key(value), value, change: 'modified', was: old}
  }
  const kept = now.map((value): Member<T> => {
    const old = before.get(key(value))
    if (old === undefined) return {key: key(value), value, change: 'added'}
    return both(old, value)
  })
  if (pane === 'after') return kept
  const own = was.map((value): Member<T> => {
    const next = after.get(key(value))
    if (next === undefined) return {key: key(value), value, change: 'removed'}
    return both(value, next)
  })
  if (pane === 'before') return own
  return [...kept, ...own.filter(member => member.change === 'removed')]
}

/**
 * Whether a list changed only in its order: the diff marks every member unchanged, so the card shows both orders
 * instead (a held pane shows its own revision's order already).
 */
export function reordered<T>(
  items: readonly Member<T>[],
  was: readonly T[] | undefined,
  now: readonly T[] | undefined,
  comparing: boolean,
  pane: 'before' | 'after' | undefined,
): boolean {
  return comparing && pane === undefined && !same(was, now) && items.every(item => item.change === 'unchanged')
}
