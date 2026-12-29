import assert from 'node:assert/strict'
import {execFileSync, spawnSync} from 'node:child_process'
import fs, {mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync} from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {pathToFileURL} from 'node:url'
import v8 from 'node:v8'
import vm from 'node:vm'
import {after, mock, test} from 'node:test'
import {Worker} from 'node:worker_threads'
import type {ExtractorRequest} from '@githubnext/projections-schemas'
import {GitObjects} from '../src/extractor/objects.ts'
import {awaitAnswer} from '../src/extractor/objects-reader.ts'
import {Request} from '../src/extractor/request.ts'
import {withFreshSubject, withSubject} from '../src/extractor/subject.ts'

const directories: string[] = []
after(() => {
  for (const directory of directories) rmSync(directory, {recursive: true, force: true})
})

/** A fresh directory, removed after the tests. */
function temporary(): string {
  const directory = mkdtempSync(join(tmpdir(), 'projections-sdk-objects-'))
  directories.push(directory)
  return directory
}

const git = (cwd: string, args: string[]) =>
  execFileSync('git', args, {cwd, encoding: 'utf8', env: {...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null'}}).trim()

/** A repository whose tree holds `files` (and a symlink `link` to `a.txt`), and that tree. */
function committed(files: Record<string, string | Uint8Array>): {directory: string; tree: string} {
  const directory = temporary()
  for (const [name, contents] of Object.entries(files)) {
    mkdirSync(join(directory, name, '..'), {recursive: true})
    writeFileSync(join(directory, name), contents)
  }
  symlinkSync('a.txt', join(directory, 'link'))
  git(directory, ['init', '-q'])
  git(directory, ['add', '-A'])
  return {directory: join(directory, '.git'), tree: git(directory, ['write-tree'])}
}

/** A `git-objects` request for `tree` in the Git directory `directory`, with `repository` fields over it. */
function objects(directory: string, tree: string, repository: Partial<ExtractorRequest['repository']> = {}): Request {
  return new Request({
    protocolVersion: 0,
    projection: {id: 'routes', definition: {id: 'routes', extractor: 'routes', renderer: 'api'}},
    repository: {
      mode: 'git-objects',
      git: {directory, tree},
      revision: {kind: 'commit', ref: 'HEAD', commit: tree, dirty: false},
      ...repository,
    },
    capabilities: {trusted: false, network: false},
  })
}

/** A blob larger than a pipe carries at once, so git writes it in many chunks. */
const LARGE = 3 * 1024 * 1024

const revision = committed({
  'a.txt': 'alpha',
  'src/b.ts': 'export const b = 1\n',
  'src/c/d.ts': 'é',
  'big.bin': Buffer.alloc(64, 1),
  'large.bin': Buffer.alloc(LARGE, 2),
})

test('a commit given as Git objects is listed from its tree and its files read from it, with nothing on disk', () => {
  const request = objects(revision.directory, revision.tree)
  assert.deepEqual(request.files(), ['a.txt', 'big.bin', 'large.bin', 'link', 'src/b.ts', 'src/c/d.ts'])
  assert.equal(request.readText('src/b.ts'), 'export const b = 1\n')
  assert.equal(request.readText('./src/c/d.ts'), 'é')
  assert.deepEqual([...request.readBytes('a.txt')], [...Buffer.from('alpha')])
  assert.throws(() => request.root, /no repository\.root/u)
})

test("an entry naming an object that isn't a file's is refused, and the next read stays in step", () => {
  const directory = temporary()
  git(directory, ['init', '-q'])
  writeFileSync(join(directory, 'a.txt'), 'alpha')
  git(directory, ['add', 'a.txt'])
  const subtree = git(directory, ['write-tree'])
  const blob = git(directory, ['hash-object', 'a.txt'])
  // A tree Git itself wouldn't write: a file's entry that names a tree.
  const entries = Buffer.concat([
    Buffer.from('100644 bad.txt\0'),
    Buffer.from(subtree, 'hex'),
    Buffer.from('100644 good.txt\0'),
    Buffer.from(blob, 'hex'),
  ])
  writeFileSync(join(directory, 'tree.bin'), entries)
  const tree = git(directory, ['hash-object', '-t', 'tree', '-w', '--literally', 'tree.bin'])
  const malformed = new GitObjects(join(directory, '.git'), tree)
  assert.throws(() => malformed.read('bad.txt', 100), /is a tree, not a file/u)
  assert.equal(Buffer.from(malformed.read('good.txt', 100)).toString(), 'alpha')
  assert.throws(() => malformed.read('bad.txt', 100), /is a tree, not a file/u)
  assert.equal(Buffer.from(malformed.read('good.txt', 100)).toString(), 'alpha')
  malformed.close()
})

test('a symlink in the tree is listed but never read, and a path not in it is refused', () => {
  const request = objects(revision.directory, revision.tree)
  assert.throws(() => request.readBytes('link'), /Not a regular file: link/u)
  assert.throws(() => request.readBytes('gone.ts'), /gone\.ts is not a file of the examined revision/u)
  assert.throws(() => request.readBytes('../outside'), /Path must stay within the repository/u)
})

test('a blob over the bound is refused, and the next read stays in step', () => {
  const request = objects(revision.directory, revision.tree)
  assert.throws(() => request.readBytes('big.bin', 8), /Cannot read extractor input big\.bin: exceeds 8 bytes/u)
  assert.equal(request.readText('a.txt'), 'alpha')
  assert.equal(request.readBytes('big.bin').length, 64)
  // One that arrives in many chunks too, whole or over the bound.
  assert.throws(() => request.readBytes('large.bin', LARGE - 1), /exceeds/u)
  assert.equal(request.readText('a.txt'), 'alpha')
  const large = request.readBytes('large.bin')
  assert.equal(large.length, LARGE)
  assert.ok(large.every(byte => byte === 2))
})

test('a nested project reads its part of the tree, and a scope narrows what it lists and reads', () => {
  const nested = objects(revision.directory, revision.tree, {project: 'src'})
  assert.deepEqual(nested.files(), ['b.ts', 'c/d.ts'])
  assert.equal(nested.readText('c/d.ts'), 'é')
  assert.equal(nested.readText('../a.txt'), 'alpha')
  const scoped = objects(revision.directory, revision.tree, {scope: ['src/c']})
  assert.deepEqual(scoped.files(), ['src/c/d.ts'])
  assert.throws(() => scoped.readText('a.txt'), /outside its declared scope \(src\/c\)/u)
})

test('a tree that is not an object ID is refused', () => {
  assert.throws(() => objects(revision.directory, 'HEAD').files(), /repository\.git\.tree must be a Git object ID/u)
})

test('a directory read reads the revision own files, never through a symlink', () => {
  const root = temporary()
  mkdirSync(join(root, 'src'))
  writeFileSync(join(root, 'src/a.ts'), 'a')
  writeFileSync(join(root, 'outside.ts'), 'outside')
  symlinkSync('src', join(root, 'linked'))
  const request = new Request({
    protocolVersion: 0,
    projection: {id: 'routes', definition: {id: 'routes', extractor: 'routes', renderer: 'api'}},
    repository: {mode: 'materialized', root, revision: {kind: 'commit', ref: 'HEAD', commit: 'c', dirty: false}, buildOutputs: []},
    capabilities: {trusted: false, network: false},
  })
  assert.equal(request.readText('src/a.ts'), 'a')
  assert.throws(() => request.readText('linked/a.ts'), /may not traverse symlinks: linked\/a\.ts/u)
  assert.throws(() => request.readBytes('src/a.ts', 0), /exceeds 0 bytes/u)

  // A file that grew after its size was read is read to its end, and refused once it passes the bound.
  writeFileSync(join(root, 'src/a.ts'), 'a'.repeat(100))
  const fstat = fs.fstatSync
  // The size a stat read before the file grew.
  mock.method(fs, 'fstatSync', (descriptor: number) => Object.assign(fstat(descriptor), {size: 1}))
  syncBuiltinESMExports()
  try {
    assert.equal(request.readText('src/a.ts'), 'a'.repeat(100))
    assert.throws(() => request.readBytes('src/a.ts', 50), /exceeded 50 bytes while reading/u)
  } finally {
    mock.restoreAll()
    syncBuiltinESMExports()
  }
})

/** A materialized request for the directory `root`, with `outputs` declared as its build outputs. */
const onDisk = (root: string, outputs: string[] = []) =>
  new Request({
    protocolVersion: 0,
    projection: {id: 'routes', definition: {id: 'routes', extractor: 'routes', renderer: 'api'}},
    repository: {
      mode: 'materialized',
      root,
      revision: {kind: 'commit', ref: 'HEAD', commit: 'c', dirty: false},
      buildOutputs: outputs,
    },
    capabilities: {trusted: false, network: false},
  })

test(
  'a parent swapped for a link while the file is opened is never read through',
  {skip: process.platform === 'win32' && 'making a link needs privilege'},
  () => {
    const outside = temporary()
    writeFileSync(join(outside, 'a.ts'), 'outside')
    const root = temporary()
    writeFileSync(join(root, 'b.ts'), 'b')
    // A directory when it is checked, and a link out of the repository when it is opened and checked again.
    symlinkSync(outside, join(root, 'src'))
    // A file of the revision, as a declared build output is, so it is read from disk.
    const request = onDisk(root, ['src/a.ts'])
    const lstat = fs.lstatSync
    const directory = lstat(outside)
    mock.method(fs, 'lstatSync', (path: string) => (path === join(root, 'src') ? directory : lstat(path)))
    syncBuiltinESMExports()
    try {
      assert.throws(() => request.readText('src/a.ts'), /may not traverse symlinks: src\/a\.ts/u)
      assert.equal(request.readText('b.ts'), 'b')
    } finally {
      mock.restoreAll()
      syncBuiltinESMExports()
    }
  },
)

test(
  'a root that is a link is followed when each read is made',
  {skip: process.platform === 'win32' && 'making a link needs privilege'},
  () => {
    const [first, second] = [temporary(), temporary()]
    writeFileSync(join(first, 'a.ts'), 'first')
    writeFileSync(join(second, 'a.ts'), 'second')
    const root = join(temporary(), 'root')
    symlinkSync(first, root)
    assert.equal(onDisk(root).readText('a.ts'), 'first')
    // Repointed, as a runner reuses a path for another revision: a new request reads the new one.
    fs.unlinkSync(root)
    symlinkSync(second, root)
    assert.equal(onDisk(root).readText('a.ts'), 'second')
  },
)

test("with the runner's link-free copy, a file is read there by path, and a link the revision holds is absent", () => {
  const root = temporary()
  mkdirSync(join(root, 'src'))
  writeFileSync(join(root, 'src/a.ts'), 'checkout')
  writeFileSync(join(root, 'outside.ts'), 'outside')
  symlinkSync(join(root, 'outside.ts'), join(root, 'src/link.ts'))
  // The runner's copy holds the listed files' bytes, never the link.
  const copy = temporary()
  mkdirSync(join(copy, 'src'))
  writeFileSync(join(copy, 'src/a.ts'), 'copied')
  const request = (linkFree: string) =>
    new Request({
      protocolVersion: 0,
      projection: {id: 'routes', definition: {id: 'routes', extractor: 'routes', renderer: 'api'}},
      repository: {
        mode: 'materialized',
        root,
        revision: {kind: 'commit', ref: 'HEAD', commit: 'c', dirty: false},
        buildOutputs: [],
        linkFree: {root: linkFree},
      },
      capabilities: {trusted: false, network: false},
    })
  assert.equal(request(copy).readText('src/a.ts'), 'copied')
  assert.throws(() => request(copy).readText('src/link.ts'), /Cannot access extractor input src\/link\.ts/u)
  // Its scope and listing still decide what may be read.
  assert.throws(() => request(copy).readText('src/gone.ts'), /is not a file of the examined revision/u)
  assert.throws(() => request('relative/copy').readText('src/a.ts'), /repository\.linkFree\.root must be absolute/u)
})

test('a read bound is a whole number of bytes', () => {
  const root = temporary()
  writeFileSync(join(root, 'a.ts'), 'a')
  const request = onDisk(root)
  for (const bound of [Number.NaN, -1, 1.5, Number.POSITIVE_INFINITY]) {
    assert.throws(() => request.readBytes('a.ts', bound), RangeError, String(bound))
    assert.throws(() => objects(revision.directory, revision.tree).readBytes('a.txt', bound), RangeError, String(bound))
  }
  assert.equal(request.readBytes('a.ts', 1).length, 1)
})

test('subjectMatchesAny anchors on the alternatives that match, else on every one', () => {
  const request = objects(revision.directory, revision.tree)
  const matched = withFreshSubject(() => {
    assert.equal(request.subjectMatchesAny(['**/*.controller.ts', './src/**/*.ts/']), true)
    return withSubject({entities: [], relationships: []})
  })
  assert.deepEqual(matched, {entities: [], relationships: [], presence: 'present'})
  const declaring = withFreshSubject(() => {
    // Among the files given, not the project's.
    assert.equal(request.subjectMatchesAny(['**/*.controller.ts', '**/*.controller.mts'], ['src/b.ts']), false)
    return withSubject({entities: [], relationships: []})
  })
  assert.deepEqual(declaring, {
    entities: [],
    relationships: [],
    missingInputs: ['**/*.controller.mts', '**/*.controller.ts'],
    presence: 'absent',
  })
})

test('subjectMatchesAny leaves out an alternative outside the scope unless every one is', () => {
  const request = objects(revision.directory, revision.tree, {scope: ['src']})
  const absent = withFreshSubject(() => {
    assert.equal(request.subjectMatchesAny(['docs/api.md', 'src/*.md']), false)
    return withSubject({entities: [], relationships: []})
  })
  assert.deepEqual(absent.missingInputs, ['src/*.md'])
  assert.throws(() => request.subjectMatchesAny(['docs/api.md']), /outside/u)
})

test('a missing input is named in missingInputs whatever the presence', () => {
  const request = objects(revision.directory, revision.tree)
  const extraction = withFreshSubject(() => {
    assert.equal(request.subjectExists('src'), true)
    request.missingInput('./src/gone/')
    request.missingInput('**/*.mts')
    return withSubject({entities: [{id: 'a'}], relationships: []})
  })
  assert.deepEqual(extraction.missingInputs, ['**/*.mts', 'src/gone'])
  assert.equal(extraction.presence, 'present')
})

test('a reader that ends before it answers fails the read, never waits for it', () => {
  // Code the extractor's Node.js loads into every thread (NODE_OPTIONS) ends the reader as its first read arrives.
  const directory = temporary()
  const preload = join(directory, 'exit-in-workers.cjs')
  writeFileSync(
    preload,
    "const threads = require('node:worker_threads')\nif (!threads.isMainThread) threads.parentPort.once('message', () => process.exit(3))\n",
  )
  const module = pathToFileURL(join(import.meta.dirname, '../src/extractor/objects.ts')).href
  const script = `import {GitObjects} from ${JSON.stringify(module)}
const tree = new GitObjects(${JSON.stringify(revision.directory)}, ${JSON.stringify(revision.tree)})
for (const attempt of [1, 2]) {
  try { tree.read('a.txt', 100); console.log('read') } catch (error) { console.log(error.message) }
}`
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    timeout: 30_000,
    env: {...process.env, NODE_OPTIONS: `--require ${preload}`},
  })
  assert.equal(run.signal, null, 'the read waited')
  assert.equal(run.stdout, 'Cannot read extractor input a.txt: The Git object reader stopped before it answered\n'.repeat(2))
})

/** Runs `script` (an ES module reading from `revision` as `tree`) in a Node.js whose every thread loads `preload` first. */
function withPreload(preload: string, script: string) {
  const file = join(temporary(), 'preload.cjs')
  writeFileSync(file, preload)
  const module = pathToFileURL(join(import.meta.dirname, '../src/extractor/objects.ts')).href
  const opened = `import {GitObjects} from ${JSON.stringify(module)}
const tree = new GitObjects(${JSON.stringify(revision.directory)}, ${JSON.stringify(revision.tree)})
const read = () => { try { return Buffer.from(tree.read('a.txt', 100)).toString() } catch (error) { return error.message } }
`
  return spawnSync(process.execPath, ['--input-type=module', '-e', opened + script], {
    encoding: 'utf8',
    timeout: 30_000,
    env: {...process.env, NODE_OPTIONS: `--require ${file}`},
  })
}

const STOPPED_READ = 'Cannot read extractor input a.txt: The Git object reader stopped before it answered'

test('a reader that stops between reads fails the next read at once', () => {
  // The reader ends just after it answers the first read.
  const run = withPreload(
    "const threads = require('node:worker_threads')\nif (!threads.isMainThread) {\n  const post = threads.MessagePort.prototype.postMessage\n  threads.MessagePort.prototype.postMessage = function (...message) {\n    post.apply(this, message)\n    if (message[0] && message[0].data) setImmediate(() => process.exit(3))\n  }\n}\n",
    `console.log(read())
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500)
const started = performance.now()
console.log(read())
console.log(performance.now() - started < 5000)`,
  )
  assert.equal(run.signal, null, 'the read waited')
  assert.equal(run.stdout, `alpha\n${STOPPED_READ}\ntrue\n`)
})

test('a reader that throws fails the reads after it, and the extractor goes on', () => {
  const run = withPreload(
    // It throws just after it answers the first read, while nothing waits on it.
    "const threads = require('node:worker_threads')\nif (!threads.isMainThread) {\n  const post = threads.MessagePort.prototype.postMessage\n  threads.MessagePort.prototype.postMessage = function (...message) {\n    post.apply(this, message)\n    if (message[0] && message[0].data) setImmediate(() => { throw new Error('boom') })\n  }\n}\n",
    `console.log(read())
await new Promise(resolve => setTimeout(resolve, 300))
console.log(read())
console.log('alive')`,
  )
  assert.equal(run.status, 0, run.stderr)
  assert.equal(run.stdout, 'alpha\nCannot read extractor input a.txt: The Git object reader failed: boom\nalive\n')
})

test("a wake-up that finds no answer yet waits on, within the read's deadline", async () => {
  const flag = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
  // Notifies left over from an earlier read, then the answer.
  const notifier = new Worker(
    `const {workerData} = require('node:worker_threads')
const flag = new Int32Array(workerData)
const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
for (let index = 0; index < 5; index++) { pause(20); Atomics.notify(flag, 0) }
pause(100)
Atomics.store(flag, 0, 1)
Atomics.notify(flag, 0)`,
    {eval: true, workerData: flag.buffer},
  )
  const started = performance.now()
  assert.equal(awaitAnswer(flag, 10_000), 'answered')
  assert.ok(performance.now() - started >= 150)
  await notifier.terminate()
  Atomics.store(flag, 0, 0)
  assert.equal(awaitAnswer(flag, 50), 'timed-out')
})

test('the reader runs whatever flags the extractor runs with', () => {
  // An extractor run as a module from the command line, which a worker would otherwise inherit and fail to start under.
  const module = pathToFileURL(join(import.meta.dirname, '../src/extractor/objects.ts')).href
  const script = `import {GitObjects} from ${JSON.stringify(module)}
const tree = new GitObjects(${JSON.stringify(revision.directory)}, ${JSON.stringify(revision.tree)})
process.stdout.write(Buffer.from(tree.read('a.txt', 100)).toString())`
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {encoding: 'utf8', timeout: 30_000})
  assert.equal(run.stderr, '')
  assert.equal(run.stdout, 'alpha')
})

