// How the conformance runner (../sdk-conformance.mjs) runs and judges a result case (.decisions/0070): the request names
// a result file in a private directory, and the runner reads that file itself once the extractor has ended.
import {chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {isDeepStrictEqual} from 'node:util'

/** The result's name in its directory, as the runner names it. */
const RESULT_NAME = 'extraction.json'

/** A result case's `maxBytes` when it sets none: far more than its extraction. */
const DEFAULT_MAX_BYTES = 1_000_000

const contract = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../packages/schemas/fixtures/sdk/contract.json'), 'utf8'),
)

/** `text` quoted for a POSIX shell. */
const quoted = text => `'${text.replaceAll("'", "'\\''")}'`

/**
 * A result case ready for a driver under `directory`: a request for an empty revision naming a result file in a private
 * directory, and its `child` written as a program printing its line.
 */
export function preparedResult(testCase, directory) {
  const revision = join(directory, 'revision')
  const results = join(directory, 'result')
  mkdirSync(revision)
  mkdirSync(results, {mode: 0o700})
  const file = join(results, RESULT_NAME)
  const stdin = {
    protocolVersion: 0,
    projection: {id: 'conformance', definition: {id: 'conformance'}},
    repository: {
      mode: 'materialized',
      root: revision,
      revision: {kind: 'commit', ref: 'HEAD', commit: '0123456789abcdef0123456789abcdef01234567', dirty: false},
    },
    capabilities: {trusted: true, network: false},
    result: {file, maxBytes: testCase.maxBytes ?? DEFAULT_MAX_BYTES},
  }
  if (!testCase.child) return {...testCase, stdin}
  const program = join(directory, 'child')
  writeFileSync(program, `#!/bin/sh\nprintf '%s\\n' ${quoted(testCase.child.prints)}\n`)
  chmodSync(program, 0o755)
  return {...testCase, stdin, child: {...testCase.child, command: [program]}}
}

/** A pattern matching the contract's message `name` with any number of bytes and the case's `maxBytes`. */
function messagePattern(name, maxBytes) {
  const {template} = contract.messages.find(candidate => candidate.name === name)
  const escape = text => text.replaceAll(/[.*+?^$(){}[\]\\|]/gu, '\\$&')
  const parts = template.split(/(\{bytes\}|\{maxBytes\})/u)
  const pattern = parts.map(part => ({'{bytes}': '\\d+', '{maxBytes}': String(maxBytes)})[part] ?? escape(part)).join('')
  return new RegExp(`^${pattern}$`, 'u')
}

/** The document the extractor published in the case's result file, or why there is none to read. */
function published(file) {
  const left = readdirSync(dirname(file)).toSorted()
  if (!isDeepStrictEqual(left, [RESULT_NAME])) {
    return {why: `expected only ${RESULT_NAME} in the result's directory, got ${JSON.stringify(left)}`}
  }
  if (!lstatSync(file).isFile()) return {why: 'expected the result to be a regular file'}
  const text = readFileSync(file, 'utf8')
  try {
    return {document: JSON.parse(text), text}
  } catch {
    return {why: `expected the result to be one JSON document, got ${JSON.stringify(text)}`}
  }
}

/** Whether `stdout` holds each of `lines`, in their order. */
function printedInOrder(stdout, lines) {
  let from = 0
  for (const line of lines) {
    const at = stdout.indexOf(line, from)
    if (at < 0) return false
    from = at + line.length
  }
  return true
}

/**
 * A result case's verdict on `answer` (`{exit, stdout}`): the exit status the case expects, the document it expects
 * alone in the result file, and what it printed on stdout without the document.
 */
export function resultVerdict(testCase, answer) {
  const {exit, stdout} = answer.value ?? {}
  const expected = testCase.expected
  if (exit !== expected.exit) return `expected exit status ${expected.exit}, got ${exit}`
  const read = published(testCase.stdin.result.file)
  if (read.why) return read.why
  if (expected.failure) {
    const summary = read.document?.failure?.summary
    const pattern = messagePattern(expected.failure, testCase.stdin.result.maxBytes)
    if (read.document?.protocolVersion !== 0 || typeof summary !== 'string' || !pattern.test(summary)) {
      return `expected a failure report saying ${expected.failure}, got ${read.text}`
    }
  } else if (!isDeepStrictEqual(read.document, expected.published)) {
    return `expected the result ${JSON.stringify(expected.published)}, got ${read.text}`
  }
  if (typeof stdout !== 'string' || !printedInOrder(stdout, expected.stdout)) {
    return `expected stdout to hold ${JSON.stringify(expected.stdout)} in order, got ${JSON.stringify(stdout)}`
  }
  if (stdout.includes('"protocolVersion"')) return `expected stdout without the document, got ${JSON.stringify(stdout)}`
  return undefined
}
