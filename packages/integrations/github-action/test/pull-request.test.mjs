import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn, spawnSync} from 'node:child_process'
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {sha256, snapshotIndex} from '../src/lib.mjs'
import {checkSnapshots, maxImageBytes} from '../src/publish-target.mjs'
import {animateProjection} from '../src/pull-request/animations.mjs'
import {cliFailure, runBounded} from '../src/pull-request/run-cli.mjs'
import {unzip} from '../src/zip.mjs'
import {shortened, shortenedMinSummary} from '../src/shortened.mjs'
import {checkComparators} from '../src/pull-request/comparators.mjs'
import {
  baseRuns,
  changeCounts,
  cliCandidates,
  annotation,
  compareTags,
  comparatorFile,
  comparatorPath,
  comparisonIndex,
  manifestProblem,
  maxAnimationSeconds,
  maxBaseRuns,
  mergeParents,
  notable,
  planFile,
  producerTag,
  sameDefinition,
  shown,
  skippedSummary,
  projectionPlan,
  failureText,
  maxFailureText,
  maxNotices,
  maxNoticeText,
} from '../src/pull-request/lib.mjs'
import {checkRenderers, rendererChoice, rendererStates, stageRenderers} from '../src/pull-request/renderers.mjs'
import {rendererCopy} from '../src/artifact.mjs'
import {checkIndex, comparisonComment, comparisonMarker} from '../src/pull-request/comment.mjs'
import {commentAction, comparisonRank, outranks} from '../src/pull-request/ranking.mjs'
import {comparedRun, runPullRequest} from '../src/run-pull-request.mjs'
import {stackedRuns} from '../src/pull-request/workflow-runs.mjs'
import {stackedBase} from '../src/pull-request/stacked-base.mjs'
import {chooseHead, headProblem, runArtifacts} from '../src/pull-request/run-artifacts.mjs'
import {fakeGitHub, zip} from './fake-pull-request-api.mjs'

const root = fileURLToPath(new URL('../../../../', import.meta.url))
const cli = path.join(root, `packages/cli/dist/projections${process.platform === 'win32' ? '.exe' : ''}`)
const sha = character => character.repeat(40)
const repository = 'octo-org/delivery'

test('an artifact archive unzips in memory, refusing names that leave it and sizes past the limit', () => {
  const files = [
    ['projections.artifact.json', Buffer.from('{}')],
    ['projections/teams.json', Buffer.from('x'.repeat(1000))],
  ]
  for (const deflate of [false, true]) assert.deepEqual(unzip(zip(files, {deflate}), 10_000), files)
  assert.throws(() => unzip(zip(files), 500), /exceed 500 bytes/u)
  for (const name of ['../escape', '/absolute', 'a/../../b', 'a\\b', 'C:/x']) {
    assert.throws(() => unzip(zip([[name, Buffer.from('x')]]), 100), /unsafe entry name/u, name)
  }
  assert.throws(() => unzip(Buffer.from('not a zip archive at all, not even close'), 100), /Not a ZIP archive/u)
})

test('the comparison joins the base branch run of the commit the merge commit merges into, with the newer CLI', () => {
  const manifest = (producer, subject, run = 5) => ({
    format: 'projections.artifact',
    version: 0,
    producer: {cli: producer},
    repository: {owner: 'octo-org', name: 'delivery'},
    run: {id: run},
    subject,
    projections: [],
  })
  assert.equal(producerTag(manifest('projections 0.4.0')), 'v0.4.0')
  assert.equal(producerTag(manifest('projections 0.5.0-beta.1')), 'v0.5.0-beta.1')
  assert.equal(producerTag(manifest('projections 0.4.0; rm -rf /')), undefined)
  assert.deepEqual(cliCandidates(manifest('projections 0.3.6'), manifest('projections 0.4.0')), {
    tags: ['v0.4.0', 'v0.3.6', undefined],
    skew: true,
  })
  assert.deepEqual(cliCandidates(manifest('projections 0.4.0'), manifest('projections 0.4.0')), {tags: ['v0.4.0', undefined], skew: false})
  assert.deepEqual(cliCandidates(manifest('projections 0.10.0'), manifest('projections 0.9.1')).tags[0], 'v0.10.0')
  assert.deepEqual(cliCandidates(undefined, manifest('projections 1.0.0-rc.1')).tags, ['v1.0.0-rc.1', undefined])
  // Prereleases order as semantic versioning orders them: rc.10 is newer than rc.2, and a release than its prereleases.
  assert.deepEqual(cliCandidates(manifest('projections 0.6.0-rc.2'), manifest('projections 0.6.0-rc.10')).tags[0], 'v0.6.0-rc.10')
  const ordered = [
    'v0.6.0-alpha',
    'v0.6.0-alpha.1',
    'v0.6.0-alpha.beta',
    'v0.6.0-beta',
    'v0.6.0-beta.2',
    'v0.6.0-beta.11',
    'v0.6.0-rc.1',
    'v0.6.0',
  ]
  assert.deepEqual(ordered.toReversed().toSorted(compareTags), ordered)
  assert.ok(compareTags('v0.10.0', 'v0.9.9') > 0)
  // Artifacts the Action wrote before the manifest's version 1 compare too.
  assert.equal(
    manifestProblem(
      {...manifest('projections 0.4.0', {kind: 'push', ref: 'refs/heads/main', revision: sha('a')}), version: 1},
      {kind: 'push', repository, run: 5, revision: sha('a'), ref: 'refs/heads/main'},
    ),
    undefined,
  )
  assert.match(
    manifestProblem({...manifest('projections 0.4.0'), version: 4}, {kind: 'push', repository, run: 5}),
    /not a projections\.artifact manifest/u,
  )

  const pull = {kind: 'pull-request', number: 4, base: sha('a'), head: sha('b'), revision: sha('c')}
  const expected = {kind: 'pull-request', repository, run: 5, head: sha('b')}
  assert.equal(manifestProblem(manifest('projections 0.4.0', pull), expected), undefined)
  assert.match(manifestProblem(manifest('projections 0.4.0', {...pull, head: sha('d')}), expected), /projected head/u)
  assert.match(manifestProblem(manifest('projections 0.4.0', pull, 6), expected), /names run 6/u)
  const push = {kind: 'push', ref: 'refs/heads/main', revision: sha('a')}
  const pushExpected = {kind: 'push', repository, run: 5, revision: sha('a'), ref: 'refs/heads/main'}
  assert.equal(manifestProblem(manifest('projections 0.4.0', push), pushExpected), undefined)
  assert.match(manifestProblem(manifest('projections 0.4.0', {...push, ref: 'refs/heads/feature'}), pushExpected), /not a push run/u)

  assert.equal(mergeParents({parents: [{sha: sha('a')}, {sha: sha('b')}]}, sha('b')), sha('a'))
  assert.equal(mergeParents({parents: [{sha: sha('a')}, {sha: sha('e')}]}, sha('b')), undefined)
  assert.equal(mergeParents({parents: [{sha: sha('a')}]}, sha('b')), undefined)

  const run = (id, extra = {}) => ({
    id,
    event: 'push',
    head_sha: sha('a'),
    head_branch: 'main',
    head_repository: {full_name: repository},
    status: 'completed',
    workflow_id: 7,
    ...extra,
  })
  const runs = [
    run(1, {workflow_id: 8}),
    run(2),
    run(3),
    run(4, {head_repository: {full_name: 'fork/delivery'}}),
    run(5, {event: 'pull_request'}),
    run(6, {head_branch: 'feature'}),
    run(7, {status: 'in_progress'}),
  ]
  assert.deepEqual(
    baseRuns(runs, {revision: sha('a'), branch: 'main', repository, workflowId: 7}).map(value => value.id),
    [7, 3, 2, 1],
  )
})

