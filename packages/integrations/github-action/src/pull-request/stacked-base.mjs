// The compare command's base in a stack (resolve.mjs): where the base branch is the head of another open pull request,
// whose runs are pull_request runs, never push runs, that pull request's run stands in for the base branch's push run,
// but only when it projected exactly the base commit's files. No dependencies.
import {readFileSync} from 'node:fs'
import path from 'node:path'
import {sha256} from '../lib.mjs'
import {runPullRequest} from '../run-pull-request.mjs'
import {runArtifacts} from './run-artifacts.mjs'
import {baseRunPages, manifestProblem, savedDocumentPath, stackedRuns} from './lib.mjs'

/**
 * A commit's tree, as GitHub's Git database has it, or undefined when GitHub doesn't have the commit or the token can't
 * read it (it needs contents: read).
 */
async function treeOf(client, commit) {
  try {
    return (await client.request(`/git/commits/${commit}`)).tree?.sha
  } catch (error) {
    if ([403, 404, 422].includes(error.status)) return undefined
    throw error
  }
}

/**
 * Whether a saved extraction from the pull request below's run is what a push run of the base commit would have
 * extracted, as its own provenance shows: a built-in extractor whose determinism is `pure` (it reads only the
 * revision's files, through the extractor SDK, and runs no tool or repository code: the catalog downgrades any built-in
 * that needs trust to `environmental`), that examined exactly the base commit's `tree`, with no build outputs, prepare
 * steps or granted environment variables. Those are what a job's earlier steps, and the event that ran it (its ref,
 * commit, payload, secrets and caches), can make differ between a pull_request run and a push run of the same files;
 * an extractor never sees the event's variables, the token or secrets unless its definition grants them.
 */
export function eventIndependent(document, tree) {
  const provenance = document?.provenance
  const execution = provenance?.execution
  return (
    typeof provenance?.definition?.extractor === 'string' &&
    execution?.determinism === 'pure' &&
    execution.fidelity === 'exact' &&
    typeof tree === 'string' &&
    execution.tree === tree &&
    !execution.buildOutputs?.length &&
    !execution.prepared?.length &&
    !provenance.definition.execution?.environment?.length
  )
}

/**
 * The extracted projections in the downloaded base artifact (`directory`, its `manifest`) whose extraction isn't
 * eventIndependent, or whose saved document can't be read as the manifest lists it: their IDs, sorted.
 */
export function withheldProjections(directory, manifest, tree) {
  const independent = entry => {
    if (typeof entry.path !== 'string' || !savedDocumentPath.test(entry.path)) return false
    try {
      const bytes = readFileSync(path.join(directory, ...entry.path.split('/')))
      return sha256(bytes) === entry.sha256 && eventIndependent(JSON.parse(bytes.toString('utf8')), tree)
    } catch {
      return false
    }
  }
  return manifest.projections
    .filter(entry => entry?.status === 'extracted' && !independent(entry))
    .map(entry => entry.id)
    .toSorted()
}

/**
 * The base artifact of a stacked pull request, whose base branch (`branch`, at the commit `base`) is the head of the
 * pull request below. That pull request's run projected the base commit's files exactly when the merge commit it
 * projected has the base commit's tree (that pull request is up to date with its own base): its artifact is then the
 * base's. The pull request below must be the one open pull request from the base branch in `repository`, and its run
 * that repository's, bound to it as every compared run is: a fork's run, whose artifact anyone could have written, is
 * never a base, and anything ambiguous is refused.
 *
 * `lower` is the pull request below's number, when there is one (no open pull request in `repository` with the base
 * branch as its head leaves everything else out but an empty `finished`), `run` and `manifest` the run whose artifact
 * (downloaded into `directory` by `download`) is the base's (the newest upload that compares every projection, else the
 * newest that compares some), `withheld` the projections whose base extraction from it
 * isn't compared (withheldProjections), `pending` says one of its runs hasn't finished, `finished` lists those that
 * had, `observed` each with its attempt and whether it had finished, and `reason` says why none is the base.
 * @param {{client: any, download: (id: number, directory: string) => Promise<any>, directory: string, repository: string,
 *   artifactName: string, run: any, branch: string, base: string}} context
 * @returns {Promise<{lower?: number, run?: number, manifest?: any, withheld?: string[], pending?: boolean, finished: number[],
 *   observed: {run: number, attempt: number, completed: boolean}[], reason?: string}>}
 */
