// The one order a pull request's comparisons are ranked in, so its one comment shows the best of them whatever order
// the workflow runs that make them finish in. A comparison writes the comment (or deletes it, when it has nothing to
// show) only when the comparison the comment records doesn't outrank it, and only when no newer input it didn't see
// exists, whose own comparison decides instead. post.mjs gathers the facts from GitHub's API; this decides. No dependencies.
import {commitSha} from '../lib.mjs'
import {maxHeadTries} from './lib.mjs'
import {uploadedAfter} from './workflow-runs.mjs'

/** How complete a comparison is, higher being more: its base wasn't compared, some projections weren't, or all were. */
export const completeness = {missing: 0, partial: 1, complete: 2}

/**
 * How complete comparison `index` is. In a stack, a base from the pull request below's run that left some projections
 * uncompared (`base.withheld`) makes it partial. Whatever else makes a comparison partial belongs here, and only here:
 * the order ranks completeness before recency, so a partial comparison never replaces a complete one of the same base.
 * A projection missing at the head or the base (`not-produced`, `unavailable`) doesn't: a newer run, attempt or base
 * artifact can have such a gap where an older one didn't, and a comparison defers to newer inputs, so their comparisons
 * must never rank below it.
 * @param {any} index
 */
export function comparisonCompleteness(index) {
  if (index.base.missing) return completeness.missing
  if (index.base.withheld?.length) return completeness.partial
  return completeness.complete
}

/**
 * How far the base branch runs a comparison saw had got, as resolve.mjs records them (`base.observed`): over every one
 * of them, two for each attempt and one when the last has finished, 0 when it saw none. A run's attempts and its last
 * finishing only grow, and runs are only added, so a comparison made later counts more whenever any run of its base
 * got further, whichever: not only the newest, which may have finished before an older one.
 * @param {{run: number, attempt: number, completed: boolean}[] | undefined} observed
 */
function observedProgress(observed) {
  return (observed ?? []).reduce((sum, run) => sum + 2 * run.attempt + (run.completed ? 1 : 0), 0)
}

/**
 * Comparison `index`'s rank: the head it compared and the base commit it compared it with, then, in order, how complete
 * it is, the pull request run and attempt whose artifact it compared, whether it found the base branch had moved on
 * from that base (`moved`: it knows more than one that waits for it), the newest base artifact it looked at (`seen`, in
 * the one order the compare command tries the base's runs in and the comment command defers by: newest upload first),
 * and how far the base branch runs it saw had got.
 * @param {any} index
 */
export function comparisonRank(index) {
  return {
    head: index.head.head,
    base: index.base.revision,
    completeness: comparisonCompleteness(index),
    run: index.head.run,
    attempt: index.head.attempt ?? 0,
    moved: index.base.moved ? 1 : 0,
    seen: index.base.seen ?? 0,
    observed: observedProgress(index.base.observed),
  }
}

/** A positive integer, as a run, an attempt and an artifact ID are. */
const positive = value => Number.isSafeInteger(value) && value > 0
/** Each optional field of which run and artifact a comparison compared, outside its base (base-state.mjs checks its). */
const rankFields = {
  'head.attempt': index => index.head.attempt === undefined || positive(index.head.attempt),
  'head.artifact': index => index.head.artifact === undefined || positive(index.head.artifact),
  'head.refused': index =>
    index.head.refused === undefined ||
    (Array.isArray(index.head.refused) && index.head.refused.length <= maxHeadTries && index.head.refused.every(positive)),
  artifactName: index => index.artifactName === undefined || /^[\w.-]{1,100}$/u.test(String(index.artifactName)),
  // The run the comparison was asked for, which names its artifact, when it compared another.
  requestedRun: index => index.requestedRun === undefined || positive(index.requestedRun),
}

/** The first of those fields of comparison `index` that isn't as it should be, or undefined. */
export function invalidRankField(index) {
  return Object.keys(rankFields).find(field => !rankFields[field](index))
}

/** A rank's keys after its base, in the order they decide. */
const keys = rank => [rank.completeness, rank.run, rank.attempt, rank.moved, rank.seen, rank.observed]

/**
 * Whether rank `a` outranks rank `b` (undefined: no comparison). Of two comparisons of different heads, the current
 * head's wins (`head`). One that records its base outranks a comment's from before ranks that didn't. Of two with
 * different bases, the newer pull request run's (or attempt's), whose base is the newer: a run merges into the base
 * branch as it is when the run starts, and the branch only moves on. Otherwise the keys decide in
 * order; equal ranks are the same comparison, which never outranks itself.
 * @param {ReturnType<typeof comparisonRank>} a
 * @param {ReturnType<typeof comparisonRank> | undefined} b
 * @param {string} head The pull request's current head.
 */
export function outranks(a, b, head) {
  if (!b) return true
  if (a.head !== b.head) return a.head === head
  // A comment from before ranks that waited for its base, or compared part of it, didn't record that base.
  if (!a.base !== !b.base) return Boolean(a.base)
  // Of one run's attempts, the newer's (a re-run reuses its run's merge commit, so its base is the same as a rule).
  if (a.base !== b.base) return a.run > b.run || (a.run === b.run && a.attempt > b.attempt)
  const [x, y] = [keys(a), keys(b)]
  const at = x.findIndex((value, position) => value !== y[position])
  return at >= 0 && x[at] > y[at]
}

