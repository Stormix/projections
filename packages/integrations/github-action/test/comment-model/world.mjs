// A model of everything that writes a pull request's one comment, for exploring every order things can happen in: the
// pull request's runs and their re-runs, the base branch's push runs (which may be cancelled) and their re-runs, the
// base branch moving, the pull request getting a new head, being closed and reopened, and the comparisons each run's
// completion starts (pull-request.yml: plan and compare, then comment). Each comparison's comment step runs a
// checkout's real post.mjs (post-runner.mjs) against the comment as it is. The resolve step mirrors resolve.mjs and
// render.mjs: it builds the index those would, from what GitHub's API holds at that moment.
//
// What it assumes, and why:
// - Each comparison is two steps, resolve (plan, compare) and comment, each atomic: the comment jobs of a pull request
//   share a concurrency group, so they never overlap; plan and compare only read.
// - GitHub remakes a pull request's merge commit as soon as its base branch moves.
// - Commits are fresh: a new head or base commit is never one the pull request had before.
// - A pull request run uploads its artifact unless it fails first; a push run of the base branch, unless it is cancelled.
// - No stacks: the base comes from the base branch's push runs alone.
import {createHash} from 'node:crypto'
import {defineMachine} from '@githubnext/projections-machine'

export const repository = 'octo-org/delivery'
export const number = 7
const workflow = 1

/** A commit's SHA, made up from its name in the model (`H1`, `B2`, a merge commit's `M:H1:B2`). */
export const sha = name => createHash('sha1').update(name).digest('hex')
const mergeSha = (head, base) => sha(`M:${head}:${base}`)

/** Comment bodies, each kept once: states hold a body's position here, so each state stays small. */
const bodies = ['']
const bodyIds = new Map()
const intern = body => {
  if (body === null) return null
  if (!bodyIds.has(body)) bodyIds.set(body, bodies.push(body) - 1)
  return bodyIds.get(body)
}
/** Comparison indexes, each kept once, like bodies. */
const indexes = []
const indexIds = new Map()
const internIndex = index => {
  const key = JSON.stringify(index)
  if (!indexIds.has(key)) indexIds.set(key, indexes.push(index) - 1)
  return indexIds.get(key)
}

/** The comment's body in `state`, or null when there is none. */
export const commentBody = state => (state.comment === null ? null : bodies[state.comment])

/**
 * The outcomes of an attempt that uploaded an artifact: in full, without projection q (a gap), with p failed, or in full
 * and then cancelled while later jobs ran (`late-cancel`).
 */
const uploading = ['full', 'gap', 'error', 'late-cancel']
const last = run => run.attempts.at(-1)
const running = run => last(run) === 'running'
/** The attempts of a run that uploaded an artifact, newest first, by number (1-based). */
const uploaded = (run, outcomes) => run.attempts.flatMap((outcome, at) => (outcomes.includes(outcome) ? [at + 1] : [])).toReversed()

/** The pull request's head repository: a fork's, or the repository's own. */
const headRepository = fork => (fork ? 'fork/delivery' : repository)

/** The run as GitHub's API lists it. A fork's pull request run lists no pull request. */
function apiRun(run, kind, fork) {
  const conclusions = {cancelled: 'cancelled', 'late-cancel': 'cancelled', failed: 'failure'}
  const conclusion = conclusions[last(run)] ?? 'success'
  return {
    id: run.id,
    event: kind === 'pr' ? 'pull_request' : 'push',
    head_sha: sha(kind === 'pr' ? run.head : run.commit),
    head_branch: kind === 'pr' ? 'feature' : 'main',
    head_repository: {full_name: kind === 'pr' ? headRepository(fork) : repository},
    workflow_id: workflow,
    status: running(run) ? 'in_progress' : 'completed',
    conclusion: running(run) ? null : conclusion,
    run_attempt: run.attempts.length,
    pull_requests: kind === 'pr' && !fork ? [{number}] : [],
  }
}

