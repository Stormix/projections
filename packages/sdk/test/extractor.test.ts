import assert from 'node:assert/strict'
import {execFileSync, spawnSync} from 'node:child_process'
import fs from 'node:fs'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {syncBuiltinESMExports} from 'node:module'
import {join} from 'node:path'
import {mock, test} from 'node:test'
import {runInNewContext} from 'node:vm'
import {
  Written,
  basis,
  basisDigest,
  canonicalJson,
  extraction,
  generations,
  writtenText,
  type Presentation,
  type result,
} from '../src/extractor.ts'
import {Context, Pipeline} from '../src/extractor/pipeline.ts'
import {failureSummary} from '../src/extractor/report.ts'
import {writeAll} from '../src/extractor/stdout.ts'

// The same digests the Rust SDK's tests expect (packages/extractors/sdk/tests/generation.rs).
const cart = basis({input: 'class Cart {}', prompt: 'Summarize.', model: 'fake-summarizer@1'})
const CART_DIGEST = 'sha256:02c585f6060308c569e5b1258bb4fa5198e1dc491f9424f3687c5d58b2a8d8d9'

test('a basis hashes its parts and keeps the model verbatim', () => {
  assert.deepEqual(cart, {
    input: 'sha256:b6a57a5700a3228e12314dc29a611932d30a15d9a470859b7fa27d071bb07c8d',
    prompt: 'sha256:af639d92c6b7997ae8f55fee998ce444d8077f9bface7147a210656046b058ab',
    model: 'fake-summarizer@1',
  })
  assert.equal(basisDigest(cart), CART_DIGEST)
  // Key order doesn't matter; non-strings hash as canonical JSON.
  assert.equal(basisDigest({model: cart.model, prompt: cart.prompt, input: cart.input}), CART_DIGEST)
  assert.equal(basis({context: {files: ['a', 'b']}}).context, 'sha256:91ebe95a33b44a953051c279ae1082f32291926c51001f2d3d8db846ef56ba97')
  assert.deepEqual(basis({model: 'm@2'}, {verbatim: []}), {
    model: 'sha256:3af2c7166bce4d6b5bda3829309bfb57442fe71514c2305ea005b8e9d141a379',
  })
})

test('a basis checks its limits', () => {
  assert.throws(() => basis({}), RangeError)
  assert.throws(() => basis(Object.fromEntries(Array.from({length: 17}, (_, n) => [`p${n}`, 'x']))), RangeError)
  assert.throws(() => basis({'9lives': 'x'}), RangeError)
  assert.throws(() => basis({model: 'x'.repeat(257)}), RangeError)
  assert.throws(() => basis({model: 1}), RangeError)
})

test('canonical JSON is RFC 8785', () => {
  assert.equal(
    canonicalJson({b: [1, 2.5, -0, 'é\u2028'], a: null, é: true, z: {y: 1e21}}),
    '{"a":null,"b":[1,2.5,0,"é\u2028"],"z":{"y":1e+21},"é":true}',
  )
})

test('generations reuse a stored value by declared path and basis', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'projections-generations-'))
  try {
    const file = join(directory, 'generations.jsonl')
    await writeFile(
      file,
      [
        JSON.stringify({path: '/data/summary', basis: CART_DIGEST, value: 'Holds a cart.'}),
        'not json',
        JSON.stringify({path: '/data/title', basis: CART_DIGEST, value: {short: 'Cart'}}),
        '',
      ].join('\n'),
    )
    const store = await generations({generations: {file}})
    assert.equal(store.size, 2)
    assert.equal(store.get('/data/summary', cart), 'Holds a cart.')
    assert.deepEqual(store.get('/data/title', cart), {short: 'Cart'})
    // Another path with the same basis is another value.
    assert.equal(store.get('/data/other', cart), undefined)
    let calls = 0
    const produce = () => {
      calls += 1
      return 'Fresh.'
    }
    assert.equal(await store.generate('/data/summary', cart, produce), 'Holds a cart.')
    assert.equal(await store.generate('/data/summary', basis({input: 'class Bag {}'}), produce), 'Fresh.')
    assert.equal(calls, 1)
  } finally {
    await rm(directory, {recursive: true, force: true})
  }
})

test('without a snapshot, or with an unreadable one, every value is generated', async () => {
  for (const request of [{}, {generations: {file: join(tmpdir(), 'projections-missing-generations.jsonl')}}]) {
    const store = await generations(request)
    assert.equal(store.size, 0)
    assert.equal(await store.generate('/data/summary', cart, () => Promise.resolve('New.')), 'New.')
  }
})

