import type {Entity, Relationship} from '@githubnext/projections-schemas'
import type {EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import {isChanged, type ComparisonModel, type ModelStep} from '@githubnext/projections-renderer-kit'
import {isRootEntity, membershipKinds, sideOf} from './kinds.js'
import {declaredRangeKey, versionOf} from './versions.js'
import {count, sameDeclaration, withRangeSteps, type DeclarationChange, type RangeCounts, type Side} from './range-steps.js'

/** Where a declaration names its range (`rangeOf`), as a comparison's `varied` points at it. */
const rangePath = '/data/version'

/** A model whose version-less packages show their declared ranges, and how steps take the packages that changed. */
export interface DeclaredRanges {
  model: ComparisonModel
  /**
   * Adds each package whose declared ranges change to the first of `steps` that brings in a range it gains or takes
   * away the last declaration of one it loses, travelled from Before, or from After for a schedule played backward. A
   * card changes in one step, so it takes all of its ranges there.
   */
  inSteps: <S extends ModelStep>(steps: readonly S[]) => S[]
}

/**
 * Packages without a resolved version in either revision (no lockfile, or one that doesn't record them) show the
 * ranges their dependents declare (`^1.2`, or `^1.2, ~1.4` when they differ), where a resolved package shows its
 * version. Without it, a declared range update (`^1.2` → `^1.3`) changes only the declaration, and the package's
 * card would look unchanged; with it, the package is modified, its card shows `^1.2 → ^1.3`, and it is counted and
 * stepped with its declaration. A package is modified when the set of ranges it is declared with changes: a range
 * appears that no dependent declared before, or one no dependent declares any more. A declaration added, removed,
 * moved (to another group or dependency type, so its relationship's ID changes) or updated to a range another
 * dependent already declares leaves the package as it is, since its card would show the same ranges on both sides;
 * the change shows on the edge. A declaration that keeps its range but declares another package takes the range from
 * one and gives it to the other.
 *
 * A modified package changes in the first step that brings in a range it gains or takes away the last declaration of
 * a range it loses: when two dependents drop the same range in separate steps, it changes with the second, and a
 * declaration that only moves with a range it keeps never places it. Played backward, the same holds from After. A
 * declaration whose range varies only within the comparison's tolerance (unchanged, or changed in another field) names
 * its After range in both revisions, on the card and for its status and step alike.
 *
 * The ranges come from `source`, the whole comparison, so a scope that leaves some dependents out (the Changes scope)
 * shows the same ranges as the whole graph; they are applied to `model`'s rows.
 */
export function withDeclaredRanges(model: ComparisonModel, source: ComparisonModel = model): DeclaredRanges {
  // The ranges each package is declared with, which its card shows and its status and steps compare. A declaration
  // whose range varies only within the comparison's tolerance (`tolerated`) names its After range in both revisions.
  const counts: Record<Side, RangeCounts> = {before: new Map(), after: new Map()}
  // Each changed declaration whose package or range changes, by its relationship's ID.
  const declarationChanges = new Map<string, DeclarationChange>()
  for (const row of source.relationships) {
    if (membershipKinds.has(sideOf(row).kind)) continue
    // Tolerated, a declaration names After's range in both revisions, or none when After names none.
    const settled = tolerated(row) ? {range: rangeOf(row.after ?? row.before)} : undefined
    const change: DeclarationChange = {}
    for (const side of ['before', 'after'] as const) {
      const relationship = row[side],
        range = settled ? settled.range : rangeOf(relationship)
      const to = relationship && source.entityRow[side].get(relationship.to)
      if (to === undefined || range === undefined) continue
      count(counts[side], to, range, 1)
      change[side] = {to, range}
    }
    if (isChanged(row) && !sameDeclaration(change.before, change.after)) declarationChanges.set(row.id, change)
  }
  // A range holding a comma (`<2, >=1`, one compound constraint) is drawn in parentheses when either revision declares
  // the package with more than one range, so it never reads like two separate ones.
  const shown = (side: Side, id: string) => {
    const declared = rangesOf(counts[side].get(id))
    if (declared.length === 0) return undefined
    const several = (counts.before.get(id)?.size ?? 0) > 1 || (counts.after.get(id)?.size ?? 0) > 1
    return declared.map(range => (several && range.includes(',') ? `(${range})` : range)).join(', ')
  }
  const withRange = (entity: Entity, range: string | undefined): Entity =>
    range === undefined ? entity : {...entity, data: {...entity.data, [declaredRangeKey]: range}}
  const changed = new Set<string>()
  const entities = model.entities.map((row): EntityChange<Entity> => {
    const present = [row.before, row.after].filter((entity): entity is Entity => entity !== undefined)
    if (present.some(entity => isRootEntity(entity) || versionOf(entity) !== undefined)) return row
    const before = shown('before', row.id),
      after = shown('after', row.id)
    if (before === undefined && after === undefined) return row
    // Compared as sets of ranges, not as the text shown.
    const updated = row.status === 'unchanged' && !sameRanges(counts.before.get(row.id), counts.after.get(row.id))
    if (updated) changed.add(row.id)
    return {
      ...row,
      ...(row.before ? {before: withRange(row.before, before)} : {}),
      ...(row.after ? {after: withRange(row.after, after)} : {}),
      ...(updated ? {status: 'modified' as const} : {}),
    }
  })
  const ranges = {changed, counts, declarationChanges}
  const placed = <S extends ModelStep>(steps: readonly S[], from: Side, order: readonly number[]) =>
    withRangeSteps(steps, ranges, from, order)
  const forward = (length: number) => Array.from({length}, (_, index) => index)
  // A schedule played backward (`travel` -1) lists its steps in progress order: it travels them last first, from After.
  const inSteps = <S extends ModelStep>(steps: readonly S[]): S[] =>
    steps.some(isBackward) ? placed(steps, 'after', forward(steps.length).toReversed()) : placed(steps, 'before', forward(steps.length))
  return {
    model: changed.size
      ? {
          ...model,
          entities,
          steps: inSteps(model.steps),
          // Reverse steps are in the order they are travelled, from After.
          ...(model.reverseSteps ? {reverseSteps: placed(model.reverseSteps, 'after', forward(model.reverseSteps.length))} : {}),
        }
      : {...model, entities},
    inSteps,
  }
}

/**
 * Whether a declaration's range is the same in both revisions as the comparison reads it: unchanged, or varied only
 * within its tolerance (`EntityChange.varied`), though the declaration changed otherwise.
 */
function tolerated(row: EntityChange<Relationship>): boolean {
  return !isChanged(row) || (row.varied ?? []).some(varied => varied.path === rangePath && varied.within)
}

/** Whether a step is one of a schedule played backward (`ScheduledStep.travel`). */
function isBackward(step: ModelStep): boolean {
  return 'travel' in step && step.travel === -1
}

/** Whether a package is declared with the same ranges in both revisions. */
function sameRanges(before: ReadonlyMap<string, number> | undefined, after: ReadonlyMap<string, number> | undefined) {
  const ranges = {before: [...(before?.keys() ?? [])], after: new Set(after?.keys() ?? [])}
  return ranges.before.length === ranges.after.size && ranges.before.every(range => ranges.after.has(range))
}

/** The ranges a package is declared with, sorted. */
function rangesOf(ranges: ReadonlyMap<string, number> | undefined): string[] {
  return [...(ranges?.keys() ?? [])].toSorted()
}

/** The range a declaration names: its `data.version` (`^1.2.0`). */
function rangeOf(relationship: Relationship | undefined): string | undefined {
  const range = relationship?.data?.version
  return typeof range === 'string' && range.length > 0 ? range : undefined
}
