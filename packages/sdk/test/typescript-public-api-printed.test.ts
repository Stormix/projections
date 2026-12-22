import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import type {ApiStage, Extraction, Json} from '@githubnext/projections-sdk/extractors/typescript-public-api'
import {extract, PACKAGE} from './typescript-public-api/package.ts'

/** Each entity's `contract.printed`, by the part of its ID after the package and subpath. */
function texts(extraction: Extraction): Map<string, Json | undefined> {
  const prefix = `ts-api:${encodeURIComponent(PACKAGE)}:.:`
  return new Map(
    extraction.entities.map(entity => {
      const contract = entity.data?.contract
      const facts = typeof contract === 'object' && contract !== null && !Array.isArray(contract) ? contract : {}
      return [entity.id.slice(prefix.length), facts.printed]
    }),
  )
}

const impl = `export class Widget {
  static readonly version = 1;
  constructor(public readonly name: string) {}
  resize(width: number): void;
  resize(width: number, height: number): void;
  resize(width: number, height?: number): void {}
}
`

test('a type-only re-export changes the printed declaration, which the other facts miss', async t => {
  const before = texts(await extract(t, {'src/impl.ts': impl, 'src/index.ts': 'export { Widget } from "./impl.js";\n'}))
  const after = texts(await extract(t, {'src/impl.ts': impl, 'src/index.ts': 'export type { Widget } from "./impl.js";\n'}))
  // A container's text leaves out its members drawn as entities of their own, which have theirs.
  assert.equal(before.get('Widget'), 'export { Widget } from "<module>";\nexport declare class Widget {\n}')
  assert.equal(before.get('Widget:instance:resize'), 'resize(width: number): void;\nresize(width: number, height: number): void;')
  assert.equal(before.get('Widget:instance:name'), 'readonly name: string;')
  assert.equal(before.get('Widget:static:version'), 'static readonly version = 1;')
  assert.equal(before.get('Widget:constructor'), 'constructor(name: string);')
  // Exported as a type only, the class has no constructor or statics: its text leaves them out, drawn or not.
  assert.equal(after.get('Widget'), 'export type { Widget } from "<module>";\nexport declare class Widget {\n}')
  assert.equal(after.get('Widget:instance:resize'), before.get('Widget:instance:resize'))
  assert.equal(after.get('Widget:instance:name'), before.get('Widget:instance:name'))
})

// As an extractor that doesn't draw a type-only class's runtime members would: they're no entities of their own.
const runtimeUndrawn: ApiStage = {
  name: 'test/runtime-undrawn',
  run(context) {
    for (const member of context.analysis.members()) {
      if (/:(?:constructor|static:[^:]+)$/u.test(member.entity.id)) context.analysis.remove(member.entity.id)
    }
  },
}

test("a class exported only as a type leaves its constructor and statics out of its text, though they aren't drawn", async t => {
  const widget = async (index: string) =>
    texts(await extract(t, {'src/impl.ts': impl, 'src/index.ts': index}, {stage: runtimeUndrawn})).get('Widget')
  const empty = 'export declare class Widget {\n}'
  assert.equal(await widget('export type { Widget } from "./impl.js";\n'), `export type { Widget } from "<module>";\n${empty}`)
  assert.equal(await widget('export { type Widget } from "./impl.js";\n'), `export { type Widget } from "<module>";\n${empty}`)
  assert.equal(
    await widget('import type { Widget } from "./impl.js";\nexport { Widget };\n'),
    `export { Widget };\nimport type { Widget } from "<module>";\n${empty}`,
  )
  const defaulted = texts(
    await extract(
      t,
      {'src/impl.ts': impl, 'src/index.ts': 'import type { Widget } from "./impl.js";\nexport default Widget;\n'},
      {stage: runtimeUndrawn},
    ),
  )
  assert.equal(defaulted.get('default'), `export default Widget;\nimport type { Widget } from "<module>";\n${empty}`)
  // Exported as a value, a class's undrawn constructor and statics are its API, and its text keeps them.
  const runtime = 'export declare class Widget {\n    constructor(name: string);\n    static readonly version = 1;\n}'
  assert.equal(await widget('export { Widget } from "./impl.js";\n'), `export { Widget } from "<module>";\n${runtime}`)
  // A value star makes the class a value, whichever star comes first.
  for (const index of [
    'export type * from "./impl.js";\nexport * from "./impl.js";\n',
    'export * from "./impl.js";\nexport type * from "./impl.js";\n',
  ]) {
    assert.equal(await widget(index), `export * from "<module>";\n${runtime}`)
  }
})

test('a class exported only as a type compares by where it is declared only for its instance members', async t => {
  const token = 'export class Token {\n  private static marker = 1;\n  value = 1;\n}\n'
  const printedAt = async (file: string, index: string) => texts(await extract(t, {[file]: token, 'src/index.ts': index})).get('Token')
  // Its private static isn't exported, so the class is structural and moving it isn't a change.
  const typeOnly = 'export type { Token } from "<module>";\nexport declare class Token {\n}'
  assert.equal(await printedAt('src/token.ts', 'export type { Token } from "./token.js";\n'), typeOnly)
  assert.equal(await printedAt('src/other.ts', 'export type { Token } from "./other.js";\n'), typeOnly)
  assert.equal(
    await printedAt('src/other.ts', 'export { Token } from "./other.js";\n'),
    'export { Token } from "src/other.ts";\nexport declare class Token {\n    private static marker;\n}',
  )
  // A private constructor's parameter property is an instance member, so it still pins the module.
  const badge = 'export class Badge {\n  private constructor(private brand: string) {}\n}\n'
  const badgeAt = async (file: string) =>
    texts(await extract(t, {[file]: badge, 'src/index.ts': `export type { Badge } from "./${path.basename(file, '.ts')}.js";\n`})).get(
      'Badge',
    )
  assert.equal(
    await badgeAt('src/token.ts'),
    'export type { Badge } from "src/token.ts";\nexport declare class Badge {\n    private brand;\n}',
  )
  assert.equal(
    await badgeAt('src/other.ts'),
    'export type { Badge } from "src/other.ts";\nexport declare class Badge {\n    private brand;\n}',
  )
})