test('an extraction fills in the protocol and sorts its items by ID, as the Engine does', () => {
  const document = extraction({
    entities: {'team:b': {kind: 'team', label: 'B'}, 'team:a': {id: 'team:a', kind: 'team', label: 'A'}},
    relationships: new Map([['owns', {kind: 'owns', from: 'team:a', to: 'team:b'}]]),
    metadata: {authority: 'declared'},
  })
  assert.deepEqual(document, {
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [
      {id: 'team:a', kind: 'team', label: 'A'},
      {id: 'team:b', kind: 'team', label: 'B'},
    ],
    relationships: [{id: 'owns', kind: 'owns', from: 'team:a', to: 'team:b'}],
    metadata: {authority: 'declared'},
  })
  // U+FF5E sorts after U+1F600 by code point, before it by UTF-16 code unit.
  const ids = ['\u{1F600}', '\uFF5E', 'a']
  const sorted = extraction({schema: 'architecture/v0', entities: ids.map(id => ({id, kind: 'k', label: id}))})
  assert.equal(sorted.schema, 'architecture/v0')
  assert.deepEqual(
    sorted.entities.map(entity => entity.id),
    ['a', '\u{1F600}', '\uFF5E'],
  )
  // An extraction it built is fields it takes as they are, so an extractor can return one for result() to write.
  assert.deepEqual(extraction(document), document)
})

test('an extraction keeps its presentation declarations, and leaves out an unset one', () => {
  const presentation: Presentation[] = [{field: 'display'}, {collection: 'relationships', kinds: ['calls'], field: 'caption'}]
  assert.deepEqual(extraction({presentation}).presentation, presentation)
  assert.ok(!('presentation' in extraction({})))
})

test('an extraction explains what is wrong with its items', () => {
  const entity = {id: 'a', kind: 'k', label: 'A'}
  const cases: [() => unknown, RegExp][] = [
    [() => extraction({entities: 'a' as never}), /array of objects/u],
    [() => extraction({entities: [['a']] as never}), /entities\[0\] is an array, not an object/u],
    [() => extraction({entities: [{kind: 'k'}] as never}), /entities\[0\] has no id/u],
    [() => extraction({entities: {a: {id: 'b', kind: 'k', label: 'A'}}}), /has the id "b"/u],
    [() => extraction({entities: [{id: 'a', kind: 'k'}] as never}), /entity "a" needs label/u],
    [() => extraction({relationships: [{id: 'r', kind: 'k', from: 'a'}] as never}), /relationship "r" needs to/u],
    [() => extraction({entities: [entity], relationships: [{...entity, from: 'a', to: 'a'}]}), /Two items/u],
    [() => extraction({schema: 'graph' as never}), /domain schema/u],
    [() => void Reflect.apply(extraction, undefined, [{colour: 'red'}]), /no field "colour"/u],
    [() => void Reflect.apply(extraction, undefined, [{protocolVersion: 1}]), /no field "protocolVersion"/u],
  ]
  for (const [call, message] of cases) assert.throws(call, message)
  // A duplicate ID names both items, so a reader can find the two declarations: by label, or a relationship's
  // endpoints, and where their first evidence is.
  const located = {...entity, evidence: [{kind: 'source', source: 'src/a.ts', location: {line: 3}}]}
  // Malformed evidence is the runner's to report: with unique IDs, nothing here reads it.
  for (const evidence of [{}, [null], [{kind: 'source', source: 'a.ts', location: 3}]]) {
    assert.doesNotThrow(() => Reflect.apply(extraction, undefined, [{entities: [{...entity, evidence}]}]))
  }
  assert.throws(() => extraction({entities: [located], relationships: [{id: 'a', kind: 'k', from: 'a', to: 'a'}]}), {
    message: 'Two items have the id "a": "A" (src/a.ts:3) and "a" \u2192 "a"; entities and relationships share one set of IDs',
  })
})

// A module specifier: a file URL, which a Windows path (D:\...) is not.
const sdk = new URL('../src/extractor.ts', import.meta.url).href
const run = (script: string) =>
  execFileSync(process.execPath, ['--input-type=module', '-e', `import {result} from ${JSON.stringify(sdk)}\n${script}`], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })

test('result writes one extraction to stdout, once', () => {
  const written = run(`result({entities: [{id: 'a', kind: 'k', label: 'é', data: {n: 1}}]})`)
  assert.deepEqual(JSON.parse(written), {
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [{id: 'a', kind: 'k', label: 'é', data: {n: 1}}],
    relationships: [],
  })
  assert.throws(() => run(`result(); result()`), /call it once/u)
})

