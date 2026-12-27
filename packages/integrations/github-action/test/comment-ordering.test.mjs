// The pull request comment's ordering: whatever order the runs that compare a pull request finish in, its one comment
// shows the best comparison by one order (src/pull-request/ranking.mjs). The model (comment-model/) explores every
// interleaving of runs, re-runs, base branch moves, new heads, reopens and comment steps within small bounds, running the
// real post.mjs at each comment step; each path in the catalogue of bugs that releases before the order had is replayed
// here too. comment-model/catalogue.mjs explores every scenario, against any checkout.
import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {explore, stableKey} from '@githubnext/projections-machine/testing'
import {comparisonComment} from '../src/pull-request/comment.mjs'
import {commentAction, comparisonRank, newerInput, outranks, rankLine, shownRank} from '../src/pull-request/ranking.mjs'
import {violations} from './comment-model/invariants.mjs'
import {postRunner} from './comment-model/post-runner.mjs'
import {profiles, scenarios} from './comment-model/scenarios.mjs'
import {replay} from './comment-model/replay.mjs'
import {commentWorld, describePath, initialWorld} from './comment-model/world.mjs'

const post = postRunner(fileURLToPath(new URL('../src/pull-request/post.mjs', import.meta.url)))
test.after(() => post.close())
const render = index => comparisonComment(index, {server: 'https://github.com'})
const profile = profiles.current
const sha = character => character.repeat(40)

/** A comparison's index, as far as ranks read one. */
const comparison = ({head = sha('a'), base = sha('b'), run = 10, attempt = 1, artifact, ...fields} = {}) => ({
  head: {head, revision: sha('m'), run, attempt, ...(artifact ? {artifact} : {})},
  base: {revision: base, ref: 'main', ...fields},
  projections: [],
})

test('one order ranks comparisons: current head, newer base, more complete, newer run and attempt, newer base run', () => {
  const head = sha('a')
  const rank = fields => comparisonRank(comparison(fields))
  // A partial comparison with a newer base outranks a complete one with the older base (#1476's first bug).
  assert.ok(outranks(rank({base: sha('c'), run: 11, withheld: ['q']}), rank({run: 10}), head))
  assert.ok(!outranks(rank({run: 10}), rank({base: sha('c'), run: 11, withheld: ['q']}), head))
  // Two attempts of one run with different bases: the newer attempt's.
  assert.ok(outranks(rank({base: sha('c'), attempt: 2}), rank({attempt: 1}), head))
  assert.ok(!outranks(rank({attempt: 1}), rank({base: sha('c'), attempt: 2}), head))
  // Of one base, a complete comparison outranks a partial one, and a partial one one that waits for the base.
  assert.ok(outranks(rank({run: 10}), rank({run: 11, withheld: ['q']}), head))
  assert.ok(outranks(rank({withheld: ['q']}), rank({missing: 'waiting'}), head))
  // Then the newer run, its newer attempt, and what it saw of the base branch's runs.
  assert.ok(outranks(rank({attempt: 2}), rank({attempt: 1}), head))
  // Then the newer base artifact it compared (the one order compare tries the base's runs in): two base runs of one
  // commit, the older uploading last, rank by upload.
  assert.ok(outranks(rank({run: 100, seen: 31}), rank({run: 100, seen: 30}), head))
  const seen = completed => [{run: 5, attempt: 1, completed}]
  assert.ok(outranks(rank({missing: 'waiting', observed: seen(true)}), rank({missing: 'waiting', observed: seen(false)}), head))
  // Every base run it saw counts, not only the newest: the older of two finishing after the newer is news too.
  const both = older => [
    {run: 5, attempt: 1, completed: older},
    {run: 6, attempt: 1, completed: true},
  ]
  assert.ok(outranks(rank({missing: 'none', observed: both(true)}), rank({missing: 'waiting', observed: both(false)}), head))
  // One that found the base branch moved on knows more than one that waits for that base.
  assert.ok(outranks(rank({missing: 'out of date', moved: sha('c')}), rank({missing: 'waiting'}), head))
  // The current head's comparison outranks another head's; a comparison never outranks itself.
  assert.ok(outranks(rank({}), rank({head: sha('f'), run: 99}), head))
  assert.ok(!outranks(rank({}), rank({}), head))
})

