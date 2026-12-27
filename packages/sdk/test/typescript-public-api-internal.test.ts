import assert from 'node:assert/strict'
import {realpathSync} from 'node:fs'
import test, {type TestContext} from 'node:test'
import {fileURLToPath} from 'node:url'
import {
  type Extraction,
  type ExtractorContext,
  extract as extractDefinition,
} from '@githubnext/projections-sdk/extractors/typescript-public-api'
import {extract, PACKAGE, scratch, writeFiles} from './typescript-public-api/package.ts'

// The repository's root, where the workspace installs `typescript`, as a project's checkout would.
const checkout = realpathSync(fileURLToPath(new URL('../../../', import.meta.url)))

const compilerOptions = {strict: true, module: 'nodenext', moduleResolution: 'nodenext', target: 'es2022', noEmit: true, skipLibCheck: true}

/** A tsconfig with the fixture's options, `stripInternal` set as given. */
function tsconfig(stripInternal: boolean): string {
  return JSON.stringify({compilerOptions: {...compilerOptions, stripInternal}, include: ['src']})
}

/** Each entity's ID after the package and subpath. */
function ids(extraction: Extraction): Set<string> {
  const prefix = `ts-api:${encodeURIComponent(PACKAGE)}:.:`
  return new Set(extraction.entities.map(entity => entity.id.slice(prefix.length)))
}

/** Each entity's `contract.printed`, by its ID after the package and subpath. */
function printedTexts(extraction: Extraction): Map<string, unknown> {
  const prefix = `ts-api:${encodeURIComponent(PACKAGE)}:.:`
  return new Map(
    extraction.entities.map(entity => {
      const contract = entity.data?.contract
      const facts = typeof contract === 'object' && contract !== null && !Array.isArray(contract) ? contract : {}
      return [entity.id.slice(prefix.length), facts.printed]
    }),
  )
}

const options = `export interface ResolveOptions {
  root: string
  /** @internal */
  externalize?: boolean
  // @internal
  idOnly?: boolean
}
`

const api = `${options}
/** @internal */
export function resolveInternal(): void {}

/** @internal */
export const hidden = 1, alsoHidden = 2

export class Plugin {
  constructor(
    /** @internal */
    public readonly id: string,
    public readonly name: string,
  ) {}
  /** @internal */
  cache = new Map<string, string>()
  /** @internal */
  load(id: string): void
  /** @internal */
  load(id: string, force: boolean): void
  load(id: string, force?: boolean): void {}
  /** @internal */
  run(): void
  run(force: boolean): void
  run(force?: boolean): void {}
}

/** @internal */
export interface Merged { hidden: string }
export interface Merged { shown: string }

export type Literal = {
  /** @internal */
  kept: string
}

export type { Declared } from './declared.js'
export * as other from './other.js'

/** @internal */
export const { destructured, alsoDestructured } = { destructured: 1, alsoDestructured: 2 }

export interface Callable {
  /** @internal */
  (x: string): void
  /** @internal */
  new (x: string): Callable
  /** @internal */
  [key: string]: unknown
  shown: string
}

export class Ctor {
  /** @internal */
  constructor(x: string) {}
}
`

const declared = `export interface Declared {
  /** @internal */
  kept: string
}
`

const other = 'export const value = 1\n'

const internalIds = [
  'destructured',
  'alsoDestructured',
  'Callable:call',
  'Callable:construct',
  'Callable:index:string',
  'Ctor:constructor',
  'ResolveOptions:instance:externalize',
  'ResolveOptions:instance:idOnly',
  'resolveInternal',
  'hidden',
  'alsoHidden',
  'Plugin:instance:id',
  'Plugin:instance:cache',
  'Plugin:instance:load',
  'Merged:instance:hidden',
]

const publishedIds = [
  'ResolveOptions',
  'ResolveOptions:instance:root',
  'Plugin',
  'Plugin:instance:name',
  'Plugin:instance:run',
  'Merged',
  'Merged:instance:shown',
  'Literal',
  'Declared',
  'Declared:instance:kept',
  'other',
  'Callable',
  'Callable:instance:shown',
  'Ctor',
]

/** The package's API extracted under a tsconfig with `stripInternal` as given. */
async function extracted(t: TestContext, stripInternal: boolean): Promise<Set<string>> {
  const files = {'tsconfig.json': tsconfig(stripInternal), 'src/index.ts': api, 'src/declared.d.ts': declared, 'src/other.ts': other}
  return ids(await extract(t, files, {printed: false}))
}

test('under stripInternal, what the compiler leaves out of its declaration files is no part of the API', async t => {
  const found = await extracted(t, true)
  for (const id of internalIds) assert.ok(!found.has(id), `${id} is left out`)
  // An overload kept beside an @internal one, a type literal's member and a declaration file's are emitted, so stay.
  for (const id of publishedIds) assert.ok(found.has(id), `${id} is kept`)
})