/** What the comment step's API holds: the runs, the pull request, the merge commits and the comment. */
function apiState(state, fork) {
  const commits = {[mergeSha(state.head, state.tip)]: [sha(state.tip), sha(state.head)]}
  for (const run of state.prRuns) commits[mergeSha(run.head, run.base)] = [sha(run.base), sha(run.head)]
  const artifacts = {}
  for (const run of [...state.prRuns, ...state.pushRuns]) {
    artifacts[run.id] = (run.artifacts ?? []).filter(Boolean).map(id => ({id, name: 'projections', expired: false}))
  }
  return {
    runs: [...state.prRuns.map(run => apiRun(run, 'pr', fork)), ...state.pushRuns.map(run => apiRun(run, 'push'))],
    artifacts,
    pull: {
      number,
      state: 'open',
      head: {sha: sha(state.head), ref: 'feature', repo: {full_name: headRepository(fork)}},
      base: {ref: 'main', sha: sha(state.tip)},
      merge_commit_sha: mergeSha(state.head, state.tip),
    },
    commits,
    comments: state.comment === null ? [] : [{id: 1, user: {type: 'Bot'}, body: commentBody(state)}],
  }
}

/** Why a comparison waits for nothing: the base branch has moved on from the base `run` merged into. */
const movedReason = (run, movedTo) =>
  `the base branch (main) has moved on to ${sha(movedTo).slice(0, 7)} since run ${run.id} merged the pull request into ${sha(run.base).slice(0, 7)}, and this comment won't update. Push to the pull request or re-run its workflow to compare it with the current base.`

/**
 * What resolve.mjs and render.mjs make of pull request run `run`'s attempt `attempt` (its artifact), with the base as
 * `state` has it: the comparison's index. `expectedBase` is set when a base branch run's completion compares it.
 */
