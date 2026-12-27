// Replays paths of events against a checkout's post.mjs and prints what each leaves wrong, if anything:
//
//   node replay.mjs <checkout> <profile> <paths.json>
//
// paths.json lists `{name, scenario: {changed, budget, outcomes?}, steps: ['finish run=100 outcome=full', …]}`.
import {readFileSync} from 'node:fs'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {violations} from './invariants.mjs'
import {postRunner} from './post-runner.mjs'
import {profiles} from './scenarios.mjs'
import {commentBody, commentWorld, initialWorld, outcomes} from './world.mjs'

/** A catalogue line (`type field=value …`) as an event. */
export function parseStep(step) {
  const [type, ...fields] = step.split(' ')
  const values = fields.map(field => field.split('=')).map(([name, value]) => [name, /^\d+$/u.test(value) ? Number(value) : value])
  return {type, ...Object.fromEntries(values)}
}

/** The state `steps` lead to from `scenario`'s start, in the world `post` comments in. */
export function replay({post, profile, scenario, steps}) {
  const {machine} = commentWorld({post, profile, changed: scenario.changed, outcomes: scenario.outcomes ?? outcomes, fork: scenario.fork})
  let state = initialWorld(scenario)
  for (const step of steps) state = machine.transition(state, parseStep(step)).state
  return state
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [checkout, name, file] = process.argv.slice(2)
  const source = path.join(path.resolve(checkout), 'packages/integrations/github-action/src/pull-request')
  const {comparisonComment} = await import(pathToFileURL(path.join(source, 'comment.mjs')).href)
  const render = index => comparisonComment(index, {server: 'https://github.com'})
  const post = postRunner(path.join(source, 'post.mjs'))
  const profile = profiles[name]
  for (const {name: title, scenario, steps} of JSON.parse(readFileSync(file, 'utf8'))) {
    const state = replay({post, profile, scenario, steps})
    const found = violations(state, {profile, changed: scenario.changed, render})
    const body = commentBody(state)
    const shows = body === null ? 'no comment' : (/^This pull request .*$/mu.exec(body)?.[0] ?? body.split('\n')[3])
    console.log(`${title}\n  ${found.length ? found.join('\n  ') : 'as it should be'}\n  The comment: ${shows}`)
  }
  post.close()
}
