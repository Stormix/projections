// The reusable pull request workflows a repository calls, under GitHub's rule for them: "GITHUB_TOKEN permissions can
// only be the same or more restrictive in nested workflows"
// (https://docs.github.com/en/actions/reference/workflows-and-actions/reusing-workflow-configurations#access-and-permissions-for-nested-workflows).
// GitHub checks it when it loads the caller's workflow, for every job of every workflow called, whether or not the job
// would run, and a job's permissions can't depend on an input. So the pull request workflow holds no job that writes to
// the repository, and images in the comment are a workflow of their own, pull-request-images.yml, the one a caller
// grants contents: write.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {parse} from 'yaml'

const root = fileURLToPath(new URL('../../../../', import.meta.url))
const read = file => parse(readFileSync(path.join(root, file), 'utf8'))

/** A permission's levels, least first. */
const levels = ['none', 'read', 'write']
/** A scope's level in `permissions`, none when it isn't listed. */
const level = (permissions, scope) => levels.indexOf(permissions[scope] ?? 'none')

/** What the docs' callers grant: the pull request workflow, and the images step beside it. */
const comments = {actions: 'read', contents: 'read', 'pull-requests': 'write'}
const images = {actions: 'read', contents: 'write', 'pull-requests': 'write'}

/**
 * The jobs of `file`, and of the workflows it calls at its own commit (`$/`), that ask for more than `granted`, which
 * GitHub refuses before any job runs. A job without permissions has its workflow's, and a workflow without them the
 * caller's; a workflow a job calls is granted no more than both the job and its caller grant.
 */
function overreaching(file, granted, via = []) {
  const workflow = read(file)
  return Object.entries(workflow.jobs).flatMap(([id, job]) => {
    const asked = job.permissions ?? workflow.permissions ?? granted
    const over = Object.keys(asked)
      .filter(scope => level(asked, scope) > level(granted, scope))
      .map(scope => `${[...via, id].join(' > ')} asks for ${scope}: ${asked[scope]}`)
    const called = /^\$\/(.+)$/u.exec(job.uses ?? '')?.[1]
    if (!called) return over
    const passed = Object.fromEntries(
      Object.keys(asked).map(scope => [scope, levels[Math.min(level(asked, scope), level(granted, scope))]]),
    )
    return [...over, ...overreaching(called, passed, [...via, id])]
  })
}

test('the pull request workflow needs only contents: read, and the images step alone writes', () => {
  assert.deepEqual(overreaching('.github/workflows/pull-request.yml', comments), [])
  assert.deepEqual(overreaching('.github/workflows/pull-request-images.yml', images), [])
  // Without contents: write, the images step is refused: it is the job that commits.
  assert.deepEqual(overreaching('.github/workflows/pull-request-images.yml', comments), ['images asks for contents: write'])
  // This repository's own pull request workflow grants only what the pull request workflow needs.
  const caller = read('.github/workflows/projections-pull-request.yml').jobs['pull-request']
  assert.deepEqual(caller.permissions, comments)
  // It compares every completed run, a cancelled one too: a comparison defers to any newer artifact (decision 0066).
  assert.equal(caller.if, undefined)
})

test("the images step queues with the comment jobs and reads the comparison artifacts they're named after", () => {
  const comment = read('.github/workflows/pull-request-run.yml').jobs.comment
  const step = read('.github/workflows/pull-request-images.yml').jobs.images
  // One queue per pull request: the comment job's group, with the number from the images step's matrix.
  assert.equal(step.concurrency.group, comment.concurrency.group.replace('needs.compare.outputs.number', 'matrix.number'))
  assert.deepEqual({...step.concurrency, group: ''}, {...comment.concurrency, group: ''})
  // The comparison artifact pull-request-run.yml uploads, by the run it was asked to compare, which the plan's pattern
  // matches. The plan names that run `artifact` when the comparison compared a newer run of the pull request (`run`).
  const uploaded = read('.github/workflows/pull-request-run.yml').jobs.compare.steps[0].with['comparison-artifact-name']
  assert.match(uploaded, /^projections-comparison-\$\{\{ inputs\.run-id \}\}$/u)
  for (const used of step.steps) {
    assert.match(used.with['artifact-name'], /^projections-comparison-\$\{\{ matrix\.artifact \|\| matrix\.run \}\}$/u)
  }
  const plan = read('.github/actions/pull-request-images-plan/action.yml')
  assert.equal(plan.runs.steps[0].with.pattern, 'projections-comparison-+([0-9])')
})
