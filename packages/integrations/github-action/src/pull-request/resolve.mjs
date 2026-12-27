// The compare command's first step (compare/action.yml): given a pull request's Projections run (run-id; on a
// workflow_run event, the run that triggered it), it finds that run's artifact (the merge commit's extractions) and
// the artifact of the base branch's push run of the commit the merge commit merges into (in a stack, where the base
// branch is the head of the pull request below, that pull request's run when it projected exactly the base commit's
// files), downloads both, checks they are what those runs should have uploaded, reads the custom comparator files the
// base's projections compare with from the base artifact (the repository for legacy runs), and installs the CLI: the
// newer of the releases that produced them. It extracts nothing, fetches no commit and runs nothing from the pull
// request; its token reads Actions artifacts, the pull request and those files, and the install, which takes none,
// never gets it. render.mjs, which gets no token, finds everything it needs in one directory (plan.json, head/, base/,
// comparators/ and the CLI).
import {spawnSync} from 'node:child_process'
import {appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {GitHubError, gitHub} from '../github.mjs'
import {comparatorCopy, comparatorLayout} from '../artifact.mjs'
import {baseFile, checkComparators} from './comparators.mjs'
import {commitSha, sha256} from '../lib.mjs'
import {associatedPullRequests, runPullRequest} from '../run-pull-request.mjs'
import {tokenVariables} from '../tools.mjs'
import {unzip, writeFiles} from '../zip.mjs'
import {
  annotation,
  artifactManifest,
  baseRunPages,
  baseRuns,
  cliCandidates,
  comparatorPath,
  comparatorsDirectory,
  manifestProblem,
  maxArtifactBytes,
  maxHeadTries,
  maxComparatorBytes,
  mergeParents,
  planFile,
  producerTag,
  shown,
  skippedSummary,
} from './lib.mjs'
import {missingReason} from './base-state.mjs'
import {checkRenderers, stageRenderers} from './renderers.mjs'
import {stackedBase, stackedNote} from './stacked-base.mjs'
import {chooseHead, headProblem, headRefusal, runArtifacts} from './run-artifacts.mjs'
import {newestOf, observedRuns} from './workflow-runs.mjs'

const environment = process.env
const output = (name, value) => {
  if (environment.GITHUB_OUTPUT) appendFileSync(environment.GITHUB_OUTPUT, `${name}=${value}\n`)
}
const temporary = environment.RUNNER_TEMP
if (!temporary) throw new Error('RUNNER_TEMP must be set')
const repository = environment.GITHUB_REPOSITORY ?? ''
const artifactName = environment.INPUT_ARTIFACT_NAME || 'projections'
if (!/^[\w.-]{1,100}$/u.test(artifactName)) throw new Error(`artifact-name ${JSON.stringify(artifactName)} is not an artifact name`)

/** Ends the comparison without commenting, saying why. */
function skip(reason, level = 'notice') {
  // A reason can hold an artifact's values: it is one line in the log, and escaped Markdown in the summary.
  console.log(annotation(level, 'Projections pull request comparison', reason))
  if (environment.GITHUB_STEP_SUMMARY) appendFileSync(environment.GITHUB_STEP_SUMMARY, skippedSummary(reason))
  output('skip', 'true')
  process.exit(0)
}

const runId = Number(environment.INPUT_RUN_ID)
if (!Number.isSafeInteger(runId) || runId < 1) {
  throw new Error(
    `run-id must name a pull request's Projections run (on a workflow_run event it is that run), not ${JSON.stringify(environment.INPUT_RUN_ID ?? '')}`,
  )
}
// Testing the compare command: a stand-in for GitHub's API.
const client = gitHub({api: environment.PROJECTIONS_TEST_API_URL || environment.GITHUB_API_URL, repository, token: environment.GH_TOKEN})
let run = await client.request(`/actions/runs/${runId}`)
if (run?.event !== 'pull_request') skip(`run ${runId} ran for a ${run?.event} event, not a pull request`)
if (run.repository?.full_name !== repository) throw new Error(`Run ${runId} is ${run.repository?.full_name}'s, not ${repository}'s`)

const inputs = path.join(temporary, 'projections-pull-request-inputs')
rmSync(inputs, {recursive: true, force: true})
mkdirSync(inputs, {recursive: true})

const artifacts = runArtifacts(client, artifactName)
/** The ID of the artifact download took from each run, by the run's ID. */
const downloaded = new Map()
/** The pull request runs whose artifacts were downloaded as the head. */
const headRuns = new Set()

/** Downloads run `id`'s artifact into `directory`: its manifest, or undefined when the run uploaded none. */
async function download(id, directory) {
  const artifact = await artifacts.newest(id)
  if (!artifact) return undefined
  downloaded.set(id, artifact.id)
  if (artifact.size_in_bytes > maxArtifactBytes) throw new Error(`Run ${id}'s ${artifactName} artifact exceeds ${maxArtifactBytes} bytes`)
  const archive = await client.download(`/actions/artifacts/${artifact.id}/zip`, maxArtifactBytes)
  rmSync(directory, {recursive: true, force: true})
  mkdirSync(directory, {recursive: true})
  const entries = unzip(archive, maxArtifactBytes)
  writeFiles(directory, entries)
  const file = path.join(directory, artifactManifest)
  const manifest = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  const files = new Map(entries)
  checkComparators(manifest, files)
  checkRenderers(manifest, files)
  return manifest
}

// The pull request's run: its artifact, which pull request it projected, and that the pull request is still there.
/** A commit's first parent, or undefined when GitHub no longer has the commit (its pull request moved on). */
async function firstParent(commit) {
  try {
    return (await client.request(`/commits/${commit}`)).parents?.[0]?.sha
  } catch (error) {
    if ([404, 422].includes(error.status)) return undefined
    throw error
  }
}

// Compared when a base branch run finishes (expected-base): checked below, once the merge commit the run projected says
// which commit it merged into.
// The base commits the run's merge commit may merge into, space-separated: one, or in a stack, the commits of a pull
// request below whose runs' comparisons this one stands for (plan.mjs).
const expectedBases = (environment.INPUT_EXPECTED_BASE ?? '').split(' ').filter(Boolean)
const invalidBase = expectedBases.find(value => !commitSha.test(value))
if (invalidBase) throw new Error(`expected-base must be commit SHAs, not ${shown(invalidBase)}`)
/**
 * The pull request run `head`'s artifact (`manifest`) names (`number`), when it uploaded one compare can take; or, for a
 * run that uploaded none (it failed, or was cancelled) or one it can't (headProblem), the one GitHub associates with it:
 * its newer run's comparison may have been cancelled for it, and that run's artifact is compared instead.
 */
async function pullRequestOf(head) {
  headRuns.add(head.id)
  const manifest = await download(head.id, path.join(inputs, 'head'))
  const {problem, level} = headProblem(manifest, head, {repository, artifactName})
  if (!problem) return {number: manifest.subject.number, manifest}
  const numbers = await associatedPullRequests(client.request, head)
  if (numbers.length !== 1) skip(problem, level)
  return {number: numbers[0]}
}
const {number, manifest: triggered} = await pullRequestOf(run)
// The pull request number is the artifact's: it must be the one GitHub associates with the run.
const {pull, problem: unbound} = await runPullRequest(client.request, run, number)
if (unbound) skip(unbound, 'warning')
// Its runs with an artifact at its head, newest first: the newest it can compare may not be the run that triggered this
// comparison.
const candidates = await artifacts.runsWithArtifacts(run, pull.head.sha, number, maxHeadTries)

const chosen = await chooseHead({
  candidates,
  requested: run,
  triggered,
  download: head => {
    headRuns.add(head.id)
    return download(head.id, path.join(inputs, 'head'))
  },
  check: (manifest, head) => headRefusal(manifest, head, {repository, artifactName, number}),
  warning: text => annotation('warning', 'Projections pull request comparison', text),
  number,
})
if (!chosen.head) skip(chosen.problem, chosen.level)
console.log(chosen.log)
const {manifest: headManifest} = chosen
// The refused artifacts, by their IDs: a later attempt of one of their runs may upload one that can be compared.
const refused = chosen.refused.map(id => downloaded.get(id)).filter(Boolean)
run = chosen.head
if (pull.head?.sha !== run.head_sha) skip(`pull request #${number} has moved on from ${run.head_sha.slice(0, 7)}`)
const {revision} = headManifest.subject

// The base: the base branch commit the merge commit merges into, its first parent as GitHub's API (never the artifact)
// records it. Never the pull request's base.sha, nor the event's: GitHub moves those only when the pull request is
// updated, while it remakes the merge commit on the base branch's newest commit, so they can name an older commit.
const notes = []
let base
try {
  base = mergeParents(await client.request(`/commits/${revision}`), run.head_sha)
} catch (error) {
  if (![404, 422].includes(error.status)) throw error
  // GitHub has since replaced the merge commit: what it merged into can't be verified, so nothing is compared.
  skip(`GitHub no longer has the merge commit ${revision.slice(0, 7)} run ${run.id} projected; its pull request's next run compares`)
}
if (!base) skip(`${revision.slice(0, 7)} isn't a merge commit of pull request #${number}'s head`, 'warning')
// The commit GitHub's merge commit for the pull request merges into now (none while it has made none). The base branch
// has moved on from the base when that is another commit.
const currentBase = await firstParent(pull.merge_commit_sha)
const movedTo = base === currentBase ? undefined : currentBase
// A base branch run's completion compares a run that merged into its commit (plan.mjs plans every pull request), even
// once the branch has moved on, and one whose pull request merges into it now, which says it's out of date: compared
// with that newer commit's run, it compares nothing. It never compares with another ancestor.
const onNewerBase = expectedBases.length > 0 && !expectedBases.includes(base)
if (onNewerBase && !expectedBases.includes(currentBase)) {
  skip(
    `run ${run.id} merged into ${base.slice(0, 7)}, and pull request #${number} merges into ${shown(currentBase)}, not ${expectedBases.map(value => value.slice(0, 7)).join(' or ')}`,
  )
}

const branch = pull.base.ref
const runs = onNewerBase
  ? []
  : await client.list(`/actions/workflows/${run.workflow_id}/runs?head_sha=${base}&event=push`, {
      key: 'workflow_runs',
      limit: baseRunPages,
    })
let baseManifest
let baseRun
for (const candidate of await artifacts.inUploadOrder(baseRuns(runs, {revision: base, branch, repository, workflowId: run.workflow_id}))) {
  const manifest = await download(candidate.id, path.join(inputs, 'base'))
  if (manifest && !manifestProblem(manifest, {kind: 'push', repository, run: candidate.id, revision: base, ref: `refs/heads/${branch}`})) {
    baseManifest = manifest
    baseRun = candidate.id
    break
  }
}
const pending = runs.some(
  value => value.event === 'push' && value.head_branch === branch && value.head_sha === base && value.status !== 'completed',
)
// What the comparison saw of the base branch's runs, so the comment command can tell a newer one (ranking.mjs), and
// those that had finished, which the index lists for its readers.
const observed = observedRuns(runs, {revision: base, branch, repository, workflowId: run.workflow_id})
const finished = observed.filter(value => value.completed).map(value => value.run)

const stacked =
  baseManifest || onNewerBase
    ? {finished: [], observed: []}
    : await stackedBase({client, download, directory: path.join(inputs, 'base'), repository, artifactName, run, branch, base})
if (stacked.manifest) {
  baseManifest = stacked.manifest
  baseRun = stacked.run
  notes.push(stackedNote(stacked))
}

const missing = baseManifest ? undefined : missingReason({branch, base, movedTo, run: run.id, pending, stacked, artifactName})
if (!baseManifest) rmSync(path.join(inputs, 'base'), {recursive: true, force: true})

/**
 * A comparator file, read from the repository at the base commit: its copy in comparators/, named by its SHA-256, or
 * why it couldn't be read, which the comment shows in place of the projection's comparison.
 */
async function readComparator(file) {
  const repositoryPath = comparatorPath(file)
  if (!repositoryPath) {
    return {file, problem: `its comparator file ${file} isn't a path from the repository's root, where the comparison reads it`}
  }
  let bytes
  try {
    const route = `/contents/${repositoryPath.split('/').map(encodeURIComponent).join('/')}?ref=${base}`
    bytes = await client.download(route, maxComparatorBytes, {accept: 'application/vnd.github.raw+json'})
  } catch (error) {
    if (!(error instanceof GitHubError) || error.status >= 500) throw error
    const why = error.status === 404 ? `isn't in the base commit ${base.slice(0, 7)}` : `couldn't be read (GitHub returned ${error.status})`
    return {file, problem: `its comparator file ${repositoryPath} ${why}`}
  }
  return stageComparator(file, bytes)
}

function stageComparator(file, bytes) {
  const digest = sha256(bytes)
  const copy = comparatorCopy(digest)
  mkdirSync(path.join(inputs, comparatorsDirectory), {recursive: true})
  writeFileSync(path.join(inputs, ...copy.split('/')), bytes)
  return {file, path: copy, sha256: digest}
}

/**
 * Only the base artifact supplies judges. Legacy bases need one Contents request per file;
 * a pull request that changes one redefines its projection, which is then shown alone.
 */
async function baseComparators(manifest) {
  const files = new Map()
  const listed = new Map((manifest.comparators ?? []).map(entry => [entry.path, entry]))
  for (const entry of manifest.projections ?? []) {
    const file = baseFile(inputs, entry)
    if (file === undefined || files.has(file)) continue
    if (manifest.version < comparatorLayout.since) {
      files.set(file, await readComparator(file))
    } else {
      const {sha256: digest} = listed.get(entry.comparator)
      const bytes = readFileSync(path.join(inputs, 'base', comparatorCopy(digest)))
      if (sha256(bytes) !== digest) throw new Error(`Invalid comparator copy for ${file}`)
      files.set(file, stageComparator(file, bytes))
    }
  }
  return [...files.values()]
}
const comparators = baseManifest ? await baseComparators(baseManifest) : []

const renderers = baseManifest ? stageRenderers(baseManifest, inputs, environment.INPUT_CUSTOM_RENDERERS !== 'false') : {}
// The head's renderers, by path: only the digests of their sources, which say the pull request changed one. Never drawn.
const headRenderers = Object.fromEntries(
  (headManifest.renderers ?? []).filter(entry => typeof entry.inputs === 'string').map(entry => [entry.path, {inputs: entry.inputs}]),
)

// The CLI that compares them: the newer of the two releases, else the other, else the latest.
const windows = process.platform === 'win32'
const cliDirectory = path.join(inputs, 'cli')
mkdirSync(cliDirectory, {recursive: true})
const cli = path.join(cliDirectory, windows ? 'projections.exe' : 'projections')
const {tags, skew} = cliCandidates(baseManifest, headManifest)
let version
if (environment.PROJECTIONS_TEST_CLI) {
  // Testing the comparison itself: a CLI already on the machine.
  cpSync(environment.PROJECTIONS_TEST_CLI, cli)
  version = spawnSync(cli, ['--version'], {encoding: 'utf8'}).stdout.trim()
} else {
  const install = fileURLToPath(new URL('../install.mjs', import.meta.url))
  const withoutTokens = Object.fromEntries(Object.entries(environment).filter(([name]) => !tokenVariables.includes(name)))
  for (const tag of tags) {
    const outputs = path.join(temporary, 'projections-install-outputs.txt')
    writeFileSync(outputs, '')
    const result = spawnSync(process.execPath, [install], {
      stdio: 'inherit',
      // The install takes no token, so this step's never reaches it.
      env: {...withoutTokens, INPUT_VERSION: tag ?? 'latest', INPUT_BUILD_FROM_SOURCE: 'false', GITHUB_OUTPUT: outputs},
    })
    if (result.status !== 0) {
      console.log(`::warning title=Projections pull request comparison::Could not install the CLI ${tag ?? 'latest'}`)
      continue
    }
    const installed = Object.fromEntries(
      readFileSync(outputs, 'utf8')
        .trim()
        .split('\n')
        .map(line => line.split(/=(.*)/su).slice(0, 2)),
    )
    cpSync(installed['cli-path'], cli)
    version = installed['cli-version']
    break
  }
  if (!version) throw new Error('No CLI release could be installed to compare the artifacts')
}
const used = String(version).replace(/^projections /u, '')
if (skew) {
  notes.push(
    `The base was projected with Projections ${producerTag(baseManifest)} and the head with ${producerTag(headManifest)}; both were compared with ${used}.`,
  )
}

const plan = {
  format: 'projections.pull-request-plan',
  version: 0,
  repository,
  number,
  head: {
    revision,
    head: run.head_sha,
    run: run.id,
    // The attempt that uploaded it; the comment command checks it (ranking.mjs).
    attempt: headManifest.run.attempt,
    artifact: downloaded.get(run.id),
    cli: producerTag(headManifest),
    // The artifacts of newer runs at the head that compare refused, which the comment command waits on no comparison of.
    ...(refused.length ? {refused} : {}),
  },
  artifactName,
  // The run the comparison was asked for, which names its artifact, when it compared another (the pull request's newest).
  ...(run.id === runId ? {} : {requestedRun: runId}),
  base: {
    revision: base,
    ref: branch,
    observed: [...observed, ...stacked.observed],
    seen: newestOf(downloaded, id => !headRuns.has(id)),
    // Left out of plan.json when there is no pull request below.
    stacked: stacked.lower,
    ...(baseRun
      ? {
          run: baseRun,
          cli: producerTag(baseManifest),
          // Partial: the runs it saw finish.
          ...(stacked.withheld?.length ? {withheld: stacked.withheld, finished: [...finished, ...stacked.finished]} : {}),
        }
      : {
          missing,
          finished: [...finished, ...stacked.finished],
          ...(pending || stacked.pending ? {pending: true} : {}),
          ...(movedTo ? {moved: movedTo} : {}),
        }),
  },
  cli: used,
  notes,
  comparators,
  renderers,
  headRenderers,
}
writeFileSync(path.join(inputs, planFile), `${JSON.stringify(plan, null, 2)}\n`)
console.log(
  `Pull request #${number}: comparing ${base.slice(0, 7)}${baseRun ? ` (run ${baseRun})` : ' (not projected yet)'} with ${revision.slice(0, 7)} (run ${run.id}) using Projections ${used}`,
)
output('skip', 'false')
output('number', number)
output('directory', inputs)
output('cli-path', cli)
