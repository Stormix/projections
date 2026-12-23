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

for (const annotated of [true, false]) {
  test(`compound statics have their own printed text with ${annotated ? 'annotated' : 'inferred'} intersection types`, async t => {
    const annotation = annotated ? ': (typeof Impl & {readonly Actions: typeof Action; Link?: typeof Action})' : ''
    const extraction = await extract(t, {
      'src/index.ts': `
        function Impl(props: {title: string}): string {return props.title}
        function Action(href: string): string {return href}
        const Container${annotation} = Object.assign(Impl, {Actions: Action, Link: Action});
        export {Container as Widget};
      `,
    })
    const printed = texts(extraction)
    assert.equal(printed.get('Widget:static:Actions'), `${annotated ? 'readonly ' : ''}Actions: typeof Action;`)
    assert.equal(printed.get('Widget:static:Link'), `Link${annotated ? '?' : ''}: typeof Action;`)
    const container = printed.get('Widget')
    assert.ok(typeof container === 'string')
    assert.doesNotMatch(container, /\b(?:Actions|Link)\??:/u)
    assert.match(container, /typeof Impl/u)
    assert.doesNotMatch(JSON.stringify(extraction.metadata?.limitations ?? []), /no \x60contract.printed\x60/u)
    const baseline = await extract(t, {
      'src/index.ts': `
        function Impl(props: {title: string}): string {return props.title}
        const Container${annotated ? ': typeof Impl' : ''} = Object.assign(Impl, {});
        export {Container as Widget};
      `,
    })
    assert.equal(container, texts(baseline).get('Widget'), 'a static is not reported twice, on its own and on its container')
  })
}

for (const name of ['variable', 'call']) {
  test(`a named compound static ${name} does not collide with unnamed companion keys`, async t => {
    const variant = async (actions: string) =>
      texts(
        await extract(t, {
          'src/index.ts': `export declare const Widget: { (): void; ${name}: number; Actions: ${actions} };`,
        }),
      )
    const before = await variant('string')
    const after = await variant('boolean')
    assert.equal(before.get(`Widget:static:${name}`), `${name}: number;`)
    assert.equal(after.get(`Widget:static:${name}`), before.get(`Widget:static:${name}`))
    assert.equal(before.get('Widget:static:Actions'), 'Actions: string;')
    assert.equal(after.get('Widget:static:Actions'), 'Actions: boolean;')
    const container = before.get('Widget')
    assert.ok(typeof container === 'string')
    assert.doesNotMatch(container, /\b(?:variable|call|Actions):/u)
    assert.equal(after.get('Widget'), container)
  })
}

test('stripping compound statics preserves pre-existing empty-object intersection constraints', async t => {
  const extractVariant = async (statics: boolean) => {
    const additional = statics ? ' & {Actions: typeof Action}' : ''
    return texts(
      await extract(t, {
        'src/index.ts': `
          function Impl(): string {return ""}
          function Action(): string {return ""}
          const Container: typeof Impl & {}${additional} = Object.assign(Impl, {Actions: Action});
          export {Container as Widget};
        `,
      }),
    )
  }
  const before = await extractVariant(false)
  const after = await extractVariant(true)
  assert.equal(after.get('Widget'), before.get('Widget'))
  const container = after.get('Widget')
  assert.ok(typeof container === 'string')
  assert.match(container, /typeof Impl & \{\}/u)
})

test('branded companion values retain whole-value printed text outside their container', async t => {
  const extraction = await extract(t, {
    'src/index.ts': 'export interface Token {}\nexport declare const Token: string & {readonly brand: "x"};',
  })
  const printed = texts(extraction)
  const value = printed.get('Token:value')
  assert.ok(typeof value === 'string')
  assert.match(value, /^const Token: string & \{/u)
  assert.match(value, /readonly brand: "x";/u)
  const container = printed.get('Token')
  assert.ok(typeof container === 'string')
  assert.match(container, /interface Token/u)
  assert.doesNotMatch(container, /const Token/u)
  assert.doesNotMatch(JSON.stringify(extraction.metadata?.limitations ?? []), /no \x60contract.printed\x60/u)
})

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
  // The merged value's statics are members of their own, with their own text, which their container's leaves out.
  assert.equal(before.get('Companion'), 'export interface Companion {\n}\nexport declare const Companion: {};')
  assert.equal(before.get('Companion:static:create'), 'create(host: string): Companion;')
  assert.equal(after.get('Companion'), 'export interface Companion {\n}')
  assert.equal(after.get('Companion:value'), 'const Companion: {};')
  assert.equal(after.get('Companion:static:create'), undefined)
  // TypeScript's own emit names the class's T `T_1` inside the method, so which T is returned shows.
  assert.equal(before.get('Outer:instance:shadow'), 'shadow<T>(inner: T): {\n    inner: T;\n    outer: T_1;\n};')
  assert.equal(after.get('Outer:instance:shadow'), 'shadow<T>(inner: T): {\n    inner: T;\n    outer: T;\n};')
  assert.equal(before.get('run'), 'export declare function run(x: number): string;\nexport declare namespace run { }')
  assert.equal(before.get('run:static:version'), 'const version = 1;')
  assert.equal(after.get('run'), before.get('run'))
  assert.equal(after.get('run:static:version'), undefined)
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
  // Exported as a value, the merged value is drawn as a member, which has its text.
  assert.equal(textOf(runtime, 'X:value'), 'const X = 1;')
  assert.equal(textOf(runtime, 'Y:value'), 'const Y = 1;')
  assert.equal(typeOnly.get('X:value'), undefined)
  assert.equal(typeOnly.get('Y:value'), undefined)
  assert.doesNotMatch(textOf(typeOnly, 'X'), /declare const X/u)
  assert.doesNotMatch(textOf(typeOnly, 'Y'), /declare const Y/u)
  assert.match(textOf(typeOnly, 'X'), /export interface X/u)
  assert.match(textOf(typeOnly, 'Y'), /export type Y/u)
})

