import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createNativeEngine, EngineError, EngineTransportError} from '../dist/native.js'
import {ArtifactError, loadArtifact, maxArtifactBytes} from '../dist/artifacts/index.js'

const engine = createNativeEngine()
const extraction = {
  protocolVersion: 0,
  schema: 'graph/v0',
  entities: [
    {
      id: 'service',
      kind: 'service',
      label: 'Service',
      data: {value: 1},
      evidence: [{kind: 'source', source: 'service.py', location: {line: 1}}],
    },
  ],
  relationships: [],
}
const definition = {id: 'services', title: 'Services', renderer: 'graph', extractor: 'custom'}
const definitionDigest = `sha256:${'d'.repeat(64)}`
async function document(input = extraction, overrides = {}) {
  return {
    format: 'projections.extraction',
    version: 0,
    projection: {id: 'services', title: 'Services', renderer: 'graph'},
    extraction: await engine.normalize(input),
    digest: (await engine.canonicalize(input)).digest,
    provenance: {
      revision: {kind: 'commit', ref: 'a'.repeat(40), commit: 'a'.repeat(40), dirty: false},
      extractor: {id: 'custom', version: '1'},
      definition,
      definitionDigest,
      reproducibility: 'local',
      limitations: [],
      ...overrides,
    },
  }
}
async function comparisonDocument(before, after) {
  return {
    format: 'projections.comparison',
    version: 0,
    before,
    after,
    comparison: await engine.compare(before.extraction, after.extraction),
    comparator: await engine.defaultComparator(),
  }
}
const encode = value => JSON.stringify(value)
/** A comparison as loading returns it: with the attribution its two sides, saved without a configuration record, have. */
const unrecorded = saved => ({...saved, attribution: {status: 'unknown', differences: [], unrecorded: ['before', 'after']}})
const rejects = (value, code) =>
  assert.rejects(loadArtifact(encode(value), {engine}), error => error instanceof ArtifactError && error.diagnostics[0].code === code)

test('real native engine verifies a saved extraction without losing evidence or provenance', async () => {
  const saved = await document()
  assert.deepEqual(await loadArtifact(encode(saved), {engine}), saved)
  const evidenceOnly = structuredClone(saved)
  evidenceOnly.extraction.entities[0].evidence[0].location.line = 2
  assert.deepEqual(
    (await loadArtifact(encode(evidenceOnly), {engine})).extraction.entities[0].evidence,
    evidenceOnly.extraction.entities[0].evidence,
  )
})

/** The engine with `overrides`, recording which of the calls that normalize and digest an extraction it gets. */
function recorded(overrides = {}) {
  const calls = []
  const methods = Object.entries({...engine, ...overrides}).filter(([, method]) => method !== undefined)
  const wrapped = Object.fromEntries(
    methods.map(([name, method]) => [
      name,
      (...args) => {
        if (['normalize', 'canonicalize', 'digest'].includes(name)) calls.push(name)
        return method(...args)
      },
    ]),
  )
  return {calls, engine: wrapped}
}
const engineError = code => new EngineError([{severity: 'error', code, path: '/operation', message: code}])

test('each extraction is normalized and digested in one request, or in two by an engine from before that request', async () => {
  const saved = await document()
  const current = recorded()
  assert.deepEqual(await loadArtifact(encode(saved), {engine: current.engine}), saved)
  assert.deepEqual(current.calls, ['digest'])
  // An engine written before `digest`, or an older executable that doesn't know the operation.
  for (const [overrides, calls] of [
    [{digest: undefined}, ['normalize', 'canonicalize']],
    [{digest: () => Promise.reject(engineError('unsupported-operation'))}, ['digest', 'normalize', 'canonicalize']],
  ]) {
    const older = recorded(overrides)
    assert.deepEqual(await loadArtifact(encode(saved), {engine: older.engine}), saved)
    assert.deepEqual(older.calls, calls)
    await assert.rejects(
      loadArtifact(encode({...saved, digest: 'f'.repeat(64)}), {engine: older.engine}),
      error => error instanceof ArtifactError && error.diagnostics[0].code === 'ARTIFACT_DIGEST',
    )
  }
  // Any other failure is the extraction's, not a missing operation: it isn't retried.
  const failing = recorded({digest: () => Promise.reject(engineError('invalid-type'))})
  await assert.rejects(loadArtifact(encode(saved), {engine: failing.engine}), error => error instanceof EngineError)
  assert.deepEqual(failing.calls, ['digest'])
})

