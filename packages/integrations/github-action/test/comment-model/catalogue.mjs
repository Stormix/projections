// The catalogue of a checkout's comment ordering bugs: explores every scenario of scenarios.mjs against that checkout's
// post.mjs and prints, for each kind of wrong comment the pull request settles on, the shortest path of events to it.
//
//   node catalogue.mjs <checkout> <profile>     (profile: main, pr1476 or current)
import {pathToFileURL} from 'node:url'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {explore, stableKey} from '@githubnext/projections-machine/testing'
import {postRunner} from './post-runner.mjs'
import {profiles, scenarios} from './scenarios.mjs'
import {violations} from './invariants.mjs'
import {commentWorld, describePath, initialWorld} from './world.mjs'

const [checkout, name = 'current', mode] = process.argv.slice(2)
const cancelInProgress = mode !== '--no-cancel'
const source = path.join(path.resolve(checkout), 'packages/integrations/github-action/src/pull-request')
const {comparisonComment} = await import(pathToFileURL(path.join(source, 'comment.mjs')).href)
const profile = profiles[name]
const post = postRunner(path.join(source, 'post.mjs'))
const render = index => comparisonComment(index, {server: 'https://github.com'})

const found = new Map()
let states = 0
/** Keeps the shortest path to each kind of violation. */
const note = (key, scenario, at, details = {}) => {
  const previous = found.get(key)
  if (!previous || previous.path.length > at.steps.length) found.set(key, {scenario: scenario.name, path: describePath(at), ...details})
}

const only = process.env.SCENARIO ? new RegExp(process.env.SCENARIO, 'u') : undefined
for (const scenario of scenarios.filter(value => !only || only.test(value.name))) {
  const {machine, events} = commentWorld({
    post,
    profile,
    changed: scenario.changed,
    outcomes: scenario.outcomes,
    fork: scenario.fork,
    cancelInProgress,
  })
  const result = explore(machine, {
    from: initialWorld(scenario),
    events,
    // A digest of each state: millions of them must fit in memory.
    key: state => createHash('sha1').update(stableKey(state)).digest('base64'),
    depth: scenario.depth ?? 40,
    limit: scenario.limit ?? Number(process.env.LIMIT ?? 2_000_000),
    invariants: {
      'the comment shows the best comparison': (state, at) => {
        for (const kind of violations(state, {profile, changed: scenario.changed, render})) {
          note(`${kind} [${scenario.group}]`, scenario, at)
        }
        return true
      },
    },
  })
  states += result.states.size
  console.error(`${scenario.name}: ${result.states.size} states${result.truncated ? ', truncated' : ''}`)
}
post.close()

console.log(`# ${name}${cancelInProgress ? '' : ', without cancel-in-progress'}: ${found.size} kinds of violation in ${states} states\n`)
for (const [key, {scenario, path: steps}] of [...found].toSorted(([a], [b]) => (a < b ? -1 : 1))) {
  console.log(`## ${key}\n\nScenario ${scenario}, ${steps.length} events:\n\n${steps.map((step, at) => `${at + 1}. ${step}`).join('\n')}\n`)
}
