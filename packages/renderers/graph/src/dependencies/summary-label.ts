import type {Entity} from '@githubnext/projections-schemas'
import type {EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import type {PresenceStatus} from '@githubnext/projections-renderer-kit/policy'

/** How many of a summary card's packages are in both revisions, and what it calls them (`presenceKept`). */
export interface KeptPackages {
  count: number
  words: string
}

/**
 * The packages an added card holds that were already installed, or a removed one holds that are still installed: in
 * the revision the card is in, and the other too. They didn't come or go with its owner, so the card names them apart
 * from the packages that did, which its Added or Removed badge is about.
 */
const presenceKept: Partial<Record<PresenceStatus, {side: 'before' | 'after'; words: string}>> = {
  added: {side: 'after', words: 'already installed'},
  removed: {side: 'before', words: 'still installed'},
}

/**
 * The packages in both revisions among those a card with `status` counts in `side` (`members`), when it arrives or
 * leaves with its owner and holds any; undefined otherwise.
 */
export function keptPackages(
  status: PresenceStatus,
  side: 'before' | 'after',
  members: readonly string[],
  rows: ReadonlyMap<string, EntityChange<Entity>>,
): KeptPackages | undefined {
  const presence = presenceKept[status]
  if (presence?.side !== side) return undefined
  const count = members.filter(member => rows.get(member)?.before && rows.get(member)?.after).length
  if (count === 0) return undefined
  return {count, words: presence.words}
}

/**
 * What a summary card says, in words: `31 transitive packages` on a compact one (`isCompactSummary`), open or closed,
 * which has no kind line to say they are transitive; else `12 more packages` under its kind line, or, open,
 * `Collapse 12 packages`. An added or removed card counts the packages that came or went with its owner, and those in
 * both revisions apart (`kept`): `11 more packages, 2 already installed`, or `2 more packages, already installed` when
 * it holds only those.
 */
export function summaryLabel(count: number, open: boolean, compact: boolean, kept?: KeptPackages): string {
  if (compact) return `${count} transitive ${packages(count)}`
  if (open) return `Collapse ${count} ${packages(count)}`
  if (kept === undefined) return `${count} more ${packages(count)}`
  const moved = count - kept.count
  if (moved === 0) return `${count} more ${packages(count)}, ${kept.words}`
  return `${moved} more ${packages(moved)}, ${kept.count} ${kept.words}`
}

function packages(count: number): string {
  return count === 1 ? 'package' : 'packages'
}
