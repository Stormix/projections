// The pull request workflow's plan (.github/workflows/pull-request.yml): which pull request runs to compare, from the
// workflow_run event and GitHub's API alone. It reads no artifact and checks nothing out.
//
// - A pull request's run completed: compare that run.
// - A push run of a base branch completed: the comparisons waiting on its artifact can now be made. Compare, for each
//   open pull request into that branch, its newest completed pull_request run of the same workflow at its current head
//   (a pull request that has moved on is left to its newer run), when a completed run at its head was made while the
//   branch may have been at the pushed commit: after the commit's first run (run IDs grow as runs are made, and the
//   branch was at the commit when each of its runs was made; a later push run of it, a re-push say, may start after the
//   pull request's), and before the branch's first run at a commit that came after it: those wait on its artifact.
//   Then, up to the cap in all, compare each whose merge commit, as GitHub has it, merges into the pushed commit, which
//   says it's out of date. compare's expected-base decides, from
//   the base the run's own merge commit merged into: it never compares with another ancestor. Neither reads the
//   base.sha GitHub lists with a pull request or a run: GitHub moves it only when the pull request is updated, not when
//   the base branch moves and the merge commit is remade, so it can name an older commit.
// - A pull request's run from this repository completed, and no push run of its head branch at that commit is still
//   going, whose completion would compare them: in a
//   stack, the pull requests into its head branch may be waiting on its artifact (compare takes it as their base only
//   when it projected exactly that commit's files). Compare that run, and those pull requests as a push run's
//   completion would, each with that commit as its expected base. A fork's run compares only itself.
import {appendFileSync, readFileSync} from 'node:fs'
import {gitHub, pageSize} from '../github.mjs'
import {commitSha} from '../lib.mjs'
import {annotation, baseRunPages, branchRunPages, headRunPages, maxFanOut, mergeParents, openPullPages, runLagMs} from './lib.mjs'
import {listsOnly} from './workflow-runs.mjs'

const environment = process.env
const output = (name, value) => {
  if (environment.GITHUB_OUTPUT) appendFileSync(environment.GITHUB_OUTPUT, `${name}=${value}\n`)
}
const repository = environment.GITHUB_REPOSITORY ?? ''
// Testing the plan: another event and a stand-in for GitHub's API.
const event = JSON.parse(readFileSync(environment.PROJECTIONS_TEST_EVENT_PATH || environment.GITHUB_EVENT_PATH || '', 'utf8'))
const client = gitHub({api: environment.PROJECTIONS_TEST_API_URL || environment.GITHUB_API_URL, repository, token: environment.GH_TOKEN})
let triggering = event.workflow_run
if (!triggering) throw new Error('The pull request workflow plans on workflow_run events')
if (triggering.repository?.full_name !== repository) throw new Error(`Run ${triggering.id} isn't ${repository}'s`)

/**
 * Plans `runs` ({run, number, base}) to compare, each only if its merge commit merges into its own `base`, else into
 * `base`, when there is one.
 */
function plan(runs, base = '') {
  output('runs', JSON.stringify(runs))
  output('expected-base', base)
  output('count', runs.length)
  console.log(runs.length ? `Comparing ${runs.map(({run}) => `run ${run}`).join(', ')}` : 'Nothing to compare')
  process.exit(0)
}

const own = triggering.head_repository?.full_name === repository
if (triggering.event === 'pull_request' && !own) plan([{run: triggering.id}])
if (!['push', 'pull_request'].includes(triggering.event) || !own) plan([])

const branch = triggering.head_branch
let base = triggering.head_sha
const pulls = await client.list(`/pulls?state=open&base=${encodeURIComponent(branch)}&sort=updated&direction=desc`, {
  limit: openPullPages,
})

/** Whether `pull`'s merge commit, as GitHub has it now, merges its head into `commit`. */
async function mergesInto(pull, commit) {
  if (!commitSha.test(pull.merge_commit_sha ?? '')) return false
  try {
    return mergeParents(await client.request(`/commits/${pull.merge_commit_sha}`), pull.head?.sha) === commit
  } catch (error) {
    // GitHub no longer has it: the pull request moved on since it was listed, and its newer run compares it.
    if ([404, 422].includes(error.status)) return false
    throw error
  }
}