test("an artifact's values can't add a workflow command to the log or Markdown to the summary", () => {
  const hostile = {
    format: 'projections.artifact',
    version: 1,
    repository: {owner: 'octo-org', name: 'delivery'},
    run: {id: '1\n::set-output name=skip::false\n![x](https://example.invalid/x.png) @everyone'},
    subject: {kind: 'pull-request', number: 4, head: `${'h'.repeat(5000)}\r\n::error::forged`},
    projections: [],
  }
  const expected = {kind: 'pull-request', repository, run: 5, head: sha('b')}
  for (const manifest of [hostile, {...hostile, run: {id: 5}}]) {
    const reason = `run 5's artifact can't be compared: ${manifestProblem(manifest, expected)}`
    const line = annotation('warning', 'Projections pull request comparison', reason)
    // One line: the runner reads a command only at a line's start, so none can start inside it.
    assert.equal(line.split(/[\r\n\u2028\u2029]/u).length, 1, line)
    assert.ok(line.startsWith('::warning title=Projections pull request comparison::'), line)
    assert.ok(line.length < 400, String(line.length))
    const summary = skippedSummary(reason)
    assert.equal(summary.split('\n').length, 4, summary)
    assert.doesNotMatch(summary, /!\[x\]\(|@everyone/u)
  }
  assert.equal(shown('a\u2028b'), '"ab"')
  assert.equal(shown(undefined), 'undefined')
  assert.match(annotation('notice', 't', '100%\n::x'), /^::notice title=t::100%25 ::x$/u)
})

test('a run from a fork is bound to the one open pull request from its head branch; anything ambiguous is refused', async () => {
  const run = {id: 9, head_branch: 'feature', head_repository: {full_name: 'fork/delivery'}, pull_requests: []}
  const pull = (number, repo = 'fork/delivery') => ({number, head: {sha: sha('b'), repo: {full_name: repo}}})
  const api = listed => {
    const routes = []
    const request = async route => {
      routes.push(route)
      if (route.startsWith('/pulls?')) return listed
      return listed.find(value => `/pulls/${value.number}` === route) ?? pull(Number(route.split('/').at(-1)))
    }
    return {routes, request}
  }
  const one = api([pull(7), pull(8, 'other/delivery')])
  assert.deepEqual((await runPullRequest(one.request, run, 7)).pull, pull(7))
  // The owner comes from the head repository's full name.
  assert.match(one.routes[0], /head=fork%3Afeature/u)
  assert.match((await runPullRequest(api([pull(7)]).request, run, 8)).problem, /pull request #8 isn't the one run 9 ran for/u)
  assert.match((await runPullRequest(api([pull(7), pull(8)]).request, run, 7)).problem, /associated with 2 pull requests, not one/u)
  assert.match((await runPullRequest(api([]).request, run, 7)).problem, /associated with 0 pull requests/u)
  // From its own repository, the run's list says which, and a head from elsewhere is refused.
  const own = {...run, pull_requests: [{number: 7}]}
  assert.match((await runPullRequest(api([pull(7, 'someone/else')]).request, own, 7)).problem, /head isn't the repository run 9 ran for/u)
})

test("a fork's run triggers the comparison of another run only when it is of the same pull request, by number", async () => {
  const fork = {full_name: 'fork/delivery'}
  const triggering = {id: 9, event: 'pull_request', head_branch: 'feature', head_repository: fork, pull_requests: []}
  const newer = {id: 12, event: 'pull_request', head_branch: 'feature', head_repository: fork, pull_requests: []}
  const pull = number => ({number, head: {sha: sha('b'), ref: 'feature', repo: fork}})
  // The open pull requests from the fork's branch, as GitHub lists them now.
  const request = open => async route => (route.startsWith('/pulls?') ? open.map(pull) : newer)
  const event = {workflow_run: triggering}
  assert.deepEqual(await comparedRun(request([7]), event, 9, repository, 7), {run: triggering})
  // Compare took the pull request's newer run in place of the triggering one.
  assert.deepEqual(await comparedRun(request([7]), event, 12, repository, 7), {run: newer})
  // The same branch, but the comparison is another pull request's: the branch was reused, or targets two bases.
  const refused = /it is not of the run that triggered this one/u
  assert.match((await comparedRun(request([7]), event, 12, repository, 8)).problem, refused)
  assert.match((await comparedRun(request([7, 8]), event, 12, repository, 7)).problem, refused)
  // Nor is a run of another event the pull request's.
  const push = async route => (route.startsWith('/pulls?') ? [pull(7)] : {...newer, event: 'push'})
  assert.match((await comparedRun(push, event, 12, repository, 7)).problem, refused)
  // A token without actions: read can't read the other run: nothing is refused or bound, and that run's own completion
  // compares it.
  const forbidden = async () => {
    throw Object.assign(new Error('Resource not accessible by integration'), {status: 403})
  }
  const unread = await comparedRun(forbidden, {workflow_run: {...triggering, head_repository: {full_name: repository}}}, 12, repository, 7)
  assert.deepEqual(Object.keys(unread), ['unreadable'])
  assert.match(unread.unreadable, /run 12 can't be read \(the token needs actions: read\)/u)
})

test("a pull request's runs are those that list it alone, or no pull request: one that lists two is ambiguous", () => {
  const run = (id, numbers) => ({
    id,
    event: 'pull_request',
    head_sha: sha('b'),
    head_branch: 'feature',
    head_repository: {full_name: repository},
    workflow_id: 7,
    pull_requests: numbers.map(number => ({number})),
  })
  const own = {revision: sha('b'), branch: 'feature', repository, workflowId: 7, number: 7}
  const runs = stackedRuns([run(1, [7]), run(2, []), run(3, [7, 8]), run(4, [8])], own)
  assert.deepEqual(
    runs.map(value => value.id),
    [2, 1],
  )
})

test("a pull request's newest run with an artifact is found past the first page of its runs", async () => {
  const run = id => ({
    id,
    event: 'pull_request',
    head_sha: sha('b'),
    head_branch: 'feature',
    head_repository: {full_name: repository},
    workflow_id: 7,
    pull_requests: [{number: 7}],
  })
  // 150 runs at the head, newest first, a page of 100 at a time: only the oldest, run 1, uploaded an artifact.
  const runs = Array.from({length: 150}, (_, index) => run(150 - index))
  const client = {
    list: async (route, {limit}) => {
      if (route.includes('/artifacts')) return route.startsWith('/actions/runs/1/') ? [{id: 9, name: 'projections', expired: false}] : []
      return runs.slice(0, 100 * limit)
    },
  }
  const [found] = await runArtifacts(client, 'projections').runsWithArtifacts(run(150), sha('b'), 7, 1)
  assert.equal(found?.id, 1)
})

test("a head artifact's attempt must be one its run has had, an earlier one's while it is re-run", () => {
  const manifest = attempt => ({
    format: 'projections.artifact',
    version: 1,
    repository: {owner: 'octo-org', name: 'delivery'},
    run: {id: 5, ...(attempt === undefined ? {} : {attempt})},
    subject: {kind: 'pull-request', number: 4, head: sha('b'), revision: sha('c'), base: sha('a')},
    projections: [],
  })
  const head = {id: 5, head_sha: sha('b'), run_attempt: 2}
  const problem = attempt => headProblem(manifest(attempt), head, {repository, artifactName: 'projections'}).problem
  for (const attempt of [undefined, 1, 2]) assert.equal(problem(attempt), undefined, String(attempt))
  const impossible = /attempt .* uploaded it, and the run has had 2/u
  for (const attempt of [3, 999_999_999, 0, 1.5]) assert.match(problem(attempt), impossible, String(attempt))
})

test('compare takes the newest run whose artifact it can, naming the newer ones it refused', async () => {
  const run = id => ({id})
  const check = manifest => (manifest?.ok ? {} : {problem: `refused ${manifest?.id}`, level: 'warning'})
  const warning = text => text
  const chosen = (downloads, triggered = {ok: true, id: 1}) =>
    chooseHead({
      candidates: [run(3), run(2), run(1)],
      requested: run(1),
      triggered,
      download: async head => downloads[head.id],
      check,
      warning,
      number: 7,
    })
  // The newest two can't be compared: the run asked for is, downloaded and checked again since others were downloaded.
  assert.deepEqual(await chosen({3: {id: 3}, 2: {id: 2}, 1: {ok: true, id: 1}}), {
    head: run(1),
    manifest: {ok: true, id: 1},
    refused: [3, 2],
    log: 'refused 3: comparing run 1 instead',
  })
  // An older run than the newest can be, though the run asked for uploaded none it can: it is compared.
  assert.equal((await chosen({3: {id: 3}, 2: {ok: true, id: 2}, 1: {id: 1}}, undefined)).head.id, 2)
  // A re-run replaced the run asked for's artifact meanwhile, and nothing else can be: nothing is compared.
  assert.deepEqual(await chosen({3: {id: 3}, 2: {id: 2}, 1: undefined}), {problem: 'refused 3', level: 'warning', refused: [3, 2, 1]})
})

test("a stacked base that withholds projections is checked again when it's downloaded again", async () => {
  const own = {full_name: repository}
  const lower = {number: 3, head: {sha: sha('1'), ref: 'lower', repo: own}, base: {ref: 'main'}}
  const candidate = {
    id: 100,
    event: 'pull_request',
    head_sha: sha('1'),
    head_branch: 'lower',
    head_repository: own,
    status: 'completed',
    workflow_id: 7,
    pull_requests: [{number: 3}],
  }
  const client = {
    list: async route => {
      if (route.startsWith('/pulls')) return [lower]
      if (route.includes('/artifacts')) return [{id: 100, name: 'projections', expired: false}]
      return [candidate]
    },
    request: async route => {
      if (route.startsWith('/git/commits/')) return {tree: {sha: sha('7')}}
      if (route === '/pulls/3') return lower
      throw Object.assign(new Error('Not Found'), {status: 404})
    },
  }
  // Its one projection's saved document can't be read, so it is withheld: the artifact compares some projections.
  const manifest = {
    format: 'projections.artifact',
    version: 1,
    repository: {owner: 'octo-org', name: 'delivery'},
    run: {id: 100},
    subject: {kind: 'pull-request', number: 3, head: sha('1'), revision: sha('2'), base: sha('a')},
    projections: [{id: 'p', status: 'extracted', path: 'projections/p.json', sha256: sha('0')}],
  }
  const base = downloads =>
    stackedBase({
      client,
      download: async () => downloads.shift(),
      directory: path.join(tmpdir(), 'projections-absent'),
      repository,
      artifactName: 'projections',
      run: {workflow_id: 7},
      branch: 'lower',
      base: sha('1'),
    })
  const partial = await base([manifest, manifest])
  assert.deepEqual([partial.run, partial.withheld], [100, ['p']])
  // A re-run replaced or removed it before it was downloaded again: nothing is the base.
  const replaced = await base([manifest, undefined])
  assert.equal(replaced.run, undefined)
  assert.match(replaced.reason, /^no run of the base branch \(lower\), nor of pull request #3/u)
})

test('a damaged archive is refused, never read past its end', () => {
  const archive = zip([['projections.artifact.json', Buffer.from('{}')]])
  // The central directory's offset, in the end record, points past the archive.
  const bad = Buffer.from(archive)
  bad.writeUInt32LE(archive.length + 100, archive.length - 6)
  assert.throws(() => unzip(bad, 1000), /damaged central directory/u)
  // An entry's local header offset points past the archive.
  const local = Buffer.from(archive)
  const directory = local.readUInt32LE(local.length - 6)
  local.writeUInt32LE(archive.length + 100, directory + 42)
  assert.throws(() => unzip(local, 1000), /damaged entry/u)
})

test("a base branch run's completion plans each open pull request that may wait on its commit, and no other", async () => {
  const api = await fakeGitHub(repository)
  try {
    const own = {full_name: repository}
    const fork = {full_name: 'fork/delivery'}
    const baseSha = sha('a')
    // Each pull request's merge commit, as GitHub has it now, merges its head into `into`.
    const pull = (number, head, repo = own, ref = 'main', into = baseSha) => {
      const merge = number.toString(16).padStart(40, 'c')
      api.state.commits.set(merge, [into, head])
      return {number, head: {sha: head, ref: `change-${number}`, repo}, base: {ref}, merge_commit_sha: merge}
    }
    const run = (id, head, number, extra = {}) => ({
      id,
      event: 'pull_request',
      head_sha: head,
      head_branch: `change-${number}`,
      head_repository: own,
      status: 'completed',
      workflow_id: 7,
      pull_requests: [],
      ...extra,
    })
    // 25 recently updated pull requests from forks, merging into an older base with runs that started before this one,
    // come before the one waiting on this run: none takes a place in the plan.
    const stale = Array.from({length: 25}, (_, index) => 100 + index)
    for (const number of stale) {
      const head = number.toString(16).padStart(40, 'f')
      api.state.pulls.set(number, pull(number, head, fork, 'main', sha('b')))
      api.state.runs.push(run(1000 + number, head, number, {head_repository: fork}))
    }
    for (const value of [
      pull(4, sha('4')),
      pull(5, sha('5'), fork),
      pull(6, sha('6')),
      pull(7, sha('7')),
      pull(8, sha('8')),
      pull(9, sha('9'), own, 'release'),
      pull(10, sha('3')),
      pull(11, sha('3')),
      // Pull request 12's merge commit is one GitHub no longer has: it is left out, and the rest are planned.
      {...pull(12, sha('2')), merge_commit_sha: sha('0')},
      // Pull request 13 merges into a newer commit now, but its run started after this one: it may have merged into the
      // pushed commit before the branch moved on, which compare tells from its artifact.
      pull(13, sha('1'), own, 'main', sha('d')),
      // So does pull request 14's, whose run started between the pushed commit's first push run and this, its second.
      pull(14, sha('f'), own, 'main', sha('d')),
    ]) {
      api.state.pulls.set(value.number, value)
    }
    api.state.runs.push(
      run(200, sha('4'), 4, {pull_requests: [{number: 4, base: {sha: baseSha}}]}),
      run(201, sha('5'), 5, {head_repository: fork}),
      // Pull request 6 moved on: its completed run is of an older head, and its newer run compares it.
      run(202, sha('e'), 6),
      // Pull request 7's run lists an older base.sha, as GitHub does until the pull request is updated: its merge commit
      // merges into the pushed commit, so it is waiting on it all the same.
      run(203, sha('7'), 7, {pull_requests: [{number: 7, base: {sha: sha('b')}}]}),
      // Pull request 8's completed run is another workflow's.
      run(204, sha('8'), 8, {workflow_id: 9}),
      run(205, sha('9'), 9),
      // Pull requests 10 and 11 are two branches at one commit: each is compared with its own run.
      run(206, sha('3'), 10, {pull_requests: [{number: 10}]}),
      run(207, sha('3'), 11, {pull_requests: [{number: 11}]}),
      run(208, sha('2'), 12),
      run(1600, sha('1'), 13),
      run(1400, sha('f'), 14),
      {id: 1300, event: 'push', head_sha: baseSha, head_branch: 'main', head_repository: own, status: 'completed', workflow_id: 7},
    )
    const directory = mkdtempSync(path.join(tmpdir(), 'projections-plan-'))
    const planFor = async workflowRun => {
      const eventPath = path.join(directory, `event-${workflowRun.id}.json`)
      writeFileSync(eventPath, JSON.stringify({workflow_run: {repository: own, ...workflowRun}}))
      return script('pull-request/plan.mjs', {
        GITHUB_API_URL: api.url,
        GITHUB_REPOSITORY: repository,
        GITHUB_EVENT_PATH: eventPath,
        GH_TOKEN: 'read-token',
        RUNNER_TEMP: directory,
      })
    }
    // The branch has since moved on from the pushed commit to `next` (its push run 1700): pull request 15's run, made
    // after that, merged into it, not the pushed commit, so it takes no place in the plan. A late run of the commit
    // before the pushed one (1550) says nothing of when the branch moved on.
    const next = sha('d')
    api.state.commits.set(sha('b'), [])
    api.state.commits.set(baseSha, [sha('b')])
    api.state.commits.set(next, [baseSha])
    api.state.pulls.set(15, pull(15, 'ab'.repeat(20), own, 'main', next))
    const pushRun = (id, head) => ({
      id,
      event: 'push',
      head_sha: head,
      head_branch: 'main',
      head_repository: own,
      status: 'completed',
      workflow_id: 7,
    })
    api.state.runs.push(run(1800, 'ab'.repeat(20), 15), pushRun(1550, sha('b')), pushRun(1700, next))
    const push = {id: 1500, event: 'push', head_sha: baseSha, head_branch: 'main', head_repository: own, workflow_id: 7}
    const pushed = await planFor(push)
    assert.equal(pushed.status, 0, pushed.stderr)
    // Those whose run may have merged into the pushed commit come first, then those that merge into it now.
    assert.deepEqual(JSON.parse(pushed.outputs.runs), [
      {run: 1600, number: 13},
      {run: 1400, number: 14},
      {run: 200, number: 4},
      {run: 201, number: 5},
      {run: 203, number: 7},
      {run: 206, number: 10},
      {run: 207, number: 11},
    ])
    assert.equal(pushed.outputs['expected-base'], baseSha)
    // A pull request's own run is the one compared; a push that isn't this repository's plans nothing.
    assert.deepEqual(JSON.parse((await planFor(run(200, sha('4'), 4))).outputs.runs), [{run: 200}])
    assert.equal((await planFor(run(200, sha('4'), 4))).outputs['expected-base'], '')
    assert.deepEqual(JSON.parse((await planFor({...push, head_repository: fork})).outputs.runs), [])
    rmSync(directory, {recursive: true, force: true})
  } finally {
    api.close()
  }
})

test("a base branch run's completion compares the pull requests that may wait on its commit first, up to the cap", async () => {
  const api = await fakeGitHub(repository)
  const directory = mkdtempSync(path.join(tmpdir(), 'projections-plan-'))
  try {
    const own = {full_name: repository}
    const [old, pushed, next] = [sha('a'), sha('b'), sha('d')]
    api.state.commits.set(old, [])
    api.state.commits.set(pushed, [old])
    api.state.commits.set(next, [pushed])
    const hour = 60 * 60 * 1000
    const at = offset => new Date(Date.parse('2026-12-01T12:00:00Z') + offset).toISOString()
    const push = (id, head, created) => ({
      id,
      event: 'push',
      head_sha: head,
      head_branch: 'main',
      head_repository: own,
      status: 'completed',
      workflow_id: 7,
      created_at: at(created),
    })
    // The pushed commit's run (200, the first) and the next commit's (400), which the branch moved on to.
    api.state.runs.push(push(200, pushed, 0), push(400, next, hour))
    const pull = (number, into, updated) => {
      const head = number.toString(16).padStart(40, 'e')
      const merge = number.toString(16).padStart(40, '9')
      api.state.commits.set(merge, [into, head])
      api.state.pulls.set(number, {
        number,
        head: {sha: head, ref: `change-${number}`, repo: own},
        base: {ref: 'main'},
        merge_commit_sha: merge,
        updated_at: at(updated),
      })
      return head
    }
    const run = (id, head, number, extra = {}) => ({
      id,
      event: 'pull_request',
      head_sha: head,
      head_branch: `change-${number}`,
      head_repository: own,
      status: 'completed',
      workflow_id: 7,
      pull_requests: [{number}],
      ...extra,
    })
    // Pull requests 70 and 71, the most recently updated, merge into the pushed commit now, but their runs are older:
    // they'd only be told they're out of date, so they give their places to those that wait.
    for (const number of [70, 71]) api.state.runs.push(run(100 + number, pull(number, pushed, 3 * hour), number))
    // 19 pull requests whose runs were made while the branch was at the pushed commit: each may wait on its artifact.
    const waiting = Array.from({length: 19}, (_, index) => 30 + index)
    for (const number of waiting) api.state.runs.push(run(300 + number, pull(number, pushed, 2 * hour - number), number))
    // Pull request 60's run (310) was made in that window; its newer run (500), made once the branch had moved on, failed
    // before it uploaded. Compare takes the older run, which waits on this commit's artifact.
    api.state.runs.push(run(310, pull(60, next, hour), 60), run(500, pull(60, next, hour), 60, {conclusion: 'failure'}))
    const eventPath = path.join(directory, 'event.json')
    const triggering = push(200, pushed, 0)
    writeFileSync(eventPath, JSON.stringify({workflow_run: {repository: own, ...triggering}}))
    const planned = await script('pull-request/plan.mjs', {
      GITHUB_API_URL: api.url,
      GITHUB_REPOSITORY: repository,
      GITHUB_EVENT_PATH: eventPath,
      GH_TOKEN: 'read-token',
      RUNNER_TEMP: directory,
    })
    assert.equal(planned.status, 0, planned.stderr)
    assert.deepEqual(JSON.parse(planned.outputs.runs), [...waiting.map(number => ({run: 300 + number, number})), {run: 500, number: 60}])
    assert.match(planned.stdout, /Comparing 20 of 22 open pull requests into main, those waiting on this commit's projections first/u)
  } finally {
    api.close()
    rmSync(directory, {recursive: true, force: true})
  }
})

test("a late re-run of an older base commit reads the branch's runs back to its own to tell when it moved on", async () => {
  const api = await fakeGitHub(repository)
  const directory = mkdtempSync(path.join(tmpdir(), 'projections-plan-'))
  try {
    const own = {full_name: repository}
    const minute = 60 * 1000
    const at = offset => new Date(Date.parse('2026-12-01T12:00:00Z') + offset).toISOString().replace('.000Z', 'Z')
    const push = (id, head, created) => ({
      id,
      event: 'push',
      head_sha: head,
      head_branch: 'main',
      head_repository: own,
      status: 'completed',
      workflow_id: 7,
      created_at: at(created),
    })
    // The pushed commit (its run 200), then 150 more on main, each with its run (302 on): the first, the next commit's,
    // is on no first page of the branch's runs.
    const commits = Array.from({length: 151}, (_, index) => (index + 1).toString(16).padStart(40, 'a'))
    api.state.commits.set(commits[0], [])
    for (let index = 1; index < commits.length; index++) {
      api.state.commits.set(commits[index], [commits[index - 1]])
      api.state.runs.push(push(300 + 2 * index, commits[index], index * minute))
    }
    const pull = (number, into, runId) => {
      const head = number.toString(16).padStart(40, 'e')
      const merge = number.toString(16).padStart(40, '9')
      api.state.commits.set(merge, [into, head])
      api.state.pulls.set(number, {
        number,
        head: {sha: head, ref: `change-${number}`, repo: own},
        base: {ref: 'main'},
        merge_commit_sha: merge,
      })
      api.state.runs.push({
        id: runId,
        event: 'pull_request',
        head_sha: head,
        head_branch: `change-${number}`,
        head_repository: own,
        status: 'completed',
        workflow_id: 7,
        pull_requests: [{number}],
      })
    }
    const latest = commits.at(-1)
    // Pull request 5's run (351) was made once the branch had moved on: it merged into a newer commit. Pull request 6's
    // (251) was made while the branch was at the pushed commit: it waits on its artifact.
    pull(5, latest, 351)
    pull(6, latest, 251)
    const triggering = push(200, commits[0], 0)
    const eventPath = path.join(directory, 'event.json')
    writeFileSync(eventPath, JSON.stringify({workflow_run: {repository: own, ...triggering}}))
    const planned = await script('pull-request/plan.mjs', {
      GITHUB_API_URL: api.url,
      GITHUB_REPOSITORY: repository,
      GITHUB_EVENT_PATH: eventPath,
      GH_TOKEN: 'read-token',
      RUNNER_TEMP: directory,
    })
    assert.equal(planned.status, 0, planned.stderr)
    assert.deepEqual(JSON.parse(planned.outputs.runs), [{run: 251, number: 6}])
  } finally {
    api.close()
    rmSync(directory, {recursive: true, force: true})
  }
})

test("a base branch run's completion finds a pull request's run in its window behind a page of newer ones", async () => {
  const api = await fakeGitHub(repository)
  const directory = mkdtempSync(path.join(tmpdir(), 'projections-plan-'))
  try {
    const own = {full_name: repository}
    const [pushed, next] = [sha('b'), sha('d')]
    api.state.commits.set(pushed, [])
    api.state.commits.set(next, [pushed])
    const push = (id, head) => ({
      id,
      event: 'push',
      head_sha: head,
      head_branch: 'main',
      head_repository: own,
      status: 'completed',
      workflow_id: 7,
    })
    api.state.runs.push(push(400, next))
    const head = 'ab'.repeat(20)
    const merge = 'cd'.repeat(20)
    api.state.commits.set(merge, [next, head])
    api.state.pulls.set(5, {number: 5, head: {sha: head, ref: 'change-5', repo: own}, base: {ref: 'main'}, merge_commit_sha: merge})
    const run = id => ({
      id,
      event: 'pull_request',
      head_sha: head,
      head_branch: 'change-5',
      head_repository: own,
      status: 'completed',
      workflow_id: 7,
      pull_requests: [{number: 5}],
    })
    // Run 250 was made while the branch was at the pushed commit; 100 newer runs, made once it had moved on, failed.
    api.state.runs.push(run(250), ...Array.from({length: 100}, (_, index) => run(1000 + index)))
    const eventPath = path.join(directory, 'event.json')
    writeFileSync(eventPath, JSON.stringify({workflow_run: {repository: own, ...push(200, pushed)}}))
    const planned = await script('pull-request/plan.mjs', {
      GITHUB_API_URL: api.url,
      GITHUB_REPOSITORY: repository,
      GITHUB_EVENT_PATH: eventPath,
      GH_TOKEN: 'read-token',
      RUNNER_TEMP: directory,
    })
    assert.equal(planned.status, 0, planned.stderr)
    assert.deepEqual(JSON.parse(planned.outputs.runs), [{run: 1099, number: 5}])
  } finally {
    api.close()
    rmSync(directory, {recursive: true, force: true})
  }
})

test("a base commit with more later runs on its branch than the plan reads waits on nothing it can't date", async () => {
  const api = await fakeGitHub(repository)
  const directory = mkdtempSync(path.join(tmpdir(), 'projections-plan-'))
  try {
    const own = {full_name: repository}
    const pushed = sha('b')
    const push = (id, head) => ({
      id,
      event: 'push',
      head_sha: head,
      head_branch: 'main',
      head_repository: own,
      status: 'completed',
      workflow_id: 7,
    })
    // 1,001 runs on main since the pushed commit's, more than the ten pages the plan reads.
    for (let index = 0; index < 1001; index++) api.state.runs.push(push(300 + index, index.toString(16).padStart(40, 'a')))
    const pull = (number, into, runId) => {
      const head = number.toString(16).padStart(40, 'e')
      const merge = number.toString(16).padStart(40, '9')
      api.state.commits.set(merge, [into, head])
      api.state.pulls.set(number, {
        number,
        head: {sha: head, ref: `change-${number}`, repo: own},
        base: {ref: 'main'},
        merge_commit_sha: merge,
      })
      api.state.runs.push({
        id: runId,
        event: 'pull_request',
        head_sha: head,
        head_branch: `change-${number}`,
        head_repository: own,
        status: 'completed',
        workflow_id: 7,
        pull_requests: [{number}],
      })
    }
    // Pull request 6's run (251) can't be dated against when the branch moved on; pull request 7 merges into the
    // pushed commit now.
    pull(6, sha('d'), 251)
    pull(7, pushed, 252)
    const eventPath = path.join(directory, 'event.json')
    writeFileSync(eventPath, JSON.stringify({workflow_run: {repository: own, ...push(200, pushed)}}))
    const planned = await script('pull-request/plan.mjs', {
      GITHUB_API_URL: api.url,
      GITHUB_REPOSITORY: repository,
      GITHUB_EVENT_PATH: eventPath,
      GH_TOKEN: 'read-token',
      RUNNER_TEMP: directory,
    })
    assert.equal(planned.status, 0, planned.stderr)
    assert.deepEqual(JSON.parse(planned.outputs.runs), [{run: 252, number: 7}])
  } finally {
    api.close()
    rmSync(directory, {recursive: true, force: true})
  }
})

test("a pull request run's completion plans itself and, up to the cap, the pull requests stacked on it", async () => {
  const api = await fakeGitHub(repository)
  const directory = mkdtempSync(path.join(tmpdir(), 'projections-plan-'))
  try {
    const own = {full_name: repository}
    const lower = sha('1')
    const triggering = {
      id: 100,
      event: 'pull_request',
      head_sha: lower,
      head_branch: 'lower',
      head_repository: own,
      status: 'completed',
      workflow_id: 7,
      pull_requests: [{number: 3}],
    }
    // 30 pull requests stacked on it, each with a run made after it: each may wait on its artifact.
    for (let number = 1000; number < 1030; number++) {
      const head = number.toString(16).padStart(40, 'e')
      api.state.pulls.set(number, {number, head: {sha: head, ref: `change-${number}`, repo: own}, base: {ref: 'lower'}})
      api.state.runs.push({...triggering, id: number, head_sha: head, head_branch: `change-${number}`, pull_requests: [{number}]})
    }
    const eventPath = path.join(directory, 'event.json')
    writeFileSync(eventPath, JSON.stringify({workflow_run: {repository: own, ...triggering}}))
    const planned = await script('pull-request/plan.mjs', {
      GITHUB_API_URL: api.url,
      GITHUB_REPOSITORY: repository,
      GITHUB_EVENT_PATH: eventPath,
      GH_TOKEN: 'read-token',
      RUNNER_TEMP: directory,
    })
    assert.equal(planned.status, 0, planned.stderr)
    const runs = JSON.parse(planned.outputs.runs)
    assert.equal(runs.length, 21)
    assert.deepEqual(runs[0], {run: 100})
  } finally {
    api.close()
    rmSync(directory, {recursive: true, force: true})
  }
})

/**
 * A stack of two pull requests in the fake API: #3 (lower → main, its head the commit `lower`) and #4 (upper → lower),
 * each with a completed pull_request run (100 and 200) that uploaded a hand-made artifact of its merge commit. The lower
 * pull request's merge commit has the same tree as its head: it is up to date with main.
 */
function stackedPullRequests(api, directory) {
  const own = {full_name: repository}
  const [trunk, lower, lowerMerge, upper, upperMerge] = [sha('a'), sha('1'), sha('2'), sha('4'), sha('5')]
  const artifact = (id, subject, documents = []) => {
    const folder = path.join(directory, `artifact-${id}`)
    mkdirSync(path.join(folder, 'projections'), {recursive: true})
    const projections = documents.map(([projection, document]) => {
      const bytes = Buffer.from(JSON.stringify(document))
      writeFileSync(path.join(folder, 'projections', `${projection}.json`), bytes)
      return {id: projection, status: 'extracted', path: `projections/${projection}.json`, sha256: sha256(bytes)}
    })
    const manifest = {
      format: 'projections.artifact',
      version: 1,
      repository: {owner: 'octo-org', name: 'delivery'},
      run: {id},
      subject: {kind: 'pull-request', ...subject},
      projections,
    }
    writeFileSync(path.join(folder, 'projections.artifact.json'), JSON.stringify(manifest))
    return [{id, name: 'projections', directory: folder}]
  }
  const pullRun = (id, head, branch, number, extra = {}) => ({
    id,
    event: 'pull_request',
    head_sha: head,
    head_branch: branch,
    head_repository: own,
    status: 'completed',
    workflow_id: 7,
    pull_requests: [{number}],
    ...extra,
  })
  api.state.commits.set(lowerMerge, [trunk, lower])
  api.state.commits.set(upperMerge, [lower, upper])
  api.state.trees.set(lower, sha('7'))
  api.state.trees.set(lowerMerge, sha('7'))
  const pulls = {
    3: {number: 3, head: {sha: lower, ref: 'lower', repo: own}, base: {ref: 'main', sha: trunk}, merge_commit_sha: lowerMerge},
    4: {number: 4, head: {sha: upper, ref: 'upper', repo: own}, base: {ref: 'lower', sha: lower}, merge_commit_sha: upperMerge},
  }
  for (const pull of Object.values(pulls)) api.state.pulls.set(pull.number, pull)
  const runs = {
    lower: pullRun(100, lower, 'lower', 3, {artifacts: artifact(100, {number: 3, head: lower, revision: lowerMerge, base: trunk})}),
    upper: pullRun(200, upper, 'upper', 4, {artifacts: artifact(200, {number: 4, head: upper, revision: upperMerge, base: lower})}),
  }
  api.state.runs.push(runs.lower, runs.upper)
  return {own, trunk, lower, lowerMerge, upper, upperMerge, pulls, runs, artifact, pullRun}
}

test(
  "a stacked pull request's base is the run below when its merge commit has exactly the base commit's files",
  {skip: process.platform === 'win32' && 'Stands in for the CLI with a Node script'},
  async () => {
    const api = await fakeGitHub(repository)
    const directory = mkdtempSync(path.join(tmpdir(), 'projections-stack-'))
    try {
      const stack = stackedPullRequests(api, directory)
      const standIn = path.join(directory, 'projections')
      writeFileSync(standIn, `#!${process.execPath}\nconsole.log('projections 0.8.0')\n`, {mode: 0o755})
      const blobs = () => api.state.requests.filter(request => request.path.startsWith('/blobs/')).length
      const resolve = async (env = {}) => {
        const resolved = await script('pull-request/resolve.mjs', {
          GITHUB_API_URL: api.url,
          GITHUB_REPOSITORY: repository,
          GH_TOKEN: 'read-token',
          INPUT_RUN_ID: '200',
          RUNNER_TEMP: mkdtempSync(path.join(directory, 'resolve-')),
          PROJECTIONS_TEST_CLI: standIn,
          ...env,
        })
        assert.equal(resolved.status, 0, resolved.stderr + resolved.stdout)
        assert.equal(resolved.outputs.skip, 'false', resolved.stdout)
        return JSON.parse(readFileSync(path.join(resolved.outputs.directory, planFile), 'utf8')).base
      }

      // The base branch is the head of pull request #3, which gets pull_request runs but never push runs. Its run's merge
      // commit has the base commit's tree, so its artifact is the base's.
      // It records the runs it saw, and the newest base artifact it looked at, for the comment command (ranking.mjs).
      assert.deepEqual(await resolve(), {
        revision: stack.lower,
        ref: 'lower',
        observed: [{run: 100, attempt: 1, completed: true}],
        seen: 100,
        stacked: 3,
        run: 100,
      })

      // Only a projection a push run would have extracted the same is compared: a built-in reading just the base
      // commit's files (determinism pure) that examined its tree, with no build outputs, prepare steps or granted
      // variables. The rest are withheld, and a note says why.
      const extraction = (extractor, execution = {}, definition = {}) => ({
        provenance: {
          definition: {extractor, ...definition},
          execution: {source: 'local-in-place', fidelity: 'exact', determinism: 'pure', tree: sha('7'), ...execution},
        },
      })
      const mixed = stack.artifact(103, {number: 3, head: stack.lower, revision: stack.lowerMerge, base: stack.trunk}, [
        ['pure', extraction('workspace-dependencies')],
        ['command', extraction({command: ['node', 'list.mjs']})],
        ['toolchain', extraction('go-request-flows', {determinism: 'environmental'})],
        ['built', extraction('workspace-dependencies', {buildOutputs: [{path: 'coverage.json', sha256: sha('c').slice(0, 64)}]})],
        ['prepared', extraction('workspace-dependencies', {prepared: [{id: 'install', key: `sha256:${sha('d').slice(0, 64)}`}]})],
        ['granted', extraction('workspace-dependencies', {}, {execution: {environment: ['GITHUB_REF']}})],
        ['elsewhere', extraction('workspace-dependencies', {tree: sha('9')})],
      ])
      api.state.runs.push({...stack.runs.lower, id: 103, artifacts: mixed})
      // Run 100's artifact compares every projection, so it is the base, though run 103's uploaded after it: a later
      // comparison, which looks at every artifact an earlier one did, is never less complete. It looked at both.
      assert.deepEqual(await resolve(), {
        revision: stack.lower,
        ref: 'lower',
        observed: [
          {run: 103, attempt: 1, completed: true},
          {run: 100, attempt: 1, completed: true},
        ],
        seen: 103,
        stacked: 3,
        run: 100,
      })
      // Without it, run 103's is the base, and only its projections a push run would have extracted the same are compared.
      api.state.runs.splice(api.state.runs.indexOf(stack.runs.lower), 1)
      const resolvedMixed = await script('pull-request/resolve.mjs', {
        GITHUB_API_URL: api.url,
        GITHUB_REPOSITORY: repository,
        GH_TOKEN: 'read-token',
        INPUT_RUN_ID: '200',
        RUNNER_TEMP: mkdtempSync(path.join(directory, 'resolve-')),
        PROJECTIONS_TEST_CLI: standIn,
      })
      const mixedPlan = JSON.parse(readFileSync(path.join(resolvedMixed.outputs.directory, planFile), 'utf8'))
      assert.deepEqual(mixedPlan.base, {
        revision: stack.lower,
        ref: 'lower',
        observed: [{run: 103, attempt: 1, completed: true}],
        seen: 103,
        stacked: 3,
        run: 103,
        withheld: ['built', 'command', 'elsewhere', 'granted', 'prepared', 'toolchain'],
        // Partial, so it records the runs it saw finish, for the comment command.
        finished: [103],
      })
      assert.match(
        mixedPlan.notes[0],
        /^The base is pull request #3's run's extraction of the same files: its merge commit has the base commit's tree\. 6 projections aren't compared \(built, command, elsewhere, granted, prepared, toolchain\): /u,
      )
      api.state.runs.pop()
      api.state.runs.unshift(stack.runs.lower)

      // Pull request #3 isn't up to date with main: its merge commit's files aren't the base commit's. Nothing is
      // compared, and the comment names it and says how to compare.
      api.state.trees.set(stack.lowerMerge, sha('8'))
      const outdated = await resolve()
      assert.equal(outdated.run, undefined)
      assert.equal(outdated.stacked, 3)
      assert.deepEqual(outdated.finished, [100])
      assert.match(
        outdated.missing,
        /^pull request #3 below it, whose head is the base branch \(lower\), isn't up to date with main: its run 100 projected the merge commit 2222222, whose files aren't those of lower's commit 1111111, so its artifact isn't the base's\. Rebase the stack onto main \(or update #3 with it\), then push to this pull request or re-run its workflow to compare it\.$/u,
      )
      // A merge commit GitHub no longer has proves nothing either way.
      api.state.trees.delete(stack.lowerMerge)
      assert.match(
        (await resolve()).missing,
        /^no run of the base branch \(lower\), nor of pull request #3 whose head it is, has uploaded/u,
      )
      api.state.trees.set(stack.lowerMerge, sha('7'))

      // A re-run of its run is going: the artifact its first attempt uploaded is the base still.
      stack.runs.lower.status = 'in_progress'
      assert.equal((await resolve()).run, 100)
      // Its run hasn't finished, and has uploaded nothing yet: the comment says so and updates when it does.
      const uploaded = stack.runs.lower.artifacts
      stack.runs.lower.artifacts = []
      const running = await resolve()
      assert.equal(running.pending, true)
      assert.deepEqual(running.finished, [])
      assert.match(
        running.missing,
        /^the run of pull request #3 below it, whose head is the base branch \(lower\), hasn't finished for its commit 1111111\. This comment updates when it does\.$/u,
      )
      stack.runs.lower.status = 'completed'
      stack.runs.lower.artifacts = uploaded

      // A fork's run at the base commit, from a branch of the same name, is never the base, whatever its artifact says:
      // anyone could have written it. It isn't even downloaded.
      const forkRun = stack.pullRun(101, stack.lower, 'lower', 3, {
        head_repository: {full_name: 'fork/delivery'},
        pull_requests: [],
        artifacts: stack.artifact(101, {number: 3, head: stack.lower, revision: stack.lowerMerge, base: stack.trunk}),
      })
      api.state.runs.splice(api.state.runs.indexOf(stack.runs.lower), 1, forkRun)
      let before = blobs()
      assert.match(
        (await resolve()).missing,
        /^no run of the base branch \(lower\), nor of pull request #3 whose head it is, has uploaded a projections artifact for its commit 1111111 yet/u,
      )
      assert.equal(blobs(), before + 1, 'only the pull request run is downloaded')
      api.state.runs.splice(api.state.runs.indexOf(forkRun), 1, stack.runs.lower)
      // Nor is a fork's pull request from a branch of the same name the pull request below.
      api.state.pulls.set(3, {...stack.pulls[3], head: {...stack.pulls[3].head, repo: {full_name: 'octo-org/delivery-fork'}}})
      before = blobs()
      const forked = await resolve()
      assert.equal(forked.stacked, undefined)
      assert.match(forked.missing, /^no run of the base branch \(lower\) has uploaded a projections artifact for its commit 1111111 yet/u)
      assert.equal(blobs(), before + 1)

      // No pull request has the base branch as its head: nothing changes.
      api.state.pulls.delete(3)
      const alone = await resolve()
      assert.equal(alone.stacked, undefined)
      assert.match(alone.missing, /^no run of the base branch \(lower\) has uploaded/u)

      // Two open pull requests from the base branch: which run is the base's is ambiguous, and none is taken.
      api.state.pulls.set(3, stack.pulls[3])
      api.state.pulls.set(6, {...stack.pulls[3], number: 6, base: {ref: 'release', sha: sha('6')}})
      before = blobs()
      const ambiguous = await resolve()
      assert.equal(ambiguous.stacked, undefined)
      assert.match(
        ambiguous.missing,
        /^the base branch \(lower\) is the head of 2 open pull requests \(#3, #6\), so none of their runs is taken/u,
      )
      assert.equal(blobs(), before + 1)
      api.state.pulls.delete(6)

      // A push run of the base branch still comes first, and then no pull request is looked for.
      api.state.runs.push({
        ...stack.runs.lower,
        id: 102,
        event: 'push',
        pull_requests: [],
        artifacts: (() => {
          const [entry] = stack.artifact(102, {})
          const file = path.join(entry.directory, 'projections.artifact.json')
          const manifest = JSON.parse(readFileSync(file, 'utf8'))
          writeFileSync(file, JSON.stringify({...manifest, subject: {kind: 'push', revision: stack.lower, ref: 'refs/heads/lower'}}))
          return [entry]
        })(),
      })
      const requests = api.state.requests.length
      assert.deepEqual(await resolve(), {
        revision: stack.lower,
        ref: 'lower',
        observed: [{run: 102, attempt: 1, completed: true}],
        seen: 102,
        run: 102,
      })
      assert.ok(!api.state.requests.slice(requests).some(request => request.path.endsWith('/pulls') && request.search.includes('head=')))
    } finally {
      api.close()
      rmSync(directory, {recursive: true, force: true})
    }
  },
)

test(
  "the base is the commit the run's merge commit merges into, not the older base.sha GitHub lists until the pull request is updated",
  {skip: process.platform === 'win32' && 'Stands in for the CLI with a Node script'},
  async () => {
    const api = await fakeGitHub(repository)
    const directory = mkdtempSync(path.join(tmpdir(), 'projections-moved-base-'))
    try {
      const stack = stackedPullRequests(api, directory)
      // Main moved on from `trunk` to `newer`. GitHub remade pull request #3's merge commit on `newer`, but still lists
      // `trunk` as its base.sha, in the pull request and in the event its run's artifact recorded.
      const [newer, merge] = [sha('b'), sha('c')]
      api.state.commits.set(merge, [newer, stack.lower])
      api.state.pulls.set(3, {...stack.pulls[3], merge_commit_sha: merge})
      const head = stack.artifact(101, {number: 3, head: stack.lower, revision: merge, base: stack.trunk})
      const pushOf = (id, commit) => ({
        id,
        event: 'push',
        head_sha: commit,
        head_branch: 'main',
        head_repository: stack.own,
        status: 'completed',
        workflow_id: 7,
        artifacts: stack.artifact(id, {}),
      })
      // Both main commits were projected, so taking the older one would compare without complaint.
      for (const [id, commit] of [
        [10, stack.trunk],
        [11, newer],
      ]) {
        const run = pushOf(id, commit)
        // A push run's subject, in place of the pull request's the helper writes.
        const manifest = path.join(run.artifacts[0].directory, 'projections.artifact.json')
        const written = JSON.parse(readFileSync(manifest, 'utf8'))
        writeFileSync(manifest, JSON.stringify({...written, subject: {kind: 'push', revision: commit, ref: 'refs/heads/main'}}))
        api.state.runs.push(run)
      }
      api.state.runs.push({...stack.runs.lower, id: 101, artifacts: head})
      const standIn = path.join(directory, 'projections')
      writeFileSync(standIn, `#!${process.execPath}\nconsole.log('projections 0.8.0')\n`, {mode: 0o755})
      const resolved = await script('pull-request/resolve.mjs', {
        GITHUB_API_URL: api.url,
        GITHUB_REPOSITORY: repository,
        GH_TOKEN: 'read-token',
        INPUT_RUN_ID: '101',
        RUNNER_TEMP: mkdtempSync(path.join(directory, 'resolve-')),
        PROJECTIONS_TEST_CLI: standIn,
      })
      assert.equal(resolved.status, 0, resolved.stderr + resolved.stdout)
      assert.equal(resolved.outputs.skip, 'false', resolved.stdout)
      const plan = JSON.parse(readFileSync(path.join(resolved.outputs.directory, planFile), 'utf8'))
      assert.deepEqual(plan.base, {revision: newer, ref: 'main', observed: [{run: 11, attempt: 1, completed: true}], seen: 11, run: 11})
      // Two runs of that commit: the older, 9, uploaded its artifact (50) last, say on a re-run. The base is the newest
      // upload, in the one order the comment command defers by, so no comparison waits for an artifact it never takes.
      const older = pushOf(9, newer)
      const olderManifest = path.join(older.artifacts[0].directory, 'projections.artifact.json')
      const olderWritten = JSON.parse(readFileSync(olderManifest, 'utf8'))
      writeFileSync(olderManifest, JSON.stringify({...olderWritten, subject: {kind: 'push', revision: newer, ref: 'refs/heads/main'}}))
      api.state.runs.push({...older, artifacts: [{...older.artifacts[0], id: 50}]})
      const again = await script('pull-request/resolve.mjs', {
        GITHUB_API_URL: api.url,
        GITHUB_REPOSITORY: repository,
        GH_TOKEN: 'read-token',
        INPUT_RUN_ID: '101',
        RUNNER_TEMP: mkdtempSync(path.join(directory, 'resolve-')),
        PROJECTIONS_TEST_CLI: standIn,
      })
      assert.equal(again.outputs.skip, 'false', again.stdout)
      const againPlan = JSON.parse(readFileSync(path.join(again.outputs.directory, planFile), 'utf8'))
      assert.equal(againPlan.base.run, 9)
      assert.equal(againPlan.base.seen, 50)
    } finally {
      api.close()
      rmSync(directory, {recursive: true, force: true})
    }
  },
)

test(
  "a run's completion compares its pull request's newest run with an artifact, even when it uploaded none itself",
  {skip: process.platform === 'win32' && 'Stands in for the CLI with a Node script'},
  async () => {
    const api = await fakeGitHub(repository)
    const directory = mkdtempSync(path.join(tmpdir(), 'projections-newest-run-'))
    try {
      const stack = stackedPullRequests(api, directory)
      // Pull request #3's run 99 failed before uploading its artifact, and finished after its newer run 100 did: in the
      // caller's concurrency group, its comparison cancelled run 100's.
      api.state.runs.push({...stack.runs.lower, id: 99, artifacts: []})
      const standIn = path.join(directory, 'projections')
      writeFileSync(standIn, `#!${process.execPath}\nconsole.log('projections 0.8.0')\n`, {mode: 0o755})
      const resolved = await script('pull-request/resolve.mjs', {
        GITHUB_API_URL: api.url,
        GITHUB_REPOSITORY: repository,
        GH_TOKEN: 'read-token',
        INPUT_RUN_ID: '99',
        RUNNER_TEMP: mkdtempSync(path.join(directory, 'resolve-')),
        PROJECTIONS_TEST_CLI: standIn,
      })
      assert.equal(resolved.status, 0, resolved.stderr + resolved.stdout)
      assert.equal(resolved.outputs.skip, 'false', resolved.stdout)
      assert.match(resolved.stdout, /Run 100 is pull request #3's newest at its head: comparing it rather than run 99\./u)
      const plan = JSON.parse(readFileSync(path.join(resolved.outputs.directory, planFile), 'utf8'))
      // The comparison is run 100's; its artifact keeps run 99's name, which the images step downloads it by.
      assert.equal(plan.head.run, 100)
      assert.equal(plan.requestedRun, 99)
      // A newer run (105) uploaded an artifact (106) compare refuses: it says an attempt the run never had. Run 100's is
      // compared, and the comparison names the refused artifact, so the comment command waits on no comparison of it.
      const [forged] = stack.artifact(106, {number: 3, head: stack.lower, revision: stack.lowerMerge, base: stack.trunk})
      const forgedManifest = path.join(forged.directory, 'projections.artifact.json')
      writeFileSync(forgedManifest, JSON.stringify({...JSON.parse(readFileSync(forgedManifest, 'utf8')), run: {id: 105, attempt: 9}}))
      api.state.runs.push({...stack.runs.lower, id: 105, run_attempt: 1, artifacts: [forged]})
      const fallback = await script('pull-request/resolve.mjs', {
        GITHUB_API_URL: api.url,
        GITHUB_REPOSITORY: repository,
        GH_TOKEN: 'read-token',
        INPUT_RUN_ID: '100',
        RUNNER_TEMP: mkdtempSync(path.join(directory, 'resolve-')),
        PROJECTIONS_TEST_CLI: standIn,
      })
      assert.equal(fallback.outputs.skip, 'false', fallback.stdout)
      assert.match(fallback.stdout, /run 105's projections artifact can't be compared: it says attempt 9 .*: comparing run 100 instead/u)
      const fallbackPlan = JSON.parse(readFileSync(path.join(fallback.outputs.directory, planFile), 'utf8'))
      assert.equal(fallbackPlan.head.run, 100)
      assert.deepEqual(fallbackPlan.head.refused, [106])
      assert.equal(fallbackPlan.requestedRun, undefined)
      // The run asked for is the one whose artifact compare refuses, and finished last: the pull request is found
      // through GitHub, and its newest run's artifact compared.
      api.state.runs.splice(
        api.state.runs.findIndex(value => value.id === 105),
        1,
      )
      api.state.runs.find(value => value.id === 99).artifacts = [forged]
      writeFileSync(forgedManifest, JSON.stringify({...JSON.parse(readFileSync(forgedManifest, 'utf8')), run: {id: 99, attempt: 9}}))
      const late = await script('pull-request/resolve.mjs', {
        GITHUB_API_URL: api.url,
        GITHUB_REPOSITORY: repository,
        GH_TOKEN: 'read-token',
        INPUT_RUN_ID: '99',
        RUNNER_TEMP: mkdtempSync(path.join(directory, 'resolve-')),
        PROJECTIONS_TEST_CLI: standIn,
      })
      assert.equal(late.outputs.skip, 'false', late.stdout)
      assert.equal(JSON.parse(readFileSync(path.join(late.outputs.directory, planFile), 'utf8')).head.run, 100)
    } finally {
      api.close()
      rmSync(directory, {recursive: true, force: true})
    }
  },
)

test("a pull request run's completion also plans the pull requests stacked on it, unless a push run of its branch will", async () => {
  const api = await fakeGitHub(repository)
  const directory = mkdtempSync(path.join(tmpdir(), 'projections-stack-plan-'))
  try {
    const stack = stackedPullRequests(api, directory)
    const planFor = async workflowRun => {
      const eventPath = path.join(directory, `event-${workflowRun.id}-${api.state.requests.length}.json`)
      const {artifacts: _artifacts, ...run} = workflowRun
      writeFileSync(eventPath, JSON.stringify({workflow_run: {repository: stack.own, ...run}}))
      const planned = await script('pull-request/plan.mjs', {
        GITHUB_API_URL: api.url,
        GITHUB_REPOSITORY: repository,
        GITHUB_EVENT_PATH: eventPath,
        GH_TOKEN: 'read-token',
        RUNNER_TEMP: directory,
      })
      assert.equal(planned.status, 0, planned.stderr)
      return planned.outputs
    }
    // The lower pull request's run: it, and the upper pull request's newest run, whose merge commit merges into it.
    const lowerPlan = await planFor(stack.runs.lower)
    assert.deepEqual(JSON.parse(lowerPlan.runs), [{run: 100}, {run: 200, number: 4, base: stack.lower}])
    assert.equal(lowerPlan['expected-base'], '')
    // The upper pull request's run: nothing is stacked on it.
    assert.deepEqual(JSON.parse((await planFor(stack.runs.upper)).runs), [{run: 200}])
    // A fork's run compares only itself.
    assert.deepEqual(JSON.parse((await planFor({...stack.runs.lower, head_repository: {full_name: 'fork/delivery'}})).runs), [{run: 100}])
    // A push run of the lower branch at that commit still going compares the upper pull request when it completes.
    const push = {...stack.runs.lower, id: 102, event: 'push', status: 'in_progress', pull_requests: []}
    api.state.runs.push(push)
    assert.deepEqual(JSON.parse((await planFor(stack.runs.lower)).runs), [{run: 100}])
    // One that has completed already compared it, perhaps with no artifact: the run below compares it again.
    push.status = 'completed'
    assert.deepEqual(JSON.parse((await planFor(stack.runs.lower)).runs), [{run: 100}, {run: 200, number: 4, base: stack.lower}])
    // A second run of the lower pull request at that commit, made after the upper's run, completes once the upper pull
    // request merges into another commit: the upper run was made after the commit's first run (the lower pull
    // request's), so it may have merged into the commit, and compare tells from its artifact.
    api.state.runs.splice(api.state.runs.indexOf(push), 1)
    const remade = 'ab'.repeat(20)
    api.state.commits.set(remade, ['cd'.repeat(20), stack.upper])
    api.state.pulls.set(4, {...api.state.pulls.get(4), merge_commit_sha: remade})
    const second = {...stack.runs.lower, id: 300}
    api.state.runs.push(second)
    assert.deepEqual(JSON.parse((await planFor(second)).runs), [{run: 300}, {run: 200, number: 4, base: stack.lower}])
    // The lower pull request moves on to a new commit, whose run (400) completes, and the upper pull request's run
    // (450) merges into it. Run 300 finishes last: in the caller's concurrency group its completion cancelled run 400's
    // comparison, so it plans the pull requests stacked on the new commit too, with that commit as their base.
    const moved = 'ef'.repeat(20)
    if (!api.state.commits.has(stack.lower)) api.state.commits.set(stack.lower, [])
    api.state.commits.set(moved, [stack.lower])
    api.state.pulls.set(3, {...api.state.pulls.get(3), head: {...api.state.pulls.get(3).head, sha: moved}})
    const merged = '12'.repeat(20)
    api.state.commits.set(merged, [moved, stack.upper])
    api.state.pulls.set(4, {...api.state.pulls.get(4), merge_commit_sha: merged})
    api.state.runs.push({...stack.runs.lower, id: 400, head_sha: moved, artifacts: []}, {...stack.runs.upper, id: 450, artifacts: []})
    // Its older run, 200, merged into the old commit, so it may wait on that one's artifact too: it is planned once,
    // with either commit as its base, since each comparison's artifact is named after its run.
    assert.deepEqual(JSON.parse((await planFor(second)).runs), [{run: 300}, {run: 450, number: 4, base: `${stack.lower} ${moved}`}])
  } finally {
    api.close()
    rmSync(directory, {recursive: true, force: true})
  }
})

test("the comment command takes a stacked comparison from the run below's completion, and leaves a waiting one to it", async () => {
  const api = await fakeGitHub(repository)
  const directory = mkdtempSync(path.join(tmpdir(), 'projections-stack-comment-'))
  try {
    const stack = stackedPullRequests(api, directory)
    const post = async (triggering, base) => {
      const comparisonDirectory = mkdtempSync(path.join(directory, 'comparison-'))
      const index = {
        format: 'projections.pull-request-comparison',
        version: 0,
        repository,
        number: 4,
        head: {revision: stack.upperMerge, head: stack.upper, run: 200},
        base: {revision: stack.lower, ref: 'lower', stacked: 3, ...base},
        projections: base.missing ? [] : [{id: 'teams', status: 'changed', notable: true, counts: {added: 1, removed: 0, modified: 0}}],
        notes: [],
        artifactName: 'projections',
      }
      writeFileSync(path.join(comparisonDirectory, comparisonIndex), JSON.stringify(index))
      const eventPath = path.join(comparisonDirectory, 'event.json')
      const {artifacts: _artifacts, ...run} = triggering
      writeFileSync(eventPath, JSON.stringify({workflow_run: {repository: stack.own, ...run}}))
      return script('pull-request/post.mjs', {
        GITHUB_API_URL: api.url,
        GITHUB_REPOSITORY: repository,
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_RUN_ID: '300',
        GH_TOKEN: 'write-token',
        RUNNER_TEMP: comparisonDirectory,
        PROJECTIONS_COMPARISON: comparisonDirectory,
      })
    }
    // Compared when the lower pull request's run completed: the comment says which run projected the base.
    const compared = await post(stack.runs.lower, {run: 100, seen: 100})
    assert.equal(compared.status, 0, compared.stderr + compared.stdout)
    assert.match(
      api.state.comments[0].body,
      /the base branch commit \(projected by pull request #3's run, whose merge commit has its files\)/u,
    )
    // A fork's run triggers the comparison of its own run alone.
    const fromFork = await post({...stack.runs.lower, head_repository: {full_name: 'fork/delivery'}}, {run: 100, seen: 100})
    assert.notEqual(fromFork.status, 0)
    assert.match(fromFork.stderr, /it is not of the run that triggered this one/u)
    // The upper pull request's own comparison, waiting while the run below has uploaded an artifact it didn't look at,
    // leaves the comment to that run's comparison, even after one that found no change deleted it.
    api.state.comments.splice(0)
    const waiting = await post(stack.runs.upper, {missing: 'waiting', finished: []})
    assert.equal(waiting.status, 0, waiting.stderr)
    assert.match(waiting.stdout, /base branch run 100 has uploaded a newer artifact, and its comparison decides/u)
    assert.equal(api.state.comments.length, 0)
    // Once the pull request targets another branch, that run's completion won't compare it: it comments.
    api.state.pulls.set(4, {...stack.pulls[4], base: {...stack.pulls[4].base, ref: 'main'}})
    assert.equal((await post(stack.runs.upper, {missing: 'waiting', finished: []})).status, 0)
    assert.equal(api.state.comments.length, 1)
    api.state.pulls.set(4, stack.pulls[4])
    api.state.comments.splice(0)
    // Nor once the pull request below is closed: compare takes no artifact of its runs as the base then.
    api.state.pulls.delete(3)
    assert.equal((await post(stack.runs.upper, {missing: 'waiting', finished: []})).status, 0)
    assert.equal(api.state.comments.length, 1)
    api.state.pulls.set(3, stack.pulls[3])
    api.state.comments.splice(0)
    // One that had looked at that artifact (and found it isn't the base's) comments.
    assert.equal((await post(stack.runs.upper, {missing: 'waiting', finished: [100], seen: 100})).status, 0)
    assert.equal(api.state.comments.length, 1)
    // Another pull request's run from that branch at that commit (one closed since, say) isn't the run below's.
    api.state.comments.splice(0)
    api.state.runs.push({...stack.runs.lower, id: 104, pull_requests: [{number: 9}], artifacts: [{id: 104, name: 'projections'}]})
    assert.equal((await post(stack.runs.upper, {missing: 'waiting', finished: [100], seen: 100})).status, 0)
    assert.equal(api.state.comments.length, 1)
    // A comparison that left projections uncompared (in a stack, withheld) never replaces one that compared them all,
    // whichever posts last: it ranks below it.
    assert.equal((await post(stack.runs.lower, {run: 100, seen: 100})).status, 0)
    const partialBase = {run: 100, withheld: ['stable'], seen: 100}
    const late = await post(stack.runs.lower, partialBase)
    assert.equal(late.status, 0, late.stderr)
    assert.match(late.stdout, /the comment shows a better comparison/u)
    assert.match(api.state.comments[0].body, new RegExp(`base=${stack.lower} -->`, 'u'))
    // Nor recreates the comment that comparison deleted: a push run of the base branch uploaded a newer artifact, and
    // its comparison decides.
    api.state.comments.splice(0)
    api.state.runs.push({...stack.runs.lower, id: 105, event: 'push', pull_requests: [], artifacts: [{id: 105, name: 'projections'}]})
    const listedBefore = api.state.requests.filter(request => request.path.endsWith('/actions/runs/100/artifacts')).length
    const deleted = await post(stack.runs.lower, partialBase)
    assert.match(deleted.stdout, /base branch run 105 has uploaded a newer artifact/u)
    assert.equal(api.state.comments.length, 0)
    // Once one artifact decides, no more runs' artifacts are listed: here, those of the pull request below's runs.
    assert.equal(api.state.requests.filter(request => request.path.endsWith('/actions/runs/100/artifacts')).length, listedBefore)
    // One that looked at every artifact comments, and records that it is partial.
    assert.equal((await post(stack.runs.lower, {...partialBase, seen: 105})).status, 0)
    assert.match(api.state.comments[0].body, /base=partial -->/u)
  } finally {
    api.close()
    rmSync(directory, {recursive: true, force: true})
  }
})

test("a long failure keeps its first error and the run's log in the comment, shortening its summary", () => {
  const end = ". First: src/App.cs:12 CS0103. The whole error is in the run's log (https://github.com/o/r/actions/runs/1/attempts/1)."
  const message = `${'x'.repeat(500)}…${end}`
  const said = failureText([{severity: 'error', code: 'RUNNER_ERROR', path: '', message}])
  assert.equal([...said].length, maxFailureText)
  assert.ok(said.startsWith('x'.repeat(100)) && said.endsWith(end), said)
  assert.equal(failureText([{message: 'The build failed'}]), 'The build failed')
  assert.equal(failureText(undefined), '')
})

test("a shortened failure keeps a long first error's location whole, giving its summary what's left", () => {
  const url = 'https://github.com/example/shop/actions/runs/4242/attempts/2'
  const location = `src/${'nested/'.repeat(12)}App.cs`
  assert.equal(location.length, 94)
  const suffix = `. First: ${location}:12 CS0103. The whole error is in the run's log (${url}).`
  const message = `${'x'.repeat(500)}…${suffix}`
  // CI's 300 characters and the comment's 500 both keep the whole suffix.
  for (const length of [300, maxFailureText]) {
    const said = shortened(message, length)
    assert.equal([...said].length, length)
    assert.ok(said.endsWith(`x…${suffix}`), said)
  }
  // A suffix that leaves its summary less than the minimum is cut from its start instead.
  const cramped = shortened(message, 200)
  assert.ok(cramped.startsWith(`${'x'.repeat(shortenedMinSummary)}…`) && cramped.endsWith(`(${url}).`), cramped)
  // Any other message keeps its first characters and its end.
  assert.equal(shortened(`${'a'.repeat(200)}${'b'.repeat(200)}`, 300), `${'a'.repeat(100)}…${'b'.repeat(199)}`)
})

test('each projection is compared, drawn at the head or only reported, by what both sides hold', () => {
  const extracted = {status: 'extracted'}
  assert.deepEqual(projectionPlan(extracted, extracted), {status: 'compare'})
  assert.deepEqual(projectionPlan(extracted, extracted, true), {status: 'withheld', notable: false})
  assert.deepEqual(projectionPlan(undefined, extracted, true), {status: 'added', notable: true, draw: 'head'})
  assert.deepEqual(projectionPlan(undefined, extracted), {status: 'added', notable: true, draw: 'head'})
  assert.deepEqual(projectionPlan(extracted, undefined), {status: 'removed', notable: true})
  assert.deepEqual(projectionPlan(extracted, {status: 'error'}), {status: 'failed', notable: true})
  assert.deepEqual(projectionPlan({status: 'error'}, {status: 'error'}), {status: 'failed', notable: false})
  // A projection new in this pull request that fails is shown.
  assert.deepEqual(projectionPlan(undefined, {status: 'error'}), {status: 'failed', notable: true})
  assert.deepEqual(projectionPlan(extracted, {status: 'not-produced'}), {status: 'not-produced', notable: false})
  assert.deepEqual(projectionPlan({status: 'not-produced'}, extracted), {status: 'unavailable', notable: false})
  // Produced at neither side: nothing went uncompared, so it neither keeps the comment nor makes the comparison partial.
  assert.deepEqual(projectionPlan({status: 'not-produced'}, {status: 'not-produced'}), {status: 'absent', notable: false})
  assert.deepEqual(projectionPlan(undefined, {status: 'not-produced'}), {status: 'absent', notable: false})
  assert.deepEqual(changeCounts({comparison: {changes: [{status: 'added'}, {status: 'added'}, {status: 'modified'}]}}), {
    added: 2,
    removed: 0,
    modified: 1,
  })
})

const comparison = (projections, extra = {}) => ({
  format: 'projections.pull-request-comparison',
  version: 0,
  repository,
  number: 4,
  base: {revision: sha('a'), ref: 'main', run: 10, cli: 'v0.4.0'},
  head: {revision: sha('c'), head: sha('b'), run: 11, cli: 'v0.4.0'},
  cli: '0.4.0',
  notes: [],
  projections,
  ...extra,
})
const image = (id, theme) => ({theme, path: `${id}.${theme}.png`, sha256: sha('f').slice(0, 32).repeat(2)})

const stableProjection = {id: 'stable', status: 'unchanged', notable: false}

for (const [side, base, head, outcome] of [
  ['base', {status: 'not-produced'}, {status: 'extracted'}, 'not extracted at the base'],
  ['head', {status: 'extracted'}, {status: 'not-produced'}, 'not produced at the head'],
]) {
  test(`a missing ${side} extraction keeps its comment and names the missing side`, () => {
    const missing = {id: 'missing', ...projectionPlan(base, head)}
    const index = checkIndex(comparison([stableProjection, missing]))
    const rank = comparisonRank(index)
    const currentHead = index.head.head
    const complete = comparisonRank(comparison([stableProjection], {head: {...index.head, run: index.head.run - 1}}))

    assert.equal(commentAction({rank, notable: notable(index), head: currentHead, comment: false}).action, 'create')
    // A gap doesn't lower completeness: the newer run's comparison outranks the older complete one, which defers to it.
    assert.ok(outranks(rank, complete, currentHead))
    const body = comparisonComment(index)
    assert.match(body, /changes none of the projections it could be compared in/u)
    assert.ok(body.includes(`| \`missing\` | ${outcome} |`))

    const changed = {id: 'changed', status: 'changed', notable: true}
    const mixed = comparisonComment(checkIndex(comparison([changed, missing])))
    assert.match(mixed, /affects 1 projection/u)
    assert.match(mixed, /Some projections could not be compared/u)
  })
}

test('a fully compared unchanged pull request removes its sticky comment', () => {
  const index = checkIndex(comparison([stableProjection]))
  const rank = comparisonRank(index)
  assert.equal(commentAction({rank, notable: notable(index), head: index.head.head, comment: true, shown: rank}).action, 'delete')
})

test('a projection neither side produced removes the sticky comment, and leaves the comparison complete', () => {
  const index = checkIndex(comparison([stableProjection, {id: 'absent', status: 'absent', notable: false}]))
  const rank = comparisonRank(index)
  assert.equal(rank.completeness, 2)
  assert.equal(commentAction({rank, notable: notable(index), head: index.head.head, comment: true, shown: rank}).action, 'delete')
  assert.ok(comparisonComment(index).includes('| `absent` | not produced at the base or the head |'))
})

test('from the manifests to the comment: a base that failed or a head that missed a projection', () => {
  const plan = (id, base, head, withheld = false) => ({id, ...projectionPlan(base, head, withheld)})
  const decide = (index, comment) => {
    const rank = comparisonRank(index)
    return commentAction({rank, notable: notable(index), head: index.head.head, comment, shown: comment ? rank : undefined}).action
  }
  // The base failed and the head extracted it: the comment stays and names the base.
  const failedBase = checkIndex(comparison([stableProjection, plan('flaky', {status: 'error'}, {status: 'extracted'})]))
  assert.equal(failedBase.projections[1].status, 'unavailable')
  assert.equal(decide(failedBase, false), 'create')
  assert.ok(comparisonComment(failedBase).includes('| `flaky` | not extracted at the base |'))
  // The base failed and the head didn't produce it: neither side has it, so with nothing else to show the comment goes.
  const neither = checkIndex(comparison([stableProjection, plan('gone', {status: 'error'}, {status: 'not-produced'})]))
  assert.equal(neither.projections[1].status, 'absent')
  assert.equal(decide(neither, true), 'delete')
  // In a stack, a withheld base the head didn't produce is missing at the head, not absent: the comment stays.
  const withheld = checkIndex(comparison([stableProjection, plan('stacked', {status: 'extracted'}, {status: 'not-produced'}, true)]))
  assert.equal(withheld.projections[1].status, 'not-produced')
  assert.equal(decide(withheld, false), 'create')
  assert.ok(comparisonComment(withheld).includes('| `stacked` | not produced at the head |'))
})

test('the comment shows each changed projection, theme-aware, with its changes, and escapes repository text', () => {
  const index = checkIndex(
    comparison([
      {
        id: 'teams',
        title: 'Teams <script>@everyone',
        status: 'changed',
        notable: true,
        counts: {added: 2, removed: 1, modified: 0},
        images: [image('teams', 'light'), image('teams', 'dark')],
        text: 'Added entity ``` [team:zeta]',
        notes: ['The image draws the teams projection at 40% of its size.'],
      },
      {id: 'services', status: 'added', notable: true, images: [image('services', 'light'), image('services', 'dark')]},
      {id: 'stable', status: 'unchanged', notable: false},
      {id: 'tables', status: 'not-produced', notable: false},
    ]),
  )
  const images = {
    'teams.light.png': 'https://github.com/octo-org/delivery/raw/1/pull/4/compare/teams.light.png',
    'teams.dark.png': 'https://github.com/octo-org/delivery/raw/1/pull/4/compare/teams.dark.png',
    'services.light.png': 'https://github.com/octo-org/delivery/raw/1/pull/4/compare/services.light.png',
    'services.dark.png': 'https://github.com/octo-org/delivery/raw/1/pull/4/compare/services.dark.png',
  }
  const body = comparisonComment(index, {images, artifactUrl: 'https://artifact', runUrl: 'https://run'})
  assert.ok(
    body.startsWith(
      `${comparisonMarker}\n<!-- projections:compared head=${sha('b')} base=${sha('a')} -->\n<!-- projections:rank head=${sha('b')} base=${sha('a')} completeness=2 run=11 attempt=0 moved=0 seen=0 observed=0 -->\n### Projections\n`,
    ),
  )
  assert.match(body, /affects 2 projections: \x60teams\x60, \x60services\x60\./u)
  assert.match(body, /#### Teams \\<script\\>@\u2060everyone \(<code>teams<\/code>\)\n\n2 added, 1 removed\./u)
  // A title is Markdown in a heading: it can't add an image or a link.
  const injected = comparisonComment(
    checkIndex(
      comparison([{id: 'x', title: '![i](https://example.invalid/i.png) [l](https://example.invalid)', status: 'added', notable: true}]),
    ),
  )
  assert.match(injected, /#### \\!\\\[i\\\]\\\(https:\/\/example\.invalid\/i\.png\\\) \\\[l\\\]/u)
  assert.match(
    body,
    /<picture><source media="\(prefers-color-scheme: dark\)" srcset="https:\/\/github\.com\/octo-org\/delivery\/raw\/1\/pull\/4\/compare\/teams\.dark\.png"><img src="[^"]+teams\.light\.png"/u,
  )
  // The change list is fenced longer than any backticks in it.
  assert.match(body, /\x60\x60\x60\x60text\nAdded entity \x60\x60\x60 \[team:zeta\]\n\x60\x60\x60\x60/u)
  assert.match(body, /> The image draws the teams projection at 40% of its size\./u)
  assert.match(body, /#### <code>services<\/code>\n\nNew in this pull request\./u)
  assert.match(
    body,
    /<summary>2 other projections<\/summary>[\s\S]*\| \x60stable\x60 \| unchanged \|\n\| \x60tables\x60 \| not produced at the head \|/u,
  )
  assert.match(
    body,
    /Compared \[\x60aaaaaaa\x60\]\(https:\/\/github\.com\/octo-org\/delivery\/commit\/a{40}\) \(\[run\]\([^)]+\/runs\/10\)\)/u,
  )
  assert.doesNotMatch(body, /comparison artifact/u)
  assert.equal(notable(index), true)

  // Images that weren't published: the comment links the artifact instead.
  const linked = comparisonComment(index, {artifactUrl: 'https://artifact'})
  assert.match(linked, /The images are in the \[comparison artifact\]\(https:\/\/artifact\)\./u)
  assert.doesNotMatch(linked, /<picture>/u)
  // With the viewers' artifact, the comment links the viewers the index lists; without it, the comment is as it was.
  const viewer = {path: 'teams.html', sha256: sha('f').slice(0, 32).repeat(2)}
  const viewers = checkIndex({
    ...index,
    projections: index.projections.map(projection => ({...projection, html: projection.id === 'teams' ? viewer : undefined})),
  })
  const withViewers = comparisonComment(viewers, {images, htmlArtifactUrl: 'https://viewers'})
  assert.match(withViewers, /\n\n\*\*\[Open the viewers\]\(https:\/\/viewers\)\*\* to explore the changes interactively/u)
  assert.equal(comparisonComment(viewers, {images}), comparisonComment(index, {images}))
  // A URL but no viewers (the comparison exported none) links nothing.
  assert.equal(comparisonComment(index, {images, htmlArtifactUrl: 'https://viewers'}), comparisonComment(index, {images}))
  // With apng, a changed projection's published animations show in place of its stills, linked to the still, and a
  // reader who prefers reduced motion sees the light still, by a source whose query names no colour scheme (which
  // GitHub would rewrite by the site's theme); one without them (unpublished, or not recorded) shows its stills as it did.
  const animated = checkIndex({
    ...index,
    projections: index.projections.map(projection =>
      projection.id === 'teams'
        ? {
            ...projection,
            animations: ['light', 'dark'].map(theme => ({
              theme,
              path: `teams.${theme}.animated.png`,
              sha256: sha('f').slice(0, 32).repeat(2),
            })),
          }
        : projection,
    ),
  })
  const animationUrls = {
    ...images,
    'teams.light.animated.png': 'https://github.com/octo-org/delivery/raw/1/pull/4/compare/teams.light.animated.png',
    'teams.dark.animated.png': 'https://github.com/octo-org/delivery/raw/1/pull/4/compare/teams.dark.animated.png',
  }
  const playing = comparisonComment(animated, {images: animationUrls})
  assert.ok(
    playing.includes(
      '<a href="https://github.com/octo-org/delivery/raw/1/pull/4/compare/teams.light.png"><picture><source media="(prefers-reduced-motion: reduce)" srcset="https://github.com/octo-org/delivery/raw/1/pull/4/compare/teams.light.png"><source media="(prefers-color-scheme: dark)" srcset="https://github.com/octo-org/delivery/raw/1/pull/4/compare/teams.dark.animated.png"><img src="https://github.com/octo-org/delivery/raw/1/pull/4/compare/teams.light.animated.png" alt="Teams &lt;script&gt;@everyone: what this pull request changes, played from before to after and back"></picture></a>\n\n<sub>It plays from before to after and back. <a href="https://github.com/octo-org/delivery/raw/1/pull/4/compare/teams.light.png">Still image</a></sub>',
    ),
    playing,
  )
  // services has no animation: its stills, as before.
  assert.match(playing, /srcset="[^"]+services\.dark\.png"><img src="[^"]+services\.light\.png"/u)
  assert.equal(comparisonComment(animated, {images}), comparisonComment(index, {images}))
  // Only one theme's animation published: the stills, so neither theme's readers see the other's.
  const {'teams.dark.animated.png': _dark, ...lightOnly} = animationUrls
  assert.equal(comparisonComment(animated, {images: lightOnly}), comparisonComment(index, {images}))
  // Too long: change lists go first, then whole projections, with a note.
  const long = {
    ...index,
    projections: index.projections.map(projection => (projection.text ? {...projection, text: 'x'.repeat(3000)} : projection)),
  }
  // The limit leaves room for the hidden lines: the marker, the state and the rank.
  const tight = comparisonComment(long, {images, limit: 2800})
  assert.doesNotMatch(tight, /<summary>Changes<\/summary>/u)
  assert.match(tight, /#### <code>services<\/code>/u)
  assert.ok(tight.length < 2800)
  const tighter = comparisonComment(long, {images, limit: 1800})
  assert.match(tighter, /1 more projection didn't fit here/u)
})

test('nothing changed deletes the comment; a base not projected yet says so; skew and invalid indexes', () => {
  assert.equal(notable(comparison([{id: 'stable', status: 'unchanged', notable: false}])), false)
  const missing = comparison([], {base: {revision: sha('a'), ref: 'main', missing: 'no run of the base branch (main) has uploaded one.'}})
  assert.equal(notable(missing), true)
  assert.match(comparisonComment(missing), /can't be compared yet: no run of the base branch \\\(main\\\) has uploaded one\./u)
  const skew = comparisonComment(comparison([], {notes: ['The base was projected with Projections v0.3.6 and the head with v0.4.0.']}))
  assert.match(skew, /> The base was projected with Projections v0\.3\.6/u)
  assert.match(skew, /changes no projection/u)
  assert.throws(() => checkIndex(comparison([{id: '../x', status: 'changed'}])), /projection ID/u)
  assert.throws(
    () => checkIndex(comparison([{id: 'x', status: 'changed', images: [{theme: 'light', path: '../x.png', sha256: sha('f')}]}])),
    /invalid image/u,
  )
  assert.throws(() => checkIndex({...comparison([]), number: 0}), /pull request number/u)
  // Everything outside the projections' sections is bounded too, so a huge note can't push the comment past the limit.
  const huge = comparisonComment(
    checkIndex(
      comparison([{id: 'x', status: 'added', notable: true, notes: ['n'.repeat(70_000)]}], {
        notes: Array.from({length: 50}, () => 'm'.repeat(70_000)),
        base: {revision: sha('a'), ref: 'main', run: 10, missing: 'b'.repeat(70_000)},
      }),
    ),
  )
  assert.ok(huge.length < 60_000, String(huge.length))
  // A custom comparator's projection is listed, not compared.
  assert.match(
    comparisonComment(checkIndex(comparison([{id: 'flows', status: 'custom-comparator', notable: false}]))),
    /\| \x60flows\x60 \| not compared: its custom comparator was unavailable \|/u,
  )
  const named = comparator => comparatorFile({provenance: {definition: {comparator}}})
  assert.equal(named('.github/projections/flows.comparator.yaml'), '.github/projections/flows.comparator.yaml')
  assert.equal(named({file: 'rules.yaml'}), 'rules.yaml')
  assert.equal(named({options: {}}), undefined)
  // A built-in comparator ships with the CLI, so it compares here, named by its ID (as explore proposes it) or as an object.
  assert.equal(named('api-compatibility'), undefined)
  assert.equal(named({builtin: 'api-compatibility'}), undefined)
  // Any other string is a comparator file's path, as the CLI and the schemas' `customComparator` read it: the schema
  // allows only a built-in's ID or a comparator file there.
  assert.equal(named('api-compatibility.comparator.yaml'), 'api-compatibility.comparator.yaml')
  assert.equal(named('not-a-built-in'), 'not-a-built-in')
  // A comparator file is read from the repository's root: never a path that leaves it, or a file that isn't one.
  assert.equal(comparatorPath('./.github/projections/flows/comparator.yaml'), '.github/projections/flows/comparator.yaml')
  assert.equal(comparatorPath('tools/order.comparator.yml'), 'tools/order.comparator.yml')
  for (const outside of [
    '../shared/comparator.yaml',
    '/etc/comparator.yaml',
    'a//comparator.yaml',
    'a\\comparator.yaml',
    'not-a-built-in',
  ]) {
    assert.equal(comparatorPath(outside), undefined, outside)
  }
  // Whether the pull request redefines a projection is what the extractions' definition digests say.
  const digest = value => ({provenance: {definitionDigest: value}})
  assert.equal(sameDefinition(digest('sha256:a'), digest('sha256:a')), true)
  assert.equal(sameDefinition(digest('sha256:a'), digest('sha256:b')), false)
  assert.equal(sameDefinition(digest(undefined), digest(undefined)), false)
  // Numbers the comment prints as they are must be numbers.
  assert.throws(
    () => checkIndex(comparison([{id: 'x', status: 'changed', counts: {added: '@everyone ![i](u)', removed: 0, modified: 0}}])),
    /change counts are invalid/u,
  )
  assert.throws(() => checkIndex(comparison([], {base: {revision: sha('a'), ref: 'main', run: '10 [x](u)'}})), /run ID is invalid/u)
  assert.throws(() => checkIndex(comparison([], {head: {revision: sha('c'), head: sha('b'), run: -1}})), /run ID is invalid/u)
  assert.throws(
    () => checkIndex(comparison([], {base: {revision: sha('a'), ref: 'main', missing: 'x', pending: 'yes'}})),
    /base\.pending is invalid/u,
  )
  assert.throws(
    () => checkIndex(comparison([], {base: {revision: sha('a'), ref: 'main', missing: 'x', finished: [1, '2 @x']}})),
    /base\.finished is invalid/u,
  )
  // Every finished run a page of base runs can hold, re-runs included, and no more.
  const finished = count => ({
    base: {revision: sha('a'), ref: 'main', missing: 'x', finished: Array.from({length: count}, (_, i) => i + 1)},
  })
  assert.deepEqual(checkIndex(comparison([], finished(4))).base.finished, [1, 2, 3, 4])
  assert.deepEqual(checkIndex(comparison([], finished(maxBaseRuns))).base.finished.length, maxBaseRuns)
  assert.throws(() => checkIndex(comparison([], finished(maxBaseRuns + 1))), /base\.finished is invalid/u)
  assert.throws(
    () => checkIndex(comparison([], {base: {revision: sha('a'), ref: 'main', missing: 'x', moved: 'main'}})),
    /base\.moved is invalid/u,
  )
  assert.throws(() => checkIndex(comparison([], {base: {revision: sha('a'), ref: 'main', moved: sha('b')}})), /base\.moved is invalid/u)
})

/** Runs one of the comparison's scripts with only `env` (and PATH and HOME): its status, output and step outputs. */
test('the images step adds images only to the comment its own comparison wrote, each pull request on its own', async () => {
  const api = await fakeGitHub(repository)
  const directory = mkdtempSync(path.join(tmpdir(), 'projections-images-step-'))
  try {
    const stack = stackedPullRequests(api, directory)
    // A push run of main completes, and one workflow run (300) compares both pull requests waiting on it.
    const eventPath = path.join(directory, 'event.json')
    const push = {id: 50, event: 'push', head_sha: stack.trunk, head_branch: 'main', head_repository: stack.own, workflow_id: 7}
    writeFileSync(eventPath, JSON.stringify({workflow_run: {repository: stack.own, ...push}}))
    const compared = {3: stack.runs.lower, 4: stack.runs.upper}
    const comparisonOf = number => {
      const comparisonDirectory = path.join(directory, `comparison-${number}`)
      mkdirSync(comparisonDirectory, {recursive: true})
      const run = compared[number]
      const index = {
        format: 'projections.pull-request-comparison',
        version: 0,
        repository,
        number,
        head: {revision: stack.pulls[number].merge_commit_sha, head: run.head_sha, run: run.id},
        base: {revision: stack.trunk, ref: 'main', run: 50},
        projections: [
          {
            id: 'teams',
            status: 'changed',
            notable: true,
            counts: {added: 1, removed: 0, modified: 0},
            images: [image('teams', 'light'), image('teams', 'dark')],
          },
        ],
        notes: [],
      }
      writeFileSync(path.join(comparisonDirectory, comparisonIndex), JSON.stringify(index))
      return comparisonDirectory
    }
    const links = number => ({
      PROJECTIONS_ARTIFACT_URL: `https://github.com/${repository}/actions/runs/300/artifacts/${number}0`,
      PROJECTIONS_PR_ARTIFACTS: JSON.stringify([
        {id: 'teams', number: 7, url: `https://github.com/${repository}/pull/${number}/artifacts/7`},
      ]),
    })
    const published = number => ({
      'teams.light.png': `https://github.com/${repository}/raw/c${number}/pull/${number}/compare/teams.light.png`,
      'teams.dark.png': `https://github.com/${repository}/raw/c${number}/pull/${number}/compare/teams.dark.png`,
    })
    const post = (number, workflowRun, env = {}) => {
      const comparisonDirectory = comparisonOf(number)
      return script('pull-request/post.mjs', {
        GITHUB_API_URL: api.url,
        GITHUB_REPOSITORY: repository,
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_RUN_ID: workflowRun,
        GH_TOKEN: 'write-token',
        RUNNER_TEMP: comparisonDirectory,
        PROJECTIONS_COMPARISON: comparisonDirectory,
        ...env,
      })
    }
    const addImages = (number, workflowRun) =>
      post(number, workflowRun, {PROJECTIONS_IMAGES_ONLY: 'true', PROJECTIONS_IMAGES: JSON.stringify(published(number))})
    const bodyOf = number => api.state.comments.find(comment => comment.issue === number)?.body

    for (const number of [3, 4]) {
      const commented = await post(number, '300', links(number))
      assert.equal(commented.status, 0, commented.stderr + commented.stdout)
      const body = bodyOf(number)
      assert.match(body, new RegExp(`^<!-- projections:comparison run=300 compared=${compared[number].id} links=[\\w-]+ -->$`, 'mu'))
      assert.match(body, /The images are in the \[comparison artifact\]/u)
      assert.doesNotMatch(body, /compare\/teams\.light\.png/u)
    }
    // A newer run (301) compares pull request #4 again before run 300's images step reaches it.
    assert.equal((await post(4, '301', links(4))).status, 0)
    const newer = bodyOf(4)
    assert.match(newer, /^<!-- projections:comparison run=301 /mu)

    // Run 300's images step: #3's comment, its own, gains its images and keeps the links it showed.
    const added = await addImages(3, '300')
    assert.equal(added.status, 0, added.stderr + added.stdout)
    assert.match(added.stdout, /Added the images to the comment on pull request #3/u)
    const withImages = bodyOf(3)
    assert.match(withImages, /pull\/3\/compare\/teams\.light\.png/u)
    assert.match(withImages, /pull\/3\/compare\/teams\.dark\.png/u)
    assert.match(withImages, /\/pull\/3\/artifacts\/7/u)
    assert.match(withImages, /^<!-- projections:comparison run=300 compared=100 /mu)
    assert.doesNotMatch(withImages, /The images are in the \[comparison artifact\]/u)
    // #4's comment is the newer run's: left as it is, without the older comparison's images.
    const left = await addImages(4, '300')
    assert.equal(left.status, 0, left.stderr)
    assert.match(left.stdout, /isn't this comparison's .*; left as it is/u)
    assert.equal(bodyOf(4), newer)
    // The newer run's own images step adds its images.
    assert.equal((await addImages(4, '301')).status, 0)
    assert.match(bodyOf(4), /pull\/4\/compare\/teams\.light\.png/u)
    // It never creates a comment: with #3's deleted since, its images step leaves none.
    api.state.comments.splice(
      api.state.comments.findIndex(comment => comment.issue === 3),
      1,
    )
    assert.equal((await addImages(3, '300')).status, 0)
    assert.equal(bodyOf(3), undefined)
  } finally {
    api.close()
    rmSync(directory, {recursive: true, force: true})
  }
})

test("the images step's plan lists this run's comparisons whose comment shows images, each with its pull request", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'projections-images-plan-'))
  try {
    const write = (name, index) => {
      mkdirSync(path.join(directory, name), {recursive: true})
      if (index) writeFileSync(path.join(directory, name, comparisonIndex), JSON.stringify(index))
    }
    const drawn = {id: 'teams', status: 'changed', notable: true, images: [image('teams', 'light'), image('teams', 'dark')]}
    const indexOf = (number, run, projections) => ({...comparison(projections), number, head: {revision: sha('b'), head: sha('c'), run}})
    // A base branch run's completion compared three pull requests: two drew images, one changed nothing.
    write('projections-comparison-100', indexOf(3, 100, [drawn]))
    write('projections-comparison-200', indexOf(4, 200, [drawn]))
    write('projections-comparison-300', indexOf(5, 300, [{id: 'teams', status: 'unchanged', notable: false}]))
    // A run compare skipped uploaded nothing; another download never counts.
    write('projections-comparison-400')
    write('projections-snapshots', indexOf(6, 500, [drawn]))
    const plan = env =>
      script('pull-request/images-plan.mjs', {
        RUNNER_TEMP: directory,
        GITHUB_REPOSITORY: repository,
        PROJECTIONS_COMPARISONS: directory,
        ...env,
      })
    const planned = await plan()
    assert.equal(planned.status, 0, planned.stderr)
    assert.deepEqual(JSON.parse(planned.outputs.comparisons), [
      {run: 100, number: 3},
      {run: 200, number: 4},
    ])
    // A comparison named after another run than it was asked for, or of another repository, is refused.
    write('projections-comparison-600', indexOf(7, 601, [drawn]))
    assert.match((await plan()).stderr, /projections-comparison-600 is the comparison for run 601, not run 600/u)
    // One asked for run 600 that compared the pull request's newest run, 601: its images are run 601's, its artifact
    // run 600's.
    write('projections-comparison-600', {...indexOf(7, 601, [drawn]), requestedRun: 600})
    assert.deepEqual(JSON.parse((await plan()).outputs.comparisons), [
      {run: 100, number: 3},
      {run: 200, number: 4},
      {run: 601, number: 7, artifact: 600},
    ])
    rmSync(path.join(directory, 'projections-comparison-600'), {recursive: true})
    assert.match((await plan({GITHUB_REPOSITORY: 'octo-org/other'})).stderr, /not octo-org\/other's/u)
    // No comparison at all: nothing to publish.
    const none = await plan({PROJECTIONS_COMPARISONS: path.join(directory, 'missing')})
    assert.deepEqual(JSON.parse(none.outputs.comparisons), [])
    // One comparison, the usual pull request run: download-artifact extracts a lone match into the directory itself.
    const single = path.join(directory, 'single')
    mkdirSync(single)
    writeFileSync(path.join(single, comparisonIndex), JSON.stringify(indexOf(8, 700, [drawn])))
    const alone = await plan({PROJECTIONS_COMPARISONS: single})
    assert.equal(alone.status, 0, alone.stderr)
    assert.deepEqual(JSON.parse(alone.outputs.comparisons), [{run: 700, number: 8}])
  } finally {
    rmSync(directory, {recursive: true, force: true})
  }
})

test(
  "in the end-to-end check, compare takes the artifact a re-run's attempt uploaded, as the stand-in serves the run on it",
  {skip: process.platform === 'win32' && 'Stands in for the CLI with a Node script'},
  async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'projections-e2e-attempt-'))
    let server
    try {
      const [base, head, merge] = [sha('a'), sha('b'), sha('c')]
      const artifact = path.join(directory, 'artifact')
      mkdirSync(artifact)
      const manifest = path.join(artifact, 'projections.artifact.json')
      // As the Action writes it on a re-run: GITHUB_RUN_ATTEMPT is 2 (collect.mjs).
      writeFileSync(
        manifest,
        JSON.stringify({
          format: 'projections.artifact',
          version: 1,
          repository: {owner: 'octo-org', name: 'delivery'},
          run: {id: 42, attempt: 2},
          subject: {kind: 'pull-request', number: 1, head, revision: merge, base},
          projections: [],
        }),
      )
      const event = path.join(directory, 'event.json')
      writeFileSync(event, JSON.stringify({pull_request: {number: 1, head: {sha: head, ref: 'feature'}, base: {sha: base, ref: 'main'}}}))
      const setup = path.join(directory, 'setup.json')
      const made = spawnSync(
        process.execPath,
        [fileURLToPath(new URL('e2e/pull-request.mjs', import.meta.url)), 'setup', manifest, event, 'projections', setup],
        {encoding: 'utf8', env: {...process.env, GITHUB_REPOSITORY: repository, GITHUB_RUN_ATTEMPT: '2'}},
      )
      assert.equal(made.status, 0, made.stderr)
      server = spawn(
        process.execPath,
        [fileURLToPath(new URL('fake-pull-request-api.mjs', import.meta.url)), path.join(directory, 'state.json'), repository, setup],
        {stdio: ['ignore', 'pipe', 'inherit']},
      )
      const url = await new Promise((resolve, reject) => {
        let printed = ''
        server.stdout.on('data', data => {
          printed += data
          if (printed.includes('\n')) resolve(printed.trim())
        })
        server.on('exit', status => reject(new Error(`the stand-in exited with ${status}`)))
      })
      const run = await (await fetch(`${url}/repos/${repository}/actions/runs/42`)).json()
      assert.equal(run.run_attempt, 2)
      const standIn = path.join(directory, 'projections')
      writeFileSync(standIn, `#!${process.execPath}\nconsole.log('projections 0.8.0')\n`, {mode: 0o755})
      const resolved = await script('pull-request/resolve.mjs', {
        GITHUB_API_URL: url,
        GITHUB_REPOSITORY: repository,
        GH_TOKEN: 'read-token',
        INPUT_RUN_ID: '42',
        RUNNER_TEMP: mkdtempSync(path.join(directory, 'resolve-')),
        PROJECTIONS_TEST_CLI: standIn,
      })
      assert.equal(resolved.status, 0, resolved.stderr + resolved.stdout)
      assert.doesNotMatch(resolved.stdout, /can't be compared: it says attempt/u)
      assert.equal(resolved.outputs.skip, 'false', resolved.stdout)
      assert.equal(JSON.parse(readFileSync(path.join(resolved.outputs.directory, planFile), 'utf8')).head.run, 42)
    } finally {
      server?.kill()
      rmSync(directory, {recursive: true, force: true})
    }
  },
)

function script(name, env) {
  const outputs = path.join(env.RUNNER_TEMP, `${path.basename(name, '.mjs')}-outputs.txt`)
  writeFileSync(outputs, '')
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL(`../src/${name}`, import.meta.url))], {
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        // What a Windows process needs to start, and where the CLI finds Chrome or Edge there, as the Action has them.
        ...Object.fromEntries(
          ['SystemRoot', 'ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA', 'TEMP', 'TMP'].flatMap(variable =>
            process.env[variable] ? [[variable, process.env[variable]]] : [],
          ),
        ),
        GITHUB_OUTPUT: outputs,
        ...env,
      },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', data => (stdout += data))
    child.stderr.on('data', data => (stderr += data))
    child.on('error', reject)
    child.on('exit', status =>
      resolve({
        status,
        stdout,
        stderr,
        outputs: Object.fromEntries(
          readFileSync(outputs, 'utf8')
            .trim()
            .split('\n')
            .filter(Boolean)
            .map(line => line.split(/=(.*)/su).slice(0, 2)),
        ),
      }),
    )
  })
}

/** The comparator file pullRequestRepository's teams compares with, when it has one. */
const teamsComparator = '.github/projections/teams.comparator.yaml'

/**
 * A repository whose pull request changes one projection and leaves one alone. With `comparator`, the changed one,
 * teams, compares with that comparator file, `.github/projections/teams.comparator.yaml`.
 */
function pullRequestRepository(directory, {comparator} = {}) {
  const repo = path.join(directory, 'repo')
  const git = (...args) => {
    const result = spawnSync('git', args, {cwd: repo, encoding: 'utf8', env: {...process.env, GIT_CONFIG_COUNT: '0'}})
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim()
  }
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(repo, file)), {recursive: true})
    writeFileSync(path.join(repo, file), text)
  }
  mkdirSync(repo, {recursive: true})
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test')
  git('config', 'commit.gpgsign', 'false')
  write(
    '.github/projections/list.mjs',
    `import {readFileSync} from 'node:fs'
import {join} from 'node:path'
const request = JSON.parse(readFileSync(0, 'utf8'))
const file = process.argv[2]
const names = readFileSync(join(request.repository.root, file), 'utf8').split(/\\r?\\n/).filter(Boolean).sort()
const entities = names.map(name => ({id: \`item:\${name}\`, kind: 'item', label: name}))
const relationships = names.slice(1).map((name, index) => ({id: \`next:\${name}\`, kind: 'next', from: \`item:\${names[index]}\`, to: \`item:\${name}\`}))
process.stdout.write(JSON.stringify({protocolVersion: 0, schema: 'graph/v0', entities, relationships}))
`,
  )
  for (const [id, renderer, title] of [
    ['teams', 'graph', 'Teams'],
    ['stable', 'graph', 'Stable'],
  ]) {
    write(
      `.github/projections/${id}.json`,
      JSON.stringify({
        id,
        title,
        renderer,
        extractor: {command: ['node', '.github/projections/list.mjs', `${id}.txt`], sources: ['.github/projections/list.mjs']},
        execution: {scope: [`${id}.txt`]},
        ...(comparator && id === 'teams' ? {comparator: teamsComparator} : {}),
      }),
    )
  }
  if (comparator) write(teamsComparator, comparator)
  write('teams.txt', 'alpha\nmu\n')
  write('stable.txt', 'one\ntwo\n')
  git('add', '-A')
  git('commit', '-qm', 'Base')
  const base = git('rev-parse', 'HEAD')
  git('switch', '-qc', 'change')
  write('teams.txt', 'alpha\nmu\nzeta\n')
  git('commit', '-qam', 'Change')
  const head = git('rev-parse', 'HEAD')
  git('switch', '-q', '--detach', base)
  git('merge', '-q', '--no-ff', '--no-edit', head)
  return {repo, git, base, head, merge: git('rev-parse', 'HEAD')}
}

/** Runs the Action's collect step in `repo` for an event: the artifact directory it wrote. */
function collect(directory, repo, eventName, event, env) {
  const temporary = mkdtempSync(path.join(directory, 'collect-'))
  const eventPath = path.join(temporary, 'event.json')
  writeFileSync(eventPath, JSON.stringify(event))
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('../src/collect.mjs', import.meta.url))], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      RUNNER_TEMP: temporary,
      PROJECTIONS_CLI: cli,
      INPUT_TRUST: 'true',
      INPUT_WORKING_DIRECTORY: repo,
      GITHUB_EVENT_NAME: eventName,
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_OUTPUT: path.join(temporary, 'outputs.txt'),
      GITHUB_REPOSITORY: repository,
      GITHUB_REPOSITORY_ID: '42',
      GITHUB_RUN_ATTEMPT: '1',
      PROJECTIONS_CACHE_DIR: path.join(temporary, 'cache'),
      GIT_CONFIG_COUNT: '0',
      ...env,
    },
  })
  assert.equal(result.status, 0, result.stderr + result.stdout)
  return path.join(temporary, 'projections-artifact')
}

