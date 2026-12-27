// How the conformance runner (../sdk-conformance.mjs) readies a case for a driver: what its family needs on disk (a
// revision) under a fresh temporary directory, with the paths the case names filled in.
import {spawnSync} from 'node:child_process'
import {chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {preparedResult} from './result-cases.mjs'

/** `value` with every string that is `from`, or a path under it, moved under `to`. */
function moved(value, from, to) {
  if (typeof value === 'string') return value === from || value.startsWith(`${from}/`) ? `${to}${value.slice(from.length)}` : value
  if (Array.isArray(value)) return value.map(item => moved(item, from, to))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, moved(item, from, to)]))
  }
  return value
}

/** A fresh, real temporary directory: what the case's paths are under, and its cleanup. */
function temporary() {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'projections-conformance-')))
  return {directory, cleanup: () => rmSync(directory, {recursive: true, force: true})}
}

/** Writes each of `names`, empty, under `directory`. */
function written(directory, names = []) {
  for (const name of names) {
    mkdirSync(join(directory, name, '..'), {recursive: true})
    writeFileSync(join(directory, name), '')
  }
}

/** The generation store's snapshot a case's `generations` entries make, as JSON Lines, written in its directory. */
function snapshot(directory, entries) {
  const file = join(directory, '.generations.jsonl')
  writeFileSync(file, entries.map(entry => `${JSON.stringify(entry)}\n`).join(''))
  return file
}

/** What `git` writes for `args` in `directory`, run without the user's configuration; throws when it fails. */
function git(directory, args) {
  const environment = {...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null'}
  const run = spawnSync('git', args, {cwd: directory, env: environment, encoding: 'utf8'})
  if (run.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${run.stderr}`)
  return run.stdout.trim()
}

/**
 * A protocol case in `git-objects` mode ready for a driver: its `files` committed to the tree of a fresh repository,
 * which its request's `repository.git` names in place of the one written.
 */
function preparedObjects(testCase) {
  const {directory, cleanup} = temporary()
  written(directory, testCase.files)
  git(directory, ['init', '-q'])
  git(directory, ['add', '-A'])
  const tree = git(directory, ['write-tree'])
  const repository = {...testCase.stdin.repository, git: {directory: join(directory, '.git'), tree}}
  return {testCase: {...testCase, stdin: {...testCase.stdin, repository}}, cleanup}
}

/**
 * A protocol case ready for a driver: its revision, a fresh directory holding its `files`, in place of the root its
 * request names, in the request and in what it expects, so an SDK that opens the revision when it reads the request
 * opens a real one.
 */
function preparedProtocol(testCase) {
  if (testCase.stdin.repository.mode === 'git-objects' && testCase.files) return preparedObjects(testCase)
  const {directory, cleanup} = temporary()
  written(directory, testCase.files)
  const named = testCase.stdin.repository.root
  const request =
    named === undefined
      ? testCase.stdin
      : {...testCase.stdin, repository: {...moved(testCase.stdin.repository, named, directory), root: directory}}
  const stdin = testCase.generations ? {...request, generations: {file: snapshot(directory, testCase.generations)}} : request
  const outcomes = Object.fromEntries(['expected', 'report'].filter(key => testCase[key] !== undefined).map(key => [key, testCase[key]]))
  const expected = named === undefined ? outcomes : moved(outcomes, named, directory)
  return {testCase: {...testCase, stdin, ...expected}, cleanup}
}

/** What a case's tool leaves beside it when it runs: its program's path with this after it. */
export const RAN_SUFFIX = '.ran'

/** `text` as one word `sh` reads as it is. */
const quoted = text => `'${text.replaceAll("'", "'\\''")}'`

/**
 * Each of a failures case's `tools` with `{tool}` in its command filled in: a program written under `directory` that
 * leaves a file beside it (`ran`) to show it ran, writes what the tool `prints` to stdout and what it `writes` to
 * stderr, and exits as it says.
 */
function writtenTools(tools, directory) {
  return tools.map((tool, index) => {
    const program = join(directory, `tool-${index}`)
    const ran = `${program}${RAN_SUFFIX}`
    const prints = tool.prints === undefined ? '' : `printf '%s' ${quoted(tool.prints)}\n`
    // A tool a signal stops sends it to itself; any other exits as it says.
    const end = tool.signal === undefined ? `exit ${tool.exit}` : `kill -s ${tool.signal} $$`
    writeFileSync(program, `#!/bin/sh\n: > ${quoted(ran)}\n${prints}printf '%s\\n' ${quoted(tool.writes)} >&2\n${end}\n`)
    chmodSync(program, 0o755)
    const fill = text => text.replaceAll('{tool}', program)
    return {...tool, ran, ...(tool.command ? {command: tool.command.map(fill)} : {}), ...(tool.shell ? {shell: fill(tool.shell)} : {})}
  })
}

/** A failures case's definition's `execution`, when it bounds a tool's stdout (`maxOutputBytes`). */
const execution = testCase => (testCase.maxOutputBytes === undefined ? {} : {execution: {maxOutputBytes: testCase.maxOutputBytes}})

/**
 * A failures case ready for a driver: a request for a fresh, empty revision, for its extractor to read on stdin, and
 * the programs its `tools` run.
 */
function preparedFailures(testCase) {
  const {directory, cleanup} = temporary()
  const stdin = {
    protocolVersion: 0,
    projection: {id: 'conformance', definition: {id: 'conformance', ...execution(testCase)}},
    repository: {
      mode: 'materialized',
      root: directory,
      revision: {kind: 'commit', ref: 'HEAD', commit: '0123456789abcdef0123456789abcdef01234567', dirty: false},
    },
    capabilities: {trusted: true, network: false},
  }
  const tools = testCase.tools ? {tools: writtenTools(testCase.tools, directory)} : {}
  return {testCase: {...testCase, stdin, ...tools}, cleanup}
}

/** A case ready for a driver: with what its family needs on disk, and how to remove it. */
export function prepared(family, testCase) {
  if ((family === 'protocol' || family === 'scope-globs') && testCase.stdin?.repository) return preparedProtocol(testCase)
  if (family === 'failures') return preparedFailures(testCase)
  if (family === 'result') {
    const {directory, cleanup} = temporary()
    return {testCase: preparedResult(testCase, directory), cleanup}
  }
  return {testCase}
}
