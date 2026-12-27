// The comment command (comment/action.yml): from the compare command's comparison.json alone, it creates or updates
// the one sticky pull request comment, or deletes it when the pull request changes no projection. Images show where
// the publish command committed them (its images output), else the comment links the comparison artifact; with the
// compare command's html-artifact-url, it links the interactive viewers too. It checks
// nothing out, runs nothing from the pull request, and does nothing for a run the pull request has since moved on
// from.
import {appendFileSync, existsSync, readFileSync} from 'node:fs'
import path from 'node:path'
import {gitHub} from '../github.mjs'
import {comparedRun, runPullRequest} from '../run-pull-request.mjs'
import {prArtifactLinks} from './artifacts.mjs'
import {missingReason} from './base-state.mjs'
import {checkIndex, comparisonComment, comparisonMarker, shownState} from './comment.mjs'
import {comparisonIdentity, shownIdentity} from './identity.mjs'
import {baseRunPages, comparisonIndex, headRunPages, notable, stackedRuns} from './lib.mjs'
import {commentAction, comparisonRank, newerInput, shownRank} from './ranking.mjs'

const environment = process.env
const directory = environment.PROJECTIONS_COMPARISON
if (!directory) throw new Error('PROJECTIONS_COMPARISON must be set')
const repository = environment.GITHUB_REPOSITORY ?? ''
const server = environment.GITHUB_SERVER_URL || 'https://github.com'
const warn = message => console.log(`::warning title=Projections comment::${message}`)
if (!existsSync(path.join(directory, comparisonIndex))) {
  // The compare command skipped this run (it says why), so it uploaded no comparison.
  console.log(`There is no comparison to comment with: ${directory} has no ${comparisonIndex}.`)
  process.exit(0)
}
const index = checkIndex(JSON.parse(readFileSync(path.join(directory, comparisonIndex), 'utf8')))
if (index.repository !== repository) throw new Error(`The comparison is ${index.repository}'s, not ${repository}'s`)
const test = environment.PROJECTIONS_TEST_EVENT_PATH
const event = JSON.parse(readFileSync(test || environment.GITHUB_EVENT_PATH || '', 'utf8'))
const images = environment.PROJECTIONS_IMAGES ? JSON.parse(environment.PROJECTIONS_IMAGES) : undefined
// The images step (pull-request-images.yml): only adds images to the comment this comparison wrote.
const imagesOnly = environment.PROJECTIONS_IMAGES_ONLY === 'true'
const workflowRun = /^\d{1,20}$/u.test(environment.GITHUB_RUN_ID ?? '') ? environment.GITHUB_RUN_ID : undefined
// Testing the comment command: a stand-in for GitHub's API.
const client = gitHub({api: environment.PROJECTIONS_TEST_API_URL || environment.GITHUB_API_URL, repository, token: environment.GH_TOKEN})

// The comparison comes from an artifact: before anything is written, its pull request must be the one GitHub
// associates with the run it compared, at the head that run ran for: the triggering pull request run, or otherwise the
// API's record of it (which needs actions: read).
const fail = why => {
  throw new Error(`The comparison can't be commented: ${why}`)
}
// A pull request's run that triggered this one is the compared run; a base branch run's completion, or that of this
// repository's pull request run below the compared one in a stack, triggers the comparison of other runs, read from the
// API.
const {run, problem: untriggered, unreadable: unread} = await comparedRun(client.request, event, index.head.run, repository, index.number)
if (unread) {
  warn(unread)
  process.exit(0)
}
if (untriggered) fail(untriggered)
if (run.event !== 'pull_request' || run.head_sha !== index.head.head) fail(`it is not of a pull request at the head run ${run.id} ran for`)
const {pull, problem: unbound} = await runPullRequest(client.request, run, index.number)
if (unbound) fail(unbound)
if (pull.head?.sha !== index.head.head) {
  console.log(`Pull request #${index.number} has moved on from ${index.head.head.slice(0, 7)}; its newer run comments.`)
  process.exit(0)
}

/** Whether a list the comment step reads was out of the token's reach (it lacks actions: read). */
let unreadable = false

/** A list from GitHub's API, or none when the token can't read it (a comment job needs only pull-requests: write). */
async function readable(read) {
  try {
    return await read()
  } catch (error) {
    if (![403, 404].includes(error.status)) throw error
    unreadable = true
    return []
  }
}

/** The IDs of run `id`'s artifacts of the name the comparison compared (none without the name, or actions: read). */
async function artifactIds(id) {
  if (!index.artifactName) return []
  const route = `/actions/runs/${id}/artifacts?name=${encodeURIComponent(index.artifactName)}`
  const artifacts = await readable(() => client.list(route, {key: 'artifacts'}))
  return artifacts.filter(artifact => artifact.name === index.artifactName && !artifact.expired).map(artifact => artifact.id)
}