/**
 * The inputs resolve.mjs hands render.mjs, with a stand-in CLI that prints `printed` bytes before it draws: a base
 * with `base` projections (none by default) and a head with `head` (each `[id, document]`), and the comparator files
 * resolve.mjs read (`comparators`: `[file, contents]`, or `[file, {problem}]`), and what the plan's base adds
 * (`planBase`). The stand-in's compare writes a
 * comparison of one added item, or STAND_IN_COMPARISON's, and STAND_IN_ARGS names a file it appends its arguments to.
 * STAND_IN_TEXT is what its show prints in place of `printed` bytes.
 */
function renderInputs(directory, head, printed, {base = [], comparators = [], planBase = {}, renderer} = {}) {
  const inputs = path.join(directory, 'inputs')
  mkdirSync(path.join(inputs, 'cli'), {recursive: true})
  const standIn = path.join(inputs, 'cli', 'projections')
  writeFileSync(
    standIn,
    `#!${process.execPath}
const {writeFileSync} = require('node:fs')
const args = process.argv.slice(2)
if (process.env.STAND_IN_ARGS) require('node:fs').appendFileSync(process.env.STAND_IN_ARGS, JSON.stringify(args) + '\\n')
if (args[0] === 'compare') {
  writeFileSync(args[args.indexOf('--output') + 1], process.env.STAND_IN_COMPARISON || JSON.stringify({comparison: {changes: [{status: 'added'}]}}))
  process.exit(0)
}
process.stdout.write(process.env.STAND_IN_TEXT ?? 'x'.repeat(${printed}) + '\\n')
process.stderr.write('projections: warning: unknown key x\\n::add-mask::false\\n')
// STAND_IN_THEMES: one refuses two themes as a CLI from before them does, and --color-mode, which came later;
// STAND_IN_COLOR_MODE: old refuses --color-mode alone, as a CLI that named it --theme does.
if (args.includes('--color-mode') && (process.env.STAND_IN_COLOR_MODE === 'old' || process.env.STAND_IN_THEMES === 'one')) {
  process.stderr.write("error: unexpected argument '--color-mode' found\\n")
  process.exit(2)
}
const modes = ['--color-mode', '--theme'].find(option => args.includes(option))
const themes = modes ? args[args.indexOf(modes) + 1].split(',') : ['light']
if (themes.length > 1 && process.env.STAND_IN_THEMES === 'one') {
  process.stderr.write("error: invalid value '" + themes.join(',') + "' for '--theme <THEME>'\\n")
  process.exit(2)
}
// STAND_IN_RENDERER: old refuses --renderer-bundle as a CLI from before it does.
if (args.includes('--renderer-bundle') && process.env.STAND_IN_RENDERER === 'old') {
  process.stderr.write("error: unexpected argument '--renderer-bundle' found\\n")
  process.exit(2)
}
if (args.includes('--png')) {
  // With more than one theme, the CLI writes each theme's image beside --png, the theme before its extension.
  const png = args[args.indexOf('--png') + 1]
  const files = themes.length > 1 ? themes.map(theme => png.replace(/\\.png$/u, '.' + theme + '.png')) : [png]
  for (const file of files) writeFileSync(file, Buffer.from('\\x89PNG\\r\\n\\x1a\\n', 'latin1'))
}
if (args.includes('--apng')) {
  // STAND_IN_APNG: old refuses --apng as a CLI from before it does; one-theme refuses two themes for it as a CLI from
  // before recording both in one run does; fail-<theme> fails recording that theme.
  if (process.env.STAND_IN_APNG === 'old') {
    process.stderr.write("error: unexpected argument '--apng' found\\n")
    process.exit(2)
  }
  if (process.env.STAND_IN_APNG === 'one-theme' && themes.length > 1) {
    process.stderr.write('projections: --frames and --apng draw one --theme\\n')
    process.exit(1)
  }
  if (themes.some(theme => process.env.STAND_IN_APNG === 'fail-' + theme)) {
    process.stderr.write('projections: The renderer did not finish painting\\n')
    process.exit(1)
  }
  const bytes = Buffer.alloc(Number(process.env.STAND_IN_APNG_BYTES || 16))
  Buffer.from('\\x89PNG\\r\\n\\x1a\\n', 'latin1').copy(bytes)
  // With more than one theme, the CLI writes each theme's recording beside --apng, the theme before its extension.
  const apng = args[args.indexOf('--apng') + 1]
  const files = themes.length > 1 ? themes.map(theme => apng.replace(/\\.png$/u, '.' + theme + '.png')) : [apng]
  for (const file of files) writeFileSync(file, bytes)
}
if (args.includes('--html') && process.env.STAND_IN_HTML === 'fail') {
  process.stderr.write('projections: the viewer could not be written\\n')
  process.exit(1)
}
if (args.includes('--html') && process.env.STAND_IN_HTML !== 'missing') writeFileSync(args[args.indexOf('--html') + 1], '<!doctype html><title>viewer</title>')
if (args.includes('--pr-artifact')) {
  // STAND_IN_PR_ARTIFACT: old refuses --no-pr-artifact-art as a CLI from before it does.
  if (args.includes('--no-pr-artifact-art') && process.env.STAND_IN_PR_ARTIFACT === 'old') {
    process.stderr.write("error: unexpected argument '--no-pr-artifact-art' found\\n")
    process.exit(2)
  }
  writeFileSync(args[args.indexOf('--pr-artifact') + 1], '<!doctype html><title>page</title>')
}
`,
  )
  const manifest = projections => ({format: 'projections.artifact', version: 1, projections})
  const entries = (side, documents) =>
    documents.map(([id, document]) => {
      const file = `projections/${path.basename(String(id))}.json`
      mkdirSync(path.join(inputs, side, 'projections'), {recursive: true})
      writeFileSync(path.join(inputs, side, file), document)
      return {id, status: 'extracted', path: file, sha256: sha256(Buffer.from(document)), ...(renderer && {renderer: renderer.path})}
    })
  mkdirSync(path.join(inputs, 'base'), {recursive: true})
  writeFileSync(path.join(inputs, 'head', 'projections.artifact.json'), JSON.stringify(manifest(entries('head', head))))
  writeFileSync(path.join(inputs, 'base', 'projections.artifact.json'), JSON.stringify(manifest(entries('base', base))))
  const read = comparators.map(([file, contents]) => {
    if (typeof contents !== 'string') return {file, ...contents}
    const digest = sha256(Buffer.from(contents))
    mkdirSync(path.join(inputs, 'comparators'), {recursive: true})
    writeFileSync(path.join(inputs, 'comparators', `${digest}.yaml`), contents)
    return {file, path: `comparators/${digest}.yaml`, sha256: digest}
  })
  const plan = {
    format: 'projections.pull-request-plan',
    version: 0,
    repository,
    number: 4,
    head: {revision: sha('c'), head: sha('b'), run: 11},
    base: {revision: sha('a'), ref: 'main', run: 10, ...planBase},
    cli: '0.5.0',
    notes: [],
    comparators: read,
    ...(renderer && {renderers: {[renderer.path]: renderer.state}}),
  }
  writeFileSync(path.join(inputs, planFile), JSON.stringify(plan))
  return inputs
}

