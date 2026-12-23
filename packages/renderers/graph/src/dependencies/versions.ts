import type {Entity} from '@githubnext/projections-schemas'
import type {EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import type {StatusPart} from '@githubnext/projections-renderer-kit'
import {compareCores, compareLocal, comparePrerelease, compareWithinRelease, parseVersions} from './version-order.js'

/** A package's version: `data.version` (`1.2.3`, `^18.3.0`), if it has one. */
export function versionOf(entity: Entity | undefined): string | undefined {
  const version = entity?.data?.version
  return typeof version === 'string' && version.length > 0 ? version : undefined
}

/** Data key of the ranges a version-less package is declared with, which its card shows (see `withDeclaredRanges`). */
export const declaredRangeKey = 'declaredRange'

/** What a package's card shows as its version: its resolved version, else the range it is declared with. */
export function shownVersionOf(entity: Entity | undefined): string | undefined {
  const range = entity?.data?.[declaredRangeKey]
  return versionOf(entity) ?? (typeof range === 'string' && range.length > 0 ? range : undefined)
}

/**
 * The direction of a version change, in semantic-version order, or PEP 440's
 * (`1.0.dev0 < 1.0a1 < 1.0 < 1.0.post1`). Versions that can't be ordered
 * (commit hashes, tags, compound ranges) or that differ only in their range
 * operator are `changed`.
 */
export function compareVersions(before: string, after: string): 'upgraded' | 'downgraded' | 'changed' {
  const versions = parseVersions(before, after)
  if (!versions) return 'changed'
  const [left, right] = versions
  const order = left.epoch - right.epoch || compareCores(left.core, right.core) || compareWithinRelease(left, right)
  if (order < 0) return 'upgraded'
  return order > 0 ? 'downgraded' : 'changed'
}

type VersionDirection = 'upgraded' | 'downgraded'

/** The words a card's status says for a version change, by the part of the version that moved. */
const bumpLabels: Record<VersionBump, Record<VersionDirection, string>> = {
  major: {upgraded: 'Major upgrade', downgraded: 'Major downgrade'},
  minor: {upgraded: 'Minor upgrade', downgraded: 'Minor downgrade'},
  patch: {upgraded: 'Patch upgrade', downgraded: 'Patch downgrade'},
  prerelease: {upgraded: 'Prerelease upgrade', downgraded: 'Prerelease downgrade'},
}

/** The status part of each direction; its label when the moved part can't be named. */
const directionParts: Record<VersionDirection, StatusPart> = {
  upgraded: {status: 'modified', glyph: '↑', icon: 'upgraded', label: 'Upgraded'},
  downgraded: {status: 'modified', glyph: '↓', icon: 'downgraded', label: 'Downgraded'},
}

/**
 * A modified package's status as a version change, naming the part of the
 * version that moved (`Major upgrade`, `Patch downgrade`) with the matching
 * icon when both versions are ordered, otherwise the generic status. The same
 * in every mode. Icon and word, so the change never depends on color.
 */
export function versionStatus(change: EntityChange<Entity>): StatusPart[] | undefined {
  if (change.status !== 'modified' || change.renamed) return undefined
  const before = shownVersionOf(change.before),
    after = shownVersionOf(change.after)
  if (!before || !after || before === after) return undefined
  const direction = compareVersions(before, after)
  if (direction === 'changed') return undefined
  const bump = versionBump(before, after)
  const part = directionParts[direction]
  return [bump ? {...part, label: bumpLabels[bump][direction]} : part]
}

export type VersionBump = 'major' | 'minor' | 'patch' | 'prerelease'

/** The bump a change in each part of a version's core is: its first part major, its second minor, any later one patch. */
const coreBumps: readonly VersionBump[] = ['major', 'minor']

/**
 * Which part of an ordered version moved: the first core number that differs
 * (`major`, `minor`, then `patch` for any later one), a PEP 440 epoch being
 * `major` and a post-release `patch`, then `prerelease` when the pre-release
 * or development release differs, and `patch` when only a PEP 440 local
 * version does. Undefined for versions that can't be ordered.
 */
export function versionBump(before: string, after: string): VersionBump | undefined {
  const versions = parseVersions(before, after)
  if (!versions) return undefined
  const [left, right] = versions
  if (left.epoch !== right.epoch) return 'major'
  for (let index = 0; index < Math.max(left.core.length, right.core.length); index += 1) {
    if ((left.core[index] ?? 0) !== (right.core[index] ?? 0)) return coreBumps[index] ?? 'patch'
  }
  if (left.post !== right.post) return 'patch'
  else if (comparePrerelease(left, right)) return 'prerelease'
  else if (compareLocal(left.local, right.local)) return 'patch'
  else return undefined
}
