import type {Entity, Relationship} from '@githubnext/projections-schemas'
import type {EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import {isChanged, type ComparisonModel, type ModelStep} from '@githubnext/projections-renderer-kit'
import {isRootEntity, membershipKinds, sideOf} from './kinds.js'
import {declaredRangeKey, versionOf} from './versions.js'

/** A model whose version-less packages show their declared ranges, and how steps take the packages that changed. */
export interface DeclaredRanges {
  model: ComparisonModel
  /**
   * Adds each package whose declared ranges change to the first of `steps` that changes one of its declarations. A
   * card changes in one step, so it takes all of its After ranges there.
   */
  inSteps: <S extends ModelStep>(steps: readonly S[]) => S[]
}

/**
 * Packages without a resolved version in either revision (no lockfile, or one that doesn't record them) show the
 * ranges their dependents declare (`^1.2`, or `^1.2, ~1.4` when they differ), where a resolved package shows its
 * version. Without it, a declared range update (`^1.2` → `^1.3`) changes only the declaration, and the package's
 * card would look unchanged; with it, the package is modified, its card shows `^1.2 → ^1.3`, and it is counted and
 * stepped with its declaration. A package is modified when the ranges one of its dependents declares for it change: a
 * declaration of it changes its range, or one with a range is added or removed, even when the ranges it shows end up
 * the same. A declaration that only moves (to another group or dependency type, so its relationship's ID changes)
 * with the same dependent and range leaves the package as it is: the dependent still declares the same ranges, and
 * the move shows on the edge, removed and added.
 *
 * The ranges come from `source`, the whole comparison, so a scope that leaves some dependents out (the Changes scope)
 * shows the same ranges as the whole graph; they are applied to `model`'s rows.
 */
export function withDeclaredRanges(model: ComparisonModel, source: ComparisonModel = model): DeclaredRanges {
  const ranges = {before: new Map<string, Set<string>>(), after: new Map<string, Set<string>>()}
  // Each dependent's declarations of each package: the ranges they declare, and those that change one.
  const declarers = new Map<string, DependentRanges>()
  for (const row of source.relationships) {
    if (membershipKinds.has(sideOf(row).kind)) continue
    const declared = {before: rangeOf(row.before), after: rangeOf(row.after)}
    const changes = isChanged(row) && declared.before !== declared.after
    for (const side of ['before', 'after'] as const) {
      const relationship = row[side],
        range = declared[side]
      const to = relationship && source.entityRow[side].get(relationship.to)
      if (relationship === undefined || to === undefined || range === undefined) continue
      ranges[side].set(to, (ranges[side].get(to) ?? new Set()).add(range))
      const from = source.entityRow[side].get(relationship.from) ?? relationship.from
      const key = JSON.stringify([to, from])
      const declarer = declarers.get(key) ?? {to, before: new Set(), after: new Set(), changes: new Set()}
      declarer[side].add(range)
      if (changes) declarer.changes.add(row.id)
      declarers.set(key, declarer)
    }
  }
  // Each package's declarations that change the ranges one of its dependents declares.
  const updates = new Map<string, Set<string>>()
  for (const {to, before, after, changes} of declarers.values()) {
    if (changes.size === 0 || sameRanges(before, after)) continue
    const declarations = updates.get(to) ?? new Set()
    for (const id of changes) declarations.add(id)
    updates.set(to, declarations)
  }
  const shown = (side: 'before' | 'after', id: string) => {
    const set = ranges[side].get(id)
    return set === undefined || set.size === 0 ? undefined : [...set].toSorted().join(', ')
  }
  const withRange = (entity: Entity, range: string | undefined): Entity =>
    range === undefined ? entity : {...entity, data: {...entity.data, [declaredRangeKey]: range}}
  const changed = new Map<string, Set<string>>()
  const entities = model.entities.map((row): EntityChange<Entity> => {
    const sides = [row.before, row.after].filter((entity): entity is Entity => entity !== undefined)
    if (sides.some(entity => isRootEntity(entity) || versionOf(entity) !== undefined)) return row
    const before = shown('before', row.id),
      after = shown('after', row.id)
    if (before === undefined && after === undefined) return row
    const declarations = updates.get(row.id)
    const updated = row.status === 'unchanged' && declarations !== undefined
    if (updated) changed.set(row.id, declarations)
    return {
      ...row,
      ...(row.before ? {before: withRange(row.before, before)} : {}),
      ...(row.after ? {after: withRange(row.after, after)} : {}),
      ...(updated ? {status: 'modified' as const} : {}),
    }
  })
  const inSteps = <S extends ModelStep>(steps: readonly S[]): S[] => {
    const joined = new Map<number, string[]>()
    for (const [id, declarations] of changed) {
      if (steps.some(step => step.entities.includes(id))) continue
      const first = steps.findIndex(step => step.relationships.some(relationship => declarations.has(relationship)))
      if (first >= 0) joined.set(first, [...(joined.get(first) ?? []), id])
    }
    return steps.map((step, index) => {
      const ids = joined.get(index)
      return ids ? {...step, entities: [...step.entities, ...ids]} : step
    })
  }
  return {
    model: changed.size
      ? {
          ...model,
          entities,
          steps: inSteps(model.steps),
          ...(model.reverseSteps ? {reverseSteps: inSteps(model.reverseSteps)} : {}),
        }
      : {...model, entities},
    inSteps,
  }
}

/** The ranges one dependent declares for one package in each revision, and its declarations that change one. */
interface DependentRanges {
  to: string
  before: Set<string>
  after: Set<string>
  changes: Set<string>
}

/** Whether a dependent declares the same ranges in both revisions. */
function sameRanges(before: ReadonlySet<string>, after: ReadonlySet<string>): boolean {
  return before.size === after.size && [...before].every(range => after.has(range))
}

/** The range a declaration names: its `data.version` (`^1.2.0`). */
function rangeOf(relationship: Relationship | undefined): string | undefined {
  const range = relationship?.data?.version
  return typeof range === 'string' && range.length > 0 ? range : undefined
}
