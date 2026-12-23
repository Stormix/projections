import assert from 'node:assert/strict'
import path from 'node:path'
import test, {type TestContext} from 'node:test'
import ts from 'typescript'
import type {ApiStage, Extraction, Json} from '@githubnext/projections-sdk/extractors/typescript-public-api'
import {extract, extractAt, PACKAGE, scratch, writeFiles, writePackage} from './typescript-public-api/package.ts'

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

/** `Option`'s printed text, and a consumer's errors, with `src/merged.ts` as `source` re-exported only as a type. */
async function typeOnlyOption(t: TestContext, source: string): Promise<{text: Json | undefined; errors: string[]}> {
  const root = scratch(t, 'widgets-')
  const files = writePackage(root, {'src/merged.ts': source, 'src/index.ts': 'export type * from "./merged.js";\n'})
  writeFiles(root, {'consumer/use.ts': 'import type { Option } from "../src/index.js";\nexport const x: Option.K = 1;\n'})
  const options = {strict: true, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, noEmit: true}
  const program = ts.createProgram([path.join(root, 'consumer/use.ts')], options)
  const errors = ts.getPreEmitDiagnostics(program).map(diagnostic => `TS${diagnostic.code}`)
  return {text: texts(await extractAt(root, files)).get('Option'), errors}
}

test('a type exported only as a type keeps the values its types name, so a change to their type shows', async t => {
  const direct = (k: string) =>
    `export interface Option {}\nexport namespace Option { export const k = ${k}; export type K = typeof k; export const unused = 1 }\n`
  // The same value reached through an alias: the name is followed through the binding to the value.
  const aliased = (k: string) =>
    `export interface Option {}\nexport namespace Option {\n  export namespace Inner { export const k = ${k}; }\n  export import A = Inner;\n  export type K = typeof A.k;\n}\n`
  for (const source of [direct, aliased]) {
    const [one, two] = await Promise.all(['1', '2'].map(k => typeOnlyOption(t, source(k))))
    if (!one || !two) assert.fail('expected two extractions')
    // A consumer of `Option.K` breaks, so the text changes too.
    assert.deepEqual([one.errors, two.errors], [[], ['TS2322']])
    assert.notEqual(two.text, one.text)
  }
  // `K` is `typeof k`, so `k`'s declaration stays, as emit prints it; `unused`, which no type names, is left out.
  assert.equal(
    (await typeOnlyOption(t, direct('1'))).text,
    'export type * from "<module>";\nexport interface Option {\n}\nexport declare namespace Option {\n    const k = 1;\n    type K = typeof k;\n}',
  )
  assert.equal(
    (await typeOnlyOption(t, aliased('1'))).text,
    'export type * from "<module>";\nexport interface Option {\n}\nexport declare namespace Option {\n    namespace Inner {\n        const k = 1;\n    }\n    export import A = Inner;\n    type K = typeof A.k;\n}',
  )
})