/** How many `git cat-file --batch` readers this process runs. */
function readers(): number {
  try {
    return execFileSync('pgrep', ['-P', String(process.pid), '-f', 'cat-file --batch'], {encoding: 'utf8'})
      .trim()
      .split('\n').length
  } catch {
    // pgrep finds none.
    return 0
  }
}

/** Whether `value` is V8's `gc`, which collects garbage now. */
const collector = (value: unknown): value is () => void => typeof value === 'function'

/** Waits until this process runs `count` readers, or fails. */
async function settles(count: number, collect?: () => void): Promise<void> {
  for (let attempt = 0; attempt < 100 && readers() !== count; attempt++) {
    collect?.()
    await delay(20)
  }
  assert.equal(readers(), count)
}

test(
  'a reader stops when its tree is closed, or let go',
  {skip: process.platform === 'win32' && 'pgrep lists child processes'},
  async () => {
    v8.setFlagsFromString('--expose-gc')
    const gc: unknown = vm.runInNewContext('gc')
    assert.ok(collector(gc))
    const collect = () => {
      gc()
    }
    // The earlier tests' requests, let go, stop theirs.
    await settles(0, collect)
    const tree = new GitObjects(revision.directory, revision.tree)
    assert.equal(Buffer.from(tree.read('a.txt', 100)).toString(), 'alpha')
    await settles(1)
    tree.close()
    await settles(0)
    // A read after closing starts another reader.
    assert.equal(Buffer.from(tree.read('a.txt', 100)).toString(), 'alpha')
    tree.close()
    await settles(0)
    // Requests read one after another in a long-lived process don't keep theirs.
    for (let index = 0; index < 3; index++) assert.equal(objects(revision.directory, revision.tree).readText('a.txt'), 'alpha')
    await settles(0, collect)
  },
)