test(
  "render refuses an artifact's invalid projection ID, and reads only the start of what the CLI prints",
  {skip: process.platform === 'win32' && 'Stands in for the CLI with a Node script'},
  async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'projections-render-'))
    const document = JSON.stringify({projection: {title: 'Teams'}})
    // An ID that would write its images outside the output is refused before anything is drawn.
    const escaped = await script('pull-request/render.mjs', {
      PROJECTIONS_INPUTS: renderInputs(path.join(directory, 'escaped'), [['../escaped', document]], 1),
      RUNNER_TEMP: mkdtempSync(path.join(directory, 'out-')),
    })
    assert.notEqual(escaped.status, 0)
    assert.match(escaped.stderr, /The head artifact lists a projection with the invalid ID "\.\.\/escaped"/u)
    // Far more output than a pipe's buffer holds draws all the same.
    const loud = await script('pull-request/render.mjs', {
      PROJECTIONS_INPUTS: renderInputs(path.join(directory, 'loud'), [['teams', document]], 3 * 1024 * 1024),
      RUNNER_TEMP: mkdtempSync(path.join(directory, 'out-')),
      INPUT_HTML: 'true',
    })
    assert.equal(loud.status, 0, loud.stderr)
    // With html, each drawn projection's viewer is exported beside the comparison, listed in the index and the outputs.
    assert.deepEqual(JSON.parse(loud.outputs.html), [{id: 'teams', path: 'teams.html'}])
    assert.equal(loud.outputs['html-count'], '1')
    const viewer = readFileSync(path.join(loud.outputs['html-directory'], 'teams.html'))
    const loudIndex = JSON.parse(readFileSync(path.join(loud.outputs.directory, comparisonIndex), 'utf8'))
    assert.deepEqual(loudIndex.projections[0].html, {path: 'teams.html', sha256: sha256(viewer)})
    assert.equal(existsSync(path.join(loud.outputs.directory, 'teams.html')), false)
    const listed = {...comparison([]), projections: loudIndex.projections}
    assert.doesNotThrow(() => checkIndex(listed))
    assert.throws(
      () => checkIndex({...listed, projections: [{...loudIndex.projections[0], html: {path: '../x.html', sha256: sha('f')}}]}),
      /invalid viewer/u,
    )
    // A viewer the CLI couldn't export, failing or writing nothing, is a warning: the comparison and its images stand.
    for (const failing of ['fail', 'missing']) {
      const result = await script('pull-request/render.mjs', {
        PROJECTIONS_INPUTS: renderInputs(path.join(directory, `html-${failing}`), [['teams', document]], 1),
        RUNNER_TEMP: mkdtempSync(path.join(directory, 'out-')),
        INPUT_HTML: 'true',
        STAND_IN_HTML: failing,
      })
      assert.equal(result.status, 0, result.stderr)
      assert.match(result.stdout, /::warning title=Projection teams::Couldn't export its viewer/u)
      const index = JSON.parse(readFileSync(path.join(result.outputs.directory, comparisonIndex), 'utf8'))
      assert.equal(index.projections[0].images.length, 2)
      assert.equal(index.projections[0].html, undefined)
      assert.deepEqual(JSON.parse(result.outputs.html), [])
      assert.equal(result.outputs['html-count'], '0')
    }
    // What the CLI prints to stderr can echo an artifact: it is logged with workflow commands off.
    const stop = loud.stdout.indexOf('::stop-commands::')
    const token = loud.stdout.slice(stop).split('\n')[0].slice('::stop-commands::'.length)
    const mask = loud.stdout.indexOf('::add-mask::false')
    assert.ok(stop >= 0 && token && stop < mask && mask < loud.stdout.indexOf(`::${token}::`), loud.stdout.slice(0, 2000))
    const index = JSON.parse(readFileSync(path.join(loud.outputs.directory, comparisonIndex), 'utf8'))
    assert.deepEqual(
      index.projections[0].images.map(file => file.path),
      ['teams.light.png', 'teams.dark.png'],
    )
    // Both themes from one layout, in one run of the CLI.
    assert.match(loud.stdout, /^projections show --from \S+ --png \S+teams\.png --color-mode light,dark$/mu)
    // A CLI from before that draws each theme on its own, as it did.
    const older = await script('pull-request/render.mjs', {
      PROJECTIONS_INPUTS: renderInputs(path.join(directory, 'older'), [['teams', document]], 1),
      RUNNER_TEMP: mkdtempSync(path.join(directory, 'out-')),
      STAND_IN_THEMES: 'one',
    })
    assert.equal(older.status, 0, older.stderr)
    assert.match(older.stdout, /--theme light\n.*--theme dark\n/su)
    assert.doesNotMatch(older.stdout, /invalid value|unexpected argument/u)
    const olderIndex = JSON.parse(readFileSync(path.join(older.outputs.directory, comparisonIndex), 'utf8'))
    assert.deepEqual(
      olderIndex.projections[0].images.map(file => file.path),
      ['teams.light.png', 'teams.dark.png'],
    )
    assert.deepEqual(olderIndex.projections[0].notes ?? [], index.projections[0].notes ?? [])
    // A CLI from before --color-mode draws both themes in one run of --theme light,dark, as it named them.
    const named = await script('pull-request/render.mjs', {
      PROJECTIONS_INPUTS: renderInputs(path.join(directory, 'named'), [['teams', document]], 1),
      RUNNER_TEMP: mkdtempSync(path.join(directory, 'out-')),
      STAND_IN_COLOR_MODE: 'old',
    })
    assert.equal(named.status, 0, named.stderr)
    assert.match(named.stdout, /^projections show --from \S+ --png \S+teams\.png --theme light,dark$/mu)
    assert.doesNotMatch(named.stdout, /unexpected argument/u)
    const namedIndex = JSON.parse(readFileSync(path.join(named.outputs.directory, comparisonIndex), 'utf8'))
    assert.deepEqual(
      namedIndex.projections[0].images.map(file => file.path),
      ['teams.light.png', 'teams.dark.png'],
    )
    rmSync(directory, {recursive: true, force: true})
  },
)