test('without stripInternal, @internal declarations are the API, as the compiler emits them', async t => {
  const found = await extracted(t, false)
  for (const id of [...internalIds, ...publishedIds]) assert.ok(found.has(id), `${id} is kept`)
})

test('under stripInternal, removing an @internal member changes neither the API nor its printed text', async t => {
  const files = (source: string) => ({'tsconfig.json': tsconfig(true), 'src/index.ts': source})
  const before = await extract(t, files(options))
  const after = await extract(t, files('export interface ResolveOptions {\n  root: string\n}\n'))
  assert.deepEqual([...ids(before)].toSorted(), ['ResolveOptions', 'ResolveOptions:instance:root'])
  assert.deepEqual(printedTexts(before), printedTexts(after))
  assert.equal(printedTexts(before).get('ResolveOptions'), 'export interface ResolveOptions {\n}')
})

const facts = `export class Branded {
  /** @internal */
  private brand = 1
  /** @internal */
  private static registry = 1
  shown = 1
}

export class Partly {
  /** @internal */
  private hidden = 1
  private kept = 1
  /** @internal */
  private static hiddenStatic = 1
  private static keptStatic = 1
}

export enum Level {
  Low = 0,
  /** @internal */
  Secret = 1,
  High = 2,
}

export enum Quoted {
  /** @internal */
  "a: b" = 1,
  shown = 2,
}

export enum Hidden {
  /** @internal */
  Only = 'only',
}

export class Hashed {
  /** @internal */
  #secret = 1
}

export namespace Types {
  export interface Shown { a: string }
  /** @internal */
  export interface Hidden { b: string }
}
`

/** Each entity's data, by its ID after the package and subpath. */
async function dataOf(t: TestContext, stripInternal: boolean): Promise<Map<string, Record<string, unknown>>> {
  const prefix = `ts-api:${encodeURIComponent(PACKAGE)}:.:`
  const extraction = await extract(t, {'tsconfig.json': tsconfig(stripInternal), 'src/index.ts': facts}, {printed: false})
  return new Map(extraction.entities.map(entity => [entity.id.slice(prefix.length), (entity.data ?? {}) as Record<string, unknown>]))
}

/** An entity's `contract.native`, or none. */
function native(data: Record<string, unknown> | undefined): unknown {
  const contract = data?.contract
  return typeof contract === 'object' && contract !== null ? Reflect.get(contract, 'native') : undefined
}

test('under stripInternal, a kept declaration is described as its declaration file is', async t => {
  const stripped = await dataOf(t, true)
  // An @internal private member isn't emitted, so it doesn't make the class nominal; a #private field always is.
  assert.equal(native(stripped.get('Branded')), undefined)
  assert.deepEqual(native(stripped.get('Hashed')), {nominalBrand: true, privateMembers: ['#private']})
  // Its declaration file lists only the private members it keeps.
  assert.deepEqual(native(stripped.get('Partly')), {
    nominalBrand: true,
    privateMembers: ['kept'],
    staticNominalBrand: true,
    staticPrivateMembers: ['keptStatic'],
  })
  assert.equal(stripped.get('Types')?.signature, 'namespace Types { interface Shown { a: string } }')
  assert.equal(stripped.get('Level')?.signature, 'enum Level { Low = 0, High = 2 }')
  assert.doesNotMatch(JSON.stringify(stripped.get('Level')?.contract), /Secret/u)
  assert.equal(stripped.get('Hidden')?.signature, 'enum Hidden {}')
  assert.doesNotMatch(JSON.stringify(stripped.get('Quoted')), /a: b/u)
  assert.match(JSON.stringify(stripped.get('Hidden')?.contract), /"text":"\{\}"/u)
  const kept = await dataOf(t, false)
  assert.deepEqual(native(kept.get('Branded')), {
    nominalBrand: true,
    privateMembers: ['brand'],
    staticNominalBrand: true,
    staticPrivateMembers: ['registry'],
  })
  assert.deepEqual(native(kept.get('Partly')), {
    nominalBrand: true,
    privateMembers: ['hidden', 'kept'],
    staticNominalBrand: true,
    staticPrivateMembers: ['hiddenStatic', 'keptStatic'],
  })
  assert.match(String(kept.get('Types')?.signature), /interface Hidden/u)
  assert.equal(kept.get('Level')?.signature, 'enum Level { Low = 0, Secret = 1, High = 2 }')
})

const reexports = `import { local } from './reached.js'
/** @internal */
export { local }
/** @internal */
export { named } from './reached.js'
/** @internal */
export * as space from './reached.js'
/** @internal */
export * from './starred.js'
export * from './both.js'
/** @internal */
export * from './both.js'
export { kept } from './reached.js'
export namespace Inner {
  export const value = 6
}
/** @internal */
export import aliased = Inner.value
`

