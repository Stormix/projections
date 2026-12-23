import type {ModelStep} from '@githubnext/projections-renderer-kit'

export type Side = 'before' | 'after'

/** One declaration of a package with a range, by the row of the package it declares. */
export interface Declaration {
  to: string
  range: string
}

/** A changed declaration on each side, when the package it declares or the range it names changes. */
export type DeclarationChange = Partial<Record<Side, Declaration>>

/** How many declarations of each package name each range, by the package's row. */
export type RangeCounts = Map<string, Map<string, number>>

/** What places version-less packages whose declared ranges change in steps (`withDeclaredRanges`). */
export interface RangeChanges {
  /** The packages modified because the ranges they are declared with change. */
  changed: ReadonlySet<string>
  /** The ranges each package is declared with in each revision, as its card shows them. */
  counts: Record<Side, RangeCounts>
  /** Each changed declaration whose package or range changes, by its relationship's ID. */
  declarationChanges: ReadonlyMap<string, DeclarationChange>
}

/** A package's ranges on the way from one revision to the other, as the steps apply. */
interface Travel {
  gains: ReadonlySet<string>
  losses: ReadonlySet<string>
  current: Map<string, number>
}

/**
 * Adds each changed package to the step, of `steps` taken in `order` from the `from` revision, whose declaration first
 * brings in a range the package gains on the way or takes away the last declaration of one it loses. Without one (a
 * scope's steps that leave some of its changed declarations out), the first step that changes one of its declarations
 * takes it. A package a step already names stays where it is.
 */
export function withRangeSteps<S extends ModelStep>(
  steps: readonly S[],
  {changed, counts, declarationChanges}: RangeChanges,
  from: Side,
  order: readonly number[],
): S[] {
  const to: Side = from === 'before' ? 'after' : 'before'
  const travels = new Map<string, Travel>()
  for (const id of changed) {
    if (steps.some(step => step.entities.includes(id))) continue
    const start = counts[from].get(id) ?? new Map<string, number>(),
      end = counts[to].get(id) ?? new Map<string, number>()
    travels.set(id, {
      gains: new Set([...end.keys()].filter(range => !start.has(range))),
      losses: new Set([...start.keys()].filter(range => !end.has(range))),
      current: new Map(start),
    })
  }
  const first = new Map<string, number>()
  const at = new Map<string, number>()
  for (const index of order) {
    for (const relationship of steps[index]?.relationships ?? []) {
      const change = declarationChanges.get(relationship)
      if (change === undefined) continue
      for (const [declaration, delta] of [
        [change[from], -1],
        [change[to], 1],
      ] as const) {
        const travel = declaration && travels.get(declaration.to)
        if (declaration === undefined || travel === undefined || at.has(declaration.to)) continue
        if (!first.has(declaration.to)) first.set(declaration.to, index)
        if (moves(travel, declaration.range, delta)) at.set(declaration.to, index)
      }
    }
  }
  const joined = new Map<number, string[]>()
  for (const id of travels.keys()) {
    const index = at.get(id) ?? first.get(id)
    if (index !== undefined) joined.set(index, [...(joined.get(index) ?? []), id])
  }
  return steps.map((step, index) => {
    const ids = joined.get(index)
    return ids ? {...step, entities: [...step.entities, ...ids]} : step
  })
}

/** Applies one declaration of `range` (`delta`), and says whether it brings in a gained range or ends a lost one. */
function moves({gains, losses, current}: Travel, range: string, delta: number): boolean {
  const total = (current.get(range) ?? 0) + delta
  if (total > 0) {
    current.set(range, total)
    return gains.has(range)
  } else {
    current.delete(range)
    return losses.has(range)
  }
}

/** Adds `delta` declarations of `to` with `range`, dropping a range none declares any more. */
export function count(counts: RangeCounts, to: string, range: string, delta: number): void {
  const ranges = counts.get(to) ?? new Map<string, number>()
  const total = (ranges.get(range) ?? 0) + delta
  if (total > 0) ranges.set(range, total)
  else ranges.delete(range)
  counts.set(to, ranges)
}

/** Whether two sides of a declaration name the same range for the same package. */
export function sameDeclaration(before: Declaration | undefined, after: Declaration | undefined): boolean {
  return before?.to === after?.to && before?.range === after?.range
}