test("the comment records its comparison's rank, and one a release before ranks wrote ranks by its state", () => {
  const index = comparison({attempt: 2, observed: [{run: 5, attempt: 2, completed: true}]})
  const rank = comparisonRank(index)
  assert.deepEqual(shownRank(`<!-- projections:pull-request-comparison -->\n${rankLine(rank)}\nbody`), rank)
  // A comment from before ranks: its state and the run its identity names.
  const legacy = shownRank('<!-- projections:compared head=… -->', {compared: {head: sha('a'), base: 'missing'}, run: '10'})
  assert.deepEqual(legacy, {head: sha('a'), base: undefined, completeness: 0, run: 10, attempt: 0, moved: 0, seen: 0, observed: 0})
  assert.ok(outranks(rank, legacy, sha('a')))
  // A partial one from before ranks recorded no base: any comparison that records its own outranks it, even one that
  // waits for a newer base.
  const partial = shownRank('', {compared: {head: sha('a'), base: 'partial'}, run: '10'})
  const waiting = comparisonRank(comparison({base: sha('c'), run: 11, missing: 'waiting'}))
  assert.ok(outranks(waiting, partial, sha('a')))
  assert.ok(!outranks(partial, waiting, sha('a')))
  assert.equal(shownRank('no marker'), undefined)
})

test("a comparison defers to a newer artifact it didn't look at, whose own comparison decides", () => {
  const index = comparison({artifact: 30, run: 10, base: sha('b')})
  index.base.seen = 20
  const none = {headRuns: [{id: 10, artifacts: [30]}], baseRuns: [{id: 5, artifacts: [20]}]}
  assert.equal(newerInput(index, none), undefined)
  // A newer run, or a newer attempt of its run, that uploaded an artifact (#1476's third bug: a late attempt).
  assert.match(newerInput(index, {...none, headRuns: [...none.headRuns, {id: 11, artifacts: [31]}]}), /run 11 is newer/u)
  assert.equal(newerInput(index, {...none, headRuns: [...none.headRuns, {id: 11, artifacts: []}]}), undefined)
  // Not for an artifact compare refused, whose own comparison is refused too; a later attempt's of that run does count.
  const refused = {...index, head: {...index.head, refused: [31]}}
  assert.equal(newerInput(refused, {...none, headRuns: [...none.headRuns, {id: 11, artifacts: [31]}]}), undefined)
  assert.match(newerInput(refused, {...none, headRuns: [...none.headRuns, {id: 11, artifacts: [35]}]}), /run 11 is newer/u)
  assert.match(newerInput(index, {...none, headRuns: [{id: 10, artifacts: [30, 32]}]}), /newer attempt of run 10/u)
  // A base artifact newer than the one it compared, from a re-run that keeps its run's ID; a cancelled attempt, which
  // uploads none, changes nothing a comparison shows.
  assert.match(newerInput(index, {...none, baseRuns: [{id: 5, artifacts: [20, 33]}]}), /base branch run 5/u)
  // Not one it looked at and couldn't use (in a stack, the run below's when its files differ).
  assert.equal(newerInput({...index, base: {...index.base, seen: 33}}, {...none, baseRuns: [{id: 5, artifacts: [20, 33]}]}), undefined)
})

test('the comment step writes only the best comparison yet, and an out-of-date one never makes a comment', () => {
  const head = sha('a')
  const rank = comparisonRank(comparison({}))
  const lower = comparisonRank(comparison({missing: 'waiting'}))
  assert.equal(commentAction({rank, notable: true, head, comment: false}).action, 'create')
  assert.equal(commentAction({rank, notable: true, head, comment: true, shown: lower}).action, 'update')
  assert.equal(commentAction({rank, notable: false, head, comment: true, shown: lower}).action, 'delete')
  assert.equal(commentAction({rank: lower, notable: true, head, comment: true, shown: rank}).action, 'leave')
  // The same comparison again (a re-run of the comparison) shows it again, with its own links.
  assert.equal(commentAction({rank, notable: true, head, comment: true, shown: rank}).action, 'update')
  assert.equal(commentAction({rank, notable: true, head, comment: false, newer: 'run 11 is newer'}).action, 'leave')
  const outOfDate = comparisonRank(comparison({missing: 'out of date', moved: sha('c')}))
  assert.equal(commentAction({rank: outOfDate, notable: true, head, comment: false}).action, 'leave')
  assert.equal(commentAction({rank: outOfDate, notable: true, head, comment: true, shown: lower}).action, 'update')
})

const gaps = {pr: ['full', 'gap'], push: ['full', 'gap', 'cancelled']}
/**
 * Each kind of bug the model found in the comment step before the order (main at ae8a95f, and #1476), as the shortest
 * path of events to it: run 100 is the base commit's push run and 101 the pull request's first; comparisons are
 * numbered as their runs' completions start them.
 */