test('under stripInternal, what only an @internal export statement exports is no part of the API', async t => {
  const files = (stripInternal: boolean) => ({
    'tsconfig.json': tsconfig(stripInternal),
    'src/index.ts': reexports,
    'src/reached.ts': 'export const local = 1\nexport const named = 2\nexport const kept = 3\n',
    'src/starred.ts': 'export const starred = 4\n',
    'src/both.ts': 'export const both = 5\n',
  })
  const stripped = ids(await extract(t, files(true), {printed: false}))
  assert.deepEqual([...stripped].toSorted(), ['Inner', 'both', 'kept'])
  const kept = ids(await extract(t, files(false), {printed: false}))
  assert.deepEqual([...kept].toSorted(), ['Inner', 'aliased', 'both', 'kept', 'local', 'named', 'space', 'starred'])
})

/** `files` written to a scratch checkout and extracted as the built-in reads the definition's `inputs`. */
async function extractRead(t: TestContext, files: Record<string, string>, inputs: Record<string, string>): Promise<Extraction> {
  const root = scratch(t, 'read-')
  writeFiles(root, files)
  const definition = {id: 'api', extractor: 'typescript-public-api', renderer: 'api', inputs}
  const context: ExtractorContext = {
    extractor: 'typescript-public-api',
    files: Object.keys(files),
    toolchain: {checkout},
    input: {
      protocolVersion: 0,
      projection: {id: 'api', definition},
      repository: {root, mode: 'materialized', revision: {kind: 'commit', commit: 'fixture', ref: 'HEAD', dirty: false}},
      capabilities: {trusted: false, network: false},
    },
  }
  return extractDefinition(context)
}

/** Two composite projects: B, built with `stripInternal`, re-exports what A, built without it, emits. */
const referenced = {
  'packages/a/package.json': JSON.stringify({name: '@fixture/a', type: 'module', exports: {'.': './src/index.ts'}}),
  'packages/a/tsconfig.json': JSON.stringify({
    compilerOptions: {...compilerOptions, noEmit: false, composite: true, rootDir: 'src', outDir: 'dist', stripInternal: false},
    include: ['src'],
  }),
  'packages/a/src/index.ts': 'export const pubA = 1\n/** @internal */\nexport function helperA(): string {\n  return ""\n}\n',
  'packages/b/package.json': JSON.stringify({name: '@fixture/b', type: 'module', exports: {'.': './src/index.ts'}}),
  'packages/b/tsconfig.json': JSON.stringify({
    compilerOptions: {
      ...compilerOptions,
      noEmit: false,
      composite: true,
      rootDir: 'src',
      outDir: 'dist',
      stripInternal: true,
      paths: {'@fixture/a': ['../a/src/index.ts']},
    },
    references: [{path: '../a'}],
    include: ['src'],
  }),
  'packages/b/src/index.ts': 'export { pubA, helperA } from "@fixture/a"\nexport const pubB = 2\n',
}

test("a re-export of another project's declaration is stripped by that project's stripInternal, not the reader's", async t => {
  const extraction = await extractRead(t, referenced, {tsconfig: 'packages/b/tsconfig.json'})
  const names = extraction.entities.map(entity => entity.label).toSorted()
  assert.deepEqual(names, ['helperA', 'pubA', 'pubB'])
})

test('an export an @internal root re-export leaves out is reported by the public subpath that still exports it', async t => {
  const files = {
    'tsconfig.json': tsconfig(true),
    'src/foo.ts': 'export interface Foo { x: string }\n',
    'src/index.ts': 'export const rootPub = 1\n/** @internal */\nexport { type Foo } from "./foo.js"\n',
  }
  const extraction = await extract(t, files, {printed: false, entrypoints: {'.': 'src/index.ts', './*': 'src/*.ts'}})
  const found = extraction.entities.map(entity => entity.id.slice(`ts-api:${encodeURIComponent(PACKAGE)}:`.length)).toSorted()
  assert.deepEqual(found, ['.%2Ffoo:Foo', '.%2Ffoo:Foo:instance:x', '.:rootPub'])
})

test('under stripInternal, an @internal export default of a local is left out', async t => {
  const source = 'const local = 1\n/** @internal */\nexport default local\nexport const kept = 2\n'
  const stripped = await extract(t, {'tsconfig.json': tsconfig(true), 'src/index.ts': source}, {printed: false})
  assert.deepEqual([...ids(stripped)].toSorted(), ['kept'])
})

test('a format condition that stays public keeps the export another condition marks @internal', async t => {
  const files = {
    'package.json': JSON.stringify({name: PACKAGE, type: 'module', exports: {'.': {import: './src/esm.ts', require: './src/cjs.ts'}}}),
    'tsconfig.json': tsconfig(true),
    'src/esm.ts': 'export const value: string = ""\n',
    'src/cjs.ts': 'const value: string = ""\n/** @internal */\nexport { value }\n',
  }
  const found = await extractRead(t, files, {})
  assert.deepEqual(
    found.entities.map(entity => entity.label),
    ['value'],
  )
})