test(
  'render caps each image at max-width when it is set, and passes nothing when it is empty',
  {skip: process.platform === 'win32' && 'Stands in for the CLI with a Node script'},
  async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'projections-render-'))
    const document = JSON.stringify({projection: {title: 'Teams'}})
    const render = (name, extra) =>
      script('pull-request/render.mjs', {
        PROJECTIONS_INPUTS: renderInputs(path.join(directory, name), [['teams', document]], 1),
        RUNNER_TEMP: mkdtempSync(path.join(directory, 'out-')),
        ...extra,
      })
    const capped = await render('capped', {INPUT_MAX_WIDTH: '1600'})
    assert.equal(capped.status, 0, capped.stderr)
    assert.match(capped.stdout, /^projections show --from \S+ --png \S+teams\.png --color-mode light,dark --max-width 1600$/mu)
    const index = JSON.parse(readFileSync(path.join(capped.outputs.directory, comparisonIndex), 'utf8'))
    assert.equal(index.projections[0].images.length, 2)
    // Empty, as the workflow passes it by default: no --max-width, so the image hugs its content.
    const hugging = await render('hugging', {INPUT_MAX_WIDTH: ''})
    assert.equal(hugging.status, 0, hugging.stderr)
    assert.match(hugging.stdout, /^projections show --from \S+ --png \S+teams\.png --color-mode light,dark$/mu)
    assert.doesNotMatch(hugging.stdout, /--max-width/u)
    // Anything but a positive whole number fails the step, naming the input, before anything is drawn.
    const invalid = await render('invalid', {INPUT_MAX_WIDTH: '1600px'})
    assert.notEqual(invalid.status, 0)
    assert.match(invalid.stderr, /max-width must be a positive whole number of CSS pixels, not "1600px"/u)
    assert.doesNotMatch(invalid.stdout, /projections show/u)
    rmSync(directory, {recursive: true, force: true})
  },
)

test(
  "the comment leads a projection's changes with its comparison's notices, such as a changed recipe, in the CLI's words",
  {skip: process.platform === 'win32' && 'Stands in for the CLI with a Node script'},
  async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'projections-render-'))
    const document = JSON.stringify({projection: {title: 'Recipes'}})
    const lead = "The extractor's configuration changed (`rewrite.yml`): these 51 changes may come from it rather than from the code."
    const unrecorded =
      "The before extraction was saved before Projections recorded what produced it, so whether its configuration or extractor release differs from the other side's is unknown."
    // #1637: a pull request that narrows one pattern in rewrite.yml and changes no Java. The CLI's text says the notice
    // above its count, where the change list starts.
    const changes = [...Array.from({length: 35}, () => ({status: 'removed'})), ...Array.from({length: 16}, () => ({status: 'modified'}))]
    const render = (name, saved, text) =>
      script('pull-request/render.mjs', {
        PROJECTIONS_INPUTS: renderInputs(path.join(directory, name), [['recipes', document]], 1, {base: [['recipes', document]]}),
        RUNNER_TEMP: mkdtempSync(path.join(directory, 'out-')),
        STAND_IN_COMPARISON: JSON.stringify(saved),
        STAND_IN_TEXT: text,
      })
    const recipe = await render(
      'recipe',
      {comparison: {changes}, notices: [lead, unrecorded]},
      [
        'Recipes (projection recipes)',
        'Comparing aaaaaaa with ccccccc.',
        'Comparator: default. Definition: sha256:1234.',
        `Note: ${lead}`,
        `Note: ${unrecorded}`,
        '51 changes in 2 steps: 35 removed, 16 modified.',
        '',
        'Step 1 of 2: Removed tables',
        '  Removed table [table:orders]',
      ].join('\n'),
    )
    assert.equal(recipe.status, 0, recipe.stderr)
    const index = checkIndex(JSON.parse(readFileSync(path.join(recipe.outputs.directory, comparisonIndex), 'utf8')))
    const [projection] = index.projections
    assert.deepEqual(projection.counts, {added: 0, removed: 35, modified: 16})
    // From the saved comparison, in its order, whatever its text says.
    assert.deepEqual(projection.notices, [lead, unrecorded])
    assert.ok(projection.text.startsWith('51 changes in 2 steps: 35 removed, 16 modified.'), projection.text)
    assert.doesNotMatch(projection.text, /Note:/u)
    const images = Object.fromEntries(projection.images.map(file => [file.path, `https://example.invalid/${file.path}`]))
    const body = comparisonComment(index, {images})
    // Under the counts, before the images and the change list, said as the CLI says it.
    assert.ok(
      body.includes(
        "\n\n35 removed, 16 modified.\n\n> **Note:** The extractor's configuration changed \\(\\`rewrite.yml\\`\\): these 51 changes may come from it rather than from the code.\n> **Note:** The before extraction",
      ),
      body,
    )
    assert.ok(body.indexOf('> **Note:** The extractor') < body.indexOf('<picture>'), body)

    // A comparison that adds what its projection describes summarizes it in place of the count: the change list starts
    // there too, so the comment doesn't say the notices twice.
    const presence = await render(
      'presence',
      {comparison: {changes: [{status: 'added'}]}, notices: [lead]},
      [
        'Recipes (projection recipes)',
        'Comparator: default. Definition: sha256:1234.',
        `Note: ${lead}`,
        'Added in this change: 7 items.',
      ].join('\n'),
    )
    assert.equal(presence.status, 0, presence.stderr)
    const added = JSON.parse(readFileSync(path.join(presence.outputs.directory, comparisonIndex), 'utf8')).projections[0]
    assert.equal(added.text, 'Added in this change: 7 items.')
    assert.deepEqual(added.notices, [lead])

    // A lead the CLI allows (five configuration paths of up to 256 bytes, then its other clauses) stays whole, past the
    // length of a note, in the index and the comment.
    const paths = Array.from({length: 5}, (_, digit) => `\`${String(digit).repeat(233)}.yml\``).join(', ')
    const long = `The extractor's configuration changed (${paths}); the extractor writes IDs differently: these 51 changes may come from them rather than from the code.`
    assert.ok(long.length > 1000 && long.length <= maxNoticeText)
    const whole = await render('whole', {comparison: {changes}, notices: [long]}, '51 changes in 2 steps: 35 removed, 16 modified.')
    assert.equal(whole.status, 0, whole.stderr)
    const kept = checkIndex(JSON.parse(readFileSync(path.join(whole.outputs.directory, comparisonIndex), 'utf8')))
    assert.deepEqual(kept.projections[0].notices, [long])
    assert.match(comparisonComment(kept), /> \*\*Note:\*\* The extractor's configuration changed .*rather than from the code\.\n/u)

    // A comparison without notices, as a CLI from before them saves it, adds none.
    const plain = await render('plain', {comparison: {changes}}, '51 changes in 2 steps: 35 removed, 16 modified.')
    assert.equal(plain.status, 0, plain.stderr)
    const unqualified = JSON.parse(readFileSync(path.join(plain.outputs.directory, comparisonIndex), 'utf8')).projections[0]
    assert.equal(unqualified.notices, undefined)
    assert.doesNotMatch(comparisonComment(checkIndex({...index, projections: [unqualified]})), /\*\*Note:\*\*/u)
    rmSync(directory, {recursive: true, force: true})
  },
)