test('result names the item whose value JSON cannot hold', () => {
  for (const item of ['data: {v: Number.NaN}', "evidence: [{kind: 'source', source: 'a', location: {line: 1n}}]"]) {
    assert.throws(
      () => run(`result({entities: [{id: 'a', kind: 'k', label: 'A'}, {id: 'b', kind: 'k', label: 'B', ${item}}]})`),
      (error: {stdout: string; stderr: string}) =>
        error.stderr.includes(`The item "b" holds a value JSON can't represent`) && error.stdout === '',
    )
  }
})

test('result rejects a value that holds itself as JSON.stringify does, rather than overflowing the stack', () => {
  for (const cycle of ['const v = {}; v.self = v', 'const v = []; v.push(v)']) {
    assert.throws(
      () => run(`${cycle}; result({entities: [{id: 'b', kind: 'k', label: 'B', data: {v}}]})`),
      (error: {stdout: string; stderr: string}) => error.stderr.includes('circular structure') && error.stdout === '',
    )
  }
})

test('extraction() and result() take a bigint anywhere a number is in data and metadata, as their types say', () => {
  const fields = {
    entities: [{id: 'a', kind: 'k', label: 'A', data: {large: 9223372036854775807n, list: [{small: 1n}]}}],
    metadata: {count: 2n},
  } satisfies Parameters<typeof result>[0]
  const built = extraction(fields)
  assert.deepEqual(built.metadata, {count: 2n})
})

test('result writes a bigint in data as a number, or past the safe-integer range as an exact number', () => {
  const written = run(`result({entities: [{id: 'a', kind: 'k', label: 'A', data: {small: 1n, large: 9223372036854775807n}}]})`)
  assert.deepEqual(JSON.parse(written), {
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [{id: 'a', kind: 'k', label: 'A', data: {small: 1, large: {exactNumber: '9223372036854775807'}}}],
    relationships: [],
  })
})

test('result writes an object with its own JSON, such as a Date or a URL, as JSON.stringify does', () => {
  const written = run(
    `result({entities: [{id: 'a', kind: 'k', label: 'A', data: {at: new Date(0), url: new URL('https://example.com/a'), list: [new Date(0)]}}]})`,
  )
  assert.deepEqual(JSON.parse(written), {
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [
      {
        id: 'a',
        kind: 'k',
        label: 'A',
        data: {at: '1970-01-01T00:00:00.000Z', url: 'https://example.com/a', list: ['1970-01-01T00:00:00.000Z']},
      },
    ],
    relationships: [],
  })
})

test('result writes what JSON.stringify would, with its numbers and reserved forms written', () => {
  const written = run(
    `class Limits { constructor() { this.max = 9223372036854775807n } }
    result({entities: [{id: 'a', kind: 'k', label: 'A', data: {
      own: {toJSON: () => ({limit: 1e308})},
      instance: new Limits(),
      boxed: [new Number(1e308)],
      dropped: {exactNumber: '12', extra: undefined},
      droppedLater: {exactNumber: '12', extra: {toJSON: () => undefined}},
      boxedLater: {toJSON: () => new Number(1e308)},
    }}], metadata: {toJSON: () => ({limit: 1e308})}})`,
  )
  assert.deepEqual(JSON.parse(written), {
    protocolVersion: 0,
    schema: 'graph/v0',
    relationships: [],
    entities: [
      {
        id: 'a',
        kind: 'k',
        label: 'A',
        data: {
          own: {limit: {exactNumber: '1e+308'}},
          instance: {max: {exactNumber: '9223372036854775807'}},
          boxed: [{exactNumber: '1e+308'}],
          dropped: {'~exactNumber': '12'},
          droppedLater: {'~exactNumber': '12'},
          boxedLater: {exactNumber: '1e+308'},
        },
      },
    ],
    metadata: {limit: {exactNumber: '1e+308'}},
  })
})

test("'messages' summaries share the error's messages, a failed child process still only how it ended", () => {
  const read = new Error('Cannot read the schema', {cause: new Error('the file is empty')})
  assert.equal(failureSummary(read, 'messages'), 'Cannot read the schema: the file is empty')
  assert.equal(failureSummary(new Error(' '), 'messages'), 'The extractor failed')
  let thrown: unknown
  try {
    execFileSync(process.execPath, ['-e', 'console.error("Authorization: Bearer s3cr3t"); process.exit(3)'], {stdio: 'pipe'})
  } catch (error) {
    thrown = error
  }
  assert.equal(failureSummary(new Error('Cannot fetch', {cause: thrown}), 'messages'), 'Cannot fetch: A command exited with exit code 3')
  // A signal Node doesn't know is no signal's name: the process was stopped by a signal it can't say.
  const invented = Object.assign(new Error('Command failed'), {output: [null, '', ''], pid: 1, status: null, signal: 'SIGS3CR3T'})
  assert.equal(failureSummary(invented), 'A command was stopped by a signal')
})