export function comparisonIndex(state, run, attempt, {expectedBase, profile, changed, baseUsable = true, baseArtifactLimit: limit}) {
  const base = run.base
  let movedTo = expectedBase && base !== expectedBase ? expectedBase : undefined
  // The pull request's own run's comparison finds the base moved on too (in checkouts that look); and so does the
  // comparison a settled pull request should have, when its base's artifact came too late for any to use it.
  if (profile.detectMove && state.tip !== base) movedTo = state.tip
  else if (!baseUsable && !expectedBase && state.tip !== base) movedTo = state.tip
  // A newer base commit's run's completion compares nothing: that run is no base of this one.
  const unlisted = Boolean(expectedBase && base !== expectedBase)
  const runs = unlisted ? [] : state.pushRuns.filter(push => push.commit === base)
  // The attempts whose artifacts it may use: every one, or, for the comparison a settled pull request should have, those
  // uploaded by `baseArtifactLimit` (`limit`: artifact IDs grow with time).
  const allowed = push => uploaded(push, uploading).filter(at => limit === undefined || push.artifacts[at - 1] <= limit)
  const newestAllowed = push => Math.max(0, ...allowed(push).map(at => push.artifacts[at - 1]))
  // resolve.mjs's base runs, best first: newest run first, or (since one order) newest upload first; download takes a
  // run's newest artifact.
  const order = profile.uploadOrder ? (a, b) => newestAllowed(b) - newestAllowed(a) : (a, b) => b.id - a.id
  const candidates = runs.filter(push => profile.reRunArtifacts || !running(push)).toSorted(order)
  const baseRun = baseUsable ? candidates.find(push => allowed(push).length) : undefined
  const baseAttempt = baseRun && allowed(baseRun)[0]
  const pending = runs.some(running)
  const finished = runs
    .filter(push => !running(push))
    .toSorted((a, b) => b.id - a.id)
    .map(push => push.id)
  const head = {revision: mergeSha(run.head, base), head: sha(run.head), run: run.id, attempt, artifact: run.artifacts?.[attempt - 1]}
  const headGap = run.attempts[attempt - 1] === 'gap'
  const baseGap = baseRun?.attempts[baseAttempt - 1] === 'gap'
  let missing
  if (movedTo && !baseRun) missing = movedReason(run, movedTo)
  else if (pending) {
    missing = `the base branch's run for its commit ${sha(base).slice(0, 7)} hasn't finished. This comment updates when it does.`
  } else if (!baseRun) {
    missing = `no run of the base branch (main) has uploaded a projections artifact for its commit ${sha(base).slice(0, 7)} yet. This comment updates when one does.`
  }
  const observed = runs.map(push => ({run: push.id, attempt: push.attempts.length, completed: !running(push)}))
  const baseFields = baseRun
    ? {run: baseRun.id, attempt: baseAttempt, seen: baseRun.artifacts?.[baseAttempt - 1], ...(profile.finishedAlways ? {finished} : {})}
    : {missing, finished, ...(pending ? {pending: true} : {}), ...(movedTo ? {moved: sha(movedTo)} : {})}
  const recorded = profile.observed && !unlisted ? {observed} : {}
  const isChanged = changed.includes(`${run.head}${base}`)
  // p failed at the head: news unless it failed at the base too (lib.mjs's projectionPlan).
  const headError = run.attempts[attempt - 1] === 'error'
  const baseError = baseRun?.attempts[baseAttempt - 1] === 'error'
  let p = {id: 'p', status: 'unchanged', notable: false}
  if (headError) p = {id: 'p', status: 'failed', notable: !baseError, message: 'p failed'}
  else if (baseError) p = {id: 'p', status: 'unavailable', notable: false}
  else if (isChanged) p = {id: 'p', status: 'changed', notable: true, counts: {added: 1, removed: 0, modified: 0}}
  // q at each side, as lib.mjs's projectionPlan reports it: missing at one side, or at neither (`absent`, in checkouts
  // whose profile says they report it; before, the head's gap alone, `not-produced`).
  let q = {id: 'q', status: 'unchanged', notable: false}
  if (headGap && baseGap && profile.absent) q = {id: 'q', status: 'absent', notable: false}
  else if (headGap) q = {id: 'q', status: 'not-produced', notable: false}
  else if (baseGap) q = {id: 'q', status: 'unavailable', notable: false}
  return {
    format: 'projections.pull-request-comparison',
    version: 0,
    repository,
    number,
    head,
    base: {revision: sha(base), ref: 'main', ...baseFields, ...recorded},
    cli: '0.12.0',
    artifactName: 'projections',
    notes: [],
    projections: baseRun ? [p, q] : [],
  }
}

/** The pull request run a comparison compares, and its artifact's attempt; undefined when compare skips it. */
function compared(state, trigger, profile) {
  let run
  const push = trigger.event === 'push' && state.pushRuns.find(value => value.id === trigger.run)
  if (!push) run = state.prRuns.find(value => value.id === trigger.run)
  else {
    // plan.mjs: the pull request's newest completed run at its head is compared, when its merge commit merges into the
    // pushed commit or (since ranks) that run was made while the branch may have been at it: after its first run, and
    // before the first run after that of a later commit.
    const completed = state.prRuns.filter(value => value.head === state.head && !running(value)).toSorted((a, b) => b.id - a.id)
    run = completed[0]
    const order = commit => Number(commit.slice(1))
    const since = profile.baseWindow
      ? Math.min(...state.pushRuns.filter(value => value.commit === push.commit).map(value => value.id))
      : push.id
    const later = state.pushRuns.filter(value => order(value.commit) > order(push.commit) && value.id > since)
    const until = profile.baseWindow ? Math.min(Infinity, ...later.map(value => value.id)) : Infinity
    // Any of them made in that window (compare takes the newest with an artifact), in checkouts that look at all.
    const candidates = profile.baseWindow ? completed : completed.slice(0, 1)
    const inWindow = candidates.some(value => value.id > since && value.id < until)
    if (push.commit !== state.tip && !(profile.planAll && inWindow)) return undefined
  }
  if (!run) return undefined
  const requested = run.id
  // resolve.mjs: the pull request's newest run at its head with an artifact, in place of the one asked for, whether or
  // not that one uploaded one (before ranks, it had to, and only a newer one took its place).
  const has = value => uploaded(value, uploading).length > 0
  if (!profile.newestRun && !has(run)) return undefined
  const [newest] = state.prRuns
    .filter(value => (profile.newestRun ? has(value) && value.head === state.head : false))
    .filter(value => profile.anyRun || value.id > run.id)
    .toSorted((a, b) => b.id - a.id)
  run = newest ?? run
  if (!has(run) || run.head !== state.head) return undefined
  // A base branch run's completion compares a run that merged into its commit, or whose pull request merges into it now.
  if (push && profile.planAll && run.base !== push.commit && state.tip !== push.commit) return undefined
  const [attempt] = uploaded(run, uploading)
  return {run, attempt, requested}
}

