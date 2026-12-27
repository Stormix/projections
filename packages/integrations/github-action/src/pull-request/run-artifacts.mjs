// A run's artifacts, for the compare command (resolve.mjs): whether a pull request run's can be compared, and, through
// GitHub's API, a run's newest artifact of the projections' name, a pull request's newest run with one, and the base's
// candidate runs in the one order they are tried in. No dependencies.
import {headRunPages, manifestProblem} from './lib.mjs'
import {newestUploadFirst, stackedRuns} from './workflow-runs.mjs'

/**
 * Why pull request run `head`'s artifact, downloaded as `manifest` (undefined when it uploaded none), can't be compared:
 * `{problem, level}` for the compare command to skip with, or none when it can.
 */
export function headProblem(manifest, head, {repository, artifactName}) {
  if (!manifest) return {problem: `run ${head.id} uploaded no ${artifactName} artifact`, level: 'notice'}
  const problem =
    manifestProblem(manifest, {kind: 'pull-request', repository, run: head.id, head: head.head_sha}) ?? attemptProblem(manifest, head)
  if (problem) return {problem: `run ${head.id}'s ${artifactName} artifact can't be compared: ${problem}`, level: 'warning'}
  return {}
}

/**
 * Why pull request run `head`'s artifact can't be the head of pull request `number`'s comparison: headProblem, or it is
 * another pull request's. `{problem, level}`, or none when it can.
 */
export function headRefusal(manifest, head, {repository, artifactName, number}) {
  const found = headProblem(manifest, head, {repository, artifactName})
  if (found.problem || manifest.subject.number === number) return found
  return {problem: `run ${head.id}'s ${artifactName} artifact is of another pull request`, level: 'warning'}
}

/**
 * The head pull request `number`'s comparison compares: of its runs with an artifact (`candidates`, newest first; the
 * run it was asked for, `requested`, when there are none), the newest whose artifact can be compared (`check`), naming
 * the newer ones refused (`refused`, their runs) so the comment command waits on no comparison of them. `triggered` is
 * the requested run's manifest, when it uploaded one that can be; `download` downloads a run's artifact as the head,
 * and `warning` makes a warning annotation. `{head, manifest, refused, log}` (`log` says which it compares), or
 * `{problem, level, refused}` when none can be.
 */
export async function chooseHead({candidates, requested, triggered, download, check, warning, number}) {
  const refused = []
  let first
  for (const candidate of candidates.length ? candidates : [requested]) {
    // The requested run's artifact was downloaded and checked already, unless another was downloaded over it since,
    // when it is downloaded and checked again (a re-run of it may have replaced it meanwhile).
    const reuse = candidate.id === requested.id && triggered && !refused.length
    const manifest = reuse ? triggered : await download(candidate)
    const found = reuse ? {} : check(manifest, candidate)
    if (!found.problem) {
      const switched = `Run ${candidate.id} is pull request #${number}'s newest at its head: comparing it rather than run ${requested.id}.`
      const log = first ? warning(`${first.problem}: comparing run ${candidate.id} instead`) : switched
      return {head: candidate, manifest, refused, log: candidate.id === requested.id && !first ? '' : log}
    }
    refused.push(candidate.id)
    first ??= found
  }
  return {...first, refused}
}

/**
 * Why the attempt artifact `manifest` says uploaded it can't be run `head`'s: the rank orders comparisons by it, so it
 * must be one the run has had (an earlier one's artifact is kept while a re-run goes). Undefined when it can, or says
 * none.
 */
function attemptProblem(manifest, head) {
  const attempt = manifest.run?.attempt
  if (attempt === undefined) return undefined
  const attempts = head.run_attempt ?? 1
  if (Number.isSafeInteger(attempt) && attempt >= 1 && attempt <= attempts) return undefined
  return `it says attempt ${attempt} uploaded it, and the run has had ${attempts}`
}

/**
 * The artifact lookups of `client` (github.mjs) for artifacts named `artifactName`.
 * @param {{list: (route: string, options?: any) => Promise<any[]>}} client
 * @param {string} artifactName
 */
export function runArtifacts(client, artifactName) {
  /** Run `id`'s newest artifact, or undefined when it uploaded none. */
  async function newest(id) {
    const artifacts = await client.list(`/actions/runs/${id}/artifacts?name=${encodeURIComponent(artifactName)}`, {key: 'artifacts'})
    return artifacts.filter(value => value.name === artifactName && !value.expired).toSorted((a, b) => b.id - a.id)[0]
  }

  /**
   * Pull request `number`'s runs of `from`'s workflow and branch at `head` with an artifact (a run being re-run keeps
   * its earlier attempt's), newest first, up to `limit` of them: runs finish in any order, and a pull request run's
   * completion supersedes the comparisons of the runs before it (the caller's concurrency group cancels them), so
   * whichever run's completion is compared compares the newest that can be.
   */
  async function runsWithArtifacts(from, head, number, limit) {
    const runs = await client.list(`/actions/workflows/${from.workflow_id}/runs?head_sha=${head}&event=pull_request`, {
      key: 'workflow_runs',
      limit: headRunPages,
    })
    const own = {
      revision: head,
      branch: from.head_branch,
      repository: from.head_repository?.full_name,
      workflowId: from.workflow_id,
      number,
    }
    const found = []
    for (const value of stackedRuns(runs, own)) {
      if (found.length === limit) break
      if (await newest(value.id)) found.push(value)
    }
    return found
  }

  /** `runs` that uploaded an artifact, each with its newest one's ID (`artifact`), newest upload first (the one order). */
  async function inUploadOrder(runs) {
    const withArtifacts = []
    for (const value of runs) {
      const artifact = await newest(value.id)
      if (artifact) withArtifacts.push({...value, artifact: artifact.id})
    }
    return withArtifacts.toSorted(newestUploadFirst)
  }

  return {newest, runsWithArtifacts, inUploadOrder}
}
