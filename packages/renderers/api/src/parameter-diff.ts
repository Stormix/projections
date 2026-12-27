// Two overloads' parameter lists merged parameter by parameter, from where their written forms (api/v0 `written`) say
// each parameter is, rather than token by token: a parameter is added, removed or moved whole, and a changed one marks
// only what changed in it.

import {alignSequences} from '@githubnext/projections-renderer-sdk/presentation'
import type {WrittenParameter, WrittenParameters} from './written.js'
import type {Side} from './signature.js'
import {pushMovedSeparator, pushSeparator, tokenSegments, type Push} from './token-segments.js'
import {loneGap, type GapItem} from './lone-gap.js'

/** One revision's overload: its text and where its parameters are written in it. */
interface Written {
  text: string
  list: WrittenParameters
}

/**
 * Each revision's parameters keyed so the same parameter has the same key in both: by name, or, for one renamed in place
 * (the same position and type, a name neither revision shares), by that position. The rest have keys of their own.
 * Nothing when a revision names two parameters alike.
 */
function parameterKeys(before: readonly WrittenParameter[], after: readonly WrittenParameter[]): [string[], string[]] | undefined {
  const was = before.map(written => written.parameter.name),
    now = after.map(written => written.parameter.name)
  if (new Set(was).size !== was.length || new Set(now).size !== now.length) return undefined
  const beforeKeys = was.map((name, index) => (now.includes(name) ? `=${name}` : `-${index}`)),
    afterKeys = now.map((name, index) => (was.includes(name) ? `=${name}` : `+${index}`))
  for (const [index, written] of before.entries()) {
    const renamed = after[index]
    const unshared = beforeKeys[index]?.startsWith('-') === true && afterKeys[index]?.startsWith('+') === true
    if (unshared && renamed?.parameter.type.text === written.parameter.type.text) {
      beforeKeys[index] = `~${index}`
      afterKeys[index] = `~${index}`
    }
  }
  return [beforeKeys, afterKeys]
}

/**
 * One side's text in a gap between two parameters both revisions keep in order (or the list's ends): the joint, where
 * the gap's parameters join the one kept beside them, and each parameter with the separator it brings. A parameter
 * brings the separator after it, or, in a gap at the end of the list, the one before it, so `(a, b)` becoming `(a)`
 * removes `, b` and `(b)` removes `a, `.
 */
function gapParts(text: string, from: number, to: number, items: readonly GapItem[], leading: boolean) {
  const parts = items.map((item, index) => {
    const separatorFrom = leading ? (items[index - 1]?.written.end ?? from) : item.written.end
    const separatorTo = leading ? item.written.start : (items[index + 1]?.written.start ?? to)
    return {item, text: text.slice(item.written.start, item.written.end), separator: text.slice(separatorFrom, separatorTo)}
  })
  const joint = leading ? text.slice(items.at(-1)?.written.end ?? from, to) : text.slice(from, items[0]?.written.start ?? to)
  return {parts, joint}
}

/** A gap's parameters on one side, each with the separator it brings: removed or added, or moved. */
function pushItems(parts: ReturnType<typeof gapParts>['parts'], side: Side, leading: boolean, push: Push): void {
  const own = side === 'before' ? 'removed' : 'added'
  for (const {item, text, separator} of parts) {
    // A moved parameter's Before place is left out of the merged line with its separator; its After place's separator is
    // After's text alone, drawn plain like an added one's.
    const pushOwn = () =>
      item.moved && side === 'before' ? pushMovedSeparator(separator, leading, push) : pushSeparator(separator, own, push)
    if (leading) pushOwn()
    push(text, item.moved ? 'moved' : own, item.moved ? {side} : {})
    if (!leading) pushOwn()
  }
}

/**
 * Two overloads merged parameter by parameter: the text before and after the parameter list token by token, and in it
 * the parameters both revisions keep in order (by `parameterKeys`, their longest common subsequence) as the same, or,
 * changed, token by token within the parameter (`f(x: string)` to `f(x: number)` marks the type). A parameter only one
 * revision has is removed or added whole, and one kept but out of order moved, at its place in each revision. A
 * separator is only ever quiet. `was` and `now` are where each overload's written form puts its list and parameters.
 * False, having pushed nothing, when two parameters of one revision share a name, or the lists are past the alignment's
 * work budget.
 */