/** The rendered comment, without what differs between comparisons of one result: hidden lines, the run's link. */
export function normalized(body) {
  return String(body)
    .split('\n')
    .filter(line => !line.startsWith('<!-- projections:'))
    .map(line => line.replace(/ \[Comparison run\]\([^)]*\)\./u, ''))
    .map(line =>
      line.replace(/^(?:This pull request can't be compared yet|This pull request's comparison is out of date): .*$/u, 'Not compared.'),
    )
    .join('\n')
}

/**
 * A comparison's place in the order the comment shows the best of (the specification, not any checkout's code): its
 * base's age, how complete it is, its pull request run and attempt, then what it saw of its base's runs, more first;
 * higher is better. Only comparisons of the pull request's current head compete.
 */
export function rankOf(state, run, index, profile) {
  // How far its base's runs had got: each run's attempts, and whether its last finished, which only grow.
  const pushes = index.base.moved ? [] : state.pushRuns.filter(push => push.commit === run.base)
  const progress = pushes.reduce((sum, push) => sum + 2 * push.attempts.length + (running(push) ? 0 : 1), 0)
  return [
    Number(run.base.slice(1)),
    profile.completeness(index),
    run.id,
    index.head.attempt,
    index.base.moved ? 1 : 0,
    index.base.seen ?? 0,
    progress,
  ]
}

/** Whether rank `a` is below rank `b`. */
export function below(a, b) {
  const at = a.findIndex((value, position) => value !== b[position])
  return at >= 0 && a[at] < b[at]
}

/**
 * The newest of `run`'s base's artifacts a settled pull request's comparison of its `attempt` should have used: those
 * uploaded while the branch was at that base (its run's completion compares the pull request) or before the attempt
 * finished (whose own comparison uses them). 0 for none.
 */
function baseArtifactLimit(state, run, attempt) {
  const pushes = state.pushRuns.filter(push => push.commit === run.base)
  return Math.max(run.saw[attempt - 1] ?? 0, ...pushes.map(push => push.usableUpTo ?? 0))
}

/**
 * The comparison a settled pull request must show at least as good a comparison as: its newest run's newest artifact,
 * with its base's artifact when one was there before the base branch moved on or before that attempt finished (after
 * both, nothing compares them, and the comment says it's out of date). Undefined when no run at its head has finished.
 */
export function coverage(state, options) {
  const [run] = state.prRuns.filter(value => value.head === state.head && uploaded(value, uploading).length).toSorted((a, b) => b.id - a.id)
  if (!run) return undefined
  const [attempt] = uploaded(run, uploading)
  const limit = baseArtifactLimit(state, run, attempt)
  const index = comparisonIndex(state, run, attempt, {...options, baseUsable: limit > 0, baseArtifactLimit: limit})
  return {index, rank: rankOf(state, run, index, options.profile)}
}

/** The best comparison offered so far: its index. */
export const offeredIndex = state => (state.best ? indexes[state.best.index] : undefined)

/** The outcomes a run's attempt may end with. */
export const outcomes = {pr: ['full', 'gap', 'error'], push: ['full', 'cancelled']}