test("the comment keeps as many notices, each as long, as the comparison document's schema allows", () => {
  const schema = JSON.parse(readFileSync(path.join(root, 'packages/schemas/schemas/comparison-document/v0.json'), 'utf8'))
  assert.equal(maxNotices, schema.properties.notices.maxItems)
  assert.equal(maxNoticeText, schema.properties.notices.items.maxLength)
})

test(
  'render records each changed projection as an animated PNG with apng, and changes nothing without it',
  {skip: process.platform === 'win32' && 'Stands in for the CLI with a Node script'},
  async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'projections-render-'))
    const document = JSON.stringify({projection: {title: 'Teams'}})
    // teams changes (the stand-in's compare adds an item); services is new, drawn at the head alone, which doesn't play.
    const render = (name, extra) =>
      script('pull-request/render.mjs', {
        PROJECTIONS_INPUTS: renderInputs(
          path.join(directory, name),
          [
            ['teams', document],
            ['services', document],
          ],
          1,
          {base: [['teams', document]]},
        ),
        RUNNER_TEMP: mkdtempSync(path.join(directory, 'out-')),
        ...extra,
      })
    const read = (result, file) => readFileSync(path.join(result.outputs.directory, file), 'utf8')
    const files = result => readdirSync(result.outputs.directory).toSorted()

    // Off, by default or as 'false': nothing is recorded, and the comparison is what it was.
    const unset = await render('unset', {})
    const off = await render('off', {INPUT_APNG: 'false'})
    for (const result of [unset, off]) {
      assert.equal(result.status, 0, result.stderr)
      assert.doesNotMatch(result.stdout, /--apng|Animated/u)
    }
    assert.deepEqual(files(off), [
      'comparison.json',
      'comparisons',
      'services.dark.png',
      'services.light.png',
      'snapshots.json',
      'teams.dark.png',
      'teams.light.png',
    ])
    assert.deepEqual(files(off), files(unset))
    assert.equal(read(off, comparisonIndex), read(unset, comparisonIndex))
    assert.equal(read(off, snapshotIndex), read(unset, snapshotIndex))
    assert.doesNotMatch(read(off, comparisonIndex), /animat/u)
    assert.doesNotMatch(read(off, snapshotIndex), /animat/u)
    assert.deepEqual(off.outputs, {...unset.outputs, directory: off.outputs.directory, 'html-directory': off.outputs['html-directory']})

    // On: the changed projection's playback, both themes in one run, capped at max-width as its images are.
    const on = await render('on', {INPUT_APNG: 'true', INPUT_MAX_WIDTH: '1600'})
    assert.equal(on.status, 0, on.stderr)
    assert.equal(on.stdout.match(/ --apng /gu).length, 1)
    assert.match(
      on.stdout,
      /^projections show --from \S+teams\.json --apng \S+teams\.animated\.png --color-mode light,dark --max-width 1600$/mu,
    )
    assert.doesNotMatch(on.stdout, /--apng \S+services/u)
    assert.match(on.stdout, /^Animated 1 of 2 projections, 0\.0 MB in \d+ s$/mu)
    const index = JSON.parse(read(on, comparisonIndex))
    const teams = index.projections.find(projection => projection.id === 'teams')
    const animation = theme => ({
      theme,
      path: `teams.${theme}.animated.png`,
      sha256: sha256(readFileSync(path.join(on.outputs.directory, `teams.${theme}.animated.png`))),
    })
    assert.deepEqual(teams.animations, [animation('light'), animation('dark')])
    assert.equal(index.projections.find(projection => projection.id === 'services').animations, undefined)
    assert.doesNotThrow(() => checkIndex({...comparison([]), projections: index.projections}))
    assert.throws(
      () => checkIndex({...comparison([]), projections: [{...teams, animations: [{...animation('light'), path: 'teams.light.png'}]}]}),
      /invalid animation/u,
    )
    // Anything but a list is refused as invalid, never a TypeError.
    for (const animations of [{}, [null], 'teams.light.animated.png']) {
      assert.throws(() => checkIndex({...comparison([]), projections: [{...teams, animations}]}), /invalid animation/u)
    }
    // snapshots.json lists them beside the stills, for publish, which checks them as it does the stills.
    const snapshots = JSON.parse(read(on, snapshotIndex))
    assert.deepEqual(
      snapshots.snapshots.filter(snapshot => snapshot.animated),
      ['light', 'dark'].map(theme => ({id: 'teams', ...animation(theme), animated: true})),
    )
    const check = listed =>
      checkSnapshots(
        listed,
        name => readFileSync(path.join(on.outputs.directory, name)),
        name => statSync(path.join(on.outputs.directory, name)).size,
      )
    assert.deepEqual(
      check(snapshots).map(file => file.name),
      [
        'services.light.png',
        'services.dark.png',
        'teams.light.png',
        'teams.dark.png',
        'teams.light.animated.png',
        'teams.dark.animated.png',
      ],
    )
    // Only a comparison's snapshots are animated, and only under an animation's own name.
    assert.throws(() => check({...snapshots, of: 'run'}), /teams\.light\.animated\.png is not a comparison's animation/u)
    const misnamed = snapshots.snapshots.map(snapshot =>
      snapshot.animated ? {...snapshot, path: snapshot.path.replace('.animated', '')} : snapshot,
    )
    assert.throws(() => check({...snapshots, snapshots: misnamed}), /is not teams's light animation/u)

    // A CLI from before --apng: tried once, said once in the comment's notes; the stills stand.
    const old = await render('old', {INPUT_APNG: 'true', STAND_IN_APNG: 'old'})
    assert.equal(old.status, 0, old.stderr)
    assert.equal(old.stdout.match(/ --apng /gu).length, 1)
    assert.doesNotMatch(old.stdout, /unexpected argument/u)
    const oldIndex = JSON.parse(read(old, comparisonIndex))
    assert.deepEqual(oldIndex.notes, ['Not animated: apng needs Projections 0.7.0 or later, and this comparison used 0.5.0.'])
    assert.ok(oldIndex.projections.every(projection => !projection.animations && projection.images.length === 2))
    // A projection whose stills have another's intermediate recording names keeps them: each records on its own.
    const collide = await script('pull-request/render.mjs', {
      PROJECTIONS_INPUTS: renderInputs(
        path.join(directory, 'collide'),
        [
          ['teams', document],
          ['teams.animated', document],
        ],
        1,
        {
          base: [
            ['teams', document],
            ['teams.animated', document],
          ],
        },
      ),
      RUNNER_TEMP: mkdtempSync(path.join(directory, 'out-')),
      INPUT_APNG: 'true',
    })
    assert.equal(collide.status, 0, collide.stderr)
    const collided = JSON.parse(read(collide, comparisonIndex)).projections
    for (const id of ['teams', 'teams.animated']) {
      const projection = collided.find(candidate => candidate.id === id)
      assert.equal(projection.animations?.length, 2, `${id}: ${JSON.stringify(projection.notes)}`)
      for (const still of projection.images) assert.ok(files(collide).includes(still.path), still.path)
    }
    // A CLI that records one theme a run records each on its own, under the same names.
    const oneTheme = await render('one-theme', {INPUT_APNG: 'true', STAND_IN_APNG: 'one-theme'})
    assert.equal(oneTheme.status, 0, oneTheme.stderr)
    for (const theme of ['light', 'dark']) {
      assert.match(
        oneTheme.stdout,
        new RegExp(`^projections show --from \\S+teams\\.json --apng \\S+teams\\.${theme}\\.animated\\.png --color-mode ${theme}$`, 'mu'),
      )
    }
    assert.match(oneTheme.stdout, /^This CLI records one theme a run, so each theme is recorded on its own$/mu)
    const oneThemeTeams = JSON.parse(read(oneTheme, comparisonIndex)).projections.find(projection => projection.id === 'teams')
    assert.deepEqual(
      oneThemeTeams.animations.map(recorded => recorded.path),
      ['teams.light.animated.png', 'teams.dark.animated.png'],
    )
    // A theme that fails records neither: both themes' readers see the stills, with a note why.
    const failed = await render('failed', {INPUT_APNG: 'true', STAND_IN_APNG: 'fail-dark'})
    assert.equal(failed.status, 0, failed.stderr)
    assert.match(
      failed.stdout,
      /::warning title=Projection teams::Couldn't animate it \(light and dark\): The renderer did not finish painting/u,
    )
    const failedTeams = JSON.parse(read(failed, comparisonIndex)).projections.find(projection => projection.id === 'teams')
    assert.equal(failedTeams.animations, undefined)
    assert.ok(failedTeams.notes.includes("Couldn't animate it: The renderer did not finish painting"))
    assert.ok(!files(failed).some(file => file.includes('animated')))
    // Too large for publish to take: in the artifact and the index, not in snapshots.json, with a note.
    const large = await render('large', {INPUT_APNG: 'true', STAND_IN_APNG_BYTES: String(maxImageBytes + 1)})
    assert.equal(large.status, 0, large.stderr)
    const largeTeams = JSON.parse(read(large, comparisonIndex)).projections.find(projection => projection.id === 'teams')
    assert.equal(largeTeams.animations.length, 2)
    assert.ok(largeTeams.notes.some(note => /^Shown still: its animated images, 20\.0 MB together, are too large to publish/u.test(note)))
    assert.ok(!JSON.parse(read(large, snapshotIndex)).snapshots.some(snapshot => snapshot.animated))
    // Past the run's recording time, no recording starts: the projection stays still, saying why.
    const notes = []
    const late = {id: 'teams', status: 'changed', images: [{theme: 'light'}]}
    const show = () => assert.fail('no recording starts')
    assert.deepEqual(await animateProjection(directory, late, show, {notes, failure: String, spent: maxAnimationSeconds}), {seconds: 0})
    assert.equal(late.animations, undefined)
    assert.deepEqual(notes, ['Not animated: the comparison spent its 15 minutes of recording on earlier projections.'])
    // One still recording when that time runs out is stopped, as the CLI is at its timeout: neither theme is kept. Its
    // run says the timeout stopped it, which is what counts, even before the clock reaches the deadline (a timer can
    // fire a little early): the stand-in returns at once, a minute ahead of it.
    const overrunNotes = []
    const overrun = {id: 'teams', status: 'changed', images: [{theme: 'light'}]}
    const timeouts = []
    const stopped = async (drawing, {timeout}) => {
      timeouts.push(timeout)
      return {status: null, signal: 'SIGTERM', timedOut: true, stdout: '', stderr: ''}
    }
    await animateProjection(directory, overrun, stopped, {notes: overrunNotes, failure: cliFailure, spent: maxAnimationSeconds - 60})
    assert.equal(timeouts.length, 1)
    assert.ok(timeouts[0] > 0 && timeouts[0] <= 60_000, `timeout ${timeouts[0]}`)
    assert.equal(overrun.animations, undefined)
    assert.deepEqual(overrunNotes, [
      "Couldn't animate it: it was still recording at the end of its share of the comparison's 15 minutes of recording",
    ])
    // Several still to record share what is left equally, this one included: the first can't spend the others' time.
    const shared = []
    const sharing = {id: 'teams', status: 'changed', images: [{theme: 'light'}]}
    const timed = async (drawing, {timeout}) => {
      shared.push(timeout)
      return {status: null, signal: 'SIGTERM', timedOut: true, stdout: '', stderr: ''}
    }
    await animateProjection(directory, sharing, timed, {notes: [], failure: cliFailure, spent: maxAnimationSeconds - 600, sharing: 4})
    assert.equal(shared.length, 1)
    assert.ok(shared[0] > 149_000 && shared[0] <= 150_000, `timeout ${shared[0]}`)
    // One stopped by anything else says so, in words: never the run's result itself.
    const killedNotes = []
    const killed = {id: 'teams', status: 'changed', images: [{theme: 'light'}]}
    const signalled = async () => ({status: null, signal: 'SIGKILL', timedOut: false, stdout: '', stderr: ''})
    await animateProjection(directory, killed, signalled, {notes: killedNotes, failure: cliFailure, spent: maxAnimationSeconds - 60})
    assert.equal(killed.animations, undefined)
    assert.deepEqual(killedNotes, ["Couldn't animate it: stopped by SIGKILL"])
    rmSync(directory, {recursive: true, force: true})
  },
)

test('a CLI run stopped at its timeout says so, and one that ends otherwise says how in words', async () => {
  // Never exits on its own: only the timeout ends it.
  const stuck = await runBounded(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {timeout: 50})
  assert.equal(stuck.timedOut, true)
  assert.equal(stuck.status, null)
  assert.equal(cliFailure(stuck), `stopped by ${stuck.signal}`)
  // Fails at once, well inside its timeout: the CLI's own error line, and not timed out.
  const source =
    "process.stderr.write('projections: note: drawing\\nprojections: the renderer did not finish painting\\n'); process.exit(3)"
  const failed = await runBounded(process.execPath, ['-e', source], {timeout: 60_000})
  assert.deepEqual({status: failed.status, timedOut: failed.timedOut}, {status: 3, timedOut: false})
  assert.equal(cliFailure(failed), 'the renderer did not finish painting')
  assert.equal(cliFailure({status: 1, signal: null, stderr: ''}), 'exit status 1')
})

test(
  'render leaves a projection withheld from a stacked base uncompared, and the comment says so',
  {skip: process.platform === 'win32' && 'Stands in for the CLI with a Node script'},
  async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'projections-render-'))
    const document = JSON.stringify({projection: {title: 'Teams'}})
    const log = path.join(directory, 'args')
    const sides = [
      ['teams', document],
      ['stable', document],
    ]
    const rendered = await script('pull-request/render.mjs', {
      PROJECTIONS_INPUTS: renderInputs(path.join(directory, 'inputs'), sides, 1, {
        base: sides,
        planBase: {stacked: 3, withheld: ['teams']},
      }),
      RUNNER_TEMP: mkdtempSync(path.join(directory, 'out-')),
      STAND_IN_ARGS: log,
    })
    assert.equal(rendered.status, 0, rendered.stderr)
    const index = JSON.parse(readFileSync(path.join(rendered.outputs.directory, comparisonIndex), 'utf8'))
    const byId = Object.fromEntries(index.projections.map(projection => [projection.id, projection]))
    assert.deepEqual({status: byId.teams.status, notable: byId.teams.notable}, {status: 'withheld', notable: false})
    assert.equal(byId.stable.status, 'changed')
    // Only stable's extractions were compared.
    const compared = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line))
      .filter(args => args[0] === 'compare')
    assert.equal(compared.length, 1)
    assert.match(compared[0][compared[0].indexOf('--before-extraction') + 1], /stable\.json$/u)
    const body = comparisonComment(checkIndex(index))
    assert.match(body, /\| \x60teams\x60 \| not compared: the base came from the pull request below \|/u)
    // A withheld projection keeps the comment, which never says the pull request changes nothing.
    const onlyWithheld = {...index, projections: [byId.teams]}
    assert.equal(notable(onlyWithheld), true)
    assert.match(comparisonComment(checkIndex(onlyWithheld)), /changes none of the projections it could be compared in/u)
    assert.doesNotMatch(comparisonComment(checkIndex(onlyWithheld)), /changes no projection/u)
    // Only a stacked base withholds projections.
    assert.throws(() => checkIndex({...index, base: {...index.base, stacked: undefined}}), /base\.withheld is invalid/u)
    rmSync(directory, {recursive: true, force: true})
  },
)

test(
  'render writes each pull request artifact with the mark unless pr-artifact-art is false, on a CLI from before it too',
  {skip: process.platform === 'win32' && 'Stands in for the CLI with a Node script'},
  async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'projections-render-'))
    const document = JSON.stringify({projection: {title: 'Teams'}})
    const render = async (name, extra) => {
      const log = path.join(directory, `${name}.args`)
      const result = await script('pull-request/render.mjs', {
        PROJECTIONS_INPUTS: renderInputs(path.join(directory, name), [['teams', document]], 1, {base: [['teams', document]]}),
        RUNNER_TEMP: mkdtempSync(path.join(directory, 'out-')),
        INPUT_PR_ARTIFACTS: 'true',
        STAND_IN_ARGS: log,
        ...extra,
      })
      assert.equal(result.status, 0, result.stderr)
      const pages = readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line))
        .filter(args => args.includes('--pr-artifact'))
        .map(args => args.slice(args.indexOf('--pr-artifact') + 2))
      const teams = JSON.parse(readFileSync(path.join(result.outputs.directory, comparisonIndex), 'utf8')).projections[0]
      return {result, pages, page: teams.prArtifact?.path}
    }
    // On by default, and as 'true': the CLI's own page, mark and all.
    for (const art of [undefined, 'true']) {
      const on = await render(`on-${art}`, art ? {INPUT_PR_ARTIFACT_ART: art} : {})
      assert.deepEqual(on.pages, [[]])
      assert.equal(on.page, 'pr-artifacts/teams.html')
    }
    // 'false' leaves it out.
    const off = await render('off', {INPUT_PR_ARTIFACT_ART: 'false'})
    assert.deepEqual(off.pages, [['--no-pr-artifact-art']])
    assert.equal(off.page, 'pr-artifacts/teams.html')
    // A CLI from before the option has no mark to leave out: its page is written without it, and its refusal isn't shown.
    const old = await render('old', {INPUT_PR_ARTIFACT_ART: 'false', STAND_IN_PR_ARTIFACT: 'old'})
    assert.deepEqual(old.pages, [['--no-pr-artifact-art'], []])
    assert.equal(old.page, 'pr-artifacts/teams.html')
    assert.doesNotMatch(old.result.stdout + old.result.stderr, /unexpected argument|Couldn't write/u)
    rmSync(directory, {recursive: true, force: true})
  },
)

test(
  "the index keeps a renamed projection's base title beside its title, which names its pull request artifact",
  {skip: process.platform === 'win32' && 'Stands in for the CLI with a Node script'},
  async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'projections-render-'))
    const titled = title => JSON.stringify({projection: {title}})
    const indexed = async (name, base) => {
      const result = await script('pull-request/render.mjs', {
        PROJECTIONS_INPUTS: renderInputs(path.join(directory, name), [['sdk', titled('SDK API')]], 1, {base: [['sdk', base]]}),
        RUNNER_TEMP: mkdtempSync(path.join(directory, 'out-')),
      })
      assert.equal(result.status, 0, result.stderr)
      const [projection] = JSON.parse(readFileSync(path.join(result.outputs.directory, comparisonIndex), 'utf8')).projections
      return {title: projection.title, baseTitle: projection.baseTitle}
    }
    assert.deepEqual(await indexed('renamed', titled('Public API')), {title: 'SDK API', baseTitle: 'Public API'})
    assert.deepEqual(await indexed('same', titled('SDK API')), {title: 'SDK API', baseTitle: undefined})
    rmSync(directory, {recursive: true, force: true})
  },
)

test(
  'a CLI from before --renderer-bundle draws with the built-in renderer, and the comment says so',
  {skip: process.platform === 'win32' && 'Stands in for the CLI with a Node script'},
  async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'projections-render-'))
    const document = JSON.stringify({projection: {title: 'Flags'}})
    const renderer = {path: 'renderers/flags', state: {title: 'Flags', directory: 'renderers/0'}}
    const render = async (name, extra) => {
      const log = path.join(directory, `${name}.args`)
      const documents = [
        ['flags', document],
        ['teams', document],
      ]
      const result = await script('pull-request/render.mjs', {
        PROJECTIONS_INPUTS: renderInputs(path.join(directory, name), documents, 1, {base: documents, renderer}),
        RUNNER_TEMP: mkdtempSync(path.join(directory, 'out-')),
        INPUT_HTML: 'true',
        INPUT_PR_ARTIFACTS: 'true',
        STAND_IN_ARGS: log,
        ...extra,
      })
      assert.equal(result.status, 0, result.stderr)
      const runs = readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line))
        .filter(args => args[0] === 'show')
      const {projections} = JSON.parse(readFileSync(path.join(result.outputs.directory, comparisonIndex), 'utf8'))
      return {result, runs, projections}
    }
    const current = await render('current', {})
    assert.ok(current.runs.every(args => args.includes('--renderer-bundle')))
    for (const projection of current.projections) {
      assert.equal(projection.notes[0], "Drawn by this repository's renderer, Flags, as merged at aaaaaaa.")
    }
    // An older CLI refuses it once: that drawing is redrawn without it, and nothing after asks again.
    const old = await render('old', {STAND_IN_RENDERER: 'old'})
    assert.equal(old.runs.filter(args => args.includes('--renderer-bundle')).length, 1)
    for (const projection of old.projections) {
      assert.equal(projection.status, 'changed')
      assert.equal(projection.images.length, 2)
      assert.ok(projection.html && projection.prArtifact, 'its viewer and pull request artifact are written all the same')
      assert.equal(
        projection.notes[0],
        "The built-in renderer draws in place of the repository's renderer Flags: Projections 0.5.0, which this comparison used, can't draw a repository's renderer.",
      )
      assert.ok(!projection.notes.some(note => /Drawn by this repository's renderer/u.test(note)))
    }
    assert.match(old.result.stdout, /Projections 0\.5\.0 can't draw a repository's renderer, so the built-in renderers draw/u)
    assert.doesNotMatch(old.result.stdout + old.result.stderr, /unexpected argument|Couldn't draw|Couldn't write/u)
    rmSync(directory, {recursive: true, force: true})
  },
)

test(
  "render compares a custom comparator's projection with the base commit's comparator file, and says why it can't",
  {skip: process.platform === 'win32' && 'Stands in for the CLI with a Node script'},
  async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'projections-render-'))
    const file = '.github/projections/teams/comparator.yaml'
    const document = (digest, comparator = file) =>
      JSON.stringify({projection: {title: 'Teams'}, provenance: {definition: {comparator}, definitionDigest: digest}})
    const same = [['teams', document('sha256:a')]]
    const rules = 'format: projections.comparator\nversion: 0\n'
    const run = async (name, inputs) => {
      const log = path.join(directory, `${name}.args`)
      const result = await script('pull-request/render.mjs', {
        PROJECTIONS_INPUTS: renderInputs(path.join(directory, name), ...inputs),
        RUNNER_TEMP: mkdtempSync(path.join(directory, 'out-')),
        STAND_IN_ARGS: log,
      })
      assert.equal(result.status, 0, result.stderr)
      const index = JSON.parse(readFileSync(path.join(result.outputs.directory, comparisonIndex), 'utf8'))
      const calls = existsSync(log)
        ? readFileSync(log, 'utf8')
            .trim()
            .split('\n')
            .map(line => JSON.parse(line))
        : []
      return {projection: index.projections[0], calls}
    }
    // One definition: compared with the base commit's copy of its comparator file, and drawn.
    const compared = await run('compared', [same, 1, {base: same, comparators: [[file, rules]]}])
    assert.equal(compared.projection.status, 'changed')
    assert.equal(compared.projection.images.length, 2)
    const compare = compared.calls.find(args => args[0] === 'compare')
    const copy = compare[compare.indexOf('--comparator') + 1]
    assert.match(copy, /comparators[/\\][0-9a-f]{64}\.yaml$/u)
    assert.equal(readFileSync(copy, 'utf8'), rules)
    // The base commit doesn't have it (a projection in a nested project, say): the comment says why it isn't compared.
    const missing = await run('missing', [
      same,
      1,
      {base: same, comparators: [[file, {problem: `its comparator file ${file} isn't in the base commit aaaaaaa`}]]},
    ])
    assert.deepEqual(
      {status: missing.projection.status, notable: missing.projection.notable, message: missing.projection.message},
      {status: 'error', notable: true, message: `its comparator file ${file} isn't in the base commit aaaaaaa`},
    )
    assert.deepEqual(missing.calls, [])
    // The pull request changes the comparator file, and so the definition: the head alone, with no comparator.
    const changed = await run('redefined', [[['teams', document('sha256:b')]], 1, {base: same}])
    assert.equal(changed.projection.status, 'redefined')
    assert.ok(changed.calls.every(args => args[0] !== 'compare'))
    // A projection with the default comparator is compared without one.
    const plain = [['teams', document('sha256:a', {options: {}})]]
    const defaulted = await run('default', [plain, 1, {base: plain}])
    assert.equal(defaulted.projection.status, 'changed')
    assert.ok(defaulted.calls.find(args => args[0] === 'compare').every(arg => arg !== '--comparator'))
    rmSync(directory, {recursive: true, force: true})
  },
)

