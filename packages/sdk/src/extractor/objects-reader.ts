// Blobs of a commit's tree read on demand, synchronously, by one `git cat-file --batch` a worker thread keeps running:
// each read waits for the worker's answer on a shared signal (./objects.ts lists the tree and reads through it).
import {MessageChannel, type MessagePort, Worker, receiveMessageOnPort} from 'node:worker_threads'
import {MILLISECONDS_PER_SECOND, READER_WAIT_MS} from './constants.ts'

/** The file Git reads as an empty configuration on this platform. */
const noConfiguration = () => (process.platform === 'win32' ? 'NUL' : '/dev/null')

/**
 * Git's arguments and environment for the Git directory `directory`, configured as the runner configures it: no system
 * or global configuration, hooks, pager, filesystem monitor, replacement objects, optional locks, prompts or fetching of
 * missing objects.
 */
export function git(directory: string, args: readonly string[]): {argv: string[]; env: NodeJS.ProcessEnv} {
  return {
    argv: ['--git-dir', directory, '--no-pager', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args],
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: noConfiguration(),
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_OPTIONAL_LOCKS: '0',
      GIT_TERMINAL_PROMPT: '0',
      GIT_NO_LAZY_FETCH: '1',
    },
  }
}

/**
 * The worker that keeps `git cat-file --batch` running: it reads `{blob, limit}` requests, and answers each on `port`
 * with the blob's bytes (`data`) or why it can't (`error`), then wakes the reader waiting on `signal`. CommonJS, as an
 * evaluated worker runs.
 */
const READER = String.raw`
const {parentPort, workerData} = require('node:worker_threads')
const {spawn} = require('node:child_process')
const {argv, env, signal, port, tree} = workerData
const flag = new Int32Array(signal)
// However the worker ends (an error, or code it was started with that exits), the reader waiting is woken to say so.
process.on('exit', () => {
  Atomics.store(flag, 0, 2)
  Atomics.notify(flag, 0)
})
let batch
let stopped
// What git wrote past the read in hand (none, as one read waits for the next), or a header not yet whole.
let leftover = Buffer.alloc(0)
let pending
const answer = message => {
  pending = undefined
  port.postMessage(message, message.data ? [message.data.buffer] : [])
  Atomics.store(flag, 0, 1)
  Atomics.notify(flag, 0)
}
const missing = blob => 'Git object ' + blob + ' is missing from the tree ' + tree
// The read's header, once whole: its size is known before its body arrives, and a body over the bound is dropped as it
// comes, never held, so the next read stays in step.
const header = () => {
  const end = leftover.indexOf(10)
  if (end < 0) return false
  const fields = leftover.subarray(0, end).toString('utf8').split(' ')
  leftover = leftover.subarray(end + 1)
  // An object git doesn't have: a header alone, with no body.
  if (fields.length === 2 && fields[1] === 'missing') {
    answer({error: missing(pending.blob)})
    return false
  }
  // A header no body's size can be read from: what follows can't be kept in step, so git starts again for the next read.
  if (fields.length !== 3 || !/^[0-9]+$/.test(fields[2])) {
    const blob = pending.blob
    restart()
    answer({error: 'git answered for Git object ' + blob + ' in a form that cannot be read'})
    return false
  }
  pending.size = Number(fields[2])
  pending.remaining = pending.size + 1
  pending.chunks = []
  // Another object, or one that isn't a file's (a tree a malformed entry names): its body is read past, then refused.
  if (fields[0] !== pending.blob || fields[1] !== 'blob') {
    pending.refused = 'Git object ' + pending.blob + ' in the tree ' + tree + ' is a ' + fields[1] + ', not a file'
  }
  return true
}
// Stops the git in use, its answers dropped, so the next read starts another.
const restart = () => {
  batch.removeAllListeners('exit')
  batch.removeAllListeners('error')
  batch.on('error', () => {})
  batch.stdout.removeAllListeners('data')
  batch.kill()
  batch = undefined
  leftover = Buffer.alloc(0)
}
const finish = () => {
  if (pending.refused) return answer({error: pending.refused})
  if (pending.size > pending.limit) return answer({error: 'exceeds ' + pending.limit + ' bytes'})
  const body = Buffer.concat(pending.chunks, pending.size + 1)
  if (body[pending.size] !== 10) return answer({error: 'Truncated Git object ' + pending.blob})
  answer({data: Uint8Array.prototype.slice.call(body, 0, pending.size)})
}
const step = () => {
  while (pending && leftover.length) {
    if (pending.size === undefined && !header()) return
    if (!pending) return
    const part = leftover.subarray(0, pending.remaining)
    leftover = leftover.subarray(part.length)
    pending.remaining -= part.length
    if (pending.size <= pending.limit && !pending.refused) pending.chunks.push(part)
    if (pending.remaining === 0) finish()
  }
}
const end = why => {
  stopped = why
  if (pending) answer({error: why})
}
parentPort.on('message', request => {
  if (stopped) return answer({error: stopped})
  if (!batch) {
    batch = spawn('git', argv, {env, stdio: ['pipe', 'pipe', 'ignore']})
    batch.on('error', () => end('Could not start git, which reading the revision needs'))
    batch.on('exit', code => end('git exited with exit code ' + code))
    batch.stdin.on('error', () => {})
    batch.stdout.on('data', chunk => {
      leftover = leftover.length ? Buffer.concat([leftover, chunk]) : chunk
      step()
    })
  }
  pending = {blob: request.blob, limit: request.limit, size: undefined}
  batch.stdin.write(request.blob + '\n')
  step()
})
`