test('exists and isDir read a path lexically, as the Rust SDK does: out of the project, never out of the repository', () => {
  const tree = committed({'api/src/a.ts': 'a', 'libs/shared.ts': 's', 'scoped/b.ts': 'b'})
  const nested = objects(tree.directory, tree.tree, {project: 'api'})
  for (const path of ['src/a.ts', './src/a.ts', 'src/./a.ts', 'src/x/../a.ts', './src/', '.', '', '../libs', '../libs/shared.ts']) {
    assert.equal(nested.exists(path), true, path)
  }
  assert.equal(nested.exists('src/gone.ts'), false)
  assert.equal(nested.exists('../libs/gone.ts'), false)
  assert.equal(nested.isDir('../libs'), true)
  assert.equal(nested.isDir('src/./'), true)
  assert.equal(nested.isDir('../libs/shared.ts'), false)
  assert.throws(() => nested.exists('../../outside'), /Path must stay within the repository/u)
  assert.throws(() => nested.exists('/etc'), /Path must stay within the repository/u)
  // A file the declared scope's globs cover, which this revision doesn't have, is absent, as an anchor there is.
  const declared = objects(tree.directory, tree.tree, {project: 'api', scope: [], declaredScope: ['api/src/**/*.ts']})
  assert.equal(declared.exists('src/gone.ts'), false)
  assert.equal(declared.exists('src/./gone.ts'), false)
  assert.throws(() => declared.exists('../libs/shared.ts'), /outside its declared scope/u)
  // Within a declared scope, a path outside it is an error, not absence, and its folders aren't listed.
  const scoped = objects(tree.directory, tree.tree, {project: 'api', scope: ['api']})
  assert.equal(scoped.exists('src/../src/a.ts'), true)
  assert.throws(() => scoped.exists('../libs'), /outside its declared scope/u)
  assert.equal(scoped.isDir('../libs'), false)
})