/**
 * The world, for exploring with `explore` from @githubnext/projections-machine/testing: `post` runs the comment step
 * (post-runner.mjs), `profile` says what the checkout's resolve.mjs writes (`finishedAlways`, `observed`),
 * `changed` lists the head and base pairs (`H1B1`) whose comparison changes a projection, and `fork` puts the pull
 * request's head in a fork, whose runs list no pull request.
 */
export function commentWorld({post, profile, changed, cancelInProgress = true, outcomes: given = outcomes, fork = false}) {
  const options = {profile, changed}
  const fresh = state => structuredClone(state)
  /** Enqueues the comparison a run's completion starts; a pull request's supersedes its earlier ones. */
  const start = (state, trigger) => {
    if (trigger.event === 'pull_request' && cancelInProgress) {
      state.comparisons = state.comparisons.filter(comparison => comparison.trigger.event !== 'pull_request')
    }
    state.comparisons.push({id: state.next++, trigger, index: null})
  }
  const machine = defineMachine()({
    states: {
      open: {
        on: {
          finish: (current, {run: id, outcome}) => {
            const state = fresh(current)
            const pr = state.prRuns.find(run => run.id === id)
            const run = pr ?? state.pushRuns.find(value => value.id === id)
            run.attempts[run.attempts.length - 1] = outcome
            run.artifacts ??= []
            run.artifacts[run.attempts.length - 1] = uploading.includes(outcome) ? state.next++ : 0
            const newestArtifact = push => Math.max(0, ...(push.artifacts ?? []))
            if (pr) {
              pr.saw[run.attempts.length - 1] = Math.max(0, ...state.pushRuns.filter(push => push.commit === pr.base).map(newestArtifact))
            } else if (run.commit === state.tip && outcome !== 'cancelled') run.usableUpTo = newestArtifact(run)
            start(state, {event: pr ? 'pull_request' : 'push', run: id, attempt: run.attempts.length})
            return state
          },
          rerun: (current, {run: id}) => {
            const state = fresh(current)
            const run = [...state.prRuns, ...state.pushRuns].find(value => value.id === id)
            run.attempts.push('running')
            state.budget.reruns--
            return state
          },
          moveBase: current => {
            const state = fresh(current)
            state.tip = `B${Number(state.tip.slice(1)) + 1}`
            state.pushRuns.push({id: state.next++, commit: state.tip, attempts: ['running']})
            state.budget.moves--
            return state
          },
          pushBaseAgain: current => {
            // Another push run of the base branch's commit (a re-push, or a run of a second trigger), whose artifact
            // may upload before or after the first run's.
            const state = fresh(current)
            state.pushRuns.push({id: state.next++, commit: state.tip, attempts: ['running']})
            state.budget.basePushes--
            return state
          },
          push: current => {
            const state = fresh(current)
            state.head = `H${Number(state.head.slice(1)) + 1}`
            state.prRuns.push({id: state.next++, head: state.head, base: state.tip, attempts: ['running'], saw: []})
            state.best = null
            state.budget.heads--
            return state
          },
          reopen: current => {
            const state = fresh(current)
            state.prRuns.push({id: state.next++, head: state.head, base: state.tip, attempts: ['running'], saw: []})
            state.budget.reopens--
            return state
          },
          resolve: (current, {comparison: id}) => {
            const state = fresh(current)
            const comparison = state.comparisons.find(value => value.id === id)
            const found = compared(state, comparison.trigger, profile)
            if (!found) state.comparisons = state.comparisons.filter(value => value !== comparison)
            else {
              const push = comparison.trigger.event === 'push' && state.pushRuns.find(run => run.id === comparison.trigger.run)
              const index = {
                ...comparisonIndex(state, found.run, found.attempt, {...options, expectedBase: push?.commit}),
                ...(profile.anyRun && found.requested !== found.run.id ? {requestedRun: found.requested} : {}),
              }
              comparison.index = internIndex(index)
              comparison.head = found.run.head
              comparison.rank = rankOf(state, found.run, index, profile)
            }
            return state
          },
          comment: (current, {comparison: id}) => {
            const state = fresh(current)
            const comparison = state.comparisons.find(value => value.id === id)
            state.comparisons = state.comparisons.filter(value => value !== comparison)
            const api = apiState(state, fork)
            const triggering = api.runs.find(run => run.id === comparison.trigger.run)
            const result = post.run({index: indexes[comparison.index], event: {workflow_run: triggering}, runId: comparison.id, api})
            if (result.error) state.failure = result.error
            if (result.comments.length > 1) state.failure = `${result.comments.length} comments`
            state.comment = intern(result.comments[0]?.body ?? null)
            // The comparison was offered: the comment must show the best one offered for the current head. One that waits
            // for a base the branch has moved on from is offered as out of date, in checkouts that say so.
            let offered = {index: comparison.index, rank: comparison.rank}
            const index = indexes[comparison.index]
            const run = state.prRuns.find(value => value.id === index.head.run)
            if (profile.upgradeMoved && index.base.missing && !index.base.moved && state.tip !== run.base) {
              const upgraded = {...index, base: {...index.base, missing: movedReason(run, state.tip), moved: sha(state.tip)}}
              offered = {index: internIndex(upgraded), rank: rankOf(state, run, upgraded, profile)}
            }
            if (comparison.head === state.head && (!state.best || below(state.best.rank, offered.rank))) state.best = offered
            return state
          },
        },
      },
    },
  })
  return {machine, events: state => events(state, given)}
}

