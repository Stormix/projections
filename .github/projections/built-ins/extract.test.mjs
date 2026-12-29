// node --test .github/projections/built-ins/
import {test} from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'
import {parse as parseYaml} from 'yaml'
import {keyLocation, sourceReader} from './literals.mjs'
import {builtIns, declaredEntry} from './sources.mjs'
import {extraction} from './rows.mjs'

/** A revision of files in memory, read as the extractor reads a checkout. */
function revision(files) {
  return {
    read: file => files[file],
    list: directory =>
      Object.keys(files)
        .filter(file => file.startsWith(`${directory}/`))
        .toSorted(),
    parseYaml,
    ts,
  }
}

const catalog = {
  'packages/extractors/catalog/src/lib.rs':
    'registry!(\n    projections_extractor_jobs => STATIC_TIMEOUT_MS,\n    projections_extractor_routes => 1,\n);\n',
  'packages/extractors/catalog/Cargo.toml':
    '[dependencies]\nprojections-extractor-jobs = { path = "../jobs" }\nprojections-extractor-routes = { path = "../routes" }\n',
  'packages/extractors/jobs/src/lib.rs': 'pub const ID: &str = "jobs";\nfn descriptor() { Descriptor { renderer: "actions" } }\n',
  'packages/extractors/jobs/tests/fixtures/ci.expected.json': JSON.stringify({
    entities: [
      {id: 'a', kind: 'job'},
      {id: 'b', kind: 'step'},
      {id: 'c', kind: 'trigger'},
    ],
    relationships: [
      {id: 'r', kind: 'contains', from: 'a', to: 'b'},
      {id: 't', kind: 'triggers', from: 'c', to: 'a'},
    ],
  }),
  // An expected file that isn't an extraction (a list of routes) holds no kinds.
  'packages/extractors/jobs/tests/fixtures/expected/routes.json': '[{"verb": "GET"}]',
  'packages/extractors/routes/src/lib.rs': 'pub const ID: &str = "routes";\nconst D: Descriptor = Descriptor { renderer: "api" };\n',
  'packages/renderers/actions/vite.config.ts': [
    "import {rendererConfig} from '@githubnext/projections-sdk/vite'",
    "import {declaredNouns} from './src/declared-nouns.js'",
    "export default rendererConfig({name: 'actions', title: 'Actions', handles: ['actions', 'workflows'], nouns: declaredNouns})",
  ].join('\n'),
  'packages/renderers/actions/src/declared-nouns.ts': [
    "import type {DeclaredNouns} from '@githubnext/projections-renderer-sdk/protocol'",
    "import {stepNoun} from './words.js'",
    "const shared = {'relationships:contains': false} as const",
    'export const declaredNouns = {',
    "  job: {singular: 'job', plural: 'jobs'},",
    '  ...shared,',
    '  step: stepNoun,',
    "  'entities:trigger': {singular: 'trigger', plural: 'triggers', summary: false},",
    "  'relationships:triggers': {singular: 'triggered job', plural: 'triggered jobs', parent: 'job'},",
    '} as const satisfies DeclaredNouns',
  ].join('\n'),
  'packages/renderers/actions/src/words.ts': "export const stepNoun = {singular: 'step', plural: 'steps'}\n",
  'packages/renderers/api/vite.config.ts': "rendererConfig({name: 'api', title: 'API', handles: ['api']})\n",
  // The kit has no vite.config.ts: it is no renderer.
  'packages/renderers/kit/src/index.ts': 'export {}\n',
  '.built-ins.yaml': 'parts:\n  extractors/jobs: {}\npending:\n  - extractors/routes\n',
}