test(
  'exists, isDir and reads never follow a link that leaves the checkout, at any folder on the way',
  {skip: process.platform === 'win32' && 'making a link needs privilege'},
  () => {
    const outside = temporary()
    mkdirSync(join(outside, 'libs'))
    writeFileSync(join(outside, 'libs/shared.ts'), 'outside')
    const root = temporary()
    mkdirSync(join(root, 'api/src'), {recursive: true})
    writeFileSync(join(root, 'api/src/a.ts'), 'a')
    // A folder of the repository, and one beside the nested project, that are links out of the checkout.
    symlinkSync(outside, join(root, 'escape'))
    symlinkSync(join(outside, 'libs'), join(root, 'libs'))
    git(root, ['init', '-q'])
    git(root, ['add', '-A'])
    const tree = git(root, ['write-tree'])
    const project = {project: 'api'}
    const onDiskNested = new Request({
      protocolVersion: 0,
      projection: {id: 'routes', definition: {id: 'routes', extractor: 'routes', renderer: 'api'}},
      repository: {mode: 'materialized', root, ...project, revision: {kind: 'commit', ref: 'HEAD', commit: 'c', dirty: false}},
      capabilities: {trusted: false, network: false},
    })
    for (const nested of [onDiskNested, objects(join(root, '.git'), tree, project)]) {
      for (const path of ['../escape/libs/shared.ts', '../libs/shared.ts', '../escape/libs', './../libs/./shared.ts']) {
        assert.throws(() => nested.exists(path), /may not traverse symlinks/u, path)
        assert.throws(() => nested.isDir(path), /may not traverse symlinks/u, path)
        assert.throws(() => nested.readText(path), /symlink|not a file of the examined revision/u, path)
      }
      // The link itself is one of the revision's files, never followed: it holds no folder.
      assert.equal(nested.exists('../libs'), true)
      assert.equal(nested.isDir('../libs'), false)
    }
  },
)

