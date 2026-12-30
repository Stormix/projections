// What a comparison's base adds beyond its commit (why it wasn't compared, or, in a stack, which projections the pull
// request below's run supplied no comparable base for), checked before the comment command trusts it (the index comes
// from an artifact), and why a base wasn't compared. No dependencies.
import {commitSha, projectionId, writerProfile} from '../lib.mjs'
import {maxBaseRuns} from './lib.mjs'
import {comparisonCompleteness, completeness} from './ranking.mjs'

/** A base branch run ID: a positive integer, which the comment prints as it is. */
const runId = value => Number.isSafeInteger(value) && value > 0

/** Each optional field of a base, and what it must be. */
const baseFields = {
  pending: value => value === true,
  // The newest base artifact the comparison looked at, used or not (ranking.mjs).
  seen: runId,
  finished: value => Array.isArray(value) && value.length <= maxBaseRuns && value.every(runId),
  // The base branch runs the comparison saw, each with its attempt and whether it had finished (ranking.mjs).
  observed: value =>
    Array.isArray(value) &&
    value.length <= maxBaseRuns &&
    value.every(run => runId(run?.run) && runId(run.attempt) && typeof run.completed === 'boolean'),
  moved: (value, base) => commitSha.test(String(value)) && Boolean(base.missing),
  // The pull request below in a stack, whose head is the base branch: a number the comment prints as it is.
  stacked: runId,
  // The projections whose base extraction, from the pull request below's run, isn't compared.
  withheld: (value, base) =>
    Array.isArray(value) &&
    value.length <= writerProfile.projections &&
    value.every(id => projectionId.test(String(id))) &&
    Boolean(base.stacked),
}

/**
 * A base's state in the legacy comment marker: `missing` while it waits for a base artifact, `partial` when, in a
 * stack, the base from the pull request below's run left some projections uncompared, else the base commit.
 * @param {any} index
 */
export function baseState(index) {
  const level = comparisonCompleteness(index)
  if (level === completeness.missing) return 'missing'
  if (level === completeness.partial) return 'partial'
  return index.base.revision
}

/** The first of a base's optional fields that isn't as it should be, or undefined when each is. */
export function invalidBaseField(base) {
  return Object.keys(baseFields).find(field => base[field] !== undefined && !baseFields[field](base[field], base))
}

/**
 * Why a comparison has no base artifact, for its comment: the base branch moved on to `movedTo` since the compared run
 * (`run`) merged into `base`, the base branch's push run is still going (`pending`), the stacked base's `reason`
 * (stacked-base.mjs), or no run uploaded one.
 * @param {{branch: string, base: string, movedTo?: string, run: number, pending: boolean, stacked: {reason?: string},
 *   artifactName: string}} state
 */
export function missingReason({branch, base, movedTo, run, pending, stacked, artifactName}) {
  const short = base.slice(0, 7)
  if (movedTo) {
    return `the base branch (${branch}) has moved on to ${movedTo.slice(0, 7)} since run ${run} merged the pull request into ${short}, and this comment won't update. Push to the pull request or re-run its workflow to compare it with the current base.`
  }
  if (pending) return `the base branch's run for its commit ${short} hasn't finished. This comment updates when it does.`
  return (
    stacked.reason ??
    `no run of the base branch (${branch}) has uploaded a ${artifactName} artifact for its commit ${short} yet. This comment updates when one does.`
  )
}