/** Every event that can happen next in `state`. */
function events(state, given) {
  const list = []
  for (const run of state.prRuns) {
    if (running(run)) list.push(...given.pr.map(outcome => ({type: 'finish', run: run.id, outcome})))
    else if (state.budget.reruns > 0 && run.attempts.length < 2) list.push({type: 'rerun', run: run.id})
  }
  for (const run of state.pushRuns) {
    if (running(run)) list.push(...given.push.map(outcome => ({type: 'finish', run: run.id, outcome})))
    else if (state.budget.reruns > 0 && run.attempts.length < 2) list.push({type: 'rerun', run: run.id})
  }
  if (state.budget.moves > 0) list.push({type: 'moveBase'})
  if (state.budget.basePushes > 0) list.push({type: 'pushBaseAgain'})
  if (state.budget.heads > 0) list.push({type: 'push'})
  if (state.budget.reopens > 0) list.push({type: 'reopen'})
  for (const comparison of state.comparisons) {
    list.push({type: comparison.index === null ? 'resolve' : 'comment', comparison: comparison.id})
  }
  return list
}

/** Whether everything has settled: no run going and no comparison left to resolve or comment. */
export const settled = state => !state.comparisons.length && ![...state.prRuns, ...state.pushRuns].some(running)

/** The world before anything happens: the pull request's first run and its base commit's push run, both going. */
export function initialWorld({budget, baseDone = false}) {
  return {
    kind: 'open',
    head: 'H1',
    tip: 'B1',
    next: 102,
    prRuns: [{id: 101, head: 'H1', base: 'B1', attempts: ['running'], saw: []}],
    pushRuns: [
      baseDone
        ? {id: 100, commit: 'B1', attempts: ['full'], artifacts: [1], usableUpTo: 1}
        : {id: 100, commit: 'B1', attempts: ['running']},
    ],
    comparisons: [],
    comment: null,
    best: null,
    budget: {reruns: 0, moves: 0, heads: 0, reopens: 0, basePushes: 0, ...budget},
  }
}

/** A path as events, one per line, for the catalogue. */
export function describePath(path) {
  return path.steps.map(({event}) => {
    const fields = Object.entries(event)
      .filter(([name]) => name !== 'type')
      .map(([name, value]) => `${name}=${value}`)
    return `${event.type}${fields.length ? ` ${fields.join(' ')}` : ''}`
  })
}