test("the statics of a value merged into an interface or type alias have their own text, as a class's do", async t => {
  const merged = `export interface Shape { a: string }
export const Shape = { make(): Shape { return { a: '' } }, size: 1 };
export type Alias = { b: number };
export function Alias(): Alias { return { b: 1 } }
export namespace Alias { export const v = 1; export function helper(): void {} }
export type Ctor = { d: string };
export declare const Ctor: { new (): Ctor; (x: number): string; other: number };
export interface Callable { (a: string): number }
export const Callable = (y: string) => 1;
export interface Version { major: number }
export const Version = 5;
`
  const printed = texts(await extract(t, {'src/merged.ts': merged, 'src/index.ts': 'export * from "./merged.js";\n'}))
  assert.equal(printed.get('Shape'), 'export * from "<module>";\nexport interface Shape {\n}\nexport declare const Shape: {};')
  assert.equal(printed.get('Shape:static:make'), 'make(): Shape;')
  assert.equal(printed.get('Shape:static:size'), 'size: number;')
  assert.equal(
    printed.get('Alias'),
    'export * from "<module>";\nexport type Alias = {\n    b: number;\n};\nexport declare namespace Alias { }',
  )
  assert.equal(printed.get('Alias:static-call'), 'function Alias(): Alias;')
  assert.equal(printed.get('Alias:static:v'), 'const v = 1;')
  assert.equal(printed.get('Alias:static:helper'), 'function helper(): void;')
  assert.equal(printed.get('Ctor'), 'export * from "<module>";\nexport type Ctor = {\n    d: string;\n};\nexport declare const Ctor: {};')
  assert.equal(printed.get('Ctor:constructor'), 'new (): Ctor;')
  assert.equal(printed.get('Ctor:static-call'), '(x: number): string;')
  assert.equal(printed.get('Ctor:static:other'), 'other: number;')
  // The value's call is its own, not the interface's.
  assert.equal(printed.get('Callable:call'), '(a: string): number;')
  assert.equal(printed.get('Callable:static-call'), 'const Callable: (y: string) => number;')
  assert.equal(printed.get('Version'), 'export * from "<module>";\nexport interface Version {\n}')
  assert.equal(printed.get('Version:value'), 'const Version = 5;')
})

test('a type exported only as a type leaves the values of its merged namespace out of printed text', async t => {
  const merged = `export interface Settings { a: string }
export namespace Settings { export const v = 1; export type Key = string; export class Entry { static create(): Entry { return new Entry() } id = 1 } }
export type Mode = 'on' | 'off';
export namespace Mode { export const on = 'on'; export function parse(text: string): Mode { return text === 'on' ? 'on' : 'off' } }
export class Widget { size = 1 }
export namespace Widget { export const version = 1 }
`
  const printed = texts(await extract(t, {'src/merged.ts': merged, 'src/index.ts': 'export type * from "./merged.js";\n'}))
  assert.equal(
    printed.get('Settings'),
    'export type * from "<module>";\nexport interface Settings {\n}\nexport declare namespace Settings {\n    type Key = string;\n    class Entry {\n        id: number;\n    }\n}',
  )
  assert.equal(printed.get('Mode'), `export type * from "<module>";\nexport type Mode = 'off' | 'on';`)
  assert.equal(printed.get('Widget'), 'export type * from "<module>";\nexport declare class Widget {\n}')
})

test("a merged value's static and the type's instance member of the same name each print their own declaration", async t => {
  const merged = `export interface Shape { make(): string }
export const Shape = { make(): number { return 1 } };
export interface Factory { make(): string }
export declare const Factory: FactoryConstructor;
interface FactoryConstructor { make(): Factory }
`
  const printed = texts(await extract(t, {'src/merged.ts': merged, 'src/index.ts': 'export * from "./merged.js";\n'}))
  assert.equal(printed.get('Shape:instance:make'), 'make(): string;')
  assert.equal(printed.get('Shape:static:make'), 'make(): number;')
  // A static typed by another interface is that interface's member, not the export's own.
  assert.equal(printed.get('Factory:instance:make'), 'make(): string;')
  assert.equal(printed.get('Factory:static:make'), 'make(): Factory;')
})
