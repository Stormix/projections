// A section header's count of the declarations it lists.
import type {Entity} from '@githubnext/projections-schemas'
import type {EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import {listedCount, type Folded} from '@githubnext/projections-renderer-kit'
import type {GroupCount} from '@githubnext/projections-renderer-kit/react'

/** A row only Before has: a declaration the comparison removed. */
const removedRow = (row: EntityChange<Entity>) => row.before !== undefined && row.after === undefined

/**
 * A section header's count (kit `Group` `count`): the rows it lists, folded or not, with the definition's noun for them
 * when it has one (the section's title already says the rest); and past the limit, of every row the section holds
 * (`500 of 600`). In the diff a removed declaration is a row too, so the header says it counts them (`83 including
 * removed`), since the summary bar counts After's declarations (`82 declarations −1`).
 */
export function sectionCount(
  entries: readonly Folded<EntityChange<Entity>>[],
  held: readonly EntityChange<Entity>[],
  locale: string | undefined,
  noun: (items: readonly EntityChange<Entity>[], count: number) => string,
  diff = false,
): GroupCount {
  const listed = entries.flatMap(entry => {
    if (entry.type === 'item') return [entry.item]
    return entry.open ? [] : entry.items
  })
  const cut = listedCount(entries) < held.length
  const counted = cut ? held : listed
  // In words: a header's label reads no number but its count (the `header-counts` check).
  const including = diff && counted.some(removedRow) ? 'including removed' : undefined
  return {
    entries,
    ...(cut ? {source: held.map(row => row.id)} : {}),
    locale,
    noun: count => {
      const named = noun(counted, count)
      const own = /^declarations?$/u.test(named) ? undefined : named
      return [own, including].filter(Boolean).join(' ') || undefined
    },
  }
}