test('every copy of the SDK knows stdout holds its one document', async () => {
  const copy: unknown = await import(`${new URL('../src/extractor/report.ts', import.meta.url).href}?stdout-copy`)
  const other: unknown = await import(`${new URL('../src/extractor/report.ts', import.meta.url).href}?stdout-other`)
  const call = (module: unknown, name: string): unknown => {
    const method: unknown = typeof module === 'object' && module !== null ? Reflect.get(module, name) : undefined
    assert.ok(typeof method === 'function')
    return Reflect.apply(method, undefined, [])
  }
  call(copy, 'wroteExtraction')
  assert.equal(call(other, 'stdoutTaken'), true)
})

/** Runs `lines` as a module beside the SDK's sources, and what it did: its exit status, stdout and stderr. */
function ranModule(lines: string[]): {status: number | null; stdout: string; stderr: string} {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', lines.join('\n')], {encoding: 'utf8', timeout: 5000})
  return {status: child.status, stdout: child.stdout, stderr: child.stderr}
}

const source = (file: string, copy = ''): string => JSON.stringify(`${new URL(`../src/extractor/${file}`, import.meta.url).href}${copy}`)

test('a second extraction from another copy of the SDK is refused, not dropped', () => {
  const outcome = ranModule([
    `const first = await import(${source('result.ts', '?first')})`,
    `const second = await import(${source('result.ts', '?second')})`,
    `first.result()`,
    `second.result({entities: [{id: 'a', kind: 'k', label: 'A'}]})`,
  ])
  assert.equal(outcome.status, 1, outcome.stderr)
})

test('an exit listener that throws still lets a failed extractor exit', () => {
  const outcome = ranModule([
    `import {reportFailures} from ${source('report.ts')}`,
    `reportFailures()`,
    `setInterval(() => {}, 1000)`,
    `process.on('exit', () => { throw new Error('listener') })`,
    `setTimeout(() => { throw new Error('boom') })`,
  ])
  assert.equal(outcome.status, 1, outcome.stderr)
})

test('a second uncaught error still lets the exit listeners clean up', () => {
  const outcome = ranModule([
    `import {reportFailures} from ${source('report.ts')}`,
    `reportFailures()`,
    `process.on('exit', () => { process.stderr.write('CLEANUP-RAN') })`,
    `Promise.reject(new Error('first'))`,
    `Promise.reject(new Error('second'))`,
  ])
  assert.equal(outcome.status, 1, outcome.stderr)
  assert.ok(outcome.stderr.includes('CLEANUP-RAN'), outcome.stderr)
})

test('an exit listener that throws as fail() or the extractor exits still lets it exit', () => {
  const prepended = `process.prependListener('exit', () => { throw new Error('exit-failed') }); result(); process.exit(0)`
  for (const ending of [`fail('failed')`, `result(); process.exit(0)`, prepended]) {
    const outcome = ranModule([
      `import {fail} from ${source('report.ts')}`,
      `import {result} from ${source('result.ts')}`,
      `import {reportFailures} from ${source('report.ts')}`,
      `reportFailures()`,
      `setInterval(() => {}, 1000)`,
      `process.on('exit', () => { throw new Error('exit-failed') })`,
      ending,
    ])
    assert.equal(outcome.status, 1, `${ending}: ${outcome.stderr}`)
    assert.ok(outcome.stderr.includes('exit-failed'), outcome.stderr)
  }
})

test("one copy's choice to share messages is every copy's", () => {
  const outcome = ranModule([
    `const installed = await import(${source('failure.ts', '?installed')})`,
    `const {reportFailures} = await import(${source('report.ts')})`,
    `installed.setSummaries('messages')`,
    `reportFailures()`,
    `setTimeout(() => { throw new Error('author-approved reason') })`,
  ])
  assert.ok(outcome.stdout.includes('"summary":"author-approved reason"'), outcome.stdout)
})