test('a renderer declares nouns as plain data, followed through consts, spreads and named imports', () => {
  const {read} = revision(catalog)
  const reader = sourceReader(read, ts)
  const config = 'packages/renderers/actions/vite.config.ts'
  const options = reader.rendererConfig(config)
  const nouns = reader.property(config, options, 'nouns')
  assert.deepEqual(nouns, {
    job: {singular: 'job', plural: 'jobs'},
    'relationships:contains': false,
    step: {singular: 'step', plural: 'steps'},
    'entities:trigger': {singular: 'trigger', plural: 'triggers', summary: false},
    'relationships:triggers': {singular: 'triggered job', plural: 'triggered jobs', parent: 'job'},
  })
  assert.deepEqual(keyLocation(nouns, 'job'), {file: 'packages/renderers/actions/src/declared-nouns.ts', line: 5})
  assert.deepEqual(keyLocation(nouns, 'relationships:contains'), {file: 'packages/renderers/actions/src/declared-nouns.ts', line: 3})
  assert.deepEqual(reader.property(config, options, 'handles'), ['actions', 'workflows'])
  assert.equal(reader.property(config, options, 'comparisonModes'), undefined)
  // As JavaScript assigns them, a later property or spread wins over an earlier one.
  const files = {'vite.config.ts': "const later = {nouns: {}}\nrendererConfig({nouns: {job: false}, ...later, title: 'A', title: 'B'})\n"}
  const overridden = sourceReader(file => files[file], ts)
  const overriding = overridden.rendererConfig('vite.config.ts')
  assert.deepEqual(overridden.property('vite.config.ts', overriding, 'nouns'), {})
  assert.equal(overridden.property('vite.config.ts', overriding, 'title'), 'B')
})

test('anything but plain data is an error naming its file and line, never a guess', () => {
  const files = {
    'vite.config.ts': "import {words} from './words.js'\nrendererConfig({name: 'x', nouns: words})\n",
    'words.ts': "export const words = {job: noun('job')}\n",
    'package.config.ts': "import {words} from 'words'\nrendererConfig({nouns: words})\n",
    'twice.config.ts': 'rendererConfig({})\nrendererConfig({})\n',
  }
  const reader = sourceReader(file => files[file], ts)
  const options = reader.rendererConfig('vite.config.ts')
  assert.throws(() => reader.property('vite.config.ts', options, 'nouns'), /^Error: words\.ts:1: CallExpression is not plain data$/u)
  assert.throws(
    () => reader.property('package.config.ts', reader.rendererConfig('package.config.ts'), 'nouns'),
    /package\.config\.ts:1: .*from a package/u,
  )
  assert.throws(() => reader.rendererConfig('twice.config.ts'), /calls rendererConfig 2 times/u)
  assert.equal(reader.rendererConfig('absent.config.ts'), undefined)
})

test("a kind's entry is its collection's key, else the bare kind, as the kit looks it up", () => {
  const nouns = {index: {singular: 'index', plural: 'indexes'}, 'relationships:index': false}
  assert.deepEqual(declaredEntry(nouns, 'relationships', 'index'), {key: 'relationships:index', entry: false})
  assert.deepEqual(declaredEntry(nouns, 'entities', 'index'), {key: 'index', entry: nouns.index})
  assert.equal(declaredEntry(nouns, 'entities', 'constructor'), undefined)
  assert.equal(declaredEntry(undefined, 'entities', 'index'), undefined)
})

