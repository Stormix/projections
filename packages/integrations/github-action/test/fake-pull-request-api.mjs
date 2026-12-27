// An in-memory stand-in for the parts of GitHub's REST API the compare, publish and comment commands use: workflow
// runs and their artifacts (served as ZIP archives through a redirect, as GitHub serves them), commits, a repository's
// files at its commits, pull requests, issue comments and the Git database the images are committed through. For the tests only, and the Action's
// end-to-end check (test/e2e/), which runs it as a server: `node test/fake-pull-request-api.mjs STATE_FILE OWNER/NAME
// SETUP_FILE` serves the runs, commits and pull requests SETUP_FILE lists (JSON: `{runs, commits, pulls}`), prints its
// URL and writes the comments and branches to STATE_FILE as it answers each request, before the response.
import {createServer} from 'node:http'
import {createHash} from 'node:crypto'
import {readFileSync, readdirSync, statSync} from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {crc32, deflateRawSync} from 'node:zlib'
import {writeState} from './state-file.mjs'

/** A ZIP archive of `files` (`[[name, bytes], …]`): stored, or deflated when `deflate` says so. */
export function zip(files, {deflate = false} = {}) {
  const locals = []
  const entries = []
  let offset = 0
  for (const [name, bytes] of files) {
    const data = deflate ? deflateRawSync(bytes) : bytes
    const nameBytes = Buffer.from(name)
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50, 0)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(deflate ? 8 : 0, 8)
    header.writeUInt32LE(crc32(bytes), 14)
    header.writeUInt32LE(data.length, 18)
    header.writeUInt32LE(bytes.length, 22)
    header.writeUInt16LE(nameBytes.length, 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(20, 4)
    entry.writeUInt16LE(20, 6)
    entry.writeUInt16LE(deflate ? 8 : 0, 10)
    entry.writeUInt32LE(crc32(bytes), 16)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt32LE(bytes.length, 24)
    entry.writeUInt16LE(nameBytes.length, 28)
    entry.writeUInt32LE(offset, 42)
    locals.push(header, nameBytes, data)
    entries.push(entry, nameBytes)
    offset += header.length + nameBytes.length + data.length
  }
  const directory = Buffer.concat(entries)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

/** Every file under `directory`, as `[[relative name, bytes], …]`. */
export function filesOf(directory, prefix = '') {
  return readdirSync(path.join(directory, prefix)).flatMap(name => {
    const relative = prefix ? `${prefix}/${name}` : name
    return statSync(path.join(directory, relative)).isDirectory()
      ? filesOf(directory, relative)
      : [[relative, readFileSync(path.join(directory, relative))]]
  })
}

// A run as GitHub's API gives it: without its artifacts, and with the attempt it is on, which GitHub always says (the
// first, when the run says none).
const served = ({artifacts, ...run}) => ({run_attempt: 1, ...run})

const gitBlobSha = bytes => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')

/**
 * The fake API for `repository`. `state` holds what it serves, and tests change it between runs: `runs` (workflow
 * runs, each with its `artifacts`: `{id, name, directory}`, and its `run_attempt`, 1 when it has none), `commits` (sha → parents), `files` (a commit's sha →
 * its files, path → contents, served raw), `trees` (a commit's sha → its tree's, for the Git database), `pulls` (number → pull request), `comments` (issue comments), and the Git
 * database's `refs`. `onRequest(response)` runs once a request is handled and before its response is sent, so a client
 * that has the response finds what the request changed.
 */
export async function fakeGitHub(repository, {onRequest} = {}) {
  const state = {
    runs: [],
    commits: new Map(),
    files: new Map(),
    trees: new Map(),
    pulls: new Map(),
    comments: [],
    refs: new Map(),
    requests: [],
    fail: new Map(),
  }
  const trees = new Map([['tree-0', new Map()]])
  const gitCommits = new Map()
  let next = 1
  const server = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined
    const url = new URL(request.url, 'http://localhost')
    state.requests.push({
      method: request.method,
      path: url.pathname,
      search: url.search,
      accept: request.headers.accept,
      authorization: request.headers.authorization,
      body,
    })
    const reply = (status, value) => {
      onRequest?.(response)
      response.writeHead(status, {'content-type': 'application/json'})
      response.end(status === 204 ? undefined : JSON.stringify(value ?? {}))
    }
    let match
    if ((match = /^\/blobs\/(\d+)$/u.exec(url.pathname))) {
      const artifact = state.runs.flatMap(run => run.artifacts ?? []).find(value => value.id === Number(match[1]))
      response.writeHead(200, {'content-type': 'application/zip'})
      return response.end(zip(filesOf(artifact.directory), {deflate: true}))
    }
    const prefix = `/repos/${repository}`
    if (!url.pathname.startsWith(prefix)) return reply(404)
    const route = url.pathname.slice(prefix.length)
    const failure = [...state.fail].find(([pattern]) => pattern.test(`${request.method} ${route}`))
    if (failure) return reply(failure[1])
    if (request.method === 'GET' && (match = /^\/actions\/runs\/(\d+)$/u.exec(route))) {
      const run = state.runs.find(value => value.id === Number(match[1]))
      if (!run) return reply(404)
      return reply(200, {repository: {full_name: repository}, ...served(run)})
    }
    if (request.method === 'GET' && (match = /^\/actions\/runs\/(\d+)\/artifacts$/u.exec(route))) {
      const run = state.runs.find(value => value.id === Number(match[1]))
      const artifacts = (run?.artifacts ?? [])
        .filter(artifact => artifact.name === url.searchParams.get('name'))
        .map(({id, name}) => ({id, name, expired: false, size_in_bytes: 1000}))
      return reply(200, {total_count: artifacts.length, artifacts})
    }
    if (request.method === 'GET' && (match = /^\/actions\/artifacts\/(\d+)\/zip$/u.exec(route))) {
      response.writeHead(302, {location: `http://127.0.0.1:${server.address().port}/blobs/${match[1]}`})
      return response.end()
    }
    if (request.method === 'GET' && (match = /^\/actions\/workflows\/(\d+)\/runs$/u.exec(route))) {
      // Each filter the query gives: the head commit, the event, the head branch and when it was made (`>=`), newest first,
      // a page at a time.
      const filters = {head_sha: 'head_sha', event: 'event', branch: 'head_branch'}
      const created = /^>=(.+)$/u.exec(url.searchParams.get('created') ?? '')?.[1]
      const perPage = Number(url.searchParams.get('per_page') ?? Infinity)
      const page = Number(url.searchParams.get('page') ?? 1)
      const runs = state.runs
        .filter(
          run =>
            run.workflow_id === Number(match[1]) &&
            Object.entries(filters).every(([name, field]) => !url.searchParams.has(name) || run[field] === url.searchParams.get(name)) &&
            (!created || !run.created_at || Date.parse(run.created_at) >= Date.parse(created)),
        )
        .toSorted((a, b) => b.id - a.id)
        .slice((page - 1) * perPage, page * perPage)
        .map(served)
      return reply(200, {total_count: runs.length, workflow_runs: runs})
    }
    if (request.method === 'GET' && route === '/actions/runs') {
      const runs = state.runs
        .filter(run => run.head_sha === url.searchParams.get('head_sha') && run.event === url.searchParams.get('event'))
        .map(served)
      return reply(200, {total_count: runs.length, workflow_runs: runs})
    }
    if (request.method === 'GET' && (match = /^\/compare\/(\w+)\.\.\.(\w+)$/u.exec(route))) {
      // How the head commit relates to the base, through the commits' parents.
      const reaches = (from, to) => {
        const seen = new Set()
        const queue = [from]
        while (queue.length) {
          const at = queue.shift()
          if (at === to) return true
          if (seen.has(at)) continue
          seen.add(at)
          queue.push(...(state.commits.get(at) ?? []))
        }
        return false
      }
      const [, from, to] = match
      if (!state.commits.has(from) || !state.commits.has(to)) return reply(404)
      let status = 'diverged'
      if (reaches(to, from)) status = 'ahead'
      else if (reaches(from, to)) status = 'behind'
      return reply(200, {status})
    }
    if (request.method === 'GET' && (match = /^\/commits\/(\w+)$/u.exec(route))) {
      const parents = state.commits.get(match[1])
      return parents ? reply(200, {sha: match[1], parents: parents.map(sha => ({sha}))}) : reply(404)
    }
    if (request.method === 'GET' && route === '/pulls') {
      const base = url.searchParams.get('base')
      const head = url.searchParams.get('head')
      return reply(
        200,
        [...state.pulls.values()].filter(
          pull =>
            (!base || pull.base?.ref === base) &&
            (!head || `${String(pull.head?.repo?.full_name).split('/')[0]}:${pull.head?.ref}` === head),
        ),
      )
    }
    if (request.method === 'GET' && (match = /^\/pulls\/(\d+)$/u.exec(route))) {
      const pull = state.pulls.get(Number(match[1]))
      return pull ? reply(200, pull) : reply(404)
    }
    if ((match = /^\/issues\/(\d+)\/comments$/u.exec(route))) {
      if (request.method === 'GET') {
        return reply(
          200,
          state.comments.filter(comment => comment.issue === Number(match[1])),
        )
      }
      const comment = {id: next++, issue: Number(match[1]), user: {type: 'Bot'}, body: body.body}
      state.comments.push(comment)
      return reply(201, comment)
    }
    if ((match = /^\/issues\/comments\/(\d+)$/u.exec(route))) {
      const comment = state.comments.find(value => value.id === Number(match[1]))
      if (!comment) return reply(404)
      if (request.method === 'DELETE') {
        state.comments.splice(state.comments.indexOf(comment), 1)
        return reply(204)
      }
      comment.body = body.body
      return reply(200, comment)
    }
    if (request.method === 'GET' && (match = /^\/git\/ref\/heads\/(.+)$/u.exec(route))) {
      const sha = state.refs.get(decodeURIComponent(match[1]))
      return sha ? reply(200, {object: {sha}}) : reply(404)
    }
    if (request.method === 'GET' && (match = /^\/contents\/(.+)$/u.exec(route)) && state.files.has(url.searchParams.get('ref'))) {
      const file = state.files.get(url.searchParams.get('ref')).get(match[1].split('/').map(decodeURIComponent).join('/'))
      if (file === undefined) return reply(404)
      onRequest?.(response)
      response.writeHead(200, {'content-type': 'application/vnd.github.raw'})
      return response.end(file)
    }
    if (request.method === 'GET' && (match = /^\/contents\/(.+)$/u.exec(route))) {
      const blob = trees.get(gitCommits.get(url.searchParams.get('ref'))?.tree)?.get(match[1].split('/').map(decodeURIComponent).join('/'))
      return blob ? reply(200, {sha: blob}) : reply(404)
    }
    if (request.method === 'GET' && (match = /^\/git\/commits\/(.+)$/u.exec(route))) {
      const tree = gitCommits.get(match[1])?.tree ?? state.trees.get(match[1])
      return tree ? reply(200, {sha: match[1], tree: {sha: tree}}) : reply(404)
    }
    if (request.method === 'POST' && route === '/git/blobs') return reply(201, {sha: gitBlobSha(Buffer.from(body.content, 'base64'))})
    if (request.method === 'POST' && route === '/git/trees') {
      const tree = new Map(body.base_tree ? trees.get(body.base_tree) : [])
      for (const entry of body.tree) tree.set(entry.path, entry.sha)
      const sha = `tree-${next++}`
      trees.set(sha, tree)
      return reply(201, {sha})
    }
    if (request.method === 'POST' && route === '/git/commits') {
      const sha = String(next++).padStart(40, '0')
      gitCommits.set(sha, {tree: body.tree, parents: body.parents})
      return reply(201, {sha})
    }
    if (request.method === 'PATCH' && (match = /^\/git\/refs\/heads\/(.+)$/u.exec(route))) {
      state.refs.set(decodeURIComponent(match[1]), body.sha)
      return reply(200, {})
    }
    if (request.method === 'POST' && route === '/git/refs') {
      state.refs.set(body.ref.replace(/^refs\/heads\//u, ''), body.sha)
      return reply(201, {})
    }
    reply(404)
  })
  await new Promise(resolve => {
    server.listen(0, '127.0.0.1', resolve)
  })
  /** The files committed at a commit. */
  const committed = commit => [...(trees.get(gitCommits.get(commit)?.tree)?.keys() ?? [])].toSorted()
  return {url: `http://127.0.0.1:${server.address().port}`, state, committed, close: () => server.close()}
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [stateFile, repository, setupFile] = process.argv.slice(2)
  if (!setupFile) throw new Error('Usage: fake-pull-request-api.mjs STATE_FILE OWNER/NAME SETUP_FILE')
  const setup = JSON.parse(readFileSync(setupFile, 'utf8'))
  const save = fake => writeState(stateFile, {comments: fake.state.comments, refs: Object.fromEntries(fake.state.refs)})
  const api = await fakeGitHub(repository, {onRequest: () => save(api)})
  api.state.runs.push(...setup.runs)
  for (const [sha, parents] of Object.entries(setup.commits ?? {})) api.state.commits.set(sha, parents)
  for (const pull of setup.pulls ?? []) api.state.pulls.set(pull.number, pull)
  save(api)
  console.log(api.url)
}