test("an error's own inspector can't take its diagnosis out of the log", () => {
  const outcome = ranModule([
    `import {reportFailures} from ${source('report.ts')}`,
    `reportFailures()`,
    `const error = new Error('root-diagnosis')`,
    `error[Symbol.for('nodejs.util.inspect.custom')] = () => { throw new Error('no') }`,
    `setTimeout(() => { throw error })`,
  ])
  assert.ok(outcome.stderr.includes('root-diagnosis'), outcome.stderr)
})

test("an error inspection can't render still has its diagnosis and its cause's in the log", () => {
  const outcome = ranModule([
    `import {reportFailures} from ${source('report.ts')}`,
    `reportFailures()`,
    `const error = new Error('root-diagnosis', {cause: new Error('inner-diagnosis')})`,
    `Object.defineProperty(error, 'name', {get() { throw new Error('no') }})`,
    `error[Symbol.for('nodejs.util.inspect.custom')] = () => 'hidden'`,
    `setTimeout(() => { throw error })`,
  ])
  assert.equal(outcome.status, 1, outcome.stderr)
  assert.ok(outcome.stderr.includes('root-diagnosis') && outcome.stderr.includes('inner-diagnosis'), outcome.stderr)
})

test('a message set after its stack was written is still in the log', () => {
  const outcome = ranModule([
    `import {reportFailures} from ${source('report.ts')}`,
    `reportFailures()`,
    `const cause = new Error('old detail')`,
    `void cause.stack`,
    `cause.message = 'inner-diagnosis'`,
    `const error = new Error('root-diagnosis')`,
    `Object.defineProperty(error, 'cause', {get: () => cause})`,
    `setTimeout(() => { throw error })`,
  ])
  assert.ok(outcome.stderr.includes('inner-diagnosis'), outcome.stderr)
})

test('anything thrown but an error says only the shared words', () => {
  const revoked = Proxy.revocable({}, {})
  revoked.revoke()
  const said = Object.assign(() => undefined, {toString: () => 'Authorization: Bearer s3cr3t'})
  for (const thrown of [{toJSON: () => undefined}, revoked.proxy, 'Authorization: Bearer s3cr3t', 42, said, {reason: 's3cr3t'}]) {
    assert.equal(failureSummary(thrown), 'The extractor failed')
  }
  assert.equal(failureSummary(new Error('Authorization: Bearer s3cr3t', {cause: revoked.proxy})), 'The extractor failed with Error')
})

test('an uncaught error after result leaves the whole extraction on stdout', () => {
  const report = new URL('../src/extractor/report.ts', import.meta.url).href
  const script = [
    `import {reportFailures} from ${JSON.stringify(report)}`,
    `reportFailures()`,
    `result({entities: Array.from({length: 20000}, (_, i) => ({id: \`e\${i}\`, kind: 'k', label: 'x'.repeat(100)}))})`,
    `setTimeout(() => { throw new Error('after the extraction') })`,
  ].join('\n')
  assert.throws(
    () =>
      execFileSync(process.execPath, ['--input-type=module', '-e', `import {result} from ${JSON.stringify(sdk)}\n${script}`], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 64 * 1024 * 1024,
      }),
    (error: {status: number; stdout: string; stderr: string}) => {
      const written: unknown = JSON.parse(error.stdout)
      const entities = typeof written === 'object' && written !== null && 'entities' in written ? written.entities : undefined
      return error.status === 1 && Array.isArray(entities) && entities.length === 20000 && error.stderr.includes('after the extraction')
    },
  )
})

test('an error says only its type, never its message, from another realm too', () => {
  assert.equal(failureSummary(new TypeError('Authorization: Bearer s3cr3t')), 'The extractor failed with TypeError')
  // Another realm's types aren't this one's: it is an error all the same.
  const foreign: unknown = runInNewContext("new TypeError('from a vm', {cause: new Error('its cause')})")
  assert.equal(failureSummary(foreign), 'The extractor failed with Error')
  const wrapped = new Error('Cannot read s3cr3t.yaml', {cause: new RangeError('Authorization: Bearer s3cr3t')})
  assert.equal(failureSummary(wrapped), 'The extractor failed with Error')
  // An error's name can be anything: only JavaScript's own types are said, by identity.
  assert.equal(failureSummary(Object.assign(new Error('x'), {name: 's3cr3t_name'})), 'The extractor failed with Error')
  class Unread extends RangeError {}
  assert.equal(failureSummary(new Unread('x')), 'The extractor failed with RangeError')
})