export function parameterSegments(before: string, was: WrittenParameters, after: string, now: WrittenParameters, push: Push): boolean {
  const keys = parameterKeys(was.parameters, now.parameters)
  if (!keys) return false
  const [beforeKeys, afterKeys] = keys
  // Within the text diff's own work budget: lists too long or too different to align are compared as text.
  const alignment = alignSequences(beforeKeys, afterKeys, String)
  if (!alignment.minimal) return false
  const steps = alignment.steps
  // A key both revisions have, its text the same: a parameter that, outside their common order, moved. One that also
  // changed is removed from its old place and added at its new one, so neither version is hidden.
  const texts = (text: string, list: WrittenParameters, keyed: readonly string[]) =>
    new Map(list.parameters.map((written, index) => [keyed[index], text.slice(written.start, written.end)]))
  const wasText = texts(before, was, beforeKeys),
    nowText = texts(after, now, afterKeys)
  const shared = new Set(beforeKeys.filter(key => wasText.get(key) !== undefined && wasText.get(key) === nowText.get(key)))
  const a: Written = {text: before, list: was},
    b: Written = {text: after, list: now}

  tokenSegments(before.slice(0, was.open), after.slice(0, now.open), push)
  let gapBefore: GapItem[] = [],
    gapAfter: GapItem[] = []
  let previous: {before: WrittenParameter; after: WrittenParameter} | undefined
  const gap = (next: {before: WrittenParameter; after: WrittenParameter} | undefined) => {
    // A gap's parameters bring the separator before them only at the list's end, after the last kept one.
    const leading = !next && previous !== undefined
    const side = (written: Written, items: readonly GapItem[], at: 'before' | 'after') =>
      gapParts(written.text, previous?.[at].end ?? written.list.open, next?.[at].start ?? written.list.close, items, leading)
    const range = (written: Written, at: 'before' | 'after') =>
      [previous?.[at].end ?? written.list.open, next?.[at].start ?? written.list.close] as const
    // Only one side's parameters: its text around them is compared with the other side's whole gap, when none moved or,
    // on After's side, all did (Before's place of a moved parameter leaves its separator out of the merged line).
    const loneItems = gapBefore.length ? gapBefore : gapAfter
    const lone =
      (gapBefore.length === 0) !== (gapAfter.length === 0) &&
      (!loneItems.some(item => item.moved) || (gapAfter.length > 0 && gapAfter.every(item => item.moved)))
    if (lone) {
      const [mine, theirs, items, at] = gapBefore.length ? ([a, b, gapBefore, 'before'] as const) : ([b, a, gapAfter, 'after'] as const)
      const [from, to] = range(mine, at)
      const [otherFrom, otherTo] = range(theirs, at === 'before' ? 'after' : 'before')
      loneGap(mine.text, from, to, items, theirs.text.slice(otherFrom, otherTo), at, push)
      gapBefore = []
      gapAfter = []
      return
    }
    const one = side(a, gapBefore, 'before'),
      other = side(b, gapAfter, 'after')
    // Beside a parameter added or removed, the joint changes only because it was (`self` gaining `, timeout`).
    const joint = () => tokenSegments(one.joint, other.joint, push, gapBefore.length + gapAfter.length > 0)
    if (!leading) joint()
    pushItems(one.parts, 'before', leading, push)
    pushItems(other.parts, 'after', leading, push)
    if (leading) joint()
    gapBefore = []
    gapAfter = []
  }
  for (const step of steps) {
    if (step.op === 'same') {
      const pair = {before: was.parameters[step.before], after: now.parameters[step.after]}
      if (!pair.before || !pair.after) continue
      const kept = {before: pair.before, after: pair.after}
      gap(kept)
      tokenSegments(before.slice(kept.before.start, kept.before.end), after.slice(kept.after.start, kept.after.end), push)
      previous = kept
    } else if (step.op === 'removed') {
      const written = was.parameters[step.before]
      if (written) gapBefore.push({written, moved: shared.has(beforeKeys[step.before] ?? '')})
    } else {
      const written = now.parameters[step.after]
      if (written) gapAfter.push({written, moved: shared.has(afterKeys[step.after] ?? '')})
    }
  }
  gap(undefined)
  tokenSegments(before.slice(was.close), after.slice(now.close), push)
  return true
}