/** The reader's signal: waiting for an answer, answered, or stopped (it ended, and will answer no more). */
const WAITING = 0
const ANSWERED = 1
const STOPPED = 2

/**
 * Waits on `flag` until the reader answers or stops, at most `timeout` milliseconds in all: a wake-up that finds it
 * still waiting (a notify left over from the read before) waits on, within the same deadline.
 */
export function awaitAnswer(flag: Int32Array, timeout: number): 'answered' | 'stopped' | 'timed-out' {
  const deadline = performance.now() + timeout
  for (;;) {
    const state = Atomics.load(flag, 0)
    if (state === ANSWERED) return 'answered'
    else if (state === STOPPED) return 'stopped'
    const remaining = deadline - performance.now()
    if (remaining <= 0) return 'timed-out'
    Atomics.wait(flag, 0, WAITING, remaining)
  }
}

/** What `message`, the worker's answer to a read, says: the blob's bytes, or why it can't read it. */
function answered(message: unknown): Uint8Array | string {
  if (typeof message !== 'object' || message === null) return 'the reader gave no answer'
  if ('data' in message && message.data instanceof Uint8Array) return message.data
  else if ('error' in message && typeof message.error === 'string') return message.error
  else return 'the reader gave no answer'
}

/** The `git cat-file --batch` a worker keeps running for one Git directory, read one blob at a time. */
export class Batch {
  readonly #worker: Worker
  readonly #port: MessagePort
  readonly #flag: Int32Array
  /** Why the reader ended, once it has: every read after says so. */
  #stopped: string | undefined

  constructor(directory: string, tree: string) {
    const signal = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT)
    const {port1, port2} = new MessageChannel()
    const {argv, env} = git(directory, ['cat-file', '--batch'])
    this.#worker = new Worker(READER, {
      eval: true,
      // The reader is CommonJS, whatever flags the extractor runs with (`--input-type=module`, a loader).
      execArgv: [],
      workerData: {argv, env, signal, port: port2, tree},
      transferList: [port2],
    })
    // A reader left open never keeps the extractor running.
    this.#worker.unref()
    // A worker that throws reports it here once the event loop runs again: the reader stops, and the extractor goes on.
    this.#worker.on('error', (error: unknown) => {
      this.#stopped ??= `The Git object reader failed: ${error instanceof Error ? error.message : String(error)}`
      this.close()
    })
    this.#port = port1
    this.#flag = new Int32Array(signal)
  }

  /**
   * The blob `blob`, at most `limit` bytes. The wait is bounded, and a reader that ended fails this read and every one
   * after it: the event loop, where the worker's own events would arrive, doesn't run while a read waits.
   */
  read(blob: string, limit: number): Uint8Array {
    if (this.#stopped) throw new Error(this.#stopped)
    // Ready for this read, unless the reader stopped since the last one: a stop is never overwritten.
    if (Atomics.compareExchange(this.#flag, 0, ANSWERED, WAITING) === STOPPED) this.#fail('stopped')
    this.#worker.postMessage({blob, limit})
    const outcome = awaitAnswer(this.#flag, READER_WAIT_MS)
    // An answer posted just before the reader stopped is still the answer.
    const message: unknown = receiveMessageOnPort(this.#port)?.message
    if (message === undefined) this.#fail(outcome)
    const answer = answered(message)
    if (answer instanceof Uint8Array) return answer
    throw new Error(answer)
  }

  /** Stops the reader, which gave no answer (`outcome`), and fails the read: this one and every one after it. */
  #fail(outcome: 'answered' | 'stopped' | 'timed-out'): never {
    this.#stopped =
      outcome === 'timed-out'
        ? `The Git object reader gave no answer within ${READER_WAIT_MS / MILLISECONDS_PER_SECOND} seconds`
        : 'The Git object reader stopped before it answered'
    this.close()
    throw new Error(this.#stopped)
  }

  /** Stops the reader: its worker, and with it the `git cat-file --batch` it runs, whose input then ends. */
  close(): void {
    this.#port.close()
    void this.#worker.terminate()
  }
}
