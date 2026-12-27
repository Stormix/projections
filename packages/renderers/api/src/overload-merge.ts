// Two lists of a signature's overloads merged overload by overload.
import type {Overload} from './overloads.js'
import {alignSequences} from '@githubnext/projections-renderer-sdk/presentation'
import {cell, tokenSimilarity, tokenize, unlimited} from './tokens.js'
import {overloadSimilarity, overloadBudget, similarityBudget} from './constants.js'

/** A step of two overload lists merged: an overload in both (the same or changed), or in only one. */
export type OverloadStep<T extends Overload = Overload> =
  | {before: T; after: T}
  | {before: T; after?: undefined}
  | {before?: undefined; after: T}

/**
 * Overloads that changed between two that stayed the same, merged in order: the alignment that pairs the most alike
 * (`overloadSimilarity` or more, the greatest total likeness), each removal before the addition after it.
 */
function changedOverloads<T extends Overload>(from: readonly T[], to: readonly T[]): OverloadStep<T>[] {
  const tokens = (list: readonly Overload[]) => list.reduce((sum, overload) => sum + tokenize(overload.text).length, 0)
  if (!from.length || !to.length || from.length * to.length > overloadBudget || tokens(from) * tokens(to) > similarityBudget) {
    return [...from.map(before => ({before})), ...to.map(after => ({after}))]
  }
  const like = from.map(x => to.map(y => tokenSimilarity(x.text, y.text)))
  const alike = (i: number, j: number) => like[i]?.[j] ?? 0
  const columns = to.length + 1
  const best = new Float64Array((from.length + 1) * columns)
  const paired = (i: number, j: number) => (alike(i, j) >= overloadSimilarity ? alike(i, j) + cell(best, (i + 1) * columns + j + 1) : -1)
  for (let i = from.length - 1; i >= 0; i--) {
    for (let j = to.length - 1; j >= 0; j--) {
      best[i * columns + j] = Math.max(paired(i, j), cell(best, (i + 1) * columns + j), cell(best, i * columns + j + 1))
    }
  }
  const steps: OverloadStep<T>[] = []
  let i = 0,
    j = 0
  for (let before = from[i], after = to[j]; before || after; before = from[i], after = to[j]) {
    const here = cell(best, i * columns + j)
    if (before && after && paired(i, j) === here) {
      steps.push({before, after})
      i++
      j++
    } else if (before && (!after || here === cell(best, (i + 1) * columns + j))) {
      steps.push({before})
      i++
    } else if (after) {
      steps.push({after})
      j++
    }
  }
  return steps
}

/**
 * Two lists of overloads merged in order: the same overloads first (their longest common subsequence), then, between
 * them, the changed ones paired by likeness (`changedOverloads`), so a change to one overload of many is that overload
 * changed rather than the whole list rewritten.
 */
export function mergeOverloads<T extends Overload>(a: readonly T[], b: readonly T[]): OverloadStep<T>[] {
  const steps: OverloadStep<T>[] = []
  let removed: T[] = [],
    added: T[] = []
  for (const step of alignSequences(a, b, overload => overload.text, unlimited).steps) {
    const before = step.op === 'added' ? undefined : a[step.before]
    const after = step.op === 'removed' ? undefined : b[step.after]
    if (before && after) {
      steps.push(...changedOverloads(removed, added), {before, after})
      removed = []
      added = []
    } else if (before) removed.push(before)
    else if (after) added.push(after)
  }
  steps.push(...changedOverloads(removed, added))
  return steps
}