test("an uncaught error's message stays out of its report, in the log", () => {
  const report = new URL('../src/extractor/report.ts', import.meta.url).href
  const script = [
    `import {reportFailures} from ${JSON.stringify(report)}`,
    `reportFailures()`,
    `setTimeout(() => { throw new Error('schema \\ud800 missing s3cr3t') })`,
  ].join('\n')
  assert.throws(
    () => execFileSync(process.execPath, ['--input-type=module', '-e', script], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}),
    (error: {stdout: string; stderr: string}) =>
      error.stdout.includes('"summary":"The extractor failed with Error"') &&
      !error.stdout.includes('s3cr3t') &&
      error.stderr.includes('s3cr3t'),
  )
})

test('an uncaught error shows its causes in the log', () => {
  const report = new URL('../src/extractor/report.ts', import.meta.url).href
  const script = [
    `import {reportFailures} from ${JSON.stringify(report)}`,
    `reportFailures()`,
    `setTimeout(() => { throw new Error('outer', {cause: new Error('the inner detail')}) })`,
  ].join('\n')
  assert.throws(
    () => execFileSync(process.execPath, ['--input-type=module', '-e', script], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}),
    (error: {stderr: string}) => error.stderr.includes('[cause]') && error.stderr.includes('the inner detail'),
  )
})

test('an uncaught error is logged whole, however deep its causes and long its strings and arrays', () => {
  const report = new URL('../src/extractor/report.ts', import.meta.url).href
  const script = [
    `import {reportFailures} from ${JSON.stringify(report)}`,
    `reportFailures()`,
    `let cause = new Error('the root diagnosis')`,
    `for (let depth = 0; depth < 6; depth++) cause = new Error('context ' + depth, {cause})`,
    // A URL across inspect()'s default 10,000-character cut, in a thrown string.
    `const url = 'x'.repeat(9990) + ' https://user:secret@example.test'`,
    // A diagnosis past inspect()'s default 100 array items.
    `const items = Array.from({length: 150}, (_, index) => (index === 140 ? 'the item diagnosis' : 'item'))`,
    `setTimeout(() => { throw new Error('outer', {cause: [cause, url, items]}) })`,
  ].join('\n')
  assert.throws(
    () => execFileSync(process.execPath, ['--input-type=module', '-e', script], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}),
    (error: {stderr: string}) =>
      error.stderr.includes('the root diagnosis') &&
      error.stderr.includes('secret@example.test') &&
      error.stderr.includes('the item diagnosis'),
  )
})

test('a failed child process the summary does not reach says nothing of it', () => {
  let failed: unknown
  try {
    execFileSync(process.execPath, ['-e', "console.error('Authorization: Bearer s3cr3t-held'); process.exit(3)"], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    failed = error
  }
  for (const thrown of [[failed], new AggregateError([failed], 'Authorization: Bearer s3cr3t-held')]) {
    assert.ok(!failureSummary(thrown).includes('s3cr3t'))
  }
})

test('a value Node refused is never repeated', () => {
  let refused: unknown
  try {
    execFileSync(process.execPath, ['--token=s3cr3t-refused\0'])
  } catch (error) {
    refused = error
  }
  assert.equal(failureSummary(new Error(`Cannot fetch: ${String(refused)}`, {cause: refused})), 'The extractor failed with Error')
})

test('an error whose message is not a string says its type', () => {
  const error = new Error('replaced')
  Object.defineProperty(error, 'message', {value: null})
  assert.equal(failureSummary(error), 'The extractor failed with Error')
})

test('a failure report is the only document even when an exit listener throws', () => {
  const script = [
    `import {fail} from ${JSON.stringify(sdk)}`,
    `import {reportFailures} from ${JSON.stringify(new URL('../src/extractor/report.ts', import.meta.url).href)}`,
    `reportFailures()`,
    `process.on('exit', () => { throw new Error('the listener failed') })`,
    `fail('The schema has no tables')`,
  ].join('\n')
  assert.throws(
    () => execFileSync(process.execPath, ['--input-type=module', '-e', script], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}),
    (error: {stdout: string}) => {
      const written: unknown = JSON.parse(error.stdout)
      return typeof written === 'object' && written !== null && 'failure' in written
    },
  )
})