test("a native engine's response limit that fits every other response, but not digest's longer one, still loads", async () => {
  // Items without `data`, which normalizing fills in, so the normalized extraction outgrows the saved document, and
  // metadata, which the canonical form leaves out, so `canonicalize`'s response stays shorter.
  const entities = Array.from({length: 200}, (_, index) => ({id: `e${index}`, kind: 'service', label: 'E'}))
  const sparse = {...extraction, entities, metadata: {notes: 'n'.repeat(20_000)}}
  const saved = {...(await document()), extraction: sparse, digest: (await engine.canonicalize(sparse)).digest}
  const bytes = result => Buffer.byteLength(JSON.stringify({ok: true, result}))
  const responses = [JSON.parse(encode(saved)), await engine.normalize(sparse), await engine.canonicalize(sparse)]
  const fits = Math.max(...responses.map(bytes))
  // `digest`'s response is `normalize`'s wrapped with the digest, about 90 bytes longer.
  assert.ok(bytes(await engine.digest(sparse)) > fits + 40)
  const limited = createNativeEngine({maxResponseBytes: fits + 40})
  await assert.rejects(limited.digest(sparse), error => error instanceof EngineTransportError && error.code === 'response-size')
  assert.deepEqual(await loadArtifact(encode(saved), {engine: limited}), {...saved, extraction: await engine.normalize(sparse)})
})

test('raw parser rejects duplicate keys, unsafe integers, invalid Unicode and excess nesting', async () => {
  const saved = await document()
  await assert.rejects(loadArtifact(encode(saved).replace('"version":0', '"version":0,"version":0'), {engine}))
  await assert.rejects(loadArtifact(encode(saved).replace('"value":1', '"value":9007199254740993'), {engine}))
  await assert.rejects(loadArtifact(encode(saved).replace('"Service"', '"\\ud800"'), {engine}))
  await assert.rejects(loadArtifact(`{"format":"projections.extraction","x":${'['.repeat(65)}0${']'.repeat(65)}}`, {engine}))
})

test('unknown fields, version 1 documents, malformed envelopes and invalid extractions fail explicitly', async () => {
  const saved = await document()
  await rejects({...saved, extra: true}, 'ARTIFACT_SCHEMA')
  await rejects({...saved, version: 1}, 'ARTIFACT_SCHEMA')
  await rejects({...saved, format: 'projections.snapshot'}, 'ARTIFACT_FORMAT')
  await rejects({...saved, digest: 'not-a-digest'}, 'ARTIFACT_SCHEMA')
  await rejects({...saved, digest: '0'.repeat(64)}, 'ARTIFACT_DIGEST')
  await rejects({...saved, projection: {...saved.projection, id: 'other'}}, 'ARTIFACT_PROVENANCE')
  await rejects({...saved, projection: {...saved.projection, title: 'Other'}}, 'ARTIFACT_PROVENANCE')
  await rejects({...saved, provenance: {...saved.provenance, extractor: {id: 'different', version: '1'}}}, 'ARTIFACT_PROVENANCE')
  await rejects({...saved, provenance: {...saved.provenance, definitionDigest: 'd'.repeat(64)}}, 'ARTIFACT_SCHEMA')
  await rejects({...saved, provenance: {...saved.provenance, revision: {...saved.provenance.revision, dirty: true}}}, 'ARTIFACT_SCHEMA')
  await rejects({...saved, provenance: {...saved.provenance, definition: {...definition, collector: 'custom'}}}, 'ARTIFACT_SCHEMA')
  await assert.rejects(
    loadArtifact(
      encode({...saved, extraction: {...saved.extraction, entities: [saved.extraction.entities[0], saved.extraction.entities[0]]}}),
      {engine},
    ),
  )
  await rejects(null, 'ARTIFACT_FORMAT')
  await rejects({format: 'unexpected'}, 'ARTIFACT_FORMAT')
})