/**
 * Whether the pull request below, in a stack, is still the one open pull request from the base branch in this
 * repository: compare takes its runs' artifacts as the base only then (stacked-base.mjs).
 */
async function stillBelow() {
  const owner = repository.split('/')[0]
  const open = await readable(() => client.list(`/pulls?state=open&head=${encodeURIComponent(`${owner}:${index.base.ref}`)}`, {limit: 1}))
  const lowers = open.filter(value => value.head?.ref === index.base.ref && value.head?.repo?.full_name === repository)
  return lowers.length === 1 && lowers[0].number === index.base.stacked
}

/**
 * The events of the base runs whose artifacts a newer comparison of pull request `current` would compare: push runs of
 * the base branch, and in a stack, while the pull request below is still open, its runs too. None once it targets
 * another branch than the one compared: a base run's completion compares the pull requests into its own branch, so
 * nothing compares it with those.
 */
async function baseEvents(current) {
  if (current.base?.ref !== index.base.ref) return []
  if (index.base.stacked && (await stillBelow())) return ['push', 'pull_request']
  return ['push']
}

/**
 * What GitHub has now that decides whether a newer comparison than this one is coming (ranking.mjs's newerInput): the
 * pull request's runs of the compared run's workflow at its head from the compared run on, and the base
 * branch runs for the compared base commit, as resolve.mjs counts them (in a stack, those of the pull request below
 * too), each with its artifacts; and the base commit the pull request merges into now, from its merge commit.
 */
async function currentInputs(current) {
  const workflowId = run.workflow_id
  const ownRuns = await readable(() =>
    client.list(`/actions/workflows/${workflowId}/runs?head_sha=${current.head.sha}&event=pull_request`, {
      key: 'workflow_runs',
      // As many as compare looks through for the pull request's newest run with an artifact (run-artifacts.mjs).
      limit: headRunPages,
    }),
  )
  const own = {
    revision: current.head.sha,
    branch: run.head_branch,
    repository: run.head_repository?.full_name,
    workflowId,
    number: index.number,
  }
  const headRuns = []
  const baseRuns = []
  // Each run's artifacts, a listing a run, only until one decides (newerInput): no more requests once one is found.
  const decided = () => newerInput(index, {headRuns, baseRuns})
  const currentBase = await mergedInto(current)
  for (const value of stackedRuns(ownRuns, own).filter(entry => entry.id >= index.head.run)) {
    headRuns.push({id: value.id, artifacts: await artifactIds(value.id)})
    if (decided()) return {headRuns, baseRuns, currentBase}
  }
  const events = await baseEvents(current)
  const runs = []
  for (const name of events) {
    runs.push(
      ...(await readable(() =>
        client.list(`/actions/workflows/${workflowId}/runs?head_sha=${index.base.revision}&event=${name}`, {
          key: 'workflow_runs',
          limit: baseRunPages,
        }),
      )),
    )
  }
  const pushed = runs.filter(
    value =>
      value.event === 'push' &&
      value.workflow_id === workflowId &&
      value.head_sha === index.base.revision &&
      value.head_branch === index.base.ref &&
      value.head_repository?.full_name === repository,
  )
  // The pull request below's runs, as resolve.mjs counts them.
  const below = events.includes('pull_request')
    ? stackedRuns(runs, {revision: index.base.revision, branch: index.base.ref, repository, workflowId, number: index.base.stacked})
    : []
  for (const value of [...pushed, ...below]) {
    baseRuns.push({id: value.id, artifacts: await artifactIds(value.id)})
    if (decided()) break
  }
  return {headRuns, baseRuns, currentBase}
}

/** The commit pull request `current`'s merge commit merges into now, from GitHub's API; undefined when it can't say. */
async function mergedInto(current) {
  try {
    if (current.merge_commit_sha) return (await client.request(`/commits/${current.merge_commit_sha}`)).parents?.[0]?.sha
  } catch (error) {
    if (![403, 404, 422].includes(error.status)) throw error
  }
  return undefined
}

/**
 * The comparison as it stands now: one that waits for its base says it's out of date once the pull request merges into
 * another commit (`currentBase`), since nothing compares it when that base's run finishes (resolve.mjs).
 */
function outOfDate(compared, currentBase) {
  const {base} = compared
  if (!base.missing || base.moved || !currentBase || currentBase === base.revision) return compared
  const missing = missingReason({branch: base.ref, base: base.revision, movedTo: currentBase, run: compared.head.run})
  return {...compared, base: {...base, missing, moved: currentBase}}
}

/** The sticky comment an earlier run left, if any. */
async function existing() {
  const comments = await client.list(`/issues/${index.number}/comments`, {limit: 30})
  return comments.find(comment => comment.user?.type === 'Bot' && comment.body?.startsWith(comparisonMarker))
}

/**
 * The links a recorded comment showed, each checked as the comment job would have made it: an artifact of a run of this
 * repository, and each pull request artifact of this pull request.
 */