const catalogue = [
  {
    bug: "a late comparison of a run's first attempt replaces its second attempt's",
    scenario: {changed: ['H1B1'], budget: {reruns: 2}},
    steps: [
      'finish run=101 outcome=full',
      'finish run=100 outcome=full',
      'resolve comparison=105',
      'rerun run=101',
      'finish run=101 outcome=gap',
      'resolve comparison=107',
      'comment comparison=107',
      'comment comparison=105',
    ],
  },
  {
    bug: "a late comparison of an older run replaces a newer run's, after the pull request is reopened",
    scenario: {changed: ['H1B1'], budget: {reopens: 1, reruns: 1}},
    steps: [
      'finish run=101 outcome=full',
      'finish run=100 outcome=full',
      'reopen',
      'resolve comparison=105',
      'finish run=106 outcome=full',
      'resolve comparison=108',
      'comment comparison=108',
      'comment comparison=105',
    ],
  },
  {
    bug: "a comparison that saw a base run's cancelled attempt brings back the comment its re-run's comparison deleted",
    scenario: {changed: ['H1B2'], budget: {reruns: 2}},
    steps: [
      'finish run=100 outcome=cancelled',
      'resolve comparison=102',
      'finish run=101 outcome=full',
      'resolve comparison=104',
      'rerun run=100',
      'finish run=100 outcome=full',
      'resolve comparison=106',
      'comment comparison=106',
      'comment comparison=104',
    ],
  },
  {
    bug: "an older run finishing after a newer head's cancels that head's comparison, so nothing compares it",
    scenario: {changed: ['H1B1'], budget: {heads: 1, reruns: 1}},
    steps: [
      'finish run=100 outcome=cancelled',
      'push',
      'resolve comparison=102',
      'finish run=103 outcome=full',
      'finish run=101 outcome=full',
      'resolve comparison=107',
    ],
  },
  {
    bug: "an older run finishing after a newer one's cancels its comparison, and the older run's shows",
    scenario: {changed: ['H1B1'], budget: {reopens: 1, reruns: 1}},
    steps: [
      'finish run=100 outcome=full',
      'reopen',
      'resolve comparison=103',
      'finish run=104 outcome=full',
      'finish run=101 outcome=full',
      'resolve comparison=108',
      'comment comparison=108',
    ],
  },
  {
    bug: 'a run that finishes after the base branch moved waits for the old base forever',
    scenario: {changed: ['H1B1'], budget: {moves: 1, reopens: 1}},
    steps: [
      'moveBase',
      'finish run=102 outcome=full',
      'resolve comparison=104',
      'finish run=101 outcome=full',
      'resolve comparison=106',
      'comment comparison=106',
      'finish run=100 outcome=full',
      'resolve comparison=108',
    ],
  },
  {
    bug: 'a comparison waiting for the old base defers to its run, whose comparison never comes once the branch moved',
    scenario: {changed: ['H1B1'], budget: {moves: 1, reopens: 1}},
    steps: [
      'moveBase',
      'finish run=102 outcome=full',
      'resolve comparison=104',
      'finish run=101 outcome=full',
      'resolve comparison=106',
      'finish run=100 outcome=full',
      'comment comparison=106',
      'resolve comparison=108',
    ],
  },
  {
    bug: '#1476: a complete comparison with the old base keeps a partial one with the new base, which changes a projection, out',
    scenario: {changed: ['H1B1', 'H1B2'], budget: {moves: 1, reopens: 1}, outcomes: gaps},
    steps: [
      'finish run=100 outcome=full',
      'finish run=101 outcome=full',
      'resolve comparison=105',
      'comment comparison=105',
      'resolve comparison=103',
      'comment comparison=103',
      'moveBase',
      'finish run=106 outcome=full',
      'reopen',
      'finish run=109 outcome=gap',
      'resolve comparison=111',
      'comment comparison=111',
      'resolve comparison=108',
      'comment comparison=108',
    ],
  },
  {
    bug: "#1476: a late comparison of a run's first attempt brings back the comment its second attempt's deleted",
    scenario: {changed: [], budget: {reruns: 1}, outcomes: gaps},
    steps: [
      'finish run=100 outcome=full',
      'finish run=101 outcome=gap',
      'resolve comparison=105',
      'comment comparison=105',
      'resolve comparison=103',
      'rerun run=101',
      'finish run=101 outcome=full',
      'resolve comparison=107',
      'comment comparison=107',
      'comment comparison=103',
    ],
  },
  {
    bug: 'after a comparison with a newer base artifact deleted the comment and the branch moved on, an older one brings it back',
    scenario: {changed: [], budget: {moves: 1, reruns: 1}, outcomes: {pr: ['error'], push: ['full', 'error']}},
    steps: [
      'finish run=100 outcome=full',
      'finish run=101 outcome=error',
      'resolve comparison=105',
      'resolve comparison=103',
      'comment comparison=103',
      'rerun run=100',
      'finish run=100 outcome=error',
      'resolve comparison=107',
      'comment comparison=107',
      'moveBase',
      'comment comparison=105',
      'finish run=108 outcome=full',
      'resolve comparison=110',
      'comment comparison=110',
    ],
  },
  {
    bug: 'of two base runs of one commit, the older uploads last: the comparison of the newer run defers to it forever',
    scenario: {changed: ['H1B1'], budget: {basePushes: 1, reruns: 1}, outcomes: {pr: ['full'], push: ['full']}},
    steps: [
      'pushBaseAgain',
      'finish run=102 outcome=full',
      'finish run=100 outcome=full',
      'resolve comparison=104',
      'resolve comparison=106',
      'finish run=101 outcome=full',
      'resolve comparison=108',
      'comment comparison=108',
    ],
  },
  {
    bug: "a second push run of the base commit, made after the pull request's run, finishes once the branch has moved on: its newer artifact defers the run's comparison, and its completion compared nothing",
    scenario: {changed: ['H1B1'], budget: {basePushes: 1, moves: 1}, outcomes: {pr: ['full'], push: ['full']}},
    steps: [
      'finish run=100 outcome=full',
      'pushBaseAgain',
      'moveBase',
      'finish run=105 outcome=full',
      'resolve comparison=103',
      'resolve comparison=107',
      'finish run=101 outcome=full',
      'resolve comparison=109',
      'finish run=104 outcome=full',
      'comment comparison=109',
      'resolve comparison=111',
      'comment comparison=111',
    ],
  },
  {
    bug: "of two base runs of one commit, the newer ends without an artifact first: the comparison made while the older was going ranks the same as the one made after, and says it hasn't finished",
    scenario: {changed: ['H1B1'], budget: {basePushes: 1}, outcomes: gaps},
    steps: [
      'pushBaseAgain',
      'finish run=102 outcome=cancelled',
      'resolve comparison=103',
      'finish run=101 outcome=full',
      'resolve comparison=105',
      'finish run=100 outcome=cancelled',
      'resolve comparison=106',
      'comment comparison=106',
      'comment comparison=105',
    ],
  },
  {
    bug: "a newer run at the head, made after the base moved, fails before it uploads: the base run's late completion didn't compare the older run, whose comparison deferred to its artifact",
    scenario: {changed: ['H1B1'], budget: {moves: 1, reopens: 1}, outcomes: {pr: ['full', 'failed'], push: ['full', 'cancelled']}},
    steps: [
      'finish run=101 outcome=full',
      'resolve comparison=103',
      'comment comparison=103',
      'moveBase',
      'finish run=104 outcome=full',
      'reopen',
      'finish run=107 outcome=failed',
      'resolve comparison=106',
      'resolve comparison=108',
      'finish run=100 outcome=full',
      'comment comparison=106',
      'comment comparison=108',
      'resolve comparison=110',
      'comment comparison=110',
    ],
  },
  {
    bug: '#1476: a projection neither side produced keeps a comment',
    scenario: {changed: ['H1B2'], budget: {reruns: 1}, outcomes: gaps},
    steps: [
      'finish run=100 outcome=gap',
      'resolve comparison=103',
      'finish run=101 outcome=gap',
      'resolve comparison=105',
      'comment comparison=105',
    ],
  },
]