test("a saved revision's ref agrees with its kind, as the CLI requires, in extractions and comparisons alike", async () => {
  const saved = await document()
  const commit = saved.provenance.revision.commit
  const at = revision => ({...saved, provenance: {...saved.provenance, revision: {...saved.provenance.revision, ...revision}}})
  const workingTree = at({kind: 'working-tree', ref: 'working-tree', dirty: true})
  assert.deepEqual(await loadArtifact(encode(workingTree), {engine}), workingTree)
  for (const [revision, pointer] of [
    [{ref: 'main'}, '/provenance/revision/ref'],
    [{ref: 'HEAD'}, '/provenance/revision/ref'],
    [{kind: 'working-tree', ref: commit}, '/provenance/revision/ref'],
  ]) {
    await assert.rejects(
      loadArtifact(encode(at(revision)), {engine}),
      error =>
        error instanceof ArtifactError && error.diagnostics[0].code === 'ARTIFACT_PROVENANCE' && error.diagnostics[0].path === pointer,
    )
  }
  await assert.rejects(
    loadArtifact(encode(await comparisonDocument(saved, at({ref: 'main'}))), {engine}),
    error => error instanceof ArtifactError && error.diagnostics[0].path === '/after/provenance/revision/ref',
  )
})

test('comparison documents rerun the default comparator and reject tampered claims', async () => {
  const before = await document()
  const after = await document({...extraction, entities: [{...extraction.entities[0], label: 'Renamed label'}]})
  const saved = await comparisonDocument(before, after)
  assert.deepEqual(saved.comparison.changes, [
    {id: 'service', collection: 'entities', before: ['service'], after: ['service'], status: 'modified', correspondence: 'exact'},
  ])
  assert.deepEqual(await loadArtifact(encode(saved), {engine}), unrecorded(saved))
  const noticed = {...saved, notices: ['The head revision changes the definition of projection services.']}
  assert.deepEqual((await loadArtifact(encode(noticed), {engine})).notices, noticed.notices)
  await rejects({...saved, notices: ['']}, 'ARTIFACT_SCHEMA')
  await rejects({...saved, notices: 'one'}, 'ARTIFACT_SCHEMA')
  await rejects({...saved, notices: Array.from({length: 21}, (_, index) => `Notice ${index}`)}, 'ARTIFACT_SCHEMA')
  const objectOrder = structuredClone(saved)
  objectOrder.comparison = Object.fromEntries(Object.entries(objectOrder.comparison).toReversed())
  assert.deepEqual((await loadArtifact(encode(objectOrder), {engine})).comparison, saved.comparison)
  await rejects({...saved, comparison: {...saved.comparison, changes: [], steps: []}}, 'ARTIFACT_COMPARISON')
  await rejects(
    {...saved, comparison: {...saved.comparison, changes: [{...saved.comparison.changes[0], summary: 'Forged explanation'}]}},
    'ARTIFACT_COMPARISON',
  )
  await rejects({...saved, comparison: {...saved.comparison, steps: [{...saved.comparison.steps[0], kind: 'add'}]}}, 'ARTIFACT_COMPARISON')
  await rejects(
    {...saved, comparison: {...saved.comparison, changes: [{...saved.comparison.changes[0], status: 'removed'}]}},
    'ARTIFACT_SCHEMA',
  )
  // Another build of the default comparator (another CLI version's document) is shown as saved, its changes checked.
  const older = {...saved, comparator: {...saved.comparator, digest: `sha256:${'0'.repeat(64)}`}}
  assert.deepEqual((await loadArtifact(encode(older), {engine})).comparison, saved.comparison)
  await rejects({...older, comparison: {...saved.comparison, changes: [], steps: []}}, 'ARTIFACT_COMPARISON')
  await rejects({...saved, comparator: {...saved.comparator, id: 'tools/compare.wasm'}}, 'ARTIFACT_COMPARATOR')
  const other = structuredClone(after)
  other.projection.id = 'other'
  other.provenance.definition.id = 'other'
  await rejects({...saved, after: other}, 'ARTIFACT_PROJECTION')
  const redefined = await document(after.extraction, {definitionDigest: `sha256:${'e'.repeat(64)}`})
  await rejects({...saved, after: redefined}, 'ARTIFACT_DEFINITION')
  // Presentation defaults are excluded from the definition digest and never block a comparison.
  const presented = await document(after.extraction, {definition: {...definition, presentation: {mode: 'swipe', durationMs: 4000}}})
  assert.deepEqual((await loadArtifact(encode({...saved, after: presented}), {engine})).after.provenance.definition.presentation, {
    mode: 'swipe',
    durationMs: 4000,
  })
  await rejects(
    {...saved, after: await document(after.extraction, {definition: {...definition, presentation: {mode: 'carousel'}}})},
    'ARTIFACT_SCHEMA',
  )
})

