// Which workflow runs a comparison considers, from GitHub's list of them: the base branch's push runs that may have
// projected the base commit, a pull request's own runs, and what a comparison records of the base's runs. No
// dependencies.

/**
 * The runs that may have projected the base commit: push runs of `revision` on the base branch in this repository
 * (never a fork's), the pull request's own workflow first, then the newest. The compare command tries them in the one
 * order, newest upload first (newestUploadFirst), so this order only breaks ties. A run being re-run keeps the
 * artifact its earlier attempt uploaded, so one that hasn't finished counts too: a comparison never sees less of the
 * base than an earlier one did.
 */
export function baseRuns(runs, {revision, branch, repository, workflowId}) {
  return runs
    .filter(
      run =>
        run.event === 'push' && run.head_sha === revision && run.head_branch === branch && run.head_repository?.full_name === repository,
    )
    .toSorted((a, b) => Number(b.workflow_id === workflowId) - Number(a.workflow_id === workflowId) || b.id - a.id)
}

/**
 * Whether `run` is pull request `number`'s as far as its own list says: it lists that pull request alone, or none (a
 * fork's run lists none). One that lists two is ambiguous, and runPullRequest refuses it.
 */
export const listsOnly = (run, number) => (run.pull_requests ?? []).every(value => value.number === number)

/**
 * Pull request `number`'s runs of `workflowId` at `revision` of its head branch (`branch` in `repository`), newest
 * first: pull_request runs that list `number` alone, when they list any pull request (listsOnly). In a stack, where the base branch is the
 * head of the pull request below, those that may have projected the base commit (from this repository: never a
 * fork's); whether one projected the base commit's files is for its merge commit's tree to say.
 */
export function stackedRuns(runs, {revision, branch, repository, workflowId, number}) {
  return runs
    .filter(
      run =>
        run.event === 'pull_request' &&
        run.head_sha === revision &&
        run.head_branch === branch &&
        run.head_repository?.full_name === repository &&
        run.workflow_id === workflowId &&
        listsOnly(run, number),
    )
    .toSorted((a, b) => b.id - a.id)
}

/**
 * The base branch's push runs of `revision` in this repository's workflow `workflowId` as a comparison saw them, for
 * the comment command (ranking.mjs): each run, its latest attempt, and whether that attempt had finished.
 */
export function observedRuns(runs, {revision, branch, repository, workflowId}) {
  return runs
    .filter(
      run =>
        run.event === 'push' &&
        run.workflow_id === workflowId &&
        run.head_branch === branch &&
        run.head_sha === revision &&
        run.head_repository?.full_name === repository,
    )
    .map(run => ({run: run.id, attempt: run.run_attempt ?? 1, completed: run.status === 'completed'}))
}

/**
 * The newest of the artifacts `downloaded` (artifact IDs by run ID) from the runs `which` picks, the newest base artifact
 * a comparison looked at, used or not: the comment command leaves the comparison to one that sees a newer one
 * (ranking.mjs). Undefined for none.
 * @param {Map<number, number>} downloaded
 * @param {(run: number) => boolean} which
 */
export function newestOf(downloaded, which) {
  const ids = [...downloaded].filter(([run]) => which(run)).map(([, artifact]) => artifact)
  return ids.length ? Math.max(...ids) : undefined
}

/**
 * Whether artifact `id` was uploaded after artifact `than` (undefined: none): GitHub numbers artifacts as they are
 * uploaded, whichever run or attempt uploads them.
 * @param {number} id
 * @param {number | undefined} than
 */
export const uploadedAfter = (id, than) => id > (than ?? 0)

/**
 * The one order the base's candidate runs are tried in, each with its newest artifact's ID (`artifact`): newest upload
 * first, whichever run uploaded it. The compare command takes the first that is the base's, so the newest base artifact
 * it looked at (`base.seen`) is the newest there was; the comment command defers only to one uploaded after it
 * (ranking.mjs's newerInput), whose run's completion compares the pull request again and looks at it first.
 * @param {{artifact: number}} a
 * @param {{artifact: number}} b
 */
export const newestUploadFirst = (a, b) => b.artifact - a.artifact
