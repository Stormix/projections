// The artifact command (artifact/action.yml): from the compare command's comparison alone, it publishes each projection
// the pull request changes as a pull request artifact (its `pr-artifacts/<id>.html` page, an `embedded_html` artifact
// named after the projection's title, `Code breakdown projection`, and tied to the compared head), updates them as the
// pull request changes, and removes its own for projections the pull request no longer changes, and those a new name
// replaces. It checks nothing out, runs nothing from the pull request, and
// does nothing for a run the pull request has since moved on from.
import {appendFileSync, existsSync, readFileSync} from 'node:fs'
import path from 'node:path'
import {gitHub} from '../github.mjs'
import {sha256} from '../lib.mjs'
import {comparedRun, runPullRequest} from '../run-pull-request.mjs'
import {artifactPlan, artifactsApiVersion, artifactNamePrefix, validArtifactSuffix} from './artifacts.mjs'
import {checkIndex} from './comment.mjs'
import {comparisonIndex, maxPrArtifactBytes} from './lib.mjs'

const environment = process.env
const directory = environment.PROJECTIONS_COMPARISON
if (!directory) throw new Error('PROJECTIONS_COMPARISON must be set')
const repository = environment.GITHUB_REPOSITORY ?? ''
const server = environment.GITHUB_SERVER_URL || 'https://github.com'
const prefix = environment.PROJECTIONS_PREFIX || 'projections'
const suffix = (environment.PROJECTIONS_SUFFIX ?? '').trim()
const creator = environment.PROJECTIONS_CREATOR || 'github-actions[bot]'
const warn = message => console.log(`::warning title=Projections artifacts::${message}`)
const output = (name, value) => {
  if (environment.GITHUB_OUTPUT) appendFileSync(environment.GITHUB_OUTPUT, `${name}=${value}\n`)
}
output('artifacts', '[]')
if (!artifactNamePrefix.test(prefix)) throw new Error(`The prefix ${prefix} can't start an artifact name`)
if (!validArtifactSuffix(suffix)) throw new Error(`The suffix ${suffix} can't end an artifact name`)
if (!existsSync(path.join(directory, comparisonIndex))) {
  console.log(`There is no comparison to publish: ${directory} has no ${comparisonIndex}.`)
  process.exit(0)
}
const index = checkIndex(JSON.parse(readFileSync(path.join(directory, comparisonIndex), 'utf8')))
if (index.repository !== repository) throw new Error(`The comparison is ${index.repository}'s, not ${repository}'s`)
const event = JSON.parse(readFileSync(environment.PROJECTIONS_TEST_EVENT_PATH || environment.GITHUB_EVENT_PATH || '', 'utf8'))
const client = gitHub({api: environment.PROJECTIONS_TEST_API_URL || environment.GITHUB_API_URL, repository, token: environment.GH_TOKEN})
const artifacts = gitHub({
  api: environment.PROJECTIONS_TEST_API_URL || environment.GITHUB_API_URL,
  repository,
  token: environment.GH_TOKEN,
  version: artifactsApiVersion,
})

// The comparison comes from an artifact: its pull request must be the one GitHub associates with the run it compared,
// at the head that run ran for, as the comment command checks.
const fail = why => {
  throw new Error(`The comparison can't be published: ${why}`)
}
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
  console.log(`Pull request #${index.number} has moved on from ${index.head.head.slice(0, 7)}; its newer run publishes.`)
  process.exit(0)
}
if (index.base.missing) {
  console.log(`Pull request #${index.number} isn't compared yet (${index.base.missing}); its artifacts are left as they are.`)
  process.exit(0)
}

const route = `/pulls/${index.number}/artifacts`
try {
  const existing = await artifacts.list(`${route}?commit_oid=all`, {limit: 5})
  const plan = artifactPlan(index, existing, {prefix, suffix, creator})
  for (const skipped of plan.skipped) warn(skipped)
  const published = []
  for (const item of plan.publish) {
    const bytes = readFileSync(path.join(directory, item.path))
    if (sha256(bytes) !== item.sha256) fail(`${item.path} doesn't match the comparison's index`)
    if (bytes.length > maxPrArtifactBytes) {
      warn(`${item.id}'s page is ${bytes.length} bytes, more than GitHub takes; it isn't published`)
      continue
    }
    const body = JSON.stringify({type: 'embedded_html', body: bytes.toString('utf8'), commit_oid: index.head.head})
    const artifact = await artifacts.request(`${route}/${encodeURIComponent(item.name)}`, {method: 'PUT', body})
    published.push({
      id: item.id,
      name: item.name,
      number: artifact.number,
      url: `${server}/${repository}/pull/${index.number}/artifacts/${artifact.number}`,
    })
    console.log(`Published ${item.name} as artifact ${artifact.number} of pull request #${index.number}.`)
  }
  for (const stale of plan.prune) {
    await artifacts.request(`${route}/${stale.number}`, {method: 'DELETE'})
    console.log(`Removed ${stale.name} (artifact ${stale.number}): the pull request no longer changes ${stale.id}.`)
  }
  // An old name goes once every projection it could be is published under its new one; never an artifact just
  // published, whatever its name's case.
  const done = new Set(published.map(item => item.id))
  const numbers = new Set(published.map(item => item.number))
  for (const old of plan.retire.filter(item => item.after.every(id => done.has(id)) && !numbers.has(item.number))) {
    await artifacts.request(`${route}/${old.number}`, {method: 'DELETE'})
    console.log(`Removed ${old.name} (artifact ${old.number}): replaced by the new artifacts of ${old.after.join(', ')}.`)
  }
  output('artifacts', JSON.stringify(published))
} catch (error) {
  if (error.status === 403 || error.status === 404) {
    warn(`Could not publish the pull request's artifacts (${error.message}). The job needs pull-requests: write.`)
  } else throw error
}