export async function stackedBase({client, download, directory, repository, artifactName, run, branch, base}) {
  const short = base.slice(0, 7)
  const owner = repository.split('/')[0]
  const open = await client.list(`/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`, {limit: 1})
  const lowers = open.filter(value => value.head?.ref === branch && value.head?.repo?.full_name === repository)
  if (lowers.length === 0) return {finished: [], observed: []}
  if (lowers.length > 1) {
    const numbers = lowers.map(value => `#${value.number}`).join(', ')
    return {
      finished: [],
      observed: [],
      reason:
        `the base branch (${branch}) is the head of ${lowers.length} open pull requests (${numbers}), so none of their runs ` +
        `is taken as its commit ${short}'s. This comment updates when a push run of ${branch} uploads a ${artifactName} ` +
        'artifact for it.',
    }
  }
  const [{number: lower, base: lowerBase}] = lowers
  const runs = await client.list(`/actions/workflows/${run.workflow_id}/runs?head_sha=${base}&event=pull_request`, {
    key: 'workflow_runs',
    limit: baseRunPages,
  })
  const candidates = stackedRuns(runs, {revision: base, branch, repository, workflowId: run.workflow_id, number: lower})
  const completed = candidates.filter(value => value.status === 'completed')
  const result = {
    lower,
    finished: completed.map(value => value.id),
    observed: candidates.map(value => ({run: value.id, attempt: value.run_attempt ?? 1, completed: value.status === 'completed'})),
    pending: completed.length < candidates.length,
  }
  let outdated
  let expected
  let partial
  /**
   * Run `candidate`'s artifact, downloaded into `directory`, when it is the base's: its manifest and the projections it
   * withholds; or that its merge commit had other files (`outdated`); or undefined.
   */
  async function usable(candidate) {
    const manifest = await download(candidate.id, directory)
    if (!manifest || manifestProblem(manifest, {kind: 'pull-request', repository, run: candidate.id, head: base})) return undefined
    if (manifest.subject.number !== lower || (await runPullRequest(client.request, candidate, lower)).problem) return undefined
    // An unknown tree (GitHub no longer has the merge commit, or the token can't read it) proves nothing either way.
    expected ??= await treeOf(client, base)
    const merged = await treeOf(client, manifest.subject.revision)
    if (merged === undefined || expected === undefined) return undefined
    if (merged !== expected) return {outdated: {run: candidate.id, revision: manifest.subject.revision}}
    return {manifest, withheld: withheldProjections(directory, manifest, expected)}
  }
  // A run being re-run keeps its earlier attempt's artifact until the re-run uploads its own, so one that hasn't
  // finished counts too, as a push run does.
  for (const candidate of await runArtifacts(client, artifactName).inUploadOrder(candidates)) {
    const found = await usable(candidate)
    if (found?.manifest && !found.withheld.length) return {...result, run: candidate.id, ...found}
    if (found?.manifest) partial ??= candidate
    outdated ??= found?.outdated
  }
  // None compares every projection: the newest that compares some. A complete one comes first, whichever uploaded last,
  // so a comparison made later, which sees every artifact an earlier one saw, is never less complete (ranking.mjs ranks
  // completeness first, and a comparison defers to a newer artifact's). It is downloaded and checked again: a re-run may
  // have replaced its artifact meanwhile.
  const again = partial && (await usable(partial))
  if (again?.manifest) return {...result, run: partial.id, ...again}
  const described = `pull request #${lower} below it, whose head is the base branch (${branch}),`
  if (outdated) {
    const trunk = lowerBase?.ref ?? 'its base'
    return {
      ...result,
      reason:
        `${described} isn't up to date with ${trunk}: its run ${outdated.run} projected the merge commit ` +
        `${outdated.revision.slice(0, 7)}, whose files aren't those of ${branch}'s commit ${short}, so its artifact isn't ` +
        `the base's. Rebase the stack onto ${trunk} (or update #${lower} with it), then push to this pull request or ` +
        're-run its workflow to compare it.',
    }
  }
  if (result.pending) {
    return {...result, reason: `the run of ${described} hasn't finished for its commit ${short}. This comment updates when it does.`}
  }
  return {
    ...result,
    reason:
      `no run of the base branch (${branch}), nor of pull request #${lower} whose head it is, has uploaded a ` +
      `${artifactName} artifact for its commit ${short} yet. This comment updates when one does.`,
  }
}

/** The comparison's note when the pull request below's run supplied the base: which projections it doesn't compare. */
export function stackedNote({lower, withheld}) {
  const source = `The base is pull request #${lower}'s run's extraction of the same files: its merge commit has the base commit's tree.`
  if (!withheld.length) return source
  const shownIds = withheld.slice(0, 10).join(', ')
  const more = withheld.length > 10 ? ` and ${withheld.length - 10} more` : ''
  return `${source} ${withheld.length === 1 ? "One projection isn't" : `${withheld.length} projections aren't`} compared (${shownIds}${more}): its extraction can read more than those files (repository code, tools, build outputs or granted variables), which a pull_request run and a push run can differ in. Only a push run of the base branch can compare ${withheld.length === 1 ? 'it' : 'them'}.`
}