test("every path in the catalogue of the comment's ordering bugs ends with the comment it should", () => {
  for (const {bug, scenario, steps} of catalogue) {
    const state = replay({post, profile, scenario, steps})
    assert.deepEqual(violations(state, {profile, changed: scenario.changed, render}), [], bug)
  }
})

/**
 * The scenarios explored on every run: one of each kind, small enough to explore in about two minutes.
 * comment-model/catalogue.mjs explores every scenario.
 */
const explored = [
  're-runs, changes against B1 only',
  're-runs with gaps, changes nothing',
  'two base runs with gaps, changes against B1 only',
  'two base runs and a base move, changes against B1 only',
  'base moves with gaps, changes against B2 only',
  'failed runs, changes against B1 only',
  'failed runs on a new head, changes nothing',
  'failing projections, base moves with re-runs, changes nothing',
]

test('whatever order runs finish and comments are written in, the comment shows the best comparison', () => {
  for (const name of explored) {
    const scenario = scenarios.find(value => value.name === name)
    const {machine, events} = commentWorld({post, profile, changed: scenario.changed, outcomes: scenario.outcomes, fork: scenario.fork})
    const result = explore(machine, {
      from: initialWorld(scenario),
      events,
      key: state => createHash('sha1').update(stableKey(state)).digest('base64'),
      depth: 40,
      limit: 1_000_000,
      invariants: {
        'the comment shows the best comparison': (state, path) => {
          const found = violations(state, {profile, changed: scenario.changed, render})
          if (found.length) assert.fail(`${name}: ${found.join('; ')}, after\n${describePath(path).join('\n')}`)
          return true
        },
      },
    })
    assert.equal(result.truncated, false, name)
  }
})
