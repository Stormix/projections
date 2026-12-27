// What a settled pull request's comment must be, whatever order everything happened in, as three invariants:
//
// - I1: it shows the best comparison of the current head that a comment step was given (by rankOf's order), as that
//   checkout renders it; none when that one has nothing to show. One that only says the base branch has moved on
//   corrects a comment that waits for that base, but never makes one.
// - I2: that comparison is at least as good as one of the newest artifact at the head (coverage): a comparison the
//   workflow cancelled or skipped never leaves the pull request showing an older one.
// - I3: it promises no update that won't come: from a base run that has finished, or for a base the branch has left.
//
// A head none of whose runs uploaded an artifact can't be compared, so the comment stays as it was: none of them apply.
import {below, commentBody, coverage, normalized, offeredIndex, settled, sha} from './world.mjs'

/** What a comment shows: nothing, or the runs it compares (`head`, `base`), whether it waits for the base, and its body. */
function shows(body) {
  if (body === null) return undefined
  const footer = /Compared (.*), the base branch commit.*? with .*?\/runs\/(\d+)\)\)/u.exec(body)
  return {
    head: Number(footer?.[2]),
    base: Number(/\/runs\/(\d+)/u.exec(footer?.[1] ?? '')?.[1] ?? 0),
    waiting: body.includes('Not compared.'),
    body,
  }
}

/** How the comment a pull request settled on differs from the one it should show, in words. */
function relation(expected, actual) {
  const [want, got] = [shows(expected), shows(actual)]
  if (!got) return 'no comment, where the best comparison has something to show'
  if (!want) return 'a comment, where the best comparison has nothing to show'
  if (got.head < want.head) {
    return `an older run's ${got.waiting ? 'waiting comment' : 'comparison'} instead of the newer run's ${want.waiting ? 'waiting comment' : 'comparison'}`
  }
  if (got.head > want.head) {
    return `a newer run's ${got.waiting ? 'waiting comment' : 'comparison'} instead of an older run's ${want.waiting ? 'waiting comment' : 'comparison'}`
  }
  if (got.waiting && !want.waiting) return "a waiting comment, where the run's comparison with its base can be shown"
  if (!got.waiting && want.waiting) return 'a comparison, where the comment should wait for the base'
  if (got.waiting) return 'the wrong waiting comment'
  return "another attempt's or base run's comparison of the same run"
}

/**
 * The violations of a settled `state`, by kind: none when the comment is as it should be. `render` draws an index as
 * the checkout's comment.mjs does.
 */
export function violations(state, {profile, changed, render}) {
  if (state.failure) return [`post.mjs failed: ${state.failure.split('\n')[0]}`]
  if (!settled(state)) return []
  // A head none of whose runs uploaded an artifact can't be compared: the comment stays as the previous head's
  // comparison left it (compare skips such a run, before ranks too).
  if (!coverage(state, {profile, changed})) return []
  const kinds = []
  const best = offeredIndex(state)
  const expected = best && profile.notable(best) ? normalized(render(best)) : null
  const body = commentBody(state)
  const actual = body === null ? null : normalized(body)
  // A comparison that only says the base branch has moved on corrects a comment that waits for that base: where there
  // is none, it adds none (docs/setup/pull-request-comments.md).
  const outOfDate = Boolean(best?.base.missing && best.base.moved)
  if (expected !== actual && !(outOfDate && actual === null)) kinds.push(`I1, the best comparison offered: ${relation(expected, actual)}`)
  const covered = coverage(state, {profile, changed})
  // What a comparison shows: its rank up to the base artifact it compared: which base runs it saw changes nothing it shows.
  const shown = rank => rank.slice(0, 6)
  if (covered && (state.best ? below(shown(state.best.rank), shown(covered.rank)) : profile.notable(covered.index))) {
    kinds.push(
      `I2, coverage: ${state.best ? "the best comparison offered isn't as good as one of the newest artifact" : 'no comparison of the current head was offered'}`,
    )
  }
  if (body?.includes("hasn't finished")) kinds.push('I3, no stale promise: it waits for a base run that has finished')
  const compared = /base=missing/u.test(body ?? '') && !body.includes('moved on')
  if (compared && covered && !body.includes(sha(state.tip).slice(0, 7))) {
    kinds.push("I3, no stale promise: it waits for a base the branch has moved on from, whose run won't update it")
  }
  return kinds
}