test("comparisons: 'saved' checks a default comparator's comparison against its extractions, with no comparator", async () => {
  const before = await document()
  const after = await document({...extraction, entities: [{...extraction.entities[0], label: 'Renamed label'}]})
  const saved = await comparisonDocument(before, after)
  // As a pull request artifact's page has it: an engine that holds no comparator.
  const noComparator = () => Promise.reject(new Error('no comparator'))
  const presenting = {...engine, compare: noComparator, defaultComparator: noComparator}
  const options = {engine: presenting, comparisons: 'saved'}
  assert.deepEqual(await loadArtifact(encode(saved), options), unrecorded(saved))
  await assert.rejects(loadArtifact(encode(saved), {engine: presenting}), /no comparator/u)
  // Its changes still have to be the extractions': none hidden, none invented.
  await assert.rejects(
    loadArtifact(encode({...saved, comparison: {...saved.comparison, changes: [], steps: []}}), options),
    error => error instanceof ArtifactError && error.diagnostics[0].code === 'ARTIFACT_COMPARISON',
  )
})

test('comparator options come from the shared definition', async () => {
  const options = {order: {by: 'dependents'}}
  const configured = {...definition, comparator: {options}}
  const before = await document(extraction, {definition: configured})
  const after = await document(
    {...extraction, entities: [...extraction.entities, {id: 'new', kind: 'service', label: 'New'}]},
    {definition: configured},
  )
  const saved = {
    ...(await comparisonDocument(before, after)),
    comparison: await engine.compare(before.extraction, after.extraction, options),
  }
  assert.deepEqual(await loadArtifact(encode(saved), {engine}), unrecorded(saved))
  // A comparison by a custom comparator is verified only with its comparator file.
  const custom = {...definition, comparator: 'tools/compare.comparator.yaml'}
  await rejects(
    {
      ...saved,
      before: {...before, provenance: {...before.provenance, definition: custom}},
      after: {...after, provenance: {...after.provenance, definition: custom}},
    },
    'ARTIFACT_COMPARATOR',
  )
  // Comparator modules are not a kind of comparator.
  const module = {...definition, comparator: {module: 'tools/compare.wasm'}}
  await rejects(
    {
      ...saved,
      before: {...before, provenance: {...before.provenance, definition: module}},
      after: {...after, provenance: {...after.provenance, definition: module}},
    },
    'ARTIFACT_SCHEMA',
  )
})

test('input limits count UTF-8 bytes and reject before invoking the parser', async () => {
  const neverCalled = {
    parseJson() {
      assert.fail('oversized input reached the parser')
    },
  }
  await assert.rejects(loadArtifact(' '.repeat(maxArtifactBytes + 1), {engine: neverCalled}), ArtifactError)
  await assert.rejects(loadArtifact('\u20ac'.repeat(Math.floor(maxArtifactBytes / 3) + 1), {engine: neverCalled}), ArtifactError)
  await assert.rejects(loadArtifact({}, {engine: neverCalled}), ArtifactError)
})