const rankPattern =
  /^<!-- projections:rank head=([0-9a-f]{40,64}) base=([0-9a-f]{40,64}) completeness=(\d) run=(\d{1,20}) attempt=(\d{1,9}) moved=([01]) seen=(\d{1,20}) observed=(\d{1,20}) -->$/mu

/** The comment's record of its comparison's rank, on its own line after its state, for the next comparison to read. */
export function rankLine(rank) {
  return `<!-- projections:rank head=${rank.head} base=${rank.base} completeness=${rank.completeness} run=${rank.run} attempt=${rank.attempt} moved=${rank.moved} seen=${rank.seen} observed=${rank.observed} -->`
}

/**
 * The rank a comment records (rankLine), or, for one a release before ranks wrote, what its state (`compared`: head and
 * base, `missing` or `partial`) and the run it compared (`run`, from its identity) say: no attempt, no base run seen.
 * Undefined for no comment.
 * @param {string | undefined} body
 * @param {{compared?: {head: string, base: string}, run?: string}} [legacy]
 */
export function shownRank(body, {compared, run} = {}) {
  const match = rankPattern.exec(String(body ?? ''))
  if (match) {
    const [, head, base, level, id, attempt, moved, seen, observed] = match
    return {
      head,
      base,
      completeness: Number(level),
      run: Number(id),
      attempt: Number(attempt),
      moved: Number(moved),
      seen: Number(seen),
      observed: Number(observed),
    }
  }
  if (!compared) return undefined
  const legacyCompleteness = {missing: completeness.missing, partial: completeness.partial}
  return {
    head: compared.head,
    base: commitSha.test(compared.base) ? compared.base : undefined,
    completeness: legacyCompleteness[compared.base] ?? completeness.complete,
    run: Number(run ?? 0),
    attempt: 0,
    moved: 0,
    seen: 0,
    observed: 0,
  }
}

/**
 * Whether GitHub has an input newer than those comparison `index` compared, whose upload starts a comparison that
 * decides instead: undefined, or why. Its run's newer attempt, or a newer run of the pull request at its head, that
 * uploaded an artifact (`headRuns`: the pull request's runs at its head, each with the IDs of its artifacts); or a
 * base artifact newer than the newest it looked at (`base.seen`; `baseRuns`: the base's runs, each with the IDs of its
 * artifacts), whose run's completion compares the pull requests whose newest run merged into that base (plan.mjs,
 * resolve.mjs), even once the branch has moved on. A comparison of the same
 * artifacts shows the same, so only newer artifacts matter: this is what keeps a comparison from bringing back a
 * comment a better one deleted, which leaves no record.
 * @param {any} index
 * @param {{headRuns: {id: number, artifacts: number[]}[], baseRuns: {id: number, artifacts: number[]}[]}} facts
 */
export function newerInput(index, {headRuns, baseRuns}) {
  // Not for an artifact compare refused (`head.refused`): its own comparison is refused too.
  const refused = index.head.refused ?? []
  const counted = id => !refused.includes(id)
  const newerRun = headRuns.find(run => run.id > index.head.run && run.artifacts.some(counted))
  if (newerRun) return `run ${newerRun.id} is newer, and its comparison decides`
  const own = headRuns.find(run => run.id === index.head.run)
  if (index.head.artifact && own?.artifacts.some(id => counted(id) && uploadedAfter(id, index.head.artifact))) {
    return `a newer attempt of run ${index.head.run} uploaded an artifact, and its comparison decides`
  }
  const newerBase = baseRuns.find(run => run.artifacts.some(id => uploadedAfter(id, index.base.seen)))
  if (newerBase) return `base branch run ${newerBase.id} has uploaded a newer artifact, and its comparison decides`
  return undefined
}

/**
 * What the comment step does with a comparison: `create`, `update` or `delete` the comment, or `leave` it, with why.
 * It leaves it when a newer input's comparison decides (`newer`, newerInput), when it only says the base branch has
 * moved on and there's no comment to correct, or when the comment shows a better comparison (`shown`).
 * Otherwise the comment shows the comparison, or, when it has nothing to show (`notable` false), there is none.
 * @param {{rank: ReturnType<typeof comparisonRank>, notable: boolean, head: string, comment: boolean, shown?: ReturnType<typeof comparisonRank>, newer?: string}} facts
 */
export function commentAction({rank, notable, head, comment, shown, newer}) {
  if (newer) return {action: 'leave', why: newer}
  // It says no more than that the comparison is out of date: that corrects a comment, but never makes one.
  if (!comment && rank.completeness === completeness.missing && rank.moved) {
    return {action: 'leave', why: "it says only that the base branch has moved on, and there's no comment to correct"}
  }
  // A comparison as good as the comment's (the same artifacts, compared again) shows it again, with its own links.
  if (comment && shown && outranks(shown, rank, head)) return {action: 'leave', why: 'the comment shows a better comparison'}
  if (notable) return {action: comment ? 'update' : 'create', why: 'it is the best comparison yet'}
  if (comment) return {action: 'delete', why: 'it is the best comparison yet, and it has nothing to show'}
  return {action: 'leave', why: 'it is the best comparison yet, and it has nothing to show'}
}