test('end to end: compare joins a pull request run with its base run and draws what changed; publish and comment keep one comment', async t => {
  if (!existsSync(cli)) {
    t.skip(`build the CLI (${cli}) to run the comparison end to end`)
    return
  }
  const directory = mkdtempSync(path.join(tmpdir(), 'projections-pull-request-'))
  const {repo, git, base, head, merge} = pullRequestRepository(directory)
  // The two runs, each projecting its own commit: the base branch on push, the pull request's merge commit.
  git('checkout', '-q', base)
  const baseArtifact = collect(directory, repo, 'push', {after: base}, {GITHUB_REF: 'refs/heads/main', GITHUB_RUN_ID: '100'})
  git('checkout', '-q', merge)
  const headArtifact = collect(
    directory,
    repo,
    'pull_request',
    {pull_request: {number: 4, base: {sha: base}, head: {sha: head}}},
    {GITHUB_REF: 'refs/pull/4/merge', GITHUB_SHA: merge, GITHUB_RUN_ID: '200'},
  )

  const api = await fakeGitHub(repository)
  t.after(() => api.close())
  const fork = {full_name: repository}
  api.state.runs.push(
    {
      id: 200,
      event: 'pull_request',
      head_sha: head,
      head_branch: 'change',
      head_repository: fork,
      status: 'completed',
      pull_requests: [{number: 4}],
      workflow_id: 7,
      artifacts: [{id: 2, name: 'projections', directory: headArtifact}],
    },
    {
      id: 100,
      event: 'push',
      head_sha: base,
      head_branch: 'main',
      head_repository: fork,
      status: 'completed',
      workflow_id: 7,
      artifacts: [{id: 1, name: 'projections', directory: baseArtifact}],
    },
  )
  api.state.commits.set(merge, [base, head])
  api.state.pulls.set(4, {number: 4, head: {sha: head, ref: 'change', repo: fork}, base: {ref: 'main', sha: base}, merge_commit_sha: merge})
  const eventPath = path.join(directory, 'workflow-run.json')
  const workflowRun = {
    id: 200,
    event: 'pull_request',
    head_sha: head,
    head_branch: 'change',
    head_repository: fork,
    repository: {full_name: repository},
    workflow_id: 7,
    // The pull request GitHub associates with the run, which publish binds the snapshots to.
    pull_requests: [{number: 4}],
  }
  writeFileSync(eventPath, JSON.stringify({workflow_run: workflowRun, repository: {default_branch: 'main'}}))
  const github = {
    GITHUB_API_URL: api.url,
    GITHUB_SERVER_URL: 'https://github.com',
    GITHUB_REPOSITORY: repository,
    GITHUB_EVENT_NAME: 'workflow_run',
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_RUN_ID: '300',
    INPUT_RUN_ID: '200',
  }
  const temporary = name => mkdtempSync(path.join(directory, `${name}-`))

  // resolve: both artifacts, checked and downloaded, and the CLI.
  const resolved = await script('pull-request/resolve.mjs', {
    ...github,
    GH_TOKEN: 'read-token',
    RUNNER_TEMP: temporary('resolve'),
    PROJECTIONS_TEST_CLI: cli,
  })
  assert.equal(resolved.status, 0, resolved.stderr + resolved.stdout)
  assert.equal(resolved.outputs.skip, 'false')
  const plan = JSON.parse(readFileSync(path.join(resolved.outputs.directory, planFile), 'utf8'))
  assert.deepEqual(plan.base, {
    revision: base,
    ref: 'main',
    observed: [{run: 100, attempt: 1, completed: true}],
    seen: 1,
    run: 100,
    cli: plan.head.cli,
  })
  assert.deepEqual({...plan.head, cli: undefined}, {revision: merge, head, run: 200, attempt: 1, artifact: 2, cli: undefined})
  // The token went to the API, never to blob storage.
  const blobs = api.state.requests.filter(request => request.path.startsWith('/blobs/'))
  assert.equal(blobs.length, 2)
  assert.ok(blobs.every(request => request.authorization === undefined))
  assert.ok(
    api.state.requests
      .filter(request => request.path.startsWith('/repos/'))
      .every(request => request.authorization === 'Bearer read-token'),
  )

  // render: no token at all.
  const environment = {
    PROJECTIONS_INPUTS: resolved.outputs.directory,
    RUNNER_TEMP: temporary('render'),
    ...(process.env.PROJECTIONS_BROWSER ? {PROJECTIONS_BROWSER: process.env.PROJECTIONS_BROWSER} : {}),
    // Chrome won't start as root with its sandbox: only a container running these tests as root turns it off.
    ...(process.getuid?.() === 0 ? {PROJECTIONS_BROWSER_NO_SANDBOX: '1'} : {}),
  }
  // Two frames a second, not the CLI's twelve: a real animated PNG of the playback, without recording every frame (the CLI's
  // own suites record at its default rate).
  const rendered = await script('pull-request/render.mjs', {
    ...environment,
    INPUT_HTML: 'true',
    INPUT_APNG: 'true',
    PROJECTIONS_TEST_APNG_FPS: '2',
  })
  assert.equal(rendered.status, 0, rendered.stderr + rendered.stdout)
  assert.doesNotMatch(rendered.stdout, /^projections .*(?:--trust|--browser-no-sandbox)/mu)
  const index = JSON.parse(readFileSync(path.join(rendered.outputs.directory, comparisonIndex), 'utf8'))
  const byId = Object.fromEntries(index.projections.map(projection => [projection.id, projection]))
  assert.equal(byId.stable.status, 'unchanged')
  assert.equal(byId.teams.status, 'changed')
  assert.deepEqual(byId.teams.counts, {added: 2, removed: 0, modified: 0})
  assert.match(byId.teams.text, /Added entity zeta \[item:zeta\]/u)
  assert.match(byId.teams.text, /^2 changes in 1 step: 2 added\./u)
  if (/No Chrome, Chromium or Microsoft Edge was found/u.test(rendered.stdout) && !process.env.CI) {
    t.skip('no Chrome, Chromium or Edge is installed; set PROJECTIONS_BROWSER to draw the images')
    return
  }
  assert.deepEqual(
    byId.teams.images.map(file => file.path),
    ['teams.light.png', 'teams.dark.png'],
  )
  // The real CLI's self-contained viewer of what changed.
  assert.match(readFileSync(path.join(rendered.outputs['html-directory'], 'teams.html'), 'utf8'), /^<!doctype html>/iu)
  assert.deepEqual(JSON.parse(rendered.outputs.html), [{id: 'teams', path: 'teams.html'}])
  assert.equal(readFileSync(path.join(resolved.outputs['cli-path'])).length > 0, true)

  for (const projection of index.projections) {
    for (const file of projection.images ?? []) {
      const bytes = readFileSync(path.join(rendered.outputs.directory, file.path))
      assert.ok(bytes.subarray(0, 8).equals(Buffer.from('\x89PNG\r\n\x1a\n', 'latin1')))
      assert.equal(sha256(bytes), file.sha256)
    }
  }
  // With apng, the real CLI's playback of what changed: an animated PNG (its acTL chunk) a theme, and only teams's.
  assert.ok(byId.teams.animations, `teams wasn't animated: ${JSON.stringify(byId.teams.notes)}\n${rendered.stdout}`)
  assert.deepEqual(
    byId.teams.animations.map(file => file.path),
    ['teams.light.animated.png', 'teams.dark.animated.png'],
  )
  assert.equal(byId.stable.animations, undefined)
  for (const file of byId.teams.animations) {
    const bytes = readFileSync(path.join(rendered.outputs.directory, file.path))
    assert.ok(bytes.subarray(0, 8).equals(Buffer.from('\x89PNG\r\n\x1a\n', 'latin1')))
    assert.ok(bytes.includes(Buffer.from('acTL')), `${file.path} isn't animated`)
    assert.equal(sha256(bytes), file.sha256)
  }

  // publish: the images on the snapshots branch, as the compare command's snapshots.json lists them.
  const snapshots = JSON.parse(readFileSync(path.join(rendered.outputs.directory, snapshotIndex), 'utf8'))
  assert.equal(snapshots.of, 'comparison')
  assert.deepEqual(snapshots.subject, {kind: 'pull-request', number: 4, base, head, revision: merge})
  const published = await script('publish.mjs', {
    ...github,
    GH_TOKEN: 'write-token',
    RUNNER_TEMP: temporary('publish'),
    PROJECTIONS_SNAPSHOTS: rendered.outputs.directory,
    INPUT_BRANCH: 'projections-snapshots',
  })
  assert.equal(published.status, 0, published.stderr + published.stdout)
  const commit = api.state.refs.get('projections-snapshots')
  assert.ok(api.committed(commit).includes('pull/4/compare/teams.dark.png'))
  assert.ok(api.committed(commit).includes('pull/4/compare/teams.dark.animated.png'))
  assert.equal(published.outputs.commit, commit)

  // comment: one comment showing them.
  const commentEnvironment = {
    ...github,
    GH_TOKEN: 'write-token',
    RUNNER_TEMP: temporary('comment'),
    PROJECTIONS_COMPARISON: rendered.outputs.directory,
    PROJECTIONS_ARTIFACT_URL: 'https://github.com/octo-org/delivery/actions/runs/300/artifacts/9',
    PROJECTIONS_IMAGES: published.outputs.images,
  }
  const commented = await script('pull-request/post.mjs', commentEnvironment)
  assert.equal(commented.status, 0, commented.stderr + commented.stdout)
  assert.equal(api.state.comments.length, 1)
  const [comment] = api.state.comments
  assert.ok(comment.body.startsWith(comparisonMarker))
  assert.match(comment.body, new RegExp(`raw/${commit}/pull/4/compare/teams\\.light\\.png`, 'u'))
  // The animation plays in place of the still, which it links.
  assert.match(comment.body, new RegExp(`<img src="[^"]+raw/${commit}/pull/4/compare/teams\\.light\\.animated\\.png"`, 'u'))
  assert.match(comment.body, new RegExp(`<a href="[^"]+raw/${commit}/pull/4/compare/teams\\.light\\.png">Still image</a>`, 'u'))
  // Again: the same comment is updated, never a second one.
  assert.equal((await script('pull-request/post.mjs', commentEnvironment)).status, 0)
  assert.equal(api.state.comments.length, 1)
  // Without published images, it links the artifact.
  assert.equal((await script('pull-request/post.mjs', {...commentEnvironment, PROJECTIONS_IMAGES: ''})).status, 0)
  assert.match(api.state.comments[0].body, /The images are in the \[comparison artifact\]/u)
  assert.doesNotMatch(api.state.comments[0].body, /Open the viewers/u)
  // With the viewers' artifact (html-artifact-url), it links the viewers too.
  const viewersUrl = 'https://github.com/octo-org/delivery/actions/runs/300/artifacts/10'
  assert.equal((await script('pull-request/post.mjs', {...commentEnvironment, PROJECTIONS_HTML_ARTIFACT_URL: viewersUrl})).status, 0)
  assert.ok(api.state.comments[0].body.includes(`**[Open the viewers](${viewersUrl})**`), api.state.comments[0].body)
  // A comparison naming another pull request at the same head is refused before anything is written.
  const otherPull = path.join(directory, 'other-pull')
  cpSync(rendered.outputs.directory, otherPull, {recursive: true})
  writeFileSync(path.join(otherPull, comparisonIndex), JSON.stringify({...index, number: 5}))
  api.state.pulls.set(5, {number: 5, head: {sha: head, repo: fork}, base: {ref: 'release', sha: base}})
  const claimed = await script('pull-request/post.mjs', {...commentEnvironment, PROJECTIONS_COMPARISON: otherPull})
  assert.notEqual(claimed.status, 0)
  assert.match(claimed.stderr, /pull request #5 isn't the one run 200 ran for/u)
  assert.equal(api.state.comments.filter(posted => posted.issue === 5).length, 0)

  // The pull request moved on: the older run leaves the comment to the newer one.
  api.state.pulls.set(4, {number: 4, head: {sha: sha('9'), repo: fork}, base: {ref: 'main', sha: base}})
  const stale = await script('pull-request/post.mjs', commentEnvironment)
  assert.match(stale.stdout, /has moved on/u)
  const staleResolve = await script('pull-request/resolve.mjs', {...github, RUNNER_TEMP: temporary('resolve'), PROJECTIONS_TEST_CLI: cli})
  assert.equal(staleResolve.outputs.skip, 'true')
  api.state.pulls.set(4, {number: 4, head: {sha: head, ref: 'change', repo: fork}, base: {ref: 'main', sha: base}, merge_commit_sha: merge})

  // Nothing changed any more: the comment is deleted.
  const unchanged = path.join(directory, 'unchanged')
  cpSync(rendered.outputs.directory, unchanged, {recursive: true})
  writeFileSync(
    path.join(unchanged, comparisonIndex),
    JSON.stringify({...index, projections: index.projections.map(({id}) => ({id, status: 'unchanged', notable: false}))}),
  )
  const deleted = await script('pull-request/post.mjs', {...commentEnvironment, PROJECTIONS_COMPARISON: unchanged})
  assert.equal(deleted.status, 0, deleted.stderr)
  assert.equal(api.state.comments.length, 0)

  // The base branch's run hasn't projected the base: the comment says so, and nothing is compared.
  api.state.runs.pop()
  const unprojected = await script('pull-request/resolve.mjs', {...github, RUNNER_TEMP: temporary('resolve'), PROJECTIONS_TEST_CLI: cli})
  const unplanned = JSON.parse(readFileSync(path.join(unprojected.outputs.directory, planFile), 'utf8'))
  assert.match(unplanned.base.missing, /no run of the base branch \(main\) has uploaded a projections artifact/u)
  const empty = await script('pull-request/render.mjs', {
    ...environment,
    PROJECTIONS_INPUTS: unprojected.outputs.directory,
    RUNNER_TEMP: temporary('render'),
  })
  assert.equal(empty.status, 0, empty.stderr)
  const missingPublish = await script('pull-request/post.mjs', {...commentEnvironment, PROJECTIONS_COMPARISON: empty.outputs.directory})
  assert.equal(missingPublish.status, 0, missingPublish.stderr)
  assert.match(api.state.comments[0].body, /can't be compared yet/u)

  // The base branch's run is still going when the pull request's finishes: the comment says it updates when it does.
  const baseRun = {
    id: 100,
    event: 'push',
    head_sha: base,
    head_branch: 'main',
    head_repository: fork,
    status: 'in_progress',
    workflow_id: 7,
  }
  api.state.runs.push(baseRun)
  const waiting = await script('pull-request/resolve.mjs', {...github, RUNNER_TEMP: temporary('resolve'), PROJECTIONS_TEST_CLI: cli})
  const waitingPlan = JSON.parse(readFileSync(path.join(waiting.outputs.directory, planFile), 'utf8'))
  assert.match(waitingPlan.base.missing, /hasn't finished\. This comment updates when it does\./u)
  const pending = await script('pull-request/render.mjs', {
    ...environment,
    PROJECTIONS_INPUTS: waiting.outputs.directory,
    RUNNER_TEMP: temporary('render'),
  })
  assert.equal(
    (await script('pull-request/post.mjs', {...commentEnvironment, PROJECTIONS_COMPARISON: pending.outputs.directory})).status,
    0,
  )
  assert.match(api.state.comments[0].body, /hasn't finished\. This comment updates when it does\./u)

  // It finishes: its completion plans the pull request's run, which is compared, and the comment updated, with nothing
  // from the push run but the event and GitHub's API.
  Object.assign(baseRun, {status: 'completed', artifacts: [{id: 1, name: 'projections', directory: baseArtifact}]})
  const pushEventPath = path.join(directory, 'push-run.json')
  const {artifacts: _baseArtifacts, ...pushRun} = baseRun
  writeFileSync(
    pushEventPath,
    JSON.stringify({workflow_run: {...pushRun, repository: {full_name: repository}}, repository: {default_branch: 'main'}}),
  )
  const pushGithub = {...github, GITHUB_EVENT_PATH: pushEventPath}
  const planned = await script('pull-request/plan.mjs', {...pushGithub, GH_TOKEN: 'read-token', RUNNER_TEMP: temporary('plan')})
  assert.equal(planned.status, 0, planned.stderr)
  assert.deepEqual(JSON.parse(planned.outputs.runs), [{run: 200, number: 4}])
  assert.equal(planned.outputs['expected-base'], base)
  const onBase = await script('pull-request/resolve.mjs', {
    ...pushGithub,
    INPUT_RUN_ID: '200',
    INPUT_EXPECTED_BASE: base,
    RUNNER_TEMP: temporary('resolve'),
    PROJECTIONS_TEST_CLI: cli,
  })
  assert.equal(onBase.outputs.skip, 'false', onBase.stdout + onBase.stderr)
  assert.equal(JSON.parse(readFileSync(path.join(onBase.outputs.directory, planFile), 'utf8')).base.run, 100)
  const onBaseRendered = await script('pull-request/render.mjs', {
    ...environment,
    PROJECTIONS_INPUTS: onBase.outputs.directory,
    RUNNER_TEMP: temporary('render'),
  })
  const onBaseComment = await script('pull-request/post.mjs', {
    ...commentEnvironment,
    GITHUB_EVENT_PATH: pushEventPath,
    PROJECTIONS_COMPARISON: onBaseRendered.outputs.directory,
  })
  assert.equal(onBaseComment.status, 0, onBaseComment.stderr)
  assert.equal(api.state.comments.length, 1)
  assert.doesNotMatch(api.state.comments[0].body, /can't be compared yet/u)
  assert.match(api.state.comments[0].body, /affects 1 projection: \x60teams\x60/u)
  // The pull request's own comparison, still waiting for the base, posting after it never replaces it: the base's
  // artifact it never looked at is that comparison's.
  const late = await script('pull-request/post.mjs', {...commentEnvironment, PROJECTIONS_COMPARISON: pending.outputs.directory})
  assert.equal(late.status, 0, late.stderr)
  assert.match(late.stdout, /base branch run 100 has uploaded a newer artifact, and its comparison decides/u)
  assert.match(api.state.comments[0].body, /affects 1 projection: \x60teams\x60/u)
  // Nor after a comparison that found no change deleted the comment: the base run it waited for has uploaded an
  // artifact it never looked at, and that run's comparison decides.
  const saved = api.state.comments.splice(0)
  const afterDeletion = await script('pull-request/post.mjs', {...commentEnvironment, PROJECTIONS_COMPARISON: pending.outputs.directory})
  assert.equal(afterDeletion.status, 0, afterDeletion.stderr)
  assert.match(afterDeletion.stdout, /base branch run 100 has uploaded a newer artifact, and its comparison decides/u)
  assert.equal(api.state.comments.length, 0)
  // So for a base no run had uploaded yet when it looked; one that had looked at that artifact (and couldn't use it)
  // says so.
  const noBase = await script('pull-request/post.mjs', {...commentEnvironment, PROJECTIONS_COMPARISON: empty.outputs.directory})
  assert.match(noBase.stdout, /base branch run 100 has uploaded a newer artifact/u)
  assert.equal(api.state.comments.length, 0)
  const seenIndex = JSON.parse(readFileSync(path.join(empty.outputs.directory, comparisonIndex), 'utf8'))
  assert.deepEqual(seenIndex.base.finished, [])
  const seen = path.join(directory, 'seen')
  cpSync(empty.outputs.directory, seen, {recursive: true})
  writeFileSync(path.join(seen, comparisonIndex), JSON.stringify({...seenIndex, base: {...seenIndex.base, finished: [100], seen: 1}}))
  assert.equal((await script('pull-request/post.mjs', {...commentEnvironment, PROJECTIONS_COMPARISON: seen})).status, 0)
  assert.match(api.state.comments[0]?.body ?? '', /no run of the base branch \\\(main\\\) has uploaded/u)
  api.state.comments.splice(0)
  // Only the compared run's workflow's artifacts count: another workflow's push run at that commit doesn't.
  baseRun.workflow_id = 8
  const otherWorkflow = await script('pull-request/post.mjs', {...commentEnvironment, PROJECTIONS_COMPARISON: pending.outputs.directory})
  assert.equal(otherWorkflow.status, 0, otherWorkflow.stderr)
  assert.match(api.state.comments[0]?.body ?? '', /hasn't finished\. This comment updates when it does\./u)
  baseRun.workflow_id = 7
  api.state.comments.splice(0)
  // A token without actions: read can't tell whether the base run uploaded an artifact: the waiting comparison
  // comments.
  api.state.fail.set(/^GET \/actions\/workflows\/\d+\/runs$/u, 403)
  const unreadable = await script('pull-request/post.mjs', {...commentEnvironment, PROJECTIONS_COMPARISON: pending.outputs.directory})
  api.state.fail.clear()
  assert.equal(unreadable.status, 0, unreadable.stderr)
  assert.doesNotMatch(unreadable.stdout, /Could not comment/u)
  assert.match(unreadable.stdout, /::warning title=Projections comment::Without actions: read, the comment can't tell/u)
  assert.match(api.state.comments[0]?.body ?? '', /hasn't finished\. This comment updates when it does\./u)
  api.state.comments.splice(0)
  api.state.comments.push(...saved)
  // The run merged into the commit whose run finished: it is compared, whatever merge commit GitHub has now (here one it
  // no longer has).
  const current = api.state.pulls.get(4)
  api.state.pulls.set(4, {...current, merge_commit_sha: sha('9')})
  const gone = await script('pull-request/resolve.mjs', {
    ...pushGithub,
    INPUT_RUN_ID: '200',
    INPUT_EXPECTED_BASE: base,
    RUNNER_TEMP: temporary('resolve'),
    PROJECTIONS_TEST_CLI: cli,
  })
  assert.equal(gone.status, 0, gone.stderr)
  assert.equal(gone.outputs.skip, 'false', gone.stdout)
  api.state.pulls.set(4, current)
  // A run that merged into another commit than the one whose run finished, of a pull request that merges into another
  // now, is never compared with it.
  const blobsBefore = api.state.requests.filter(request => request.path.startsWith('/blobs/')).length
  const elsewhere = await script('pull-request/resolve.mjs', {
    ...pushGithub,
    INPUT_RUN_ID: '200',
    INPUT_EXPECTED_BASE: sha('d'),
    RUNNER_TEMP: temporary('resolve'),
    PROJECTIONS_TEST_CLI: cli,
  })
  assert.equal(elsewhere.outputs.skip, 'true')
  assert.match(elsewhere.stdout, /run 200 merged into [0-9a-f]{7}, and pull request #4 merges into "[0-9a-f]{40}", not ddddddd/u)
  // Skipped once the head's artifact says which commit it merged into: no base is downloaded.
  assert.equal(api.state.requests.filter(request => request.path.startsWith('/blobs/')).length, blobsBefore + 1)
  // With that commit and the one it merged into as the bases it may merge into (a run planned with both), it is.
  const either = await script('pull-request/resolve.mjs', {
    ...pushGithub,
    INPUT_RUN_ID: '200',
    INPUT_EXPECTED_BASE: `${sha('d')} ${base}`,
    RUNNER_TEMP: temporary('resolve'),
    PROJECTIONS_TEST_CLI: cli,
  })
  assert.equal(either.outputs.skip, 'false', either.stdout + either.stderr)

  // The base branch moved on while the comment waited: GitHub's merge commit now merges into a newer commit, whose run
  // finishes. The waiting comment says the comparison is out of date, and how to compare with the current base.
  const moved = sha('e')
  const movedMerge = sha('f')
  api.state.commits.set(movedMerge, [moved, head])
  baseRun.status = 'in_progress'
  const uploaded = baseRun.artifacts
  baseRun.artifacts = []
  api.state.comments.splice(0)
  assert.equal(
    (await script('pull-request/post.mjs', {...commentEnvironment, PROJECTIONS_COMPARISON: pending.outputs.directory})).status,
    0,
  )
  assert.match(api.state.comments[0].body, /hasn't finished\. This comment updates when it does\./u)
  // It finished without uploading one (else its own comparison decides, which compares the run with it).
  baseRun.status = 'completed'
  api.state.pulls.set(4, {...current, merge_commit_sha: movedMerge})
  const blobsBeforeMoved = api.state.requests.filter(request => request.path.startsWith('/blobs/')).length
  const outdated = await script('pull-request/resolve.mjs', {
    ...pushGithub,
    INPUT_RUN_ID: '200',
    INPUT_EXPECTED_BASE: moved,
    RUNNER_TEMP: temporary('resolve'),
    PROJECTIONS_TEST_CLI: cli,
  })
  assert.equal(outdated.outputs.skip, 'false', outdated.stdout + outdated.stderr)
  const outdatedPlan = JSON.parse(readFileSync(path.join(outdated.outputs.directory, planFile), 'utf8'))
  assert.equal(outdatedPlan.base.revision, base)
  assert.equal(outdatedPlan.base.moved, moved)
  // Only the pull request's artifact: nothing of either base is downloaded.
  assert.equal(api.state.requests.filter(request => request.path.startsWith('/blobs/')).length, blobsBeforeMoved + 1)
  const outdatedRendered = await script('pull-request/render.mjs', {
    ...environment,
    PROJECTIONS_INPUTS: outdated.outputs.directory,
    RUNNER_TEMP: temporary('render'),
  })
  assert.equal(outdatedRendered.status, 0, outdatedRendered.stderr)
  const outdatedEnvironment = {
    ...commentEnvironment,
    GITHUB_EVENT_PATH: pushEventPath,
    PROJECTIONS_COMPARISON: outdatedRendered.outputs.directory,
  }
  const outdatedComment = await script('pull-request/post.mjs', outdatedEnvironment)
  assert.equal(outdatedComment.status, 0, outdatedComment.stderr)
  assert.equal(api.state.comments.length, 1)
  assert.match(
    api.state.comments[0].body,
    /This pull request's comparison is out of date: the base branch \\\(main\\\) has moved on to eeeeeee/u,
  )
  assert.match(api.state.comments[0].body, /Push to the pull request or re-run its workflow to compare it with the current base\./u)
  assert.doesNotMatch(api.state.comments[0].body, /This comment updates when it does/u)
  // It never replaces a comparison, nor comments where there was none.
  api.state.comments.splice(0, 1, ...saved)
  const notWaiting = await script('pull-request/post.mjs', outdatedEnvironment)
  assert.match(notWaiting.stdout, /the comment shows a better comparison/u)
  assert.match(api.state.comments[0].body, /affects 1 projection: \x60teams\x60/u)
  api.state.comments.splice(0)
  const noComment = await script('pull-request/post.mjs', outdatedEnvironment)
  assert.equal(noComment.status, 0, noComment.stderr)
  assert.match(noComment.stdout, /it says only that the base branch has moved on, and there's no comment to correct/u)
  assert.equal(api.state.comments.length, 0)
  api.state.comments.push(...saved)
  baseRun.artifacts = uploaded
  api.state.pulls.set(4, current)

  // A run whose pull request head is another repository's than the run's is refused.
  api.state.pulls.set(4, {number: 4, head: {sha: head, repo: {full_name: 'someone/else'}}, base: {ref: 'main', sha: base}})
  const mismatched = await script('pull-request/resolve.mjs', {...github, RUNNER_TEMP: temporary('resolve'), PROJECTIONS_TEST_CLI: cli})
  assert.equal(mismatched.outputs.skip, 'true')
  assert.match(mismatched.stdout, /::warning .*pull request #4's head isn't the repository run 200 ran for/u)
  rmSync(directory, {recursive: true, force: true})
})

test('artifact comparators require safe paths, matching digests, bounded sizes and complete listings', () => {
  const bytes = Buffer.from('version: 0')
  const entry = {path: teamsComparator, sha256: sha256(bytes), bytes: bytes.length}
  const file = `comparators/${entry.sha256}.yaml`
  const check = (comparators, data = bytes) => checkComparators({version: 2, comparators, projections: []}, new Map([[file, data]]))
  check([entry])
  const invalid = Buffer.from('{')
  const projection = {id: 'broken', status: 'extracted', path: 'projections/broken.json', sha256: sha256(invalid)}
  checkComparators({version: 2, comparators: [], projections: [projection]}, new Map([[projection.path, invalid]]))
  assert.throws(() => check([]), /Unlisted/u)
  assert.throws(() => check([{...entry, path: '../comparator.yaml'}]), /Invalid comparator/u)
  assert.throws(() => check([{...entry, sha256: '../outside'}]), /Invalid comparator/u)
  assert.throws(() => check([entry], Buffer.from('version: 1')), /match/u)
  assert.throws(() => checkComparators({version: 2, comparators: [entry], projections: []}, new Map()), /match/u)
  const huge = Buffer.alloc(1024 * 1024 + 1)
  const digest = sha256(huge)
  assert.throws(
    () =>
      checkComparators(
        {version: 2, projections: [], comparators: [{...entry, bytes: huge.length, sha256: digest}]},
        new Map([[`comparators/${digest}.yaml`, huge]]),
      ),
    /match/u,
  )
})

test('offline comparator edits use the producing nested project, not the current directory', t => {
  if (!existsSync(cli)) return t.skip('build the CLI first')
  const directory = mkdtempSync(path.join(tmpdir(), 'projections-nested-'))
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  const {repo, git} = pullRequestRepository(directory)
  const app = path.join(repo, 'app')
  mkdirSync(path.join(app, '.projections'), {recursive: true})
  writeFileSync(
    path.join(app, '.projections/files.json'),
    JSON.stringify({id: 'files', extractor: 'repository-map', renderer: 'file-packing', comparator: '../shared.comparator.yaml'}),
  )
  const pack = description => {
    writeFileSync(path.join(repo, 'shared.comparator.yaml'), `format: projections.comparator\nversion: 0\ndescription: ${description}\n`)
    git('add', '-A')
    git('commit', '-qm', description)
    const revision = git('rev-parse', 'HEAD')
    const artifact = collect(directory, app, 'push', {after: revision}, {GITHUB_REF: 'refs/heads/main', GITHUB_RUN_ID: '100'})
    return {revision, artifact}
  }
  const base = pack('Original rules')
  const head = pack('Updated rules')
  const result = spawnSync(
    cli,
    ['compare', '--json', '--artifact', base.artifact, '--artifact', head.artifact, `${base.revision}..${head.revision}`],
    {
      cwd: directory,
      encoding: 'utf8',
    },
  )
  assert.equal(result.status, 0, result.stderr + result.stdout)
  assert.match(JSON.stringify(JSON.parse(result.stdout).notices), /changes the comparator file/u)
})

test("end to end: a custom comparator judges the pull request by the base commit's comparator file, in the images and the comment", async t => {
  if (!existsSync(cli)) {
    t.skip(`build the CLI (${cli}) to run the comparison end to end`)
    return
  }
  const directory = mkdtempSync(path.join(tmpdir(), 'projections-pull-request-'))
  const rules = `format: projections.comparator
version: 0
description: Says which team joins.
classify:
  where: change.status == 'added' && change.collection == 'entities'
  summary: "'\x60%s\x60 joins the teams.'.format([afterItem.label])"
`
  const {repo, git, base, head, merge} = pullRequestRepository(directory, {comparator: rules})
  git('checkout', '-q', base)
  const baseArtifact = collect(directory, repo, 'push', {after: base}, {GITHUB_REF: 'refs/heads/main', GITHUB_RUN_ID: '100'})
  git('checkout', '-q', merge)
  const headArtifact = collect(
    directory,
    repo,
    'pull_request',
    {pull_request: {number: 4, base: {sha: base}, head: {sha: head}}},
    {GITHUB_REF: 'refs/pull/4/merge', GITHUB_SHA: merge, GITHUB_RUN_ID: '200'},
  )
  const api = await fakeGitHub(repository)
  t.after(() => api.close())
  const own = {full_name: repository}
  api.state.runs.push(
    {
      id: 200,
      event: 'pull_request',
      head_sha: head,
      head_branch: 'change',
      head_repository: own,
      status: 'completed',
      pull_requests: [{number: 4}],
      workflow_id: 7,
      artifacts: [{id: 2, name: 'projections', directory: headArtifact}],
    },
    {
      id: 100,
      event: 'push',
      head_sha: base,
      head_branch: 'main',
      head_repository: own,
      status: 'completed',
      workflow_id: 7,
      artifacts: [{id: 1, name: 'projections', directory: baseArtifact}],
    },
  )
  api.state.commits.set(merge, [base, head])
  api.state.pulls.set(4, {number: 4, head: {sha: head, ref: 'change', repo: own}, base: {ref: 'main', sha: base}, merge_commit_sha: merge})
  // The comparators come from the base artifact, never the repository's files. The merge commit is still read, for its base.
  api.state.fail.set(/^GET \/contents\//u, 403)
  const eventPath = path.join(directory, 'workflow-run.json')
  const workflowRun = {
    id: 200,
    event: 'pull_request',
    head_sha: head,
    head_branch: 'change',
    head_repository: own,
    repository: {full_name: repository},
    workflow_id: 7,
    pull_requests: [{number: 4}],
  }
  writeFileSync(eventPath, JSON.stringify({workflow_run: workflowRun, repository: {default_branch: 'main'}}))
  const github = {
    GITHUB_API_URL: api.url,
    GITHUB_SERVER_URL: 'https://github.com',
    GITHUB_REPOSITORY: repository,
    GITHUB_EVENT_NAME: 'workflow_run',
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_RUN_ID: '300',
    INPUT_RUN_ID: '200',
  }
  const temporary = name => mkdtempSync(path.join(directory, `${name}-`))
  const compare = async () => {
    const resolved = await script('pull-request/resolve.mjs', {
      ...github,
      GH_TOKEN: 'read-token',
      RUNNER_TEMP: temporary('resolve'),
      PROJECTIONS_TEST_CLI: cli,
    })
    assert.equal(resolved.status, 0, resolved.stderr + resolved.stdout)
    const rendered = await script('pull-request/render.mjs', {
      PROJECTIONS_INPUTS: resolved.outputs.directory,
      RUNNER_TEMP: temporary('render'),
      INPUT_HTML: 'true',
      ...(process.env.PROJECTIONS_BROWSER ? {PROJECTIONS_BROWSER: process.env.PROJECTIONS_BROWSER} : {}),
      ...(process.getuid?.() === 0 ? {PROJECTIONS_BROWSER_NO_SANDBOX: '1'} : {}),
    })
    assert.equal(rendered.status, 0, rendered.stderr + rendered.stdout)
    const index = JSON.parse(readFileSync(path.join(rendered.outputs.directory, comparisonIndex), 'utf8'))
    return {resolved, rendered, byId: Object.fromEntries(index.projections.map(projection => [projection.id, projection]))}
  }

  const {resolved, rendered, byId} = await compare()
  assert.deepEqual(
    api.state.requests.filter(request => /\/contents\//u.test(request.path)),
    [],
  )
  const plan = JSON.parse(readFileSync(path.join(resolved.outputs.directory, planFile), 'utf8'))
  assert.deepEqual(plan.comparators, [
    {file: teamsComparator, path: `comparators/${sha256(Buffer.from(rules))}.yaml`, sha256: sha256(Buffer.from(rules))},
  ])
  // Compared with it: the comparison is the comparator's, its change list says what the comparator says, and the stable
  // projection, with the default comparator, is compared as ever.
  assert.equal(byId.stable.status, 'unchanged')
  assert.equal(byId.teams.status, 'changed')
  assert.deepEqual(byId.teams.counts, {added: 2, removed: 0, modified: 0})
  assert.match(byId.teams.text, /Added entity zeta \[item:zeta\]: \x60zeta\x60 joins the teams\./u)
  const saved = JSON.parse(readFileSync(path.join(rendered.outputs.directory, 'comparisons', 'teams.json'), 'utf8'))
  assert.equal(saved.comparator.id, teamsComparator)
  assert.ok(saved.comparison.changes.some(change => change.summary === '\x60zeta\x60 joins the teams.'))
  // Neither commit exists in this directory. The CLI has only the two uploaded artifacts.
  const offline = spawnSync(
    cli,
    ['compare', '--json', '-p', 'teams', '--artifact', baseArtifact, '--artifact', headArtifact, `${base}..${merge}`],
    {
      cwd: directory,
      encoding: 'utf8',
    },
  )
  assert.equal(offline.status, 0, offline.stderr + offline.stdout)
  assert.deepEqual(JSON.parse(offline.stdout).comparison, saved.comparison)
  // A head copy that disagrees even with an unchanged recorded definition digest
  // cannot silently replace the base judge.
  const edited = path.join(directory, 'edited')
  cpSync(headArtifact, edited, {recursive: true})
  const manifestFile = path.join(edited, 'projections.artifact.json')
  const editedManifest = JSON.parse(readFileSync(manifestFile, 'utf8'))
  const replacement = Buffer.from(rules.replace('joins the teams', 'joins the group'))
  const digest = sha256(replacement)
  Object.assign(editedManifest.comparators[0], {sha256: digest, bytes: replacement.length})
  rmSync(path.join(edited, plan.comparators[0].path))
  writeFileSync(path.join(edited, `comparators/${digest}.yaml`), replacement)
  writeFileSync(manifestFile, JSON.stringify(editedManifest))
  api.state.runs[0].artifacts[0].directory = edited
  const changed = await compare()
  assert.equal(changed.byId.teams.status, 'redefined')
  assert.deepEqual(JSON.parse(readFileSync(path.join(changed.resolved.outputs.directory, planFile), 'utf8')).comparators, plan.comparators)
  api.state.runs[0].artifacts[0].directory = headArtifact
  for (const source of ['base', 'head']) {
    const result = spawnSync(
      cli,
      ['compare', '--json', '-p', 'teams', '--artifact', baseArtifact, '--artifact', edited, '--definition', source, `${base}..${merge}`],
      {cwd: directory, encoding: 'utf8'},
    )
    assert.equal(result.status, 0, result.stderr + result.stdout)
    const judged = JSON.parse(result.stdout)
    assert.match(JSON.stringify(judged.notices), /changes the comparator file/u)
    assert.match(JSON.stringify(judged.comparison), source === 'base' ? /joins the teams/u : /joins the group/u)
  }
  const browserless = /No Chrome, Chromium or Microsoft Edge was found/u.test(rendered.stdout) && !process.env.CI
  if (!browserless) {
    assert.deepEqual(
      byId.teams.images.map(file => file.path),
      ['teams.light.png', 'teams.dark.png'],
    )
    // The viewer embeds the comparison the comparator made, which its change list (above) reads from.
    assert.ok(readFileSync(path.join(rendered.outputs['html-directory'], 'teams.html'), 'utf8').startsWith('<!doctype html>'))
    assert.deepEqual(JSON.parse(rendered.outputs.html), [{id: 'teams', path: 'teams.html'}])
  }
  const commentEnvironment = {
    ...github,
    GH_TOKEN: 'write-token',
    RUNNER_TEMP: temporary('comment'),
    PROJECTIONS_COMPARISON: rendered.outputs.directory,
    PROJECTIONS_ARTIFACT_URL: 'https://github.com/octo-org/delivery/actions/runs/300/artifacts/9',
    PROJECTIONS_IMAGES: '',
  }
  const commented = await script('pull-request/post.mjs', commentEnvironment)
  assert.equal(commented.status, 0, commented.stderr + commented.stdout)
  assert.match(api.state.comments[0].body, /zeta\x60 joins the teams\./u)

  // Repeat resolution across every generation. Only legacy bases need a Contents request.
  api.state.fail.clear()
  api.state.files.set(base, new Map([[teamsComparator, Buffer.from(rules)]]))
  const versioned = artifactDirectory => {
    const file = path.join(artifactDirectory, 'projections.artifact.json')
    const original = JSON.parse(readFileSync(file, 'utf8'))
    return version => {
      const manifest = structuredClone(original)
      manifest.version = version
      if (version < 2) {
        delete manifest.comparators
        for (const projection of manifest.projections) delete projection.comparator
        rmSync(path.join(artifactDirectory, 'comparators'), {recursive: true, force: true})
      }
      writeFileSync(file, JSON.stringify(manifest))
    }
  }
  const setBase = versioned(baseArtifact)
  const setHead = versioned(headArtifact)
  for (const baseVersion of [2, 1, 0]) {
    setBase(baseVersion)
    for (const headVersion of [2, 1, 0]) {
      if (headVersion === 2) {
        mkdirSync(path.join(headArtifact, 'comparators'), {recursive: true})
        writeFileSync(path.join(headArtifact, plan.comparators[0].path), rules)
      }
      setHead(headVersion)
      const start = api.state.requests.length
      const result = await script('pull-request/resolve.mjs', {
        ...github,
        GH_TOKEN: 'read-token',
        RUNNER_TEMP: temporary('resolve'),
        PROJECTIONS_TEST_CLI: cli,
      })
      assert.equal(result.status, 0, result.stderr + result.stdout)
      assert.deepEqual(JSON.parse(readFileSync(path.join(result.outputs.directory, planFile), 'utf8')).comparators, plan.comparators)
      const reads = api.state.requests.slice(start).filter(request => request.path.includes('/contents/'))
      assert.deepEqual(
        reads.map(request => request.search),
        baseVersion < 2 ? [`?ref=${base}`] : [],
      )
    }
  }
  // A legacy base whose comparator is absent still reports a per-projection failure.
  api.state.files.set(base, new Map())
  const missing = await compare()
  assert.equal(missing.byId.teams.status, 'error')
  assert.equal(missing.byId.teams.message, `its comparator file ${teamsComparator} isn't in the base commit ${base.slice(0, 7)}`)
  assert.equal(missing.byId.stable.status, 'unchanged')
  const missingComment = await script('pull-request/post.mjs', {
    ...commentEnvironment,
    PROJECTIONS_COMPARISON: missing.rendered.outputs.directory,
  })
  assert.equal(missingComment.status, 0, missingComment.stderr)
  assert.match(api.state.comments[0].body, /couldn't be compared: its comparator file/u)
  rmSync(directory, {recursive: true, force: true})
})

test("only the base branch's push run supplies a custom renderer, and only when it granted trust", () => {
  const built = {
    path: 'renderers/flags',
    status: 'built',
    inputs: 'a'.repeat(64),
    document: {sha256: 'b'.repeat(64), bytes: 10},
    manifest: {title: 'Flags'},
  }
  const unbuilt = {path: 'tools/notes', status: 'not-produced', diagnostics: [{message: "Its output dist isn't there"}]}
  const manifest = {version: 3, trust: true, subject: {kind: 'push'}, renderers: [built, unbuilt]}
  assert.deepEqual(rendererStates(manifest, true), {
    'renderers/flags': {inputs: 'a'.repeat(64), title: 'Flags', draw: true},
    'tools/notes': {problem: "Its output dist isn't there"},
  })
  assert.equal(rendererStates({...manifest, trust: false}, true)['renderers/flags'].untrusted, true)
  assert.match(rendererStates({...manifest, subject: {kind: 'pull-request'}}, true)['renderers/flags'].problem, /pull request's run/u)
  assert.equal(rendererStates(manifest, false)['renderers/flags'].off, true)
  assert.deepEqual(rendererStates({...manifest, version: 2}, true), {}, 'an earlier version carries none')
  const {document: _, ...module} = built
  assert.match(
    rendererStates({...manifest, renderers: [{...module, module: built.document, runtime: []}]}, true)['renderers/flags'].problem,
    /shared runtimes/u,
  )
})

test("an artifact's renderer files are exactly those its manifest lists, as large as it says", () => {
  const html = Buffer.from('<!doctype html><title>Flags</title>')
  const name = rendererCopy('document', sha256(html))
  const entry = at => ({
    path: at,
    status: 'built',
    inputs: 'a'.repeat(64),
    document: {sha256: sha256(html), bytes: html.length},
    manifest: {},
  })
  const manifest = {version: 3, runtimes: [], renderers: [entry('renderers/flags')]}
  checkRenderers(manifest, new Map([[name, html]]))
  assert.throws(
    () =>
      checkRenderers(
        manifest,
        new Map([
          [name, html],
          ['notices/extra.txt', Buffer.from('x')],
        ]),
      ),
    /Unlisted renderer file notices\/extra\.txt/u,
  )
  assert.throws(() => checkRenderers(manifest, new Map()), /doesn't match its manifest/u)
  const shared = {
    ...manifest,
    renderers: [entry('renderers/flags'), {...entry('renderers/other'), document: {sha256: sha256(html), bytes: 1}}],
  }
  assert.throws(() => checkRenderers(shared, new Map([[name, html]])), /doesn't match its manifest/u, 'each reference is checked')
  checkRenderers({version: 2}, new Map([['projections/x.json', html]]))
  assert.throws(() => checkRenderers({version: 2}, new Map([[name, html]])), /Unlisted renderer file/u, 'an earlier version carries none')
})

test("the base's renderer files are staged only when their digest and size match, within the contract's limits", () => {
  const inputs = mkdtempSync(path.join(tmpdir(), 'projections-stage-renderers-'))
  const html = Buffer.from('<!doctype html><title>Flags</title>')
  const digest = sha256(html)
  mkdirSync(path.dirname(path.join(inputs, 'base', rendererCopy('document', digest))), {recursive: true})
  writeFileSync(path.join(inputs, 'base', rendererCopy('document', digest)), html)
  const manifest = document => ({
    version: 3,
    trust: true,
    subject: {kind: 'push'},
    renderers: [{path: 'renderers/flags', status: 'built', inputs: 'a'.repeat(64), document, manifest: {title: 'Flags'}}],
  })
  const staged = stageRenderers(manifest({sha256: digest, bytes: html.length}), inputs, true)['renderers/flags']
  assert.equal(staged.directory, path.join('renderers', '0'))
  assert.deepEqual(readFileSync(path.join(inputs, staged.directory, 'index.html')), html)
  const oversize = stageRenderers(manifest({sha256: digest, bytes: 9 * 1024 * 1024}), inputs, true)['renderers/flags']
  assert.equal(oversize.directory, undefined)
  assert.match(oversize.problem, /larger than the 8388608 bytes an artifact may carry/u)
  const wrong = stageRenderers(manifest({sha256: 'f'.repeat(64), bytes: html.length}), inputs, true)['renderers/flags']
  assert.equal(wrong.problem, "its files aren't in the base artifact")
  rmSync(inputs, {recursive: true, force: true})
})

test("the base's renderer draws a projection, says so, and says when the pull request changes or adds one", () => {
  const revision = 'c'.repeat(40)
  const states = {'renderers/flags': {title: 'Flags', inputs: 'a'.repeat(64), directory: 'renderers/0'}}
  const choose = (base, head, heads = {}) => rendererChoice({base, head, states, heads, revision})
  const drawn = choose({renderer: 'renderers/flags'}, {renderer: 'renderers/flags'}, {'renderers/flags': {inputs: 'a'.repeat(64)}})
  assert.deepEqual(drawn, {
    directory: 'renderers/0',
    title: 'Flags',
    notes: ["Drawn by this repository's renderer, Flags, as merged at ccccccc."],
  })
  const changed = choose({renderer: 'renderers/flags'}, {renderer: 'renderers/flags'}, {'renderers/flags': {inputs: 'd'.repeat(64)}})
  assert.equal(changed.directory, 'renderers/0', "the base's renderer draws the pull request's changes, never the pull request's renderer")
  assert.match(changed.notes[1], /changes the renderer renderers\/flags; its changes draw once it's merged/u)
  assert.deepEqual(choose(undefined, {renderer: 'tools/new'}).directory, undefined)
  assert.match(choose(undefined, {renderer: 'tools/new'}).notes[0], /adds the custom renderer tools\/new/u)
  assert.deepEqual(choose({}, {}), {notes: []})
  // The comment says a pull request changes the renderer even when no extraction changes (render.mjs keeps `change`).
  assert.match(changed.change, /changes the renderer renderers\/flags/u)
  assert.equal(drawn.change, undefined)
  assert.match(choose(undefined, {renderer: 'tools/new'}).change, /adds the custom renderer/u)
  // A base renderer draws only extractions it presents: a pull request can change a projection's schema.
  const accepting = {'renderers/flags': {...states['renderers/flags'], accepts: [{schema: 'graph/v0'}]}}
  const refused = rendererChoice({
    base: {renderer: 'renderers/flags'},
    head: {renderer: 'renderers/flags'},
    states: accepting,
    heads: {},
    revision,
    extractions: [{schema: 'graph/v0'}, {schema: 'database/v0'}],
  })
  assert.deepEqual(refused, {notes: ["The base's renderer Flags doesn't present database/v0, so the built-in renderer draws."]})
  assert.equal(
    rendererChoice({
      base: {renderer: 'renderers/flags'},
      head: {},
      states: accepting,
      heads: {},
      revision,
      extractions: [{schema: 'graph/v0'}],
    }).directory,
    'renderers/0',
  )
  const untrusted = rendererChoice({
    base: {renderer: 'renderers/flags'},
    head: {},
    states: {'renderers/flags': {untrusted: true, title: 'Flags'}},
    heads: {},
    revision,
  })
  assert.equal(untrusted.directory, undefined)
  assert.match(untrusted.notes[0], /didn't grant trust \(trust: true\)/u)
  // A pull request that changes the renderer says so whether or not the base's renderer may draw.
  const heads = {'renderers/flags': {inputs: 'd'.repeat(64)}}
  for (const state of [{untrusted: true}, {off: true}, {problem: 'it failed'}, undefined]) {
    const fallback = rendererChoice({
      base: {renderer: 'renderers/flags'},
      head: {renderer: 'renderers/flags'},
      states: state ? {'renderers/flags': {...state, title: 'Flags', inputs: 'a'.repeat(64)}} : {},
      heads,
      revision,
    })
    if (state) assert.match(fallback.change ?? '', /changes the renderer renderers\/flags/u, JSON.stringify(state))
    else assert.equal(fallback.change, undefined, 'a base renderer it knows nothing of has no sources to compare')
    assert.equal(fallback.directory, undefined)
  }
  const moved = rendererChoice({base: {renderer: 'renderers/flags'}, head: {renderer: 'renderers/marks'}, states: {}, heads: {}, revision})
  assert.match(moved.change, /changes the renderer renderers\/marks/u)
  assert.deepEqual(moved.notes, [moved.change])
})