test('a fail() in another error listener writes no second document, and a thrown value that is no Error is in the log', () => {
  const script = [
    `import {fail} from ${JSON.stringify(sdk)}`,
    `import {reportFailures} from ${JSON.stringify(new URL('../src/extractor/report.ts', import.meta.url).href)}`,
    `reportFailures()`,
    `process.on('uncaughtException', () => fail('The listener failed too'))`,
    `const thrown = {code: 'E_SCHEMA'}; thrown.self = thrown`,
    `setTimeout(() => { throw thrown })`,
  ].join('\n')
  assert.throws(
    () => execFileSync(process.execPath, ['--input-type=module', '-e', script], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}),
    (error: {stdout: string; stderr: string}) => {
      const written: unknown = JSON.parse(error.stdout)
      const failure = typeof written === 'object' && written !== null && 'failure' in written ? written.failure : undefined
      return JSON.stringify(failure) === '{"summary":"The extractor failed"}' && error.stderr.includes('E_SCHEMA')
    },
  )
})

test('fail() after result() leaves the whole extraction on stdout', () => {
  const script = [
    `import {fail} from ${JSON.stringify(sdk)}`,
    `result({entities: Array.from({length: 20000}, (_, i) => ({id: \`e\${i}\`, kind: 'k', label: 'x'.repeat(100)}))})`,
    `fail('After the extraction')`,
  ].join('\n')
  assert.throws(
    () =>
      execFileSync(process.execPath, ['--input-type=module', '-e', `import {result} from ${JSON.stringify(sdk)}\n${script}`], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 64 * 1024 * 1024,
      }),
    (error: {status: number; stdout: string}) => {
      const written: unknown = JSON.parse(error.stdout)
      const entities = typeof written === 'object' && written !== null && 'entities' in written ? written.entities : undefined
      return error.status === 1 && Array.isArray(entities) && entities.length === 20000
    },
  )
})

test('an error whose name, message or cause getter throws still has a summary', () => {
  const guarded = new Error('The schema has no tables')
  Object.defineProperty(guarded, 'cause', {
    get() {
      throw new Error('no cause')
    },
  })
  assert.equal(failureSummary(guarded), 'The extractor failed with Error')
  const nameless = new Error('replaced')
  Object.defineProperty(nameless, 'name', {
    get() {
      throw new Error('no name')
    },
  })
  assert.equal(failureSummary(nameless), 'The extractor failed with Error')
})

test('a write to a full pipe waits for its reader rather than spinning', () => {
  const full = Object.assign(new Error('EAGAIN: resource temporarily unavailable, write'), {code: 'EAGAIN'})
  let attempts = 0
  const written: string[] = []
  const writeSync = mock.method(fs, 'writeSync', (_fd: number, bytes: Buffer, offset: number) => {
    attempts++
    if (attempts <= 2) throw full
    written.push(bytes.subarray(offset).toString('utf8'))
    return bytes.length - offset
  })
  syncBuiltinESMExports()
  try {
    const started = performance.now()
    writeAll(1, 'the report')
    // Two full pipes: it waited 1 ms, then 2 ms.
    assert.ok(performance.now() - started >= 3, 'it waited between attempts')
    assert.deepEqual(written, ['the report'])
  } finally {
    writeSync.mock.restore()
    syncBuiltinESMExports()
  }
})

test("a child process's failure says how it ended, not what it was given or wrote", () => {
  // Its command line and output can hold a token; the summary is shared beyond the run's log.
  let thrown: unknown
  try {
    execFileSync(process.execPath, ['-e', 'console.error("Authorization: Bearer s3cr3t"); process.exit(3)'], {stdio: 'pipe'})
  } catch (error) {
    thrown = error
  }
  assert.equal(failureSummary(thrown), 'A command exited with exit code 3')
  // Any other message could repeat what it was given or wrote: an error holding it says only the SDK's words.
  assert.equal(failureSummary(new Error('Cannot read the schema', {cause: thrown})), 'A command exited with exit code 3')
})

test('an error that is its own cause still says its type', () => {
  const looped = new Error('The schema has no tables')
  looped.cause = looped
  assert.equal(failureSummary(looped), 'The extractor failed with Error')
})

/** What a failed child process wrote to stderr, as its error holds it. */
const stderrOf = (failed: unknown): string => {
  const written: unknown = typeof failed === 'object' && failed !== null ? Reflect.get(failed, 'stderr') : undefined
  return String(written).trim()
}