test("a merged declaration's value side and a rebound type parameter change the printed declarations", async t => {
  const source = (companion: string, outer: string, namespace: string) => `export interface Companion { host: string }
export const Companion = ${companion};
export function run(x: number): string { return String(x) }
export namespace run { ${namespace} }
export class Outer<T> {
  readonly outerVal: T
  constructor(outerVal: T) { this.outerVal = outerVal }
  shadow<T>(inner: T) { return { outer: ${outer}, inner } }
}
`
  const before = texts(
    await extract(t, {
      'src/index.ts': source('{ create(host: string): Companion { return { host } } }', 'this.outerVal', 'export const version = 1'),
    }),
  )
  const after = texts(await extract(t, {'src/index.ts': source('{}', 'inner', '')}))
  assert.equal(
    before.get('Companion'),
    'export interface Companion {\n}\nexport declare const Companion: {\n    create(host: string): Companion;\n};',
  )
  assert.equal(after.get('Companion'), 'export interface Companion {\n}\nexport declare const Companion: {};')
  // TypeScript's own emit names the class's T `T_1` inside the method, so which T is returned shows.
  assert.equal(before.get('Outer:instance:shadow'), 'shadow<T>(inner: T): {\n    inner: T;\n    outer: T_1;\n};')
  assert.equal(after.get('Outer:instance:shadow'), 'shadow<T>(inner: T): {\n    inner: T;\n    outer: T;\n};')
  assert.equal(
    before.get('run'),
    'export declare function run(x: number): string;\nexport declare namespace run {\n    const version = 1;\n}',
  )
  assert.equal(after.get('run'), 'export declare function run(x: number): string;\nexport declare namespace run { }')
})

test("formatting, comments, member and union order and a file moved between the package's modules print the same", async t => {
  const before = await extract(t, {
    'src/impl.ts': `/** A widget. */\n${impl}`,
    'src/index.ts': 'export { Widget } from "./impl.js";\nexport type Status = "open" | "closed";\n',
  })
  const after = await extract(t, {
    'src/widgets/widget.ts': `export class Widget {
  resize(width: number): void
  resize(width: number, height: number): void
  resize(width: number, height?: number): void {}
  constructor(public readonly name: string) {}
  // Moved.
  static readonly version = 1
}
`,
    'src/index.ts':
      '// Moved to its own module.\nexport { Widget } from "./widgets/widget.js";\n\nexport type Status = "closed" | "open";\n',
  })
  assert.deepEqual(texts(after), texts(before))
  assert.ok([...texts(after).values()].every(text => typeof text === 'string'))
})

test('a class with private members keeps the module declaring it, so moving it shows', async t => {
  const nominal = 'export class Token {\n  #value = 1;\n}\n'
  const before = texts(await extract(t, {'src/token.ts': nominal, 'src/index.ts': 'export { Token } from "./token.js";\n'}))
  const after = texts(await extract(t, {'src/other.ts': nominal, 'src/index.ts': 'export { Token } from "./other.js";\n'}))
  assert.equal(before.get('Token'), 'export { Token } from "src/token.ts";\nexport declare class Token {\n    #private;\n}')
  assert.equal(after.get('Token'), 'export { Token } from "src/other.ts";\nexport declare class Token {\n    #private;\n}')
})

test('the built-in leaves the stage out until readers know the fact', async t => {
  const extraction = await extract(t, {'src/impl.ts': impl, 'src/index.ts': 'export { Widget } from "./impl.js";\n'}, {printed: false})
  assert.ok([...texts(extraction).values()].every(text => text === undefined))
})

test('a merged interface or type alias exported only as a type leaves its value declarations out of printed text', async t => {
  const merged = ['export interface X { a: string }', 'export const X = 1;', 'export type Y = { a: string };', 'export const Y = 1;'].join(
    '\n',
  )
  const runtime = texts(await extract(t, {'src/merged.ts': merged, 'src/index.ts': 'export { X, Y } from "./merged.js";\n'}))
  const typeOnly = texts(await extract(t, {'src/merged.ts': merged, 'src/index.ts': 'export type { X, Y } from "./merged.js";\n'}))
  const textOf = (map: Map<string, unknown>, key: string): string => {
    const value = map.get(key)
    if (typeof value !== 'string') assert.fail(`expected printed text for ${key}`)
    return value
  }
  assert.match(textOf(runtime, 'X'), /declare const X = 1/u)
  assert.match(textOf(runtime, 'Y'), /declare const Y = 1/u)
  assert.doesNotMatch(textOf(typeOnly, 'X'), /declare const X/u)
  assert.doesNotMatch(textOf(typeOnly, 'Y'), /declare const Y/u)
  assert.match(textOf(typeOnly, 'X'), /export interface X/u)
  assert.match(textOf(typeOnly, 'Y'), /export type Y/u)
})