/**
 * This workflow's runs of the branch from this repository, by event (`kind`) and query, up to `pages` of them, and
 * whether that is all GitHub has (`complete`).
 */
async function branchRuns(kind, query, pages = baseRunPages) {
  const listed = await client.list(`/actions/workflows/${triggering.workflow_id}/runs?${query}&event=${kind}`, {
    key: 'workflow_runs',
    limit: pages,
  })
  const runs = listed.filter(
    run =>
      run.event === kind &&
      run.workflow_id === triggering.workflow_id &&
      run.head_branch === branch &&
      run.head_repository?.full_name === repository,
  )
  return {runs, complete: listed.length < pages * pageSize}
}

/** This workflow's runs of the branch at this commit, by `kind`: each was made while the branch was at the commit. */
let atCommit = {}
const commitRuns = kind => {
  atCommit[kind] ??= branchRuns(kind, `head_sha=${base}`).then(({runs}) => runs.filter(run => run.head_sha === base))
  return atCommit[kind]
}

/**
 * Whether a push run of this workflow is still projecting the branch at this commit: its completion compares what waits
 * on it. One that has completed already compared them, and may have uploaded no artifact, so it defers nothing.
 */
const pushRun = async () => (await commitRuns('push')).some(run => run.status !== 'completed')

/** Whether the branch's commit `other` came after this one: ahead of it, or diverged from it (a force-push). */
async function cameAfter(other) {
  try {
    const {status} = await client.request(`/compare/${base}...${other}?per_page=1`)
    return status === 'ahead' || status === 'diverged'
  } catch (error) {
    // GitHub no longer has it: nothing says when the branch moved on.
    if ([404, 422].includes(error.status)) return false
    throw error
  }
}

/**
 * When the branch may have been at this commit, as run IDs: after its first run here (the triggering one, or an
 * earlier push or pull request run of it: in a stack, the pull request below's), and before its first run after that
 * at a commit that came after this one, which the branch had moved on to (Infinity when GitHub lists none; a late run
 * of an older commit says nothing). A pull request run made in between may have merged into the commit; one made after
 * can't have, so it takes no place in the plan.
 */
async function baseWindow() {
  const commit = base
  const here = [...(await commitRuns('push')), ...(await commitRuns('pull_request'))]
  const since = Math.min(triggering.id, ...here.map(run => run.id))
  // When the first run was made (NaN when GitHub doesn't say), and the branch's runs since, back to it.
  const createdAt = [triggering, ...here].find(run => run.id === since)?.created_at
  const opened = Date.parse(createdAt)
  const sinceOpened = Number.isNaN(opened) ? '' : `&created=${encodeURIComponent(`>=${createdAt}`)}`
  const later = []
  for (const kind of ['push', 'pull_request']) {
    const {runs, complete} = await branchRuns(kind, `branch=${encodeURIComponent(branch)}${sinceOpened}`, branchRunPages)
    // More than it reads: the first of them, which says when the branch moved on, may be missing, and a window that
    // ends too late would let runs on newer bases take waiting places. None waits, then: only the pull requests that
    // merge into the commit now are compared.
    if (!complete) return {since, until: since, opened}
    later.push(...runs.filter(run => run.head_sha !== commit && run.id > since))
  }
  const checked = new Map()
  for (const run of later.toSorted((a, b) => a.id - b.id)) {
    if (!checked.has(run.head_sha)) checked.set(run.head_sha, await cameAfter(run.head_sha))
    if (checked.get(run.head_sha)) return {since, until: run.id, opened}
  }
  return {since, until: Infinity, opened}
}

/**
 * The open pull requests into the branch to compare with `base`, up to maxFanOut, each with its newest completed run at
 * its head (compare takes its newest with an artifact): first each with a run there made while the branch may have been
 * at `base` (baseWindow), whose comparison defers to that artifact's; then each whose merge commit merges into `base`
 * now, which compare says is out of date.
 */