test('a type-only export finds the values its types name by scope, and keeps only those', async t => {
  const merged = `export interface Option { k: typeof Option.top }
export namespace Option {
  export const top = 1;
  export const a: typeof b = 2; export const b = 2;
  export type A = typeof a;
  export namespace Inner { export const deep = 'x'; export const skip = 1 }
  export type D = typeof Inner.deep;
  export class Entry { static create(): Entry { return new Entry() } static other = 1; id = 1 }
  export type C = ReturnType<typeof Entry.create>;
  export function parse(x: string): number { return 1 }
  export type P = ReturnType<typeof parse>;
  export const key: unique symbol = Symbol();
  export interface Keyed { [key]: string }
}
export interface Top { v: typeof Top }
export const Top = 3;
export class Table { static s = 1; static t = 1; x: typeof Table.s = 1 }
`
  const printed = texts(await extract(t, {'src/merged.ts': merged, 'src/index.ts': 'export type * from "./merged.js";\n'}))
  // A drawn member's type names a value too (`Option.top`), and a kept value's type names another (`a`'s `b`).
  assert.equal(
    printed.get('Option'),
    [
      'export type * from "<module>";',
      'export interface Option {',
      '}',
      'export declare namespace Option {',
      '    const top = 1;',
      '    const a: typeof b;',
      '    const b = 2;',
      '    type A = typeof a;',
      '    namespace Inner {',
      '        const deep = "x";',
      '    }',
      '    type D = typeof Inner.deep;',
      '    class Entry {',
      '        static create(): Entry;',
      '        id: number;',
      '    }',
      '    type C = ReturnType<typeof Entry.create>;',
      '    function parse(x: string): number;',
      '    type P = ReturnType<typeof parse>;',
      '    const key: unique symbol;',
      '    interface Keyed {',
      '        [key]: string;',
      '    }',
      '}',
    ].join('\n'),
  )
  assert.equal(printed.get('Top'), 'export type * from "<module>";\nexport interface Top {\n}\nexport declare const Top = 3;')
  assert.equal(printed.get('Table'), 'export type * from "<module>";\nexport declare class Table {\n    static s: number;\n}')
})

/** A type-only export's case: a kept type depending on a value the export drops, in two revisions differing only in it. */
interface Dependent {
  readonly name: string
  /** The export whose text depends on the value; `Option` by default. */
  readonly entity?: string
  readonly source: (value: string) => string
  readonly values: readonly [string, string]
}

const inOption = (body: string) => `export interface Option {}\nexport namespace Option { ${body} }\n`