test("a stage's failure says only which stage failed, whatever its message says since", async () => {
  let thrown: unknown
  try {
    execFileSync(process.execPath, ['-e', 'console.error("Authorization: Bearer s3cr3t"); process.exit(3)'], {stdio: 'pipe'})
  } catch (error) {
    thrown = error
  }
  const failed = await new Pipeline([
    {
      name: 'example/fetch',
      run: () => {
        throw thrown
      },
    },
  ])
    .run(new Context([], []))
    .then(
      () => undefined,
      (error: unknown) => error,
    )
  assert.ok(failed instanceof Error)
  failed.message += `: ${stderrOf(thrown)}`
  assert.equal(failureSummary(failed), 'Stage "example/fetch" failed: A command exited with exit code 3')
  // Another copy of the SDK (an installed library's, beside the CLI's embedded one) knows its words too.
  const copy: unknown = await import(`${new URL('../src/extractor/stage-failure.ts', import.meta.url).href}?copy`)
  const make: unknown = typeof copy === 'object' && copy !== null ? Reflect.get(copy, 'stageFailure') : undefined
  assert.ok(typeof make === 'function')
  const elsewhere: unknown = Reflect.apply(make, undefined, ['example/fetch', thrown])
  assert.ok(elsewhere instanceof Error)
  elsewhere.message += `: ${stderrOf(thrown)}`
  assert.equal(failureSummary(elsewhere), 'Stage "example/fetch" failed: A command exited with exit code 3')
})

test('a failed child process whose details cannot be read still keeps what it wrote out', () => {
  let thrown: unknown
  try {
    execFileSync(process.execPath, ['-e', 'console.error("Authorization: Bearer s3cr3t"); process.exit(3)'], {stdio: 'pipe'})
  } catch (error) {
    thrown = error
  }
  assert.ok(thrown instanceof Error)
  const said = stderrOf(thrown)
  Object.defineProperty(thrown, 'spawnargs', {
    get() {
      throw new Error('unreadable')
    },
  })
  assert.equal(failureSummary(new Error(`Cannot fetch: ${said}`, {cause: thrown})), 'A command exited with exit code 3')
  // A spawn's error holds its arguments in spawnargs, never named as the program.
  const spawned = Object.assign(new Error('spawn ENOENT'), {code: 'ENOENT', spawnargs: ['--token=s3cr3t']})
  assert.equal(failureSummary(spawned), 'A command failed')
})

test('a command line is never parsed for its program', () => {
  // Node's error can't say whether a shell ran the command, so no part of it is named (.decisions/0031).
  const executed = (cmd: string) => Object.assign(new Error(`Command failed: ${cmd}`), {cmd, code: 1, killed: false, signal: null})
  for (const commandLine of ['git fetch', 'AUTH_TOKEN=s3cr3t git fetch', "PASSWORD='first s3cr3t last' false"]) {
    assert.equal(failureSummary(executed(commandLine)), 'A command exited with exit code 1')
  }
  // `execSync`'s error: its command line only in its message.
  const ran = Object.assign(new Error('Command failed: git fetch --token=s3cr3t\nsome output'), {
    output: [null, '', ''],
    pid: 1,
    status: 2,
    signal: null,
  })
  assert.equal(failureSummary(ran), 'A command exited with exit code 2')
})

test("a written form's signature is its fragments' text, and a structure's text is its fragments'", () => {
  const params = '/signatures/0/parameters'
  const written = new Written()
    .push('function ', {kind: 'keyword'})
    .push('f', {kind: 'name'})
    .push('(', {of: params})
    .push('a', {of: `${params}/0`, kind: 'parameter'})
    .push(': ', {of: `${params}/0`})
    .push('string', {of: `${params}/0/type`, kind: 'type'})
    .push(', ', {of: params, kind: 'separator'})
    .push('b', {of: `${params}/1`, kind: 'parameter'})
    .push('', {of: `${params}/1`})
    .push('?: ', {of: `${params}/1`})
    .push('number', {of: `${params}/1/type`, kind: 'type'})
    .push(')', {of: params})
    .push(': ', {of: '/signatures/0'})
    .push('void', {of: '/signatures/0/returns', kind: 'type'})
  assert.equal(written.signature, 'function f(a: string, b?: number): void')
  assert.deepEqual(written.fragments.slice(0, 3), [
    {text: 'function ', kind: 'keyword'},
    {text: 'f', kind: 'name'},
    {text: '(', of: params},
  ])
  assert.ok(
    written.fragments.every(fragment => fragment.text),
    'empty text appends nothing',
  )
  const {fragments} = written
  assert.equal(writtenText(fragments), written.signature)
  assert.equal(writtenText(fragments, `${params}/1`), 'b?: number')
  assert.equal(writtenText(fragments, params), '(a: string, b?: number)')
  assert.equal(writtenText(fragments, '/signatures/0'), '(a: string, b?: number): void')
  // A pointer belongs to a structure segment by segment, never by a prefix of a segment.
  assert.equal(writtenText(fragments, '/signatures/0/param'), '')
})
