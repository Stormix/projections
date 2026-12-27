// The compare and comment commands in the Action's end-to-end check: `setup` writes what the stand-in for GitHub's API
// (test/fake-pull-request-api.mjs) serves for fixture.mjs's pull request: this run, on this attempt (GITHUB_RUN_ATTEMPT,
// 2 or later on a re-run), as the pull request's, with the artifact the Action just made, and no base branch run, which
// hasn't projected the base. `verify` checks the comment the comment command left says so.
//
//   node packages/integrations/github-action/test/e2e/pull-request.mjs setup MANIFEST EVENT ARTIFACT_NAME SETUP_FILE
//   node packages/integrations/github-action/test/e2e/pull-request.mjs verify STATE_FILE
import assert from 'node:assert/strict'
import {readFileSync, writeFileSync} from 'node:fs'
import path from 'node:path'
import {comparisonMarker} from '../../src/pull-request/comment.mjs'

const [command, ...args] = process.argv.slice(2)
if (command === 'setup') {
  const [manifestPath, eventPath, artifactName, setupFile] = args
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const {pull_request: pull} = JSON.parse(readFileSync(eventPath, 'utf8'))
  const repository = {full_name: process.env.GITHUB_REPOSITORY}
  const setup = {
    runs: [
      {
        id: manifest.run.id,
        event: 'pull_request',
        head_sha: pull.head.sha,
        head_branch: pull.head.ref,
        head_repository: repository,
        pull_requests: [{number: pull.number}],
        status: 'completed',
        // The attempt this is, which uploaded the artifact: a re-run's is 2 or later.
        run_attempt: Number(process.env.GITHUB_RUN_ATTEMPT || 1),
        workflow_id: 1,
        artifacts: [{id: 1, name: artifactName, directory: path.dirname(manifestPath)}],
      },
    ],
    commits: {[manifest.subject.revision]: [pull.base.sha, pull.head.sha]},
    pulls: [{number: pull.number, head: {sha: pull.head.sha, repo: repository}, base: {ref: pull.base.ref, sha: pull.base.sha}}],
  }
  writeFileSync(setupFile, JSON.stringify(setup))
} else if (command === 'verify') {
  const state = JSON.parse(readFileSync(args[0], 'utf8'))
  assert.equal(state.comments.length, 1, JSON.stringify(state.comments))
  const [comment] = state.comments
  assert.equal(comment.issue, 1)
  assert.ok(comment.body.startsWith(comparisonMarker))
  assert.match(comment.body, /can't be compared yet: no run of the base branch \\\(main\\\) has uploaded/u)
  console.log('compare and comment left one comment saying the base branch has no artifact yet')
} else throw new Error('Usage: pull-request.mjs setup|verify …')