const dependents: readonly Dependent[] = [
  {name: 'typeof k', source: v => inOption(`export const k = ${v}; export type K = typeof k;`), values: ['1', '2']},
  {
    name: 'keyof typeof obj',
    source: v => inOption(`export const obj = ${v}; export type K = keyof typeof obj;`),
    values: ['{a: 1}', '{b: 1}'],
  },
  {
    name: '(typeof arr)[number]',
    source: v => inOption(`export const arr = ${v} as const; export type E = (typeof arr)[number];`),
    values: ['[1, 2]', '[1, 3]'],
  },
  {
    name: 'typeof ns.inner.k',
    source: v => inOption(`export namespace ns { export namespace inner { export const k = ${v} } } export type K = typeof ns.inner.k;`),
    values: ['1', '2'],
  },
  {
    name: 'Box<typeof k>',
    source: v => inOption(`export const k = ${v}; export interface Box<T> { value: T } export type G = Box<typeof k>;`),
    values: ['1', '2'],
  },
  {
    name: 'a conditional type over typeof obj',
    source: v => inOption(`export const obj = ${v}; export type C = typeof obj extends {a: number} ? 'number' : 'other';`),
    values: ['{a: 1}', "{a: 'x'}"],
  },
  {
    name: 'a mapped type over typeof obj',
    source: v => inOption(`export const obj = ${v}; export type M = {[P in keyof typeof obj]: boolean};`),
    values: ['{a: 1}', '{b: 1}'],
  },
  {
    name: 'a computed member name',
    source: v => inOption(`export const key = ${v}; export interface Keyed { [key]: string }`),
    values: ["'a'", "'b'"],
  },
  {
    name: 'an alias to a namespace, named whole',
    source: v => inOption(`export namespace Inner { export const k = ${v} } export import A = Inner; export type K = (typeof A)['k'];`),
    values: ['1', '2'],
  },
  {
    name: 'typeof import() of its own module',
    source: v => inOption(`export const k = ${v}; export type K = typeof import('./merged.js').Option.k;`),
    values: ['1', '2'],
  },
  {
    name: 'typeof import() of its own module, by a renamed export',
    entity: 'PublicOption',
    source: v =>
      `interface Option {}\nnamespace Option { export const k = ${v}; export type K = typeof import('./merged.js').PublicOption.k; }\nexport { Option as PublicOption };\n`,
    values: ['1', '2'],
  },
  {
    name: 'typeof import() of its own module, by its default export',
    source: v => `${inOption(`export const k = ${v}; export type K = typeof import('./merged.js').default.k;`)}export default Option;\n`,
    values: ['1', '2'],
  },
  {
    name: 'a named import of its own module',
    source: v => `import type {Option as O} from './merged.js';\n${inOption(`export const k = ${v}; export type K = typeof O.k;`)}`,
    values: ['1', '2'],
  },
  {
    name: 'a namespace import of its own module',
    source: v => `import type * as M from './merged.js';\n${inOption(`export const k = ${v}; export type K = typeof M.Option.k;`)}`,
    values: ['1', '2'],
  },
  {
    name: 'a static with a literal computed name',
    source: v => inOption(`export class C { static readonly ['k'] = ${v} } export type K = typeof C.k;`),
    values: ['1', '2'],
  },
  {
    name: "a name a sibling block's private binding shadows only there",
    source: v =>
      `export interface Option {}\nexport namespace Option { export const k = ${v}; export namespace Inner { export type K = typeof k } }\nexport namespace Option { export namespace Inner { const k = 9; export type J = typeof k } }\n`,
    values: ['1', '2'],
  },
  {
    name: 'one declarator of several, through typeof import()',
    entity: 'Top',
    source: v => `export interface Top { value: typeof import('./merged.js').Top }\nexport const Top = ${v}, other = 0;\n`,
    values: ['1', '2'],
  },
  {
    name: 'a static named by a constant',
    source: v => inOption(`export const key = 'k'; export class C { static readonly [key] = ${v} } export type K = typeof C.k;`),
    values: ['1', '2'],
  },
  {
    name: 'a variable a kept class extends',
    source: v => inOption(`export declare const Base: new () => {k: ${v}}; export class Entry extends Base {}`),
    values: ['1', '2'],
  },
  {
    name: 'a computed method name its own parameter shares',
    source: v => inOption(`export const key = ${v}; export interface Keyed { [key](key: string): void }`),
    values: ["'a'", "'b'"],
  },
  {
    name: "a kept value's type naming another",
    source: v => inOption(`export const b = ${v}; export const a: typeof b = b; export type A = typeof a;`),
    values: ['1', '2'],
  },
  {
    name: 'a static the class inherits',
    source: v =>
      inOption(`export class Base { static readonly k = ${v} } export class Derived extends Base {} export type K = typeof Derived.k;`),
    values: ['1', '2'],
  },
  {
    name: 'a class named whole, with the class it extends',
    source: v => inOption(`export class Root { static readonly r = ${v} } export class Leaf extends Root {} export type L = typeof Leaf;`),
    values: ['1', '2'],
  },
  {
    name: 'a nested namespace merged across declarations',
    source: v =>
      `export interface Option {}\nexport namespace Option { export namespace Inner { export const k = ${v} } }\nexport namespace Option { export namespace Inner { export type K = typeof k } }\n`,
    values: ['1', '2'],
  },
  {
    name: "the interface's own member",
    source: v => `export interface Option { k: typeof Option.k }\nexport namespace Option { export const k = ${v} }\n`,
    values: ['1', '2'],
  },
]

/** Whether an extraction draws a runtime value of an export's: a static, its call, constructor or `value`. */
function drawsValue(extraction: Extraction, entity: string): boolean {
  const value = /^[^:]+:(?:static[:-]|constructor$|value$)/u
  return [...texts(extraction).keys()].some(id => id.startsWith(`${entity}:`) && value.test(id))
}