function recordedLinks(links) {
  const runs = `${server}/${repository}/actions/runs/`
  const artifact = value =>
    typeof value === 'string' && new RegExp(`^${escaped(runs)}\\d+/artifacts/\\d+$`, 'u').test(value) ? value : undefined
  const pulls = `${server}/${repository}/pull/${index.number}/artifacts/`
  const prArtifacts = Object.create(null)
  for (const [id, url] of Object.entries(links.prArtifacts ?? {})) {
    if (typeof url === 'string' && new RegExp(`^${escaped(pulls)}\\d+$`, 'u').test(url)) prArtifacts[id] = url
  }
  return {artifactUrl: artifact(links.artifactUrl), htmlArtifactUrl: artifact(links.htmlArtifactUrl), prArtifacts}
}

/** `text` matched literally in a regular expression. */
function escaped(text) {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

/**
 * The images step: shows the comment this comparison wrote again, with the images publish committed. It never creates,
 * deletes or replaces another comparison's comment: a newer run's, or one this comparison didn't write.
 */
async function addImages(comment) {
  const shown = shownIdentity(comment?.body)
  if (!comment || !workflowRun || shown?.run !== workflowRun || shown.compared !== String(index.head.run)) {
    console.log(
      `The comment on pull request #${index.number} isn't this comparison's (another replaced it, or there is none); left as it is.`,
    )
    return
  }
  if (!images || !Object.keys(images).length) {
    console.log(`There are no published images to add to the comment on pull request #${index.number}.`)
    return
  }
  const links = recordedLinks(shown.links)
  const body = comparisonComment(index, {
    images,
    ...links,
    runUrl: `${server}/${repository}/actions/runs/${workflowRun}`,
    server,
    identity: comparisonIdentity({run: workflowRun, compared: index.head.run, links}),
  })
  await client.request(`/issues/comments/${comment.id}`, {method: 'PATCH', body: JSON.stringify({body})})
  console.log(`Added the images to the comment on pull request #${index.number}.`)
}

try {
  const comment = await existing()
  if (imagesOnly) {
    await addImages(comment)
    process.exit(0)
  }
  // One order ranks every comparison of the pull request (ranking.mjs): this one writes only when it is the best yet.
  const facts = await currentInputs(pull)
  // Without actions: read, it can't see a newer artifact whose comparison decides, so it acts as the best comparison
  // yet: one that comes late may bring back a comment a better one deleted.
  if (unreadable) {
    warn("Without actions: read, the comment can't tell whether a newer comparison has decided; grant it to the comment job.")
  }
  const compared = outOfDate(index, facts.currentBase)
  const rank = comparisonRank(compared)
  const shown = comment
    ? shownRank(comment.body, {compared: shownState(comment.body), run: shownIdentity(comment.body)?.compared})
    : undefined
  const newer = newerInput(compared, facts)
  const {action, why} = commentAction({rank, notable: notable(compared), head: pull.head.sha, comment: Boolean(comment), shown, newer})
  if (action === 'leave') {
    console.log(`Left the comment on pull request #${index.number} as it is: ${why}.`)
    process.exit(0)
  }
  if (action === 'delete') {
    await client.request(`/issues/comments/${comment.id}`, {method: 'DELETE'})
    console.log(`Pull request #${index.number} changes no projection; deleted the comment.`)
    process.exit(0)
  }
  const runUrl = `${server}/${repository}/actions/runs/${environment.GITHUB_RUN_ID}`
  const links = {
    artifactUrl: environment.PROJECTIONS_ARTIFACT_URL || undefined,
    htmlArtifactUrl: environment.PROJECTIONS_HTML_ARTIFACT_URL || undefined,
    prArtifacts: prArtifactLinks(environment.PROJECTIONS_PR_ARTIFACTS, {server, repository, number: index.number}),
  }
  const identity = workflowRun ? comparisonIdentity({run: workflowRun, compared: index.head.run, links}) : undefined
  const body = comparisonComment(compared, {images, ...links, runUrl, server, identity})
  // The job's summary shows it too, so a run that can't comment still shows what it found: without its hidden lines.
  const shownLines = body.split('\n').filter(line => !/^<!-- projections:[\w-]+[ >]/u.test(line))
  if (environment.GITHUB_STEP_SUMMARY) appendFileSync(environment.GITHUB_STEP_SUMMARY, `${shownLines.join('\n')}\n`)
  const payload = JSON.stringify({body})
  if (action === 'update') await client.request(`/issues/comments/${comment.id}`, {method: 'PATCH', body: payload})
  else await client.request(`/issues/${index.number}/comments`, {method: 'POST', body: payload})
  console.log(`${action === 'update' ? 'Updated' : 'Created'} the comment on pull request #${index.number}: ${why}.`)
} catch (error) {
  if (error.status === 403 || error.status === 404) {
    warn(`Could not comment (${error.message}). The job needs pull-requests: write.`)
  } else throw error
}