test(
  'a folder the runner listed that is now a link is no folder',
  {skip: process.platform === 'win32' && 'making a link needs privilege'},
  () => {
    const outside = temporary()
    writeFileSync(join(outside, 'a.ts'), 'outside')
    const root = temporary()
    symlinkSync(outside, join(root, 'src'))
    const request = onDisk(root, ['src/a.ts'])
    assert.equal(request.isDir('src'), false)
    assert.equal(request.exists('src'), true)
    assert.throws(() => request.exists('src/a.ts'), /may not traverse symlinks/u)
  },
)

test('subjectFound records an anchor the extractor checked itself, as subjectExists records one', () => {
  const tree = committed({'api/src/a.ts': 'a'})
  const request = objects(tree.directory, tree.tree, {project: 'api'})
  const absent = withFreshSubject(() => {
    request.subjectFound('./src/./gone.ts', request.exists('src/./gone.ts'))
    return withSubject({entities: [], relationships: []})
  })
  assert.equal(absent.presence, 'absent')
  assert.deepEqual(absent.missingInputs, ['src/./gone.ts'])
  const present = withFreshSubject(() => {
    request.subjectFound('src/x/../a.ts/', request.exists('src/x/../a.ts'))
    request.subjectFound('../libs', request.exists('../libs'))
    return withSubject({entities: [], relationships: []})
  })
  assert.equal(present.presence, 'present')
  assert.equal(present.missingInputs, undefined)
})