test('a kept type depending on a value a type-only export drops changes with the value, which stays unexported', async t => {
  const barrel = (index: string) => async (source: string) => extract(t, {'src/merged.ts': source, 'src/index.ts': index})
  const typeOnly = barrel('export type * from "./merged.js";\n')
  for (const {name, entity = 'Option', source, values} of dependents) {
    await t.test(name, async () => {
      const [before, after] = await Promise.all(values.map(value => typeOnly(source(value))))
      if (!before || !after) assert.fail('expected two extractions')
      assert.notEqual(texts(after).get(entity), texts(before).get(entity))
      assert.ok(!drawsValue(before, entity) && !drawsValue(after, entity), `the type-only barrel exports no value of ${entity}`)
    })
  }
  // Exported as a value, the same namespace is drawn as statics, which is what the check above would see.
  const [first] = dependents
  if (!first) assert.fail('expected a case')
  assert.ok(drawsValue(await barrel('export * from "./merged.js";\n')(first.source(first.values[0])), 'Option'))
  // A name a signature's parameter binds isn't the namespace's value, which no type names and stays out.
  const shadowed = (v: string) => inOption(`export const x = ${v}; export interface Fn { f(x: string): typeof x }`)
  const [one, two] = await Promise.all(['1', '2'].map(value => typeOnly(shadowed(value))))
  if (!one || !two) assert.fail('expected two extractions')
  assert.equal(texts(two).get('Option'), texts(one).get('Option'))
  const text = texts(one).get('Option')
  assert.ok(typeof text === 'string' && !text.includes('const x'), 'the unnamed value stays out')
})

test('a call signature and a static named call, construct or constructor each print their own declaration', async t => {
  const source = (call: string) => `export interface Companion { readonly id: string }
export declare const Companion: { (): Companion; new (): Companion; call: ${call}; construct: boolean; constructor: symbol };
`
  const printed = async (call: string) =>
    texts(await extract(t, {'src/impl.ts': source(call), 'src/index.ts': 'export * from "./impl.js";\n'}))
  const before = await printed('string')
  assert.equal(before.get('Companion:static-call'), '(): Companion;')
  assert.equal(before.get('Companion:static:call'), 'call: string;')
  assert.equal(before.get('Companion:constructor'), 'new (): Companion;')
  assert.equal(before.get('Companion:static:construct'), 'construct: boolean;')
  assert.equal(before.get('Companion:static:constructor'), 'constructor: symbol;')
  // Changing only the property changes only the property's text.
  const after = await printed('number')
  assert.equal(after.get('Companion:static:call'), 'call: number;')
  for (const id of ['Companion', 'Companion:static-call', 'Companion:constructor']) assert.equal(after.get(id), before.get(id))
  // A class's static index signature isn't its instance one, which is drawn: it stays in the class's text.
  const table = texts(
    await extract(t, {
      'src/impl.ts': 'export declare class Table { [k: string]: unknown; static [k: string]: unknown }\n',
      'src/index.ts': 'export * from "./impl.js";\n',
    }),
  )
  assert.equal(table.get('Table:index:string'), '[k: string]: unknown;')
  assert.equal(table.get('Table'), 'export * from "<module>";\nexport declare class Table {\n    static [k: string]: unknown;\n}')
})

test('a member with a literal computed name is drawn by that name, with its own text', async t => {
  const printed = texts(
    await extract(t, {
      'src/impl.ts': 'export class C { static readonly ["k"] = 1; ["m"](): void {} [1] = 2; [Symbol.iterator](): void {} }\n',
      'src/index.ts': 'export * from "./impl.js";\n',
    }),
  )
  // `["k"]` names the member `k`, as the compiler does; `[Symbol.iterator]` isn't drawn and stays in its class's text.
  assert.equal(printed.get('C:static:k'), 'static readonly ["k"] = 1;')
  assert.equal(printed.get('C:instance:m'), '["m"](): void;')
  assert.equal(printed.get('C:instance:1'), '[1]: number;')
  assert.equal(printed.get('C'), 'export * from "<module>";\nexport declare class C {\n    [Symbol.iterator](): void;\n}')
})