test('a comparison made by a custom comparator verifies only with its comparator file, rerun', async () => {
  const ruled = {...definition, comparator: {file: 'tools/order.comparator.yaml', options: {first: 'new'}}}
  const before = await document(extraction, {definition: ruled})
  const after = await document(
    {...extraction, entities: [...extraction.entities, {id: 'new', kind: 'service', label: 'New'}]},
    {definition: ruled},
  )
  const digest = `sha256:${'e'.repeat(64)}`
  const rules = new TextEncoder().encode('format: projections.comparator\nversion: 0\n')
  const calls = []
  const runtime = {
    async check(bytes) {
      assert.deepEqual(bytes, rules)
      return {digest}
    },
    async compare(bytes, input) {
      calls.push(input)
      return engine.compare(input.before, input.after)
    },
  }
  const saved = {
    ...(await comparisonDocument(before, after)),
    comparator: {id: 'tools/order.comparator.yaml', digest},
  }
  assert.deepEqual(await loadArtifact(encode(saved), {engine, rules: {bytes: rules, runtime}}), unrecorded(saved))
  assert.deepEqual(calls[0].options, {first: 'new'})
  // Without the comparator file it can't be rerun: it is kept as saved, its changes checked against its extractions.
  assert.deepEqual((await loadArtifact(encode(saved), {engine})).comparison, saved.comparison)
  await rejects({...saved, comparison: {...saved.comparison, changes: [], steps: []}}, 'ARTIFACT_COMPARISON')
  await rejects({...saved, comparator: {...saved.comparator, id: 'other.comparator.yaml'}}, 'ARTIFACT_COMPARATOR')
  // Another file, or a forged result, is rejected.
  const code = async (value, supplied) => {
    try {
      await loadArtifact(encode(value), {engine, rules: supplied})
    } catch (error) {
      return `${error.diagnostics[0].code} ${error.diagnostics[0].path}`
    }
    return 'verified'
  }
  assert.equal(
    await code({...saved, comparator: {...saved.comparator, digest: `sha256:${'0'.repeat(64)}`}}, {bytes: rules, runtime}),
    'ARTIFACT_COMPARATOR /comparator/digest',
  )
  assert.equal(
    await code({...saved, comparator: {...saved.comparator, id: 'other.comparator.yaml'}}, {bytes: rules, runtime}),
    'ARTIFACT_COMPARATOR /comparator/id',
  )
  const forged = structuredClone(saved)
  forged.comparison.changes[0].summary = 'Nothing to see here.'
  assert.equal(await code(forged, {bytes: rules, runtime}), 'ARTIFACT_COMPARISON /comparison')
  const failing = {
    ...runtime,
    compare: async () => {
      throw new Error('out of fuel')
    },
  }
  assert.equal(await code(saved, {bytes: rules, runtime: failing}), 'ARTIFACT_RULES /comparator')
  const invalid = {
    ...runtime,
    check: async () => {
      throw new Error('invalid rules')
    },
  }
  assert.equal(await code(saved, {bytes: rules, runtime: invalid}), 'ARTIFACT_RULES /comparator')
})

test("a comparator file applied over the definition's default comparator reruns with that file, else is kept as saved", async () => {
  const before = await document()
  const after = await document({...extraction, entities: [...extraction.entities, {id: 'new', kind: 'service', label: 'New'}]})
  const digest = `sha256:${'e'.repeat(64)}`
  const rules = new TextEncoder().encode('format: projections.comparator\nversion: 0\n')
  const runtime = {
    check: async () => ({digest}),
    compare: async (bytes, input) => engine.compare(input.before, input.after),
  }
  // As `compare --comparator FILE` saves it for a definition that names no comparator file: by the file's name.
  const saved = {...(await comparisonDocument(before, after)), comparator: {id: 'order.comparator.yaml', digest}}
  assert.deepEqual(await loadArtifact(encode(saved), {engine, rules: {bytes: rules, runtime}}), unrecorded(saved))
  assert.deepEqual((await loadArtifact(encode(saved), {engine})).comparison, saved.comparison)
  await rejects({...saved, comparison: {...saved.comparison, changes: [], steps: []}}, 'ARTIFACT_COMPARISON')
  await assert.rejects(
    loadArtifact(encode({...saved, comparator: {id: 'order.comparator.yaml', digest: `sha256:${'0'.repeat(64)}`}}), {
      engine,
      rules: {bytes: rules, runtime},
    }),
    error => error instanceof ArtifactError && error.diagnostics[0].path === '/comparator/digest',
  )
  // Another comparator's ID, which no comparator file has, is still refused.
  await rejects({...saved, comparator: {...saved.comparator, id: 'other'}}, 'ARTIFACT_COMPARATOR')
})

test("a saved comparison's attribution is derived again from its extractions, never taken as saved", async () => {
  const configuration = sha256 => ({configuration: {declared: ['rewrite.yml'], files: [{path: 'rewrite.yml', sha256}]}})
  const before = await document(extraction, configuration('a'.repeat(64)))
  const after = await document(extraction, configuration('b'.repeat(64)))
  const saved = {...(await comparisonDocument(before, after)), attribution: {status: 'same', differences: [], unrecorded: []}}
  assert.deepEqual((await loadArtifact(encode(saved), {engine})).attribution, {
    status: 'differs',
    differences: [{part: 'configuration', changed: ['rewrite.yml'], added: [], removed: []}],
    unrecorded: [],
  })
})
