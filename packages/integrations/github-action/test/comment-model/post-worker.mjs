// The worker behind post-runner.mjs: runs a checkout's real post.mjs (the comment command) once per request, against an
// in-memory stand-in for the GitHub API it reads and writes, and reports the comments it left and what it logged.
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {parentPort, workerData} from 'node:worker_threads'

const {post, signal, port} = workerData
const flag = new Int32Array(signal)
const repository = 'octo-org/delivery'
const api = 'http://api.invalid'

/** What process.exit throws, as post.mjs calls it: it ends this request, not the worker. */
const exited = Symbol('exited')
process.exit = code => {
  throw {[exited]: true, code: code ?? 0}
}

let world
let nextComment
const json = (status, value) => new Response(status === 204 ? null : JSON.stringify(value ?? {}), {status})

/** The API's answer to one request, from `world` (`{runs, pull, comments, commits}`), which it changes. */
function answer(method, route, query, body) {
  let match
  if (method === 'GET' && (match = /^\/actions\/runs\/(\d+)$/u.exec(route))) {
    const run = world.runs.find(value => value.id === Number(match[1]))
    return run ? json(200, {repository: {full_name: repository}, ...run}) : json(404)
  }
  if (method === 'GET' && (match = /^\/actions\/runs\/(\d+)\/artifacts$/u.exec(route))) {
    const artifacts = (world.artifacts?.[match[1]] ?? []).filter(artifact => artifact.name === query.get('name'))
    return json(200, {total_count: artifacts.length, artifacts: query.get('page') === '1' ? artifacts : []})
  }
  if (method === 'GET' && (match = /^\/actions\/workflows\/(\d+)\/runs$/u.exec(route))) {
    const runs = world.runs.filter(
      run =>
        run.workflow_id === Number(match[1]) &&
        run.head_sha === query.get('head_sha') &&
        run.event === query.get('event') &&
        (!query.get('status') || run.status === query.get('status')),
    )
    return json(200, {total_count: runs.length, workflow_runs: query.get('page') === '1' ? runs : []})
  }
  if (method === 'GET' && route === '/pulls') {
    // The open pull requests from a head (`owner:branch`).
    const {head} = world.pull
    const open = query.get('head') === `${head.repo.full_name.split('/')[0]}:${head.ref}` ? [world.pull] : []
    return json(200, query.get('page') === '1' || !query.get('page') ? open : [])
  }
  if (method === 'GET' && (match = /^\/pulls\/(\d+)$/u.exec(route))) {
    return Number(match[1]) === world.pull.number ? json(200, world.pull) : json(404)
  }
  if (method === 'GET' && (match = /^\/commits\/([0-9a-f]+)$/u.exec(route))) {
    const parents = world.commits[match[1]]
    return parents ? json(200, {sha: match[1], parents: parents.map(sha => ({sha}))}) : json(404)
  }
  if ((match = /^\/issues\/(\d+)\/comments$/u.exec(route))) {
    if (Number(match[1]) !== world.pull.number) return json(404)
    if (method === 'GET') return json(200, query.get('page') === '1' ? world.comments : [])
    const comment = {id: nextComment++, user: {type: 'Bot'}, body: body.body}
    world.comments.push(comment)
    return json(201, comment)
  }
  if ((match = /^\/issues\/comments\/(\d+)$/u.exec(route))) {
    const comment = world.comments.find(value => value.id === Number(match[1]))
    if (!comment) return json(404)
    if (method === 'DELETE') {
      world.comments = world.comments.filter(value => value !== comment)
      return json(204)
    }
    if (method === 'PATCH') {
      comment.body = body.body
      return json(200, comment)
    }
  }
  return json(404)
}

globalThis.fetch = async (url, init = {}) => {
  const parsed = new URL(url)
  const prefix = `/repos/${repository}`
  if (parsed.origin !== api || !parsed.pathname.startsWith(prefix)) return json(404)
  const body = init.body ? JSON.parse(init.body) : undefined
  return answer(init.method ?? 'GET', parsed.pathname.slice(prefix.length), parsed.searchParams, body)
}

let count = 0
parentPort.on('message', async ({index, event, runId, api: given}) => {
  world = structuredClone(given)
  nextComment = Math.max(0, ...world.comments.map(comment => comment.id)) + 1
  const directory = mkdtempSync(path.join(tmpdir(), 'projections-comment-model-'))
  const lines = []
  const log = console.log
  console.log = (...values) => lines.push(values.join(' '))
  let error
  try {
    writeFileSync(path.join(directory, 'comparison.json'), JSON.stringify(index))
    writeFileSync(path.join(directory, 'event.json'), JSON.stringify(event))
    Object.assign(process.env, {
      PROJECTIONS_COMPARISON: directory,
      GITHUB_REPOSITORY: repository,
      GITHUB_EVENT_PATH: path.join(directory, 'event.json'),
      GITHUB_RUN_ID: String(runId),
      GITHUB_API_URL: api,
      GITHUB_SERVER_URL: 'https://github.com',
      GH_TOKEN: 'write-token',
    })
    for (const name of ['PROJECTIONS_TEST_API_URL', 'PROJECTIONS_TEST_EVENT_PATH', 'GITHUB_STEP_SUMMARY', 'PROJECTIONS_IMAGES']) {
      Reflect.deleteProperty(process.env, name)
    }
    await import(`${pathToFileURL(post).href}?request=${count++}`)
  } catch (thrown) {
    if (!thrown?.[exited] || thrown.code !== 0) error = String(thrown?.stack ?? thrown?.code ?? thrown)
  } finally {
    console.log = log
    rmSync(directory, {recursive: true, force: true})
  }
  port.postMessage({comments: world.comments, log: lines, error})
  Atomics.store(flag, 0, 1)
  Atomics.notify(flag, 0)
})