test("each kind a built-in's golden outputs hold is a row with its renderer's declared entry", () => {
  const {entities, relationships} = extraction(builtIns(revision(catalog)))
  const byId = new Map(entities.map(entity => [entity.id, entity]))
  assert.deepEqual(
    entities.map(entity => entity.id),
    [
      'actions',
      'actions/jobs',
      'actions/jobs/entities:job',
      'actions/jobs/entities:step',
      'actions/jobs/entities:trigger',
      'actions/jobs/relationships:contains',
      'actions/jobs/relationships:triggers',
      'api',
      'api/routes',
    ],
  )
  assert.deepEqual(byId.get('actions/jobs').data, {
    signature: '→ actions · entities job, step, trigger · relationships contains, triggers · parts declared',
    name: 'jobs',
    path: 'packages/extractors/jobs',
    renderer: 'actions',
    rendererPackage: 'actions',
    goldens: ['packages/extractors/jobs/tests/fixtures/ci.expected.json'],
    entityKinds: ['job', 'step', 'trigger'],
    relationshipKinds: ['contains', 'triggers'],
    parts: 'declared',
  })
  // A built-in without golden outputs lists no kinds, so the rules can see it has none.
  assert.deepEqual(byId.get('api/routes').data, {
    signature: '→ api · no golden output · parts pending',
    name: 'routes',
    path: 'packages/extractors/routes',
    renderer: 'api',
    rendererPackage: 'api',
    parts: 'pending',
  })
  assert.deepEqual(byId.get('actions/jobs/entities:trigger').data, {
    signature: 'trigger / triggers · summary: false',
    extractor: 'jobs',
    renderer: 'actions',
    collection: 'entities',
    kind: 'trigger',
    declared: 'noun',
    noun: {singular: 'trigger', plural: 'triggers'},
    summary: false,
    key: 'entities:trigger',
    source: 'packages/renderers/actions/src/declared-nouns.ts',
    observedIn: ['packages/extractors/jobs/tests/fixtures/ci.expected.json'],
  })
  assert.equal(byId.get('actions/jobs/relationships:triggers').data.signature, 'triggered job / triggered jobs · parent: job')
  assert.equal(byId.get('actions/jobs/relationships:triggers').data.parent, 'job')
  assert.equal(byId.get('actions/jobs/relationships:contains').data.declared, 'hidden')
  assert.equal(byId.get('actions/jobs/relationships:contains').data.signature, 'false (not drawn)')
  assert.equal(byId.get('actions/jobs/entities:job').label, 'entities:job')
  assert.deepEqual(byId.get('api').data, {
    signature: 'handles api · 0 declared nouns',
    name: 'api',
    path: 'packages/renderers/api',
    handles: ['api'],
    nouns: 0,
  })
  assert.equal(byId.get('actions').data.nouns, 5)
  // Each renderer holds the extractors it draws by default, and each extractor its kinds.
  assert.deepEqual(
    relationships.map(relationship => `${relationship.from} > ${relationship.to}`),
    [
      'actions > actions/jobs',
      'actions/jobs > actions/jobs/entities:job',
      'actions/jobs > actions/jobs/entities:step',
      'actions/jobs > actions/jobs/entities:trigger',
      'actions/jobs > actions/jobs/relationships:contains',
      'actions/jobs > actions/jobs/relationships:triggers',
      'api > api/routes',
    ],
  )
})

test('a built-in whose declared library holds its goldens takes its kinds from them, extractions only', () => {
  const library = 'packages/extractors/sdk-x/routes'
  const files = {
    ...catalog,
    '.built-ins/extractors/routes.yaml': `parts:\n  extractors/routes:\n    library: [${library}]\n`,
    [`${library}/src/test/resources/routes/fixtures/goldens/app.json`]: JSON.stringify({
      entities: [{id: 'a', kind: 'route'}],
      relationships: [],
    }),
    // A failure report is a golden too, but holds no kinds.
    [`${library}/src/test/resources/routes/fixtures/goldens/broken.json`]: JSON.stringify({failure: {summary: 'no'}}),
    // A golden of another built-in's library, or a fixture outside `goldens`, isn't this one's.
    'packages/extractors/sdk-x/other/src/test/resources/fixtures/goldens/other.json': JSON.stringify({
      entities: [{id: 'o', kind: 'other'}],
      relationships: [],
    }),
    [`${library}/src/test/resources/routes/fixtures/revisions/app.json`]: JSON.stringify({
      entities: [{id: 'x', kind: 'input'}],
      relationships: [],
    }),
  }
  const {entities} = extraction(builtIns(revision(files)))
  const routes = entities.find(entity => entity.id === 'api/routes')
  assert.deepEqual(routes.data.goldens, [`${library}/src/test/resources/routes/fixtures/goldens/app.json`])
  assert.deepEqual(routes.data.entityKinds, ['route'])
  assert.deepEqual(
    entities.filter(entity => entity.id.startsWith('api/routes/')).map(entity => entity.id),
    ['api/routes/entities:route'],
  )
})

test('a kind its renderer declares nothing for has no entry, and its extractor lists it', () => {
  const files = {
    ...catalog,
    'packages/renderers/actions/vite.config.ts': "rendererConfig({name: 'actions', title: 'Actions', handles: ['actions']})\n",
  }
  const {entities} = extraction(builtIns(revision(files)))
  const job = entities.find(entity => entity.id === 'actions/jobs/entities:job')
  assert.equal(job.data.declared, undefined)
  assert.equal(job.data.signature, 'no entry')
  assert.deepEqual(job.evidence, [{kind: 'source', source: 'packages/extractors/jobs/tests/fixtures/ci.expected.json'}])
  assert.match(entities.find(entity => entity.id === 'actions/jobs').data.signature, / · 5 without an entry · /u)
  assert.deepEqual(entities.find(entity => entity.id === 'actions/jobs').data.unnamed, [
    'entities:job',
    'entities:step',
    'entities:trigger',
    'relationships:contains',
    'relationships:triggers',
  ])
})