async function waiting() {
  const workflowId = triggering.workflow_id
  const waits = []
  const outOfDate = []
  const {since, until, opened} = pulls.length ? await baseWindow() : {since: triggering.id, until: Infinity, opened: Number.NaN}
  // Listed most recently updated first: one updated long before the window opened has no run in it, nor has any after.
  const updatedSince = pull => !(Date.parse(pull.updated_at) < opened - runLagMs)
  let capped = false
  for (const pull of pulls) {
    const full = waits.length + outOfDate.length >= maxFanOut
    if (waits.length === maxFanOut || (full && !updatedSince(pull))) {
      capped = true
      break
    }
    const head = pull.head?.sha
    // This workflow's runs alone, so others' can't crowd them out of the page.
    const runs = await client.list(
      `/actions/workflows/${triggering.workflow_id}/runs?head_sha=${head}&event=pull_request&status=completed`,
      {
        key: 'workflow_runs',
        // As many as compare looks through for its newest with an artifact (run-artifacts.mjs).
        limit: headRunPages,
      },
    )
    // This pull request's: its head repository and branch, and its number alone where the run lists its pull requests
    // (a run from a fork lists none), so two pull requests at one commit never share a run.
    const completed = runs
      .filter(
        run =>
          run.workflow_id === workflowId &&
          run.event === 'pull_request' &&
          run.status === 'completed' &&
          run.head_sha === head &&
          run.head_branch === pull.head?.ref &&
          run.head_repository?.full_name === pull.head?.repo?.full_name &&
          listsOnly(run, pull.number),
      )
      .toSorted((a, b) => b.id - a.id)
    // No completed run at its head: that run compares when it completes. Compare takes the newest with an artifact,
    // which may be any of them (a newer one may have failed before it uploaded), so one made in the window may wait on
    // this run. The rest, from forks too, take a place only when the pull request merges into the pushed commit now.
    const [newest] = completed
    if (!newest) continue
    if (completed.some(run => run.id > since && run.id < until)) waits.push({run: newest.id, number: pull.number})
    else if (full) capped = true
    else if (await mergesInto(pull, base)) outOfDate.push({run: newest.id, number: pull.number})
  }
  const planned = [...waits, ...outOfDate].slice(0, maxFanOut)
  if (capped || planned.length < waits.length + outOfDate.length) {
    console.log(
      annotation(
        'notice',
        'Projections pull request comparison',
        `Comparing ${planned.length} of ${pulls.length} open pull requests into ${branch}, those waiting on this commit's projections first; the rest compare on their next run.`,
      ),
    )
  }
  return planned
}

if (triggering.event === 'push') plan(await waiting(), base)
// A pull request's run: with no pull request into its head branch, or a push run of that branch at its commit still
// going, whose completion compares them, it compares only itself.
if (!pulls.length) plan([{run: triggering.id}])

/**
 * The pull request run's newer completed run at its pull request's head now, when the pull request has moved on from
 * the triggering run's commit: in the caller's concurrency group, this older run's completion cancelled that run's
 * comparison, which compared the pull requests stacked on the newer commit too.
 */
async function newerCompleted() {
  const owner = repository.split('/')[0]
  const open = await client.list(`/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`, {limit: 1})
  const lower = open.find(value => value.head?.ref === branch && value.head?.repo?.full_name === repository)
  const head = lower?.head?.sha
  if (!head || head === triggering.head_sha) return undefined
  const {runs} = await branchRuns('pull_request', `head_sha=${head}&status=completed`)
  return runs
    .filter(run => run.head_sha === head && run.status === 'completed' && run.id > triggering.id)
    .toSorted((a, b) => b.id - a.id)[0]
}

/** The pull requests stacked on `base` that wait on it, each with `base` as its expected base; none while a push run of the branch at it is going, whose completion compares them. */
const stacked = async () => ((await pushRun()) ? [] : (await waiting()).map(entry => ({...entry, base})))

const planned = [{run: triggering.id}, ...(await stacked())]
const newer = await newerCompleted()
if (newer) {
  triggering = newer
  base = newer.head_sha
  atCommit = {}
  planned.push(...(await stacked()))
}
// A run planned with both commits is planned once, with either as its base: each comparison's artifact is named after
// its run, and compare takes whichever its merge commit merged into.
const byRun = new Map()
for (const entry of planned) {
  const known = byRun.get(entry.run)
  byRun.set(entry.run, known ? {...known, base: `${known.base} ${entry.base}`} : entry)
}
plan([...byRun.values()])
