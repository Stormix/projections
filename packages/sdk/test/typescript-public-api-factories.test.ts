import assert from 'node:assert/strict'
import {realpathSync} from 'node:fs'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {
  analyze,
  build,
  declarations,
  type Definition,
  defaults,
  entries,
  exportsStage,
  type ExtractorContext,
  extract,
  members,
  type Options,
  options,
  stripInternal,
  TYPESCRIPT_PUBLIC_API,
  withOptions,
} from '@githubnext/projections-sdk/extractors/typescript-public-api'

const fixture = fileURLToPath(new URL('fixtures/ledger/', import.meta.url))
// The repository's root, where the workspace installs `typescript`, as a project's checkout would.
const checkout = realpathSync(fileURLToPath(new URL('../../../', import.meta.url)))
const files = ['package.json', 'tsconfig.json', 'src/index.ts', 'src/ledger.ts', 'src/accounts.ts', 'src/generated/client.ts']

/** A definition's inputs. */
type Inputs = NonNullable<Definition['inputs']>

const definition = (inputs: Inputs): Definition => ({id: 'api', extractor: 'typescript-public-api', renderer: 'api', inputs})

const context = (inputs: Inputs): ExtractorContext => ({
  extractor: 'typescript-public-api',
  files,
  toolchain: {checkout},
  input: {
    protocolVersion: 0,
    projection: {id: 'api', definition: definition(inputs)},
    repository: {root: fixture, mode: 'materialized', revision: {kind: 'commit', commit: 'fixture', ref: 'HEAD', dirty: false}},
    capabilities: {trusted: false, network: false},
  },
})

/** The inputs that give `given`. */
const inputsOf = (given: Options): Inputs =>
  Object.fromEntries(Object.entries(given).flatMap(([name, value]) => (value === undefined ? [] : [[name, value] as const])))

/** What `body` throws, as its message, or that it throws nothing. */
const thrown = async (body: () => unknown): Promise<string> => {
  let message = 'nothing thrown'
  try {
    await body()
  } catch (error) {
    message = error instanceof Error ? error.message : String(error)
  }
  return message
}

test('each stage is made by its factory, and the default composition is made of them', () => {
  const names = [
    TYPESCRIPT_PUBLIC_API.ENTRIES,
    TYPESCRIPT_PUBLIC_API.EXPORTS,
    TYPESCRIPT_PUBLIC_API.DECLARATIONS,
    TYPESCRIPT_PUBLIC_API.MEMBERS,
    TYPESCRIPT_PUBLIC_API.STRIP_INTERNAL,
  ]
  assert.deepEqual(
    [entries(), exportsStage(), declarations(), members(), stripInternal()].map(stage => stage.name),
    names,
  )
  assert.deepEqual(
    defaults(options(definition({}))).stages.map(stage => stage.name),
    names,
  )
})

test("options reads the definition's inputs as it writes them", () => {
  assert.deepEqual(options(definition({other: 1})), {})
  const inputs = {tsconfig: 'tsconfig.json', entrypoints: {'.': 'src/index.ts'}}
  assert.deepEqual(options(definition({...inputs, other: 1})), inputs)
})

test('analyze reads options given by hand as the project reader reads the inputs, rejecting what they reject', async () => {
  const invalid: Options[] = [
    {tsconfig: 3},
    {tsconfig: ''},
    {tsconfigs: []},
    {tsconfigs: ['']},
    {tsconfig: 'tsconfig.json', tsconfigs: ['tsconfig.json']},
    {entrypoints: 3},
    {entrypoints: ['']},
  ]
  for (const given of invalid) {
    const input = await thrown(() => analyze(context(inputsOf(given))))
    assert.equal(await thrown(() => analyze(context({}), given)), input, JSON.stringify(given))
  }
})

test('analyze reads the entry points its options name, as the definition naming them does', async () => {
  const entrypoints = {'.': 'src/ledger.ts'}
  const named = await build(await analyze(context({}), {entrypoints}), defaults())
  const declared = await extract(context({entrypoints}), defaults)
  assert.deepEqual(named, declared)
  assert.notDeepEqual(named, await extract(context({}), defaults))
})

test("withOptions gives the request the options name, and the definition's own options give it as it is", () => {
  const given = context({tsconfig: 'tsconfig.json', other: 1})
  assert.equal(withOptions(given, options(given.input.projection.definition)), given)
  assert.deepEqual(withOptions(given, {entrypoints: ['src/index.ts']}).input.projection.definition.inputs, {
    other: 1,
    entrypoints: ['src/index.ts'],
  })
})
