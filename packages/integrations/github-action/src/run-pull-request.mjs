// Which pull request a workflow run ran for, from GitHub's own records rather than an artifact's say-so: the one the
// publish, compare and comment commands bind a pull request number taken from an artifact to. No dependencies.

/**
 * The pull request `number` (from an artifact) as GitHub has it, when it is the one pull request GitHub associates
 * with `run` (a workflow run, as the API or a workflow_run event gives it): the run's own `pull_requests`, or, for a
 * run from a fork, where that list is empty, the open pull requests from its head repository and branch. Its head
 * repository must be the run's. `{problem}` says why not; anything ambiguous is a problem. The pull request may have
 * moved on from the run's head commit since: callers compare `pull.head.sha` with `run.head_sha` themselves.
 * `request` answers an API route relative to the repository with its JSON (listing open pull requests needs
 * pull-requests: read).
 * @param {(route: string) => Promise<any>} request
 * @param {any} run
 * @param {number} number
 * @returns {Promise<{pull?: any, problem?: string}>}
 */
export async function runPullRequest(request, run, number) {
  const numbers = await associatedPullRequests(request, run)
  if (numbers.length !== 1) return {problem: `run ${run?.id} is associated with ${numbers.length} pull requests, not one`}
  if (numbers[0] !== number) return {problem: `pull request #${number} isn't the one run ${run?.id} ran for`}
  const pull = await request(`/pulls/${number}`)
  if (pull.head?.repo?.full_name !== run?.head_repository?.full_name) {
    return {problem: `pull request #${number}'s head isn't the repository run ${run?.id} ran for`}
  }
  return {pull}
}

/**
 * The numbers of the pull requests GitHub associates with `run`: the run's own `pull_requests`, or, for a run from a
 * fork, where that list is empty, the open pull requests from its head repository and branch.
 * @param {(route: string) => Promise<any>} request
 * @param {any} run
 * @returns {Promise<number[]>}
 */
export async function associatedPullRequests(request, run) {
  const repository = run?.head_repository
  const listed = run?.pull_requests?.length
    ? run.pull_requests
    : (
        await request(
          `/pulls?state=open&per_page=100&head=${encodeURIComponent(`${String(repository?.full_name).split('/')[0]}:${run?.head_branch}`)}`,
        )
      ).filter(pull => pull.head?.repo?.full_name === repository?.full_name)
  return [...new Set(listed.map(pull => pull.number))]
}

/**
 * The pull request run a comparison of pull request `number` compared (`id`, from its index), on a workflow_run `event`:
 * the triggering run when it is that run, else as GitHub's API has it. A pull request run that triggered the comparison
 * of another run must be `repository`'s own (its completion also compares the pull requests stacked on it, whose base
 * branch is its head), or one GitHub associates with pull request `number` alone: compare takes the pull request's
 * newest run in place of the one whose completion triggered it. A fork's run never triggers the comparison of another
 * pull request's run, and a fork's branch doesn't say which pull request a run is of (it can target two bases, or be
 * reused for another), so the triggering run must resolve to `number` alone; callers bind the compared run to `number`
 * and its head (runPullRequest). `{problem}` says why the comparison isn't of a run this event compares, and
 * `{unreadable}` why the run couldn't be read to tell (the token lacks actions: read).
 * @param {(route: string) => Promise<any>} request
 * @param {any} event
 * @param {number} id
 * @param {string} repository
 * @param {number} number
 * @returns {Promise<{run?: any, problem?: string, unreadable?: string}>}
 */
export async function comparedRun(request, event, id, repository, number) {
  const triggering = event?.workflow_run?.event === 'pull_request' ? event.workflow_run : undefined
  if (triggering?.id === id) return {run: triggering}
  let run
  try {
    run = await request(`/actions/runs/${id}`)
  } catch (error) {
    // A token without actions: read can't read it: that run's own completion compares it, as the triggering run.
    const unreadable = `run ${id} can't be read (the token needs actions: read): its own completion compares it`
    if ([403, 404].includes(error.status)) return {unreadable}
    throw error
  }
  if (!triggering || triggering.head_repository?.full_name === repository) return {run}
  const triggered = await associatedPullRequests(request, triggering)
  if (run?.event !== 'pull_request' || triggered.length !== 1 || triggered[0] !== number) {
    return {problem: 'it is not of the run that triggered this one'}
  }
  return {run}
}
