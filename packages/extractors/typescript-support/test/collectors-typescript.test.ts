import assert from 'node:assert/strict'
import {mkdir, readFile, rm, symlink, writeFile} from 'node:fs/promises'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {test, type TestContext} from 'node:test'
import {pinApiOutput} from './api-output.ts'
import {
  type HelperFailure,
  collectTypeScript,
  installToolchain,
  type HelperContext,
  canonicalize,
  compareExtractions,
  modifiedLabels,
} from './support.ts'
import type {WorkerExtractorId} from '../src/ids.js'
import type {Entity, Extraction, Json} from '../src/types.js'

pinApiOutput('collectors-typescript')
type Repository = HelperContext['input']['repository']
/** A fixture's invocation, its repository on disk at `root`. */
type Fixture = HelperContext & {input: HelperContext['input'] & {repository: Repository & {root: string}}}
const fixtureDirectory = path.resolve('test/fixtures/typescript')
const api = await readFile(path.join(fixtureDirectory, 'api.txt'), 'utf8')
async function fixture(
  t: TestContext,
  files: Record<string, string>,
  collector: WorkerExtractorId,
  inputs: Record<string, Json> = {},
): Promise<Fixture> {
  const root = path.join(fixtureDirectory, `.run-${randomUUID()}`)
  await mkdir(root, {recursive: true})
  t.after(() => rm(root, {recursive: true, force: true}))
  const all = {'package.json': JSON.stringify({name: '@example/app', types: './index.ts'}), ...files}
  for (const [file, text] of Object.entries(all)) {
    await mkdir(path.dirname(path.join(root, file)), {recursive: true})
    await writeFile(path.join(root, file), text)
  }
  return {
    extractor: collector,
    files: Object.keys(all),
    input: {
      protocolVersion: 0,
      projection: {id: 'test', definition: {id: 'test', extractor: collector, renderer: 'graph', inputs}},
      repository: {root, mode: 'materialized', revision: {kind: 'working-tree', ref: 'WORKTREE', commit: 'fixture', dirty: false}},
      capabilities: {trusted: false, network: false},
    },
  }
}
/** An entity's `data[name]`, which the extractor writes as a string. */
function stringData(entity: Entity | undefined, name: string): string {
  const value = entity?.data?.[name]
  assert.ok(typeof value === 'string', `Expected a string ${name}`)
  return value
}
test('public API resolves barrel aliases, overloads, classes, methods, generics and internal return shapes', async t => {
  const context = await fixture(
    t,
    {
      'index.ts': `export { Service, Box, Wrapped, choose as select, result } from './implementation.js';`,
      'implementation.ts': api,
    },
    'typescript-public-api',
  )
  const state = await collectTypeScript(context)
  assert.equal(state.schema, 'api/v0')
  assert.match(
    stringData(
      state.entities.find(node => node.label === 'select'),
      'signature',
    ),
    /select\(input: string\): string; select\(input: number\): number/u,
  )
  assert.match(
    stringData(
      state.entities.find(node => node.label === 'Box'),
      'signature',
    ),
    /<T extends string = string>/u,
  )
  assert.match(
    stringData(
      state.entities.find(node => node.label === 'result'),
      'signature',
    ),
    /count: number; name: string/u,
  )
  assert.match(
    stringData(
      state.entities.find(node => node.label === 'run'),
      'signature',
    ),
    /run\(input: number\): number/u,
  )
  assert.ok(!state.entities.some(node => node.label === 'secret'))
  assert.ok(state.entities.every(node => typeof node.data?.signature === 'string'))
  assert.ok(state.entities.every(node => !!node.evidence?.[0]?.source && !path.isAbsolute(node.evidence[0].source)))
  assert.ok(!(await canonicalize(state)).includes(context.input.repository.root))
})
for (const annotated of [true, false]) {
  test(`compound callable exports expose ${annotated ? 'annotated' : 'inferred'} static members through aliases`, async t => {
    const source = (members: boolean, parameter = 'string') => {
      const publicType = members ? 'typeof Impl & { readonly Actions: typeof Action; Link?: typeof Action }' : 'typeof Impl'
      const annotation = annotated ? `: ${publicType}` : ''
      const properties = [...(members ? ['Actions: Action', 'Link: Action'] : []), ...(annotated ? ['Hidden: Action'] : [])]
      return `
        function Impl(props: { title: string }): string { return props.title }
        function Action(href: ${parameter}): string { return String(href) }
        const Container${annotation} = Object.assign(Impl, {${properties.join(', ')}});
        export { Container as Widget };
      `
    }
    const extract = async (members: boolean, parameter = 'string') =>
      collectTypeScript(
        await fixture(
          t,
          {'index.ts': 'export { Widget } from "./component.js";', 'component.ts': source(members, parameter)},
          'typescript-public-api',
        ),
      )
    const before = await extract(false)
    const after = await extract(true)
    const widget = after.entities.find(entity => entity.label === 'Widget')
    assert.ok(widget)
    assert.equal(stringData(widget, 'signature'), 'Widget(props: { title: string }): string')
    assert.deepEqual(
      after.entities
        .filter(entity => entity.kind === 'member')
        .map(entity => entity.id)
        .toSorted(),
      [`${widget.id}:static:Actions`, `${widget.id}:static:Link`],
    )
    for (const name of ['Actions', 'Link']) {
      assert.ok(
        after.relationships.some(edge => edge.kind === 'contains' && edge.from === widget.id && edge.to === `${widget.id}:static:${name}`),
      )
    }
    const actions = after.entities.find(entity => entity.label === 'Actions')
    const link = after.entities.find(entity => entity.label === 'Link')
    assert.ok(actions && link)
    assert.match(stringData(actions, 'signature'), /Actions: \(href: string\) => string/u)
    if (annotated) {
      assert.match(stringData(actions, 'signature'), /readonly Actions/u)
      assert.match(stringData(link, 'signature'), /Link\?/u)
    }
    const added = await compareExtractions(before, after)
    assert.equal(added.changed, true)
    assert.deepEqual(
      added.changes
        .filter(change => change.collection === 'entities' && change.status === 'added')
        .map(change => change.id)
        .toSorted(),
      [`${widget.id}:static:Actions`, `${widget.id}:static:Link`],
    )
    const changed = await extract(true, 'number')
    assert.deepEqual(modifiedLabels(await compareExtractions(after, changed), changed), new Set(['Actions', 'Link']))
    const removed = await compareExtractions(after, before)
    assert.deepEqual(
      removed.changes
        .filter(change => change.collection === 'entities' && change.status === 'removed')
        .map(change => change.id)
        .toSorted(),
      [`${widget.id}:static:Actions`, `${widget.id}:static:Link`],
    )
    const typeOnly = await collectTypeScript(
      await fixture(
        t,
        {'index.ts': 'export type { Widget } from "./component.js";', 'component.ts': source(true)},
        'typescript-public-api',
      ),
    )
    assert.equal(typeOnly.entities.find(entity => entity.label === 'Widget')?.kind, 'type')
    assert.ok(!typeOnly.entities.some(entity => entity.kind === 'member'))
  })
}
test('callable literal construct and index signatures are collected without a named property', async t => {
  const extract = async (tag: boolean, construct: string | undefined, index: string | undefined) => {
    const members = [
      '(): void;',
      ...(tag ? ['tag: string;'] : []),
      ...(construct ? [`new (): {id: ${construct}};`] : []),
      ...(index ? [`[key: string]: ${index};`] : []),
    ]
    return collectTypeScript(
      await fixture(t, {'index.ts': `export declare const Widget: { ${members.join(' ')} };`}, 'typescript-public-api'),
    )
  }
  for (const tag of [false, true]) {
    const before = await extract(tag, '1', 'string')
    const widget = before.entities.find(entity => entity.label === 'Widget')
    assert.ok(widget)
    for (const suffix of [':construct', ':index:string']) {
      const id = `${widget.id}${suffix}`
      assert.ok(
        before.entities.some(entity => entity.id === id),
        `${suffix} with tag=${tag}`,
      )
      assert.ok(before.relationships.some(edge => edge.kind === 'contains' && edge.from === widget.id && edge.to === id))
    }
    const constructorChange = await extract(tag, '2', 'string')
    assert.ok(modifiedLabels(await compareExtractions(before, constructorChange), constructorChange).has('construct'))
    const indexChange = await extract(tag, '1', 'string | number')
    assert.ok(modifiedLabels(await compareExtractions(before, indexChange), indexChange).has('[string]'))
  }
  for (const [construct, index, suffix] of [
    ['1', undefined, ':construct'],
    [undefined, 'string', ':index:string'],
  ] as const) {
    const state = await extract(false, construct, index)
    const widget = state.entities.find(entity => entity.label === 'Widget')
    assert.ok(widget && state.entities.some(entity => entity.id === `${widget.id}${suffix}`))
  }
})

test('callable exports omit library members while retaining source-authored compound properties and assigned statics', async t => {
  const extract = async (libraryProperty: string) =>
    collectTypeScript(
      await fixture(
        t,
        {
          'node_modules/component-library/package.json': JSON.stringify({name: 'component-library', types: './index.d.ts'}),
          'node_modules/component-library/index.d.ts': `
            export interface Context<T> {
              (props: { value: T }): string;
              readonly $$typeof: symbol;
              Consumer: ${libraryProperty};
              Provider: ${libraryProperty};
              displayName?: string;
            }
            export declare function createContext<T>(value: T): Context<T>;
            export interface Styled {
              (props: { id: string }): string;
              attrs: ${libraryProperty};
              withConfig: ${libraryProperty};
              styledComponentId: string;
            }
            export type Literal = ((props: { id: string }) => string) & {
              attrs: ${libraryProperty};
              [key: number]: ${libraryProperty};
              new (value: ${libraryProperty}): {value: ${libraryProperty}};
            };
          `,
          'index.ts': `
            import {createContext, type Styled, type Literal} from "component-library";
            export const ThemeContext = createContext("light");
            export declare const StyledComponent: Styled;
            export declare const LiteralComponent: Literal;
            export const Compound = Object.assign(LiteralComponent, {Actions(href: string): string {return href}});
            function Assigned(): string {return ""}
            Assigned.Item = (value: string): string => value;
            export {Assigned};
          `,
        },
        'typescript-public-api',
      ),
    )
  const before = await extract('string')
  assert.deepEqual(
    before.entities
      .filter(entity => entity.kind === 'member')
      .map(entity => entity.id)
      .toSorted(),
    ['ts-api:%40example%2Fapp:.:Assigned:static:Item', 'ts-api:%40example%2Fapp:.:Compound:static:Actions'],
  )
  assert.equal((await compareExtractions(before, await extract('number'))).changed, false)
})
test('moves, formatting, member/export reordering and implementation-only edits do not change API', async t => {
  const before = await fixture(t, {'index.ts': `export * from './old.js';`, 'old.ts': api}, 'typescript-public-api')
  const after = await fixture(
    t,
    {
      'index.ts': `// barrel\nexport {result, choose, Wrapped, Box, Service} from "./moved.js";`,
      'moved.ts': api
        // A private member's type and value aren't the API; its name is.
        .replace('private secret = 1;', 'private secret = "hidden";')
        .replace('interface Result { count: number; name: string }', 'interface Result {\n name: string;\n count: number\n}')
        .replace("return { count: 1, name: 'one' };", "return { name: 'changed body', count: 999 };")
        .replace('static version: number = 1;', 'static version: number = 20;')
        .replace(
          '  readonly value: T;\n  transform<U>(fn: (value: T) => U): U;',
          ' transform<U>(fn: (value: T) => U): U;\n readonly value:T;',
        ),
    },
    'typescript-public-api',
  )
  assert.equal((await compareExtractions(await collectTypeScript(before), await collectTypeScript(after))).changed, false)
})
test('unrelated code that changes the order the checker meets types in does not reorder printed types', async t => {
  // The checker orders a union by type IDs, and a resolved mapped type's properties by its keys' union: both follow
  // the order the checker first meets the types in. The conditional and mapped types are printed by the compiler.
  const source = (unrelated: string) => `${unrelated}
    export interface LoaderArgs { loader: true }
    export interface ActionArgs { action: true }
    type Data<T> = T extends (...args: infer Args) => unknown ? Args extends [LoaderArgs | ActionArgs] ? "client" : "server" : T;
    export declare function useData<T>(): Data<T>;
    export declare const state: { [K in "location" | "action"]: K extends "action" ? number | false | null : string } | null;`
  const before = await fixture(t, {'index.ts': source('')}, 'typescript-public-api')
  const after = await fixture(
    t,
    {'index.ts': source('declare function unrelated(args: ActionArgs, key: "action"): typeof unrelated;')},
    'typescript-public-api',
  )
  const left = await collectTypeScript(before)
  const right = await collectTypeScript(after)
  const signature = (extraction: Extraction, label: string): string =>
    stringData(
      extraction.entities.find(node => node.label === label),
      'signature',
    )
  assert.equal(
    signature(left, 'useData'),
    'useData<T>(): T extends (...args: infer Args) => unknown ? Args extends [ActionArgs | LoaderArgs] ? "client" : "server" : T',
  )
  assert.equal(signature(left, 'state'), 'state: null | { action: false | null | number; location: string; }')
  const data = (extraction: Extraction) => extraction.entities.map(({id, data: value}) => ({id, data: value}))
  assert.deepEqual(data(right), data(left))
  assert.equal((await compareExtractions(left, right)).changed, false)
})
test("a printed object type's properties are sorted, but its overloads and signatures keep their order", async t => {
  const literal = (members: string[]) => `
    type Shape<T> = T extends string ? { ${members.join('; ')} } : never;
    export declare function shape<T>(): Shape<T>;`
  const members = [
    'z: 1',
    'a: 2',
    'm(x: string): 1',
    'm(x: number): 2',
    '(x: string): 1',
    '(x: number): 2',
    'new (x: string): 3',
    'new (x: number): 4',
  ]
  /** The members with the one at `first` and the one after it swapped. */
  const swap = (values: string[], first: number): string[] => [
    ...values.slice(0, first),
    ...values.slice(first, first + 2).toReversed(),
    ...values.slice(first + 2),
  ]
  const extract = async (variant: string[]) =>
    stringData(
      (await collectTypeScript(await fixture(t, {'index.ts': literal(variant)}, 'typescript-public-api'))).entities.find(
        node => node.label === 'shape',
      ),
      'signature',
    )
  const original = await extract(members)
  assert.equal(
    original,
    'shape<T>(): T extends string ? { (x: string): 1; (x: number): 2; new (x: string): 3; new (x: number): 4; a: 2; m(x: string): 1; m(x: number): 2; z: 1; } : never',
  )
  assert.equal(await extract(swap(members, 0)), original, 'properties reordered')
  assert.notEqual(await extract(swap(members, 2)), original, 'method overloads swapped')
  assert.notEqual(await extract(swap(members, 4)), original, 'call signatures swapped')
  assert.notEqual(await extract(swap(members, 6)), original, 'construct signatures swapped')
})
test('signatures write members as their declarations do: `boolean`, function types and optionality', async t => {
  const source = `export interface Options {
      customPreview?: boolean;
      emulate?: () => Promise<number>;
      explicit?: string | undefined;
      unstable?: never;
      handler?(event: string): void;
      "kebab-key": number;
      either: (() => void) | string;
    }
    export declare function configure(options?: Options, retries?: number): void;
    export interface Sign { pdf: string; options: { level: number } }
    export function sign({ pdf, options: { level: depth = 1 } }: Sign, [first, , ...rest]: string[] = [], [, ]: number[] = []): number { return pdf.length + depth + first.length + rest.length }
    export type Loose = 'a' | (string & {});
    export interface Factory { "new"(): void }
    interface Box<T, U> { value?: T & U }
    export declare const box: Box<string | undefined, string | undefined>;
    export type Callbacks = [number, (() => number)?, ...(() => number)[]];
    export type Mixed = [boolean, ...(string | number)[]];`
  for (const compilerOptions of [{strict: true}, {strict: true, exactOptionalPropertyTypes: true}]) {
    const context = await fixture(
      t,
      {'index.ts': source, 'tsconfig.json': JSON.stringify({compilerOptions, include: ['index.ts']})},
      'typescript-public-api',
    )
    const state = await collectTypeScript(context)
    const signature = (label: string): string =>
      stringData(
        state.entities.find(node => node.label === label),
        'signature',
      )
    assert.equal(signature('customPreview'), 'customPreview?: boolean')
    // A member's ID is its parent's as it is, then its own parts: never its parent's encoded a second time.
    const options = state.entities.find(node => node.label === 'Options')
    assert.equal(state.entities.find(node => node.label === 'customPreview')?.id, `${options?.id}:instance:customPreview`)
    assert.ok(state.relationships.some(edge => edge.to === `${options?.id}:instance:customPreview` && edge.from === options?.id))
    assert.equal(signature('emulate'), 'emulate?: () => Promise<number>')
    assert.equal(signature('explicit'), 'explicit?: string | undefined', 'an `undefined` the declaration writes stays')
    assert.equal(signature('unstable'), 'unstable?: never', 'a member declared `never` stays `never`')
    assert.equal(signature('handler'), 'handler?(event: string): void')
    assert.equal(signature('kebab-key'), '"kebab-key": number')
    assert.equal(signature('either'), 'either: (() => void) | string')
    assert.equal(signature('configure'), 'configure(options?: Options, retries?: number): void')
    // A destructured parameter by its pattern, without its defaults, and an empty object type as code writes it.
    assert.equal(
      signature('sign'),
      'sign({ pdf, options: { level: depth } }: Sign, [first, , ...rest]?: Array<string>, [,]?: Array<number>): number',
    )
    assert.equal(signature('Loose'), 'type Loose = "a" | string & {}')
    assert.equal(signature('new'), '"new"(): void', 'a method named `new` is not a construct signature')
    assert.equal(signature('box'), 'box: { value?: string | undefined }', 'a generic type keeps its `undefined`')
    assert.equal(signature('Callbacks'), 'type Callbacks = [number, ((() => number) | undefined)?, ...(() => number)[]]')
    assert.equal(signature('Mixed'), 'type Mixed = [boolean, ...(number | string)[]]')
  }
})
test("a constant whose type is a literal states its value; any other variable doesn't", async t => {
  const context = await fixture(
    t,
    {
      'index.ts': [
        "export const VERSION = '1.2.3';",
        'export const RETRIES = 3;',
        'export let mutable = 1;',
        "export const options = {mode: 'fast'};",
      ].join('\n'),
    },
    'typescript-public-api',
  )
  const state = await collectTypeScript(context)
  const value = (label: string): Json | undefined => {
    const contract = state.entities.find(node => node.label === label)?.data?.contract
    return typeof contract === 'object' && contract !== null && !Array.isArray(contract) ? contract.value : undefined
  }
  assert.equal(value('VERSION'), '"1.2.3"')
  assert.equal(value('RETRIES'), '3')
  assert.equal(value('mutable'), undefined)
  assert.equal(value('options'), undefined)
})
test('an enum is written by its name wherever it is used, and by its values where it is declared', async t => {
  const source = (members: string) => `export enum AssetOrder { ${members} }
    export enum Level { Low, High }
    export enum Quoted { 'a-b' = 'a', B = 'b' }
    enum Hidden { One = 'one', Two = 'two' }
    export interface Options {
      order: AssetOrder;
      maybe?: AssetOrder;
      either: AssetOrder | null;
      both: AssetOrder | Level;
      one?: AssetOrder.Asc;
      partial: AssetOrder.Asc | null;
      quoted?: (typeof Quoted)['a-b'];
      hidden?: Hidden;
    }`
  const before = await collectTypeScript(await fixture(t, {'index.ts': source("Asc = 'asc', Desc = 'desc'")}, 'typescript-public-api'))
  const signature = (label: string): string =>
    stringData(
      before.entities.find(node => node.label === label),
      'signature',
    )
  assert.equal(signature('order'), 'order: AssetOrder')
  assert.equal(signature('maybe'), 'maybe?: AssetOrder')
  assert.equal(signature('either'), 'either: AssetOrder | null')
  assert.equal(signature('both'), 'both: AssetOrder | Level')
  assert.equal(signature('one'), 'one?: AssetOrder.Asc')
  assert.equal(signature('partial'), 'partial: AssetOrder.Asc | null')
  assert.equal(signature('quoted'), 'quoted?: (typeof Quoted)["a-b"]')
  // An exported enum is written as it is declared.
  assert.equal(signature('AssetOrder'), 'enum AssetOrder { Asc = "asc", Desc = "desc" }')
  assert.equal(signature('Quoted'), 'enum Quoted { "a-b" = "a", B = "b" }')
  // An unexported enum has no declaration of its own in the API: its values, where it is used, are its record.
  assert.equal(signature('hidden'), 'hidden?: "one" | "two"')
  // A member added to an exported enum changes the enum alone, never the declarations that use it.
  const after = await collectTypeScript(
    await fixture(t, {'index.ts': source("Asc = 'asc', Desc = 'desc', Random = 'random'")}, 'typescript-public-api'),
  )
  assert.deepEqual([...modifiedLabels(await compareExtractions(before, after), after)], ['AssetOrder'])
  // So does a second member added to an enum of one, whose type is its member's.
  const single = (members: string) => `export enum Only { ${members} }\nexport interface Uses { value?: Only; either: Only | null }`
  const one = await collectTypeScript(await fixture(t, {'index.ts': single("A = 'a'")}, 'typescript-public-api'))
  const two = await collectTypeScript(await fixture(t, {'index.ts': single("A = 'a', B = 'b'")}, 'typescript-public-api'))
  assert.equal(
    stringData(
      one.entities.find(node => node.label === 'value'),
      'signature',
    ),
    'value?: Only',
  )
  assert.equal(
    stringData(
      one.entities.find(node => node.label === 'either'),
      'signature',
    ),
    'either: Only | null',
  )
  assert.deepEqual([...modifiedLabels(await compareExtractions(one, two), two)], ['Only'])
})
test('an enum is written as its declaration is: keywords, members in source order and their values', async t => {
  const state = await collectTypeScript(
    await fixture(
      t,
      {
        'index.ts': `export enum ServerFeatureLevel { FeatureLevel = 1, Passkeys = 2, SyncPendingReset = 3, AlbumPinning = 4 }
          export const enum Direction { Up = 'up', Down = 'down' }
          export declare enum Ambient { Zero, One }
          export enum Computed { A = 1 << 2, B = A | 1, C = 'x'.length, D = -1 }
          export enum Merged { First }
          export enum Merged { Second = 2 }
          export enum Empty {}`,
      },
      'typescript-public-api',
    ),
  )
  const signature = (label: string): string =>
    stringData(
      state.entities.find(node => node.label === label),
      'signature',
    )
  // No reverse-map index signature: `enum` says numeric members map back to their names.
  assert.equal(
    signature('ServerFeatureLevel'),
    'enum ServerFeatureLevel { FeatureLevel = 1, Passkeys = 2, SyncPendingReset = 3, AlbumPinning = 4 }',
  )
  assert.equal(signature('Direction'), 'const enum Direction { Up = "up", Down = "down" }')
  // An ambient enum's members without initializers have no constant value: they read as the source writes them.
  assert.equal(signature('Ambient'), 'declare enum Ambient { Zero, One }')
  // Values as the compiler evaluates them; one that isn't constant has none, as in a declaration file.
  assert.equal(signature('Computed'), 'enum Computed { A = 4, B = 5, C, D = -1 }')
  assert.equal(signature('Merged'), 'enum Merged { First = 0, Second = 2 }')
  assert.equal(signature('Empty'), 'enum Empty {}')
})
test('an indexed access through a named type is written as it is, so a change at another key leaves its users alone', async t => {
  const source = (mqtt: string) => `interface Tcp { host: string }
    interface Mqtt { ${mqtt} }
    export interface ClientOptions { transport: 'mqtt' | 'tcp'; options?: Mqtt | Tcp }
    export declare class ClientProxy {
      protected getOptionsProp<Options extends ClientOptions['options']>(options: Options): Options;
      connect(options: ClientOptions['options']): void;
      maybe?: ClientOptions['options'] | null;
      current(): ClientOptions['options'];
      grouped?: (ClientOptions['options'] | null);
      either: ClientOptions['transport'] | (() => void);
      hidden(): Hidden['value'];
    }
    type Hidden = { value: string } | { value: number };
    export interface Box<T> { value: T[] }
    export declare class Base<T> { boxed(): Box<T>['value'] }
    export declare class Child extends Base<string> {}`
  const before = await collectTypeScript(await fixture(t, {'index.ts': source('url: string')}, 'typescript-public-api'))
  const signature = (label: string): string =>
    stringData(
      before.entities.find(node => node.label === label),
      'signature',
    )
  assert.equal(signature('getOptionsProp'), 'protected getOptionsProp<Options extends ClientOptions["options"]>(options: Options): Options')
  assert.equal(signature('connect'), 'connect(options: ClientOptions["options"]): void')
  assert.equal(signature('maybe'), 'maybe?: ClientOptions["options"] | null')
  assert.equal(signature('current'), 'current(): ClientOptions["options"]')
  // Parenthesized, beside a function type, through an unexported type, and inherited from an instantiated generic.
  assert.equal(signature('grouped'), 'grouped?: ClientOptions["options"] | null')
  assert.equal(signature('either'), 'either: (() => void) | ClientOptions["transport"]')
  assert.equal(signature('hidden'), 'hidden(): number | string')
  const boxed = before.entities.filter(node => node.label === 'boxed').map(node => stringData(node, 'signature'))
  assert.ok(boxed.includes('boxed(): Array<string>') && !boxed.some(text => text.includes('Box<T>')), boxed.join(', '))
  // A reference in a contract is opaque: no primitive of what it resolves to.
  assert.deepEqual(before.entities.find(node => node.label === 'grouped')?.data?.contract, {
    declaration: 'property',
    term: 'property',
    visibility: 'public',
    optional: true,
    type: {text: 'ClientOptions["options"] | null', union: [{text: 'ClientOptions["options"]'}, {text: 'null', primitive: 'null'}]},
  })
  const after = await collectTypeScript(await fixture(t, {'index.ts': source('url: string; vhost?: string')}, 'typescript-public-api'))
  const modified = [...modifiedLabels(await compareExtractions(before, after), after)]
  assert.ok(!modified.some(label => ['getOptionsProp', 'connect', 'maybe', 'current'].includes(label ?? '')), modified.join(', '))
  assert.ok(modified.includes('options'), modified.join(', '))
})
test('a mapped member is written as its mapped type, not as the property it maps', async t => {
  // Reported by @joefeser on #1667: `opts` kept its original annotation whatever the mapped value was.
  const source = (value: string, kept: string) => `export interface ClientOptions { options: { timeout: number } }
    export interface Base { opts: ClientOptions["options"]; count: number }
    export type AllMapped = { [K in keyof Base]: ${value} };
    export interface ExtMapped extends AllMapped {}
    export interface Picked extends Pick<Base, "opts"> {}
    export type KeptMapped = { [K in keyof Base]: ${kept} };
    export interface ExtKept extends KeptMapped {}
    export interface Named { name: ${value} }
    export interface Labels { label: Named["name"] }
    export interface ExtLabels extends Pick<{ [K in keyof Labels]: string }, "label"> {}
    export interface A { opts: ClientOptions["options"] }
    export interface B { opts: ClientOptions["options"] }
    export type Both = A & B;
    export interface Combined extends Both {}
    export interface Paren extends Pick<{ [K in keyof Base]: Base[(K)] }, "opts"> {}
    export interface Loose extends Pick<{ [K in keyof Base]?: ${value} }, "opts"> {}
    export interface Ref extends Pick<{ [K in keyof Base]: ClientOptions["options"] }, "count"> {}
    export type Boxed<T> = { [K in keyof Base]: T };
    export interface ExtBoxed extends Pick<Boxed<ClientOptions["options"]>, "count"> {}
    export interface Maybe { opts?: ClientOptions["options"] }
    export interface Stripped extends Pick<{ [K in keyof Maybe]-?: ClientOptions["options"] | undefined }, "opts"> {}`
  const extract = async (value: string, kept: string) =>
    collectTypeScript(await fixture(t, {'index.ts': source(value, kept)}, 'typescript-public-api'))
  const member = (extraction: Extraction, id: string) => extraction.entities.find(node => node.id.endsWith(id))
  const typeText = (extraction: Extraction, id: string): Json | undefined => {
    const contract = member(extraction, id)?.data?.contract
    assert.ok(typeof contract === 'object' && contract !== null && !Array.isArray(contract), `a contract for ${id}`)
    const type = contract.type
    assert.ok(typeof type === 'object' && type !== null && !Array.isArray(type), `a contract type for ${id}`)
    return type.text
  }
  const before = await extract('string', 'Base[K]')
  const after = await extract('number', 'Base[K] | undefined')
  assert.equal(typeText(before, ':ExtMapped:instance:opts'), 'string')
  assert.equal(typeText(after, ':ExtMapped:instance:opts'), 'number')
  assert.equal(stringData(member(after, ':ExtMapped:instance:opts'), 'signature'), 'opts: number')
  assert.equal(typeText(after, ':ExtMapped:instance:count'), 'number')
  // A member a mapped type keeps as its property declares it (`Pick`, `Omit`, `Partial`) is still written as declared.
  assert.equal(typeText(after, ':Picked:instance:opts'), 'ClientOptions["options"]')
  // An `undefined` the mapped type adds to a required member is its own, not the property's.
  assert.equal(typeText(before, ':ExtKept:instance:opts'), 'ClientOptions["options"]')
  assert.equal(stringData(member(after, ':ExtKept:instance:opts'), 'signature'), 'opts: undefined | { timeout: number }')
  // An intersection's member whose declarations agree, and an index by the key in parentheses, are written as declared.
  assert.equal(typeText(after, ':Combined:instance:opts'), 'ClientOptions["options"]')
  assert.equal(typeText(after, ':Paren:instance:opts'), 'ClientOptions["options"]')
  // A mapped type's own optional member leaves out the `undefined` its optionality adds, as its template doesn't write it.
  assert.equal(stringData(member(after, ':Loose:instance:opts'), 'signature'), 'opts?: number')
  // A mapped type's own template is written as it is, unless it writes a type parameter or a modifier changes its type.
  assert.equal(typeText(after, ':Ref:instance:count'), 'ClientOptions["options"]')
  assert.equal(typeText(after, ':ExtBoxed:instance:count'), '{ timeout: number }')
  assert.equal(typeText(after, ':Stripped:instance:opts'), '{ timeout: number }')
  // A type the mapped type gives is its own, even one the property's type happens to be: `label` stays `string`.
  assert.equal(typeText(before, ':ExtLabels:instance:label'), 'string')
  assert.equal(typeText(after, ':ExtLabels:instance:label'), 'string')
  const modified = [...modifiedLabels(await compareExtractions(before, after), after)]
  assert.ok(modified.includes('opts') && modified.includes('count') && !modified.includes('label'), modified.join(', '))
  // With exact optional property types, an `undefined` a mapped type removes is the member's to lose, not optionality's.
  const exact = await collectTypeScript(
    await fixture(
      t,
      {
        'package.json': JSON.stringify({name: 'exact', types: './index.ts'}),
        'tsconfig.json': JSON.stringify({
          compilerOptions: {strict: true, exactOptionalPropertyTypes: true, types: []},
          include: ['index.ts'],
        }),
        'index.ts': `export interface ClientOptions { options: { timeout: number } }
          export interface Base { opts?: ClientOptions["options"] | undefined }
          export interface Defined extends Pick<{ [K in keyof Base]: Exclude<Base[K], undefined> }, "opts"> {}
          export interface Kept extends Partial<Base> {}
          export interface Present { req: ClientOptions["options"] }
          export interface Widened extends Pick<{ [K in keyof Present]?: string | undefined }, "req"> {}`,
      },
      'typescript-public-api',
    ),
  )
  assert.equal(stringData(member(exact, ':Defined:instance:opts'), 'signature'), 'opts?: { timeout: number }')
  assert.equal(stringData(member(exact, ':Kept:instance:opts'), 'signature'), 'opts?: ClientOptions["options"] | undefined')
  assert.equal(stringData(member(exact, ':Widened:instance:req'), 'signature'), 'req?: string | undefined')
})
test('a mapped member keeps a name TypeScript is told to ignore only while the mapped type keeps its type', async t => {
  const source = [
    '// @ts-ignore `first-addon` may not be installed',
    'import type {First} from "first-addon";',
    '// @ts-ignore `second-addon` may not be installed',
    'import type {Second} from "second-addon";',
    'export interface Base {',
    '  opts: First;',
    '  maybe?: First;',
    '  either: First | undefined;',
    '  // @ts-ignore `Gone` is declared by an add-on',
    '  gone: Gone | undefined;',
    '}',
    'export interface Other { opts: Second; maybe?: Second; either: Second | undefined; gone: Second | undefined }',
    'export interface Kept extends Partial<Base> {}',
    'export interface Chained extends Pick<Partial<Base>, "opts" | "gone"> {}',
    'export interface Swapped extends Pick<{ [K in keyof Base]: Second }, "opts" | "maybe"> {}',
    'export interface Widened extends Pick<{ [K in keyof Base]: Second | undefined }, "either" | "gone"> {}',
    'export interface Indexed extends Pick<{ [K in keyof Base]: Other[K] }, "opts" | "either"> {}',
    'export interface Resolved { opts: string; maybe?: string }',
    'export interface ToSecond extends Pick<{ [K in keyof Resolved]: Second }, "opts" | "maybe"> {}',
    'export type Wrap<T> = { [K in keyof Resolved]: T };',
    'export interface ExtWrap extends Pick<Wrap<Second>, "opts"> {}',
    'export interface Also { opts: First; maybe?: Second }',
    'export type Merged = Partial<Base> & Partial<Also>;',
    'export interface Combined extends Pick<Merged, "opts" | "maybe"> {}',
  ].join('\n')
  const extraction = await collectTypeScript(await fixture(t, {'index.ts': source}, 'typescript-public-api'))
  const signatures = (name: string): string[] =>
    extraction.entities.filter(node => node.id.includes(`:${name}:instance:`)).map(node => stringData(node, 'signature'))
  // Through `Partial` and `Pick`, alone or chained, each member's type is its property's, written by its name.
  assert.deepEqual(signatures('Kept').toSorted(), [
    'either?: First | undefined',
    'gone?: Gone | undefined',
    'maybe?: First',
    'opts?: First',
  ])
  assert.deepEqual(signatures('Chained').toSorted(), ['gone?: Gone | undefined', 'opts?: First'])
  // The checker's error type stands for every reference that didn't resolve: a mapped type's `Second`, or another type's
  // property it indexes, is not the property's `First` or `Gone`, alone, with `undefined` or through a `Pick`.
  // A mapped type's own template names what it writes, judged where it writes it, over a property that resolves too.
  assert.deepEqual(signatures('Swapped').toSorted(), ['maybe?: Second', 'opts: Second'])
  assert.deepEqual(signatures('ToSecond').toSorted(), ['maybe?: Second', 'opts: Second'])
  assert.deepEqual(signatures('ExtWrap'), ['opts: Second'])
  // An intersection's member keeps a name its properties all write from the same import, and no one name of several.
  const combined = signatures('Combined').toSorted()
  assert.equal(combined[1], 'opts?: First')
  assert.doesNotMatch(combined[0] ?? '', /First|Second/u)
  for (const name of ['Swapped', 'Widened', 'Indexed']) {
    const written = signatures(name)
    assert.equal(written.length, 2, name)
    for (const signature of written) assert.doesNotMatch(signature, /First|Gone/u, `${name}: ${signature}`)
  }
})
test('meaningful signatures, overloads and reachable type shapes change API', async t => {
  const before = await fixture(t, {'index.ts': api}, 'typescript-public-api')
  const after = await fixture(t, {'index.ts': api.replace('count: number', 'count: number | null')}, 'typescript-public-api')
  assert.equal((await compareExtractions(await collectTypeScript(before), await collectTypeScript(after))).changed, true)
})
test('overlapping overload swaps change the exported signature and checker-selected return type', async t => {
  const wide = 'export function choose(x: any): "wide";'
  const narrow = 'export function choose(x: string): "narrow";'
  const implementation = `
    export function choose(x: unknown): "wide" | "narrow" { return "wide"; }
    export const selected = choose("value");`
  const before = await fixture(t, {'index.ts': `${wide}\n${narrow}${implementation}`}, 'typescript-public-api')
  const after = await fixture(t, {'index.ts': `${narrow}\n${wide}${implementation}`}, 'typescript-public-api')
  const left = await collectTypeScript(before)
  const right = await collectTypeScript(after)
  const chooseBefore = left.entities.find(node => node.label === 'choose')!
  const chooseAfter = right.entities.find(node => node.label === 'choose')!
  assert.equal(chooseBefore.id, chooseAfter.id)
  assert.notEqual(chooseBefore.data?.signature, chooseAfter.data?.signature)
  assert.match(stringData(chooseBefore, 'signature'), /^choose\(x: any\): "wide"; choose\(x: string\): "narrow"$/u)
  assert.match(stringData(chooseAfter, 'signature'), /^choose\(x: string\): "narrow"; choose\(x: any\): "wide"$/u)
  assert.equal(left.entities.find(node => node.label === 'selected')?.data?.signature, 'selected: "wide"')
  assert.equal(right.entities.find(node => node.label === 'selected')?.data?.signature, 'selected: "narrow"')
  assert.equal((await compareExtractions(left, right)).changes.find(change => change.id === chooseBefore.id)?.status, 'modified')
})
test('overload order survives method, constructor and structural callable rendering', async t => {
  const source = (first: string, second: string): string => {
    const types = [first, second]
    const calls = types.map(type => `(x: ${type}): "${type === 'any' ? 'wide' : 'narrow'}";`)
    return `
      export interface Callable { ${calls.join('\n')} }
      export interface Builder { ${calls.map(call => `new ${call}`).join('\n')} }
      export interface Methods { ${calls.map(call => `choose${call}`).join('\n')} }
      export class Constructed {
        ${types.map(type => `constructor(x: ${type});`).join('\n')}
        constructor(x: unknown) {}
      }
      export type Callback = { ${calls.join('\n')} };
      export type Composite = ${types.map(type => `((x: ${type}) => "${type === 'any' ? 'wide' : 'narrow'}")`).join(' & ')};
      export declare const nested: { handler: { ${calls.join('\n')} } };`
  }
  const before = await collectTypeScript(await fixture(t, {'index.ts': source('any', 'string')}, 'typescript-public-api'))
  const after = await collectTypeScript(await fixture(t, {'index.ts': source('string', 'any')}, 'typescript-public-api'))
  assert.deepEqual(
    before.entities.map(node => node.id),
    after.entities.map(node => node.id),
  )
  for (const label of ['call', 'construct', 'choose', 'constructor', 'Callback', 'Composite', 'nested']) {
    const left = before.entities.find(node => node.label === label)!
    const right = after.entities.find(node => node.id === left.id)!
    assert.notEqual(left.data?.signature, right.data?.signature, `${label} must retain checker overload order`)
  }
})
test('private and hash-private nominal brands change class APIs, listing private names as declaration emit does', async t => {
  const source = (privateMember: string): string => `export class Token { readonly value: number = 1; ${privateMember} }`
  // The markers are TypeScript's own contract facts; false and empty ones are left out.
  const native = (node: {data?: Record<string, unknown>} | undefined) =>
    (node?.data?.contract as {native?: Record<string, Json>} | undefined)?.native ?? {}
  const extract = async (declarations: string) =>
    collectTypeScript(await fixture(t, {'index.ts': source(declarations)}, 'typescript-public-api'))
  const token = (extraction: Extraction) => extraction.entities.find(node => node.label === 'Token')!
  const structural = await extract('')
  const unbranded = token(structural)
  assert.deepEqual(native(unbranded), {})
  // Declaration emit writes `private hiddenBrand;`, and one `#private;` however many `#private` members there are.
  const cases = [
    {declaration: 'private hiddenBrand = "secret payload";', names: ['hiddenBrand'], renamed: 'private renamedBrand = 123;'},
    {declaration: '#runtimeBrand = "secret payload";', names: ['#private'], renamed: '#anotherBrand = 123; #more = 1;'},
  ]
  for (const {declaration, names, renamed} of cases) {
    const branded = await extract(declaration)
    assert.equal(token(branded).id, unbranded.id)
    assert.deepEqual(native(token(branded)), {nominalBrand: true, privateMembers: names})
    assert.equal((await compareExtractions(structural, branded)).changes.find(change => change.id === unbranded.id)?.status, 'modified')
    // Names only: never a type, a value or a `#private` name.
    assert.doesNotMatch(await canonicalize(branded), /runtimeBrand|secret payload/u)
    // A `private` member's new name is a change (a subclass may declare the old one, and not the new); `#private` ones aren't.
    const other = await extract(renamed)
    assert.deepEqual(
      branded.entities.map(node => node.id),
      other.entities.map(node => node.id),
    )
    assert.equal((await compareExtractions(branded, other)).changed, declaration.startsWith('private'))
  }
  // A class that is already nominal changes with each private member it gains.
  const nominal = await extract('private hiddenBrand = 1;')
  const grown = await extract('private hiddenBrand = 1; private secret = 2; private method(): void {}; #hash = 3;')
  assert.deepEqual(native(token(grown)), {nominalBrand: true, privateMembers: ['#private', 'hiddenBrand', 'method', 'secret']})
  assert.deepEqual([...modifiedLabels(await compareExtractions(nominal, grown), grown)], ['Token'])
  // Names are written as the declaration file writes the key: a symbol key by its symbol, never the compiler's own id,
  // a number's name as the number (what a `number` index answers), any other name that isn't an identifier quoted, so
  // it can't read as `#private`, and a method named `new` as a field is.
  const keyed = await collectTypeScript(
    await fixture(
      t,
      {
        'index.ts': `const key: unique symbol = Symbol(); ${source('private [key] = 1; private "#private" = 2; #hash = 3; private new(): void {}; private 0 = 4; private "01" = 5;')}`,
      },
      'typescript-public-api',
    ),
  )
  assert.deepEqual(native(token(keyed)), {nominalBrand: true, privateMembers: ['"#private"', '"01"', '#private', '0', '[ key ]', 'new']})
  // Two symbol keys that print alike (an inherited `[key]` and its own, of another module's `key`) are two entries, so the
  // second is a change.
  const symbols = async (members: string) =>
    collectTypeScript(
      await fixture(
        t,
        {
          'one.ts': 'export const key: unique symbol = Symbol();',
          'two.ts': 'export const key: unique symbol = Symbol();',
          'base.ts': `import {key} from './one.js'; export class Base { private [key] = 1 }`,
          'index.ts': `import {key} from './two.js'; import {Base} from './base.js'; export class Token extends Base { ${members} }`,
        },
        'typescript-public-api',
      ),
    )
  const single = await symbols('')
  const double = await symbols('private [key] = 2;')
  assert.deepEqual(native(token(double)), {nominalBrand: true, privateMembers: ['[ key ]', '[ key ]']})
  assert.deepEqual([...modifiedLabels(await compareExtractions(single, double), double)], ['Token'])
  // Declaration emit writes `#private;` only in the class that declares them: a class nominal by an inherited one lists
  // none of its own, and gains `#private` when it declares one.
  const inheriting = async (own: string) =>
    collectTypeScript(
      await fixture(
        t,
        {'index.ts': `export class Base { #state = 0; private shared = 1 } export class Token extends Base { ${own} }`},
        'typescript-public-api',
      ),
    )
  const inherited = await inheriting('')
  assert.deepEqual(native(token(inherited)), {nominalBrand: true, privateMembers: ['shared']})
  const declaring = await inheriting('#cache = 0;')
  assert.deepEqual(native(token(declaring)), {nominalBrand: true, privateMembers: ['#private', 'shared']})
  assert.deepEqual([...modifiedLabels(await compareExtractions(inherited, declaring), declaring)], ['Token'])
  const onlyHash = await collectTypeScript(
    await fixture(t, {'index.ts': 'export class Base { #state = 0 } export class Token extends Base {}'}, 'typescript-public-api'),
  )
  assert.deepEqual(native(token(onlyHash)), {nominalBrand: true, privateMembers: []})
  const staticBrand = await extract('private static hiddenStatic = 1;')
  assert.deepEqual(native(token(staticBrand)), {staticNominalBrand: true, staticPrivateMembers: ['hiddenStatic']})
  assert.equal((await compareExtractions(structural, staticBrand)).changed, true)
  const staticGrown = await extract('private static hiddenStatic = 1; private static shared = 2;')
  assert.equal((await compareExtractions(staticBrand, staticGrown)).changed, true)
})
test('mapped types retain their public transformation', async t => {
  const before = await fixture(t, {'index.ts': 'export type Flags<T> = { [K in keyof T]?: T[K] };'}, 'typescript-public-api')
  const after = await fixture(t, {'index.ts': 'export type Flags<T> = { readonly [K in keyof T]: T[K] };'}, 'typescript-public-api')
  assert.equal((await compareExtractions(await collectTypeScript(before), await collectTypeScript(after))).changed, true)
})
test('callable interfaces, predicates and computed members have stable, observable signatures', async t => {
  const declarations = `export interface Callable { (value: string): number; }
    export interface IterableValue { [Symbol.iterator](): Iterator<string>; }
    export function isText(value: unknown): value is string { return typeof value === "string"; }`
  const before = await fixture(t, {'index.ts': declarations}, 'typescript-public-api')
  const moved = await fixture(
    t,
    {'index.ts': 'export * from "./moved.js";', 'moved.ts': declarations.replace('[Symbol.iterator]', '[ Symbol . iterator ]')},
    'typescript-public-api',
  )
  const state = await collectTypeScript(before)
  assert.ok(
    state.entities.some(
      node => node.label === 'call' && typeof node.data?.signature === 'string' && node.data.signature.includes('(value: string): number'),
    ),
  )
  assert.match(
    stringData(
      state.entities.find(node => node.label === 'isText'),
      'signature',
    ),
    /value is string/u,
  )
  assert.equal(await canonicalize(state), await canonicalize(await collectTypeScript(moved)))
  const changed = await fixture(
    t,
    {'index.ts': declarations.replace('(value: string): number', '(value: string): boolean')},
    'typescript-public-api',
  )
  assert.equal((await compareExtractions(state, await collectTypeScript(changed))).changed, true)
})
test("members keyed by unique symbols are named by the symbol, never by the compiler's id for it", async t => {
  const source = (extra: string): string => `${extra}
    declare const captureRejection: unique symbol;
    export interface Emitter { [captureRejection]?(error: Error): void }
    export const keyed: Record<typeof captureRejection | typeof Symbol.asyncIterator, number> = null!;
    export const spread = {...keyed, plain: 1};
    export interface Extended extends Record<typeof captureRejection, number> { own: string }
    export interface Written { "__@foo@1": number; "__@foo@2": string }
    export interface Keys extends Record<typeof First.key | typeof Second.key, number> {}
    declare namespace First { const key: unique symbol }
    declare namespace Second { const key: unique symbol }`
  const before = await collectTypeScript(await fixture(t, {'index.ts': source('')}, 'typescript-public-api'))
  // More symbols declared first shift the compiler's ids, which must not change the API.
  const after = await collectTypeScript(
    await fixture(t, {'index.ts': source('declare const a: unique symbol; declare const b: unique symbol;')}, 'typescript-public-api'),
  )
  const text = await canonicalize(before)
  assert.doesNotMatch(text, /__@(?:captureRejection|asyncIterator|key)@/u)
  assert.equal(
    stringData(
      before.entities.find(node => node.label === 'spread'),
      'signature',
    ),
    'spread: { [ Symbol . asyncIterator ]: number; [ captureRejection ]: number; plain: number }',
  )
  assert.equal(
    stringData(
      before.entities.find(node => node.label === 'keyed'),
      'signature',
    ),
    'keyed: Record<typeof Symbol.asyncIterator | typeof captureRejection, number>',
  )
  assert.ok(before.entities.some(node => node.label === '[ captureRejection ]' && node.id.includes('Extended')))
  // A written key that looks like the compiler's is kept, and distinct symbols with one name keep distinct members.
  const labels = (parent: string): string[] =>
    before.entities
      .filter(node => node.kind === 'member' && node.id.includes(`${parent}:`))
      .map(node => node.label)
      .toSorted()
  assert.deepEqual(labels('Written'), ['__@foo@1', '__@foo@2'])
  assert.deepEqual(labels('Keys'), ['[ key ]', '[ key ]'])
  assert.equal((await compareExtractions(before, after)).changed, false)
})
test("a member's own type is its signature, and a value's type is spelled typeof it", async t => {
  const files = (extra: string): Record<string, string> => ({
    'index.ts': `${extra}
      import {Emitter} from "emitter";
      export class Stream extends Emitter { read(): void {} }
      export function target(): typeof globalThis { return globalThis }
      export const Constructor: typeof Stream = Stream;
      class Hidden { constructor(value: number) {} static make(): Hidden { return new Hidden(1) } }
      export function getCtor() { return Hidden }
      import * as helpers from "./helpers.js";
      export function ns() { return helpers }`,
    'helpers.ts': 'export const help = 1;',
    // As a declaration file declares a method keyed by a class's unique symbol (Node's \`captureRejectionSymbol\`).
    'node_modules/emitter/package.json': JSON.stringify({name: 'emitter', types: './index.d.ts'}),
    'node_modules/emitter/index.d.ts': `export declare class Emitter {
      static readonly captureRejection: unique symbol;
      [Emitter.captureRejection]?(error: Error): void;
    }`,
  })
  const collect = async (extra: string) => {
    const context = await fixture(t, files(extra), 'typescript-public-api')
    context.files = context.files.filter(file => !file.startsWith('node_modules/'))
    return collectTypeScript(context)
  }
  const state = await collect('')
  const signature = (label: string): string =>
    stringData(
      state.entities.find(node => node.label === label),
      'signature',
    )
  assert.doesNotMatch(await canonicalize(state), /__@/u)
  assert.equal(signature('[ Emitter . captureRejection ]'), '[ Emitter . captureRejection ]?(error: Error): void')
  assert.equal(signature('target'), 'target(): typeof globalThis')
  assert.equal(signature('Constructor'), 'Constructor: typeof Stream')
  // An unexported class's constructor is expanded while short, so its changes show; a namespace by its import.
  assert.equal(signature('getCtor'), 'getCtor(): { make(): Hidden; prototype: Hidden; new (value: number): Hidden }')
  assert.equal(signature('ns'), 'ns(): typeof import("helpers")')
  // More symbols declared first shift the compiler's ids, which must not change the API.
  const shifted = await collect('declare const a: unique symbol; declare const b: unique symbol;')
  assert.equal((await compareExtractions(state, shifted)).changed, false)
})
test('recursive generic instantiations are spelled by reference instead of expanded without end', async t => {
  const context = await fixture(
    t,
    {
      'index.ts': `interface Observable<T> {
        pipe<A>(operator: (source: Observable<T>) => Observable<A>): Observable<A>;
        window(): Observable<Observable<T>>;
      }
      type Json = string | number | Array<Json> | { [key: string]: Json };
      type Nested = Array<Nested>;
      type Growing<T> = Array<Growing<Growing<T>>>;
      export function grow(): Growing<string> { return [] }
      export function watch(): Observable<string> { return null! }
      export function parse(text: string): Json { return text }
      export const nested: Nested = [];
      export type Names = Array<string>;
      export function names(): Names { return [] }`,
    },
    'typescript-public-api',
  )
  const state = await collectTypeScript(context)
  const signature = (label: string): string =>
    stringData(
      state.entities.find(node => node.label === label),
      'signature',
    )
  assert.equal(
    signature('watch'),
    'watch(): { pipe<A>(operator: (source: Observable<string>) => Observable<A>): Observable<A>; window(): Observable<Observable<string>> }',
  )
  assert.equal(signature('parse'), 'parse(text: string): Array<Json> | number | string | { [key: string]: Json }')
  assert.equal(signature('nested'), 'nested: Array<Nested>')
  assert.equal(signature('grow'), 'grow(): Array<Growing<Growing<string>>>')
  // An alias of a generic type is spelled with its own arguments (none), not the aliased type's.
  assert.equal(signature('names'), 'names(): Names')
})
test('a readonly array is written as one, so making an array readonly or writable shows', async t => {
  // As ky's `Hooks` arrays became `readonly`; `ReadonlyArray<T>` and `readonly T[]` are one type.
  const source = (readonly: string, numbers: string) => `export type Hook = (name: string) => void;
    export type Hooks = { beforeRequest?: ${readonly}Hook[] | undefined; afterResponse?: ${readonly}Hook[] | undefined };
    export interface Options { hooks?: Hooks; statusCodes: ${numbers} }
    export function send(urls: ${readonly}string[]): ${readonly}string[] { return urls }`
  const before = await collectTypeScript(await fixture(t, {'index.ts': source('', 'number[]')}, 'typescript-public-api'))
  const after = await collectTypeScript(
    await fixture(t, {'index.ts': source('readonly ', 'ReadonlyArray<number>')}, 'typescript-public-api'),
  )
  const signature = (state: Extraction, label: string): string =>
    stringData(
      state.entities.find(node => node.label === label),
      'signature',
    )
  assert.equal(signature(before, 'send'), 'send(urls: Array<string>): Array<string>')
  assert.equal(signature(after, 'send'), 'send(urls: ReadonlyArray<string>): ReadonlyArray<string>')
  assert.equal(signature(after, 'statusCodes'), 'statusCodes: ReadonlyArray<number>')
  assert.equal(
    signature(after, 'Hooks'),
    'type Hooks = { afterResponse?: ReadonlyArray<Hook> | undefined; beforeRequest?: ReadonlyArray<Hook> | undefined }',
  )
  assert.deepEqual(after.entities.find(node => node.label === 'statusCodes')?.data?.contract, {
    declaration: 'property',
    term: 'property',
    visibility: 'public',
    type: {text: 'ReadonlyArray<number>', union: [{text: 'ReadonlyArray<number>', array: 'readonly'}]},
  })
  assert.deepEqual(modifiedLabels(await compareExtractions(before, after), after), new Set(['Hooks', 'send', 'statusCodes']))
  // An unexported alias the printer writes out is marked: its text names its elements.
  const hidden = await collectTypeScript(
    await fixture(t, {'index.ts': 'type Items = readonly string[];\nexport function take(items: Items): void {}'}, 'typescript-public-api'),
  )
  assert.deepEqual(hidden.entities.find(node => node.label === 'take')?.data?.contract, {
    declaration: 'function',
    term: 'function',
    visibility: 'public',
    signatures: [
      {
        parameters: [
          {
            name: 'items',
            optional: false,
            variadic: false,
            passing: 'value',
            type: {text: 'ReadonlyArray<string>', union: [{text: 'ReadonlyArray<string>', array: 'readonly'}]},
          },
        ],
        returns: {text: 'void', union: [{text: 'void', primitive: 'void'}]},
      },
    ],
  })
  // A project's own type named like one is no array: compatibility mustn't judge it as one.
  const own = await collectTypeScript(
    await fixture(
      t,
      {'index.ts': 'export type ReadonlyArray<T> = { right: T };\nexport function take(items: ReadonlyArray<string>): void {}'},
      'typescript-public-api',
    ),
  )
  assert.deepEqual(own.entities.find(node => node.label === 'take')?.data?.contract, {
    declaration: 'function',
    term: 'function',
    visibility: 'public',
    signatures: [
      {
        parameters: [
          {
            name: 'items',
            optional: false,
            variadic: false,
            passing: 'value',
            type: {text: 'ReadonlyArray<string>', union: [{text: 'ReadonlyArray<string>'}]},
          },
        ],
        returns: {text: 'void', union: [{text: 'void', primitive: 'void'}]},
      },
    ],
  })
})
test("another package's declared types are named, and unexported ones expand only while short", async t => {
  const options = '"GET" | "POST"; headers: Record<string, string>; timeout: number; retries: number; credentials: "omit" | "include"'
  const context = await fixture(
    t,
    {
      'package.json': JSON.stringify({name: 'workspace', private: true}),
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          strict: true,
          types: [],
          module: 'ESNext',
          moduleResolution: 'Bundler',
          paths: {'@acme/core': ['./core/index.ts']},
        },
        include: ['client', 'core'],
      }),
      'core/package.json': JSON.stringify({name: '@acme/core', types: './index.ts'}),
      'core/index.ts': `export interface RequestOptions { method: ${options} }
        export type Handler = (options: RequestOptions) => Promise<string>;`,
      'client/package.json': JSON.stringify({name: '@acme/client', types: './index.ts'}),
      'client/index.ts': `import type {RequestOptions, Handler} from '@acme/core'
        interface Small { id: number }
        interface Settings { base: string; options: RequestOptions; onError(error: Error, attempt: number, options: RequestOptions): boolean;
          hooks: { before: Array<(options: RequestOptions) => void>; after: Array<(options: RequestOptions, body: string) => void> };
          labels: Record<string, string>; level: "debug" | "info" | "warn" | "error"; retry: { limit: number; delay: number; backoff: "linear" | "exponential" } }
        type Level = ${Array.from({length: 40}, (_, index) => `"level-${index}"`).join(' | ')};
        export function create(settings: Settings, handler: Handler): Small { return {id: 1} }
        export function log(level: Level): void {}`,
    },
    'typescript-public-api',
    {entrypoints: {'.': 'client/index.ts'}},
  )
  const state = await collectTypeScript(context)
  const create = state.entities.find(node => node.label === 'create')
  assert.equal(stringData(create, 'signature'), 'create(settings: Settings, handler: Handler): { id: number }')
  // The budget holds for an alias of a union too.
  assert.equal(
    stringData(
      state.entities.find(node => node.label === 'log'),
      'signature',
    ),
    'log(level: Level): void',
  )
})
test('a type is written as the source names it: aliases by name at any depth, default type arguments left out', async t => {
  const react = `export = React; export as namespace React;
    declare namespace React {
      type ReactNode = string | number | boolean | null | undefined | ReactElement;
      type JSXElementConstructor<P> = ((props: P) => ReactNode | Promise<ReactNode>) | (new (props: P) => Component<any, any>);
      class Component<P, S> { props: P; state: S }
      interface ReactElement<P = unknown, T extends string | JSXElementConstructor<any> = string | JSXElementConstructor<any>> { type: T; props: P }
      interface Pair<A, B = A> { a: A; b: B }
    }`
  const state = await collectTypeScript(
    await fixture(
      t,
      {
        'node_modules/@types/react/package.json': JSON.stringify({name: '@types/react', types: 'index.d.ts'}),
        'node_modules/@types/react/index.d.ts': react,
        'index.ts': `import type * as React from 'react'
          export function WithComponentProps({ children }: { children: React.ReactElement }): void {}
          export function explicit(element: React.ReactElement<{ id: string }>): void {}
          export function pair(same: React.Pair<string>, other: React.Pair<string, number>): void {}
          export interface Manifest { errorElement?: React.ReactElement; kind?: React.JSXElementConstructor<any> | string }
          export interface Link<A, B = A> { same: Link<string, A>; twice: Link<A, A> }
          export interface Boxed<A, C = Array<A>> { own: Boxed<string>; other: Boxed<A, Array<string>> }
          export interface Merged<T> { value: T }
          export interface Merged<T = string> { extra?: T }
          export function merged(box: Merged): void {}
          type Truthy = true | string
          type Countable = true | number
          export type Either = Truthy | Countable`,
      },
      'typescript-public-api',
    ),
  )
  const signature = (label: string): string =>
    stringData(
      state.entities.find(node => node.label === label),
      'signature',
    )
  assert.equal(signature('WithComponentProps'), 'WithComponentProps({ children }: { children: ReactElement }): void')
  // An argument other than its default stays, and so does one equal to an earlier parameter's its default names.
  assert.equal(signature('explicit'), 'explicit(element: ReactElement<{ id: string }>): void')
  assert.equal(signature('pair'), 'pair(same: Pair<string>, other: Pair<string, number>): void')
  // Inside the declaration, its own parameter isn't the default an earlier argument gives it.
  assert.equal(signature('same'), 'same: Link<string, A>')
  assert.equal(signature('twice'), 'twice: Link<A>')
  // A default computed from the parameters (`Array<A>`) is kept, since its arguments can't be told from it.
  assert.equal(signature('own'), 'own: Boxed<string, Array<string>>')
  assert.equal(signature('other'), 'other: Boxed<A, Array<string>>')
  // A default a later merged declaration gives is a default too.
  assert.equal(signature('merged'), 'merged(box: Merged): void')
  const merged = state.entities.find(node => node.label === 'Merged')?.data?.contract
  const parameters = typeof merged === 'object' && merged !== null && !Array.isArray(merged) ? merged.typeParameters : undefined
  assert.deepEqual(parameters, [{name: 'T', constraints: [], default: 'string'}])
  // Overlapping unexported aliases give a shared constituent once: `true` twice isn't `boolean`.
  assert.equal(signature('Either'), 'type Either = number | string | true')
  assert.equal(signature('errorElement'), 'errorElement?: ReactElement')
  // A union an alias names stays named inside another union, rather than being spread into its signatures.
  assert.equal(signature('kind'), 'kind?: JSXElementConstructor<any> | string')
})
test('conditional package exports, wildcard subpaths and types are explicit stable entrypoints', async t => {
  const context = await fixture(
    t,
    {
      'package.json': JSON.stringify({
        name: 'library',
        exports: {'.': {types: './index.ts', default: './dist/index.js'}, './features/*': './features/*.ts'},
      }),
      'index.ts': 'export const main: number = 1;',
      'features/one.ts': 'export interface One { enabled: boolean }',
    },
    'typescript-public-api',
  )
  const state = await collectTypeScript(context)
  assert.deepEqual(
    state.entities
      .filter(node => node.kind !== 'member')
      .map(node => stringData(node, 'subpath'))
      .toSorted(),
    ['.', './features/one'],
  )
})
test('subpaths that export only data or styles, such as `./package.json`, have no API', async t => {
  const context = await fixture(
    t,
    {
      'package.json': JSON.stringify({
        name: 'library',
        exports: {'.': './index.ts', './package.json': './package.json', './styles.css': './dist/styles.css'},
      }),
      'index.ts': 'export const main: number = 1;',
    },
    'typescript-public-api',
  )
  assert.deepEqual(
    (await collectTypeScript(context)).entities.map(node => [node.label, node.data?.subpath]),
    [['main', '.']],
  )
})
test('unbuilt output entry points map back to source through the tsconfig layout or `typesVersions`', async t => {
  const options = {strict: true, types: [], module: 'ESNext', moduleResolution: 'Bundler'}
  const labels = async (files: Record<string, string>): Promise<string[]> =>
    (await collectTypeScript(await fixture(t, files, 'typescript-public-api'))).entities
      .map(node => `${stringData(node, 'subpath')} ${node.label}`)
      .toSorted()
  // `outDir` and `rootDir`: a bundler's `.d.mts` from a `.ts` source.
  assert.deepEqual(
    await labels({
      'package.json': JSON.stringify({
        name: 'library',
        type: 'module',
        exports: {'.': {types: './dist/index.d.mts', import: './dist/index.mjs'}, './client': {types: './dist/client/index.d.mts'}},
      }),
      'tsconfig.json': JSON.stringify({compilerOptions: {...options, outDir: 'dist', rootDir: 'src'}, include: ['src']}),
      'src/index.ts': 'export const main = 1;',
      'src/client/index.ts': 'export const client = 2;',
    }),
    ['. main', './client client'],
  )
  // `declarationDir`, with the sources' common directory standing in for `rootDir`.
  assert.deepEqual(
    await labels({
      'package.json': JSON.stringify({name: 'library', types: './dist/types/index.d.ts'}),
      'tsconfig.json': JSON.stringify({
        compilerOptions: {...options, outDir: 'dist', declaration: true, declarationDir: 'dist/types'},
        include: ['src'],
      }),
      'src/index.ts': 'export const main = 1;',
    }),
    ['. main'],
  )
  // `typesVersions` pointing at the sources.
  assert.deepEqual(
    await labels({
      'package.json': JSON.stringify({
        name: 'library',
        exports: {'.': {types: './dist/index.d.ts'}, './client': {types: './dist/client.d.ts'}},
        typesVersions: {'*': {'*': ['src/*']}},
      }),
      'tsconfig.json': JSON.stringify({compilerOptions: options, include: ['src']}),
      'src/index.ts': 'export const main = 1;',
      'src/client.ts': 'export const client = 2;',
    }),
    ['. main', './client client'],
  )
  // The first `typesVersions` table whose range the compiler satisfies, and in it an exact key before a pattern.
  assert.deepEqual(
    await labels({
      'package.json': JSON.stringify({
        name: 'library',
        exports: {'.': {types: './dist/index.d.ts'}, './client': {types: './dist/client.d.ts'}},
        typesVersions: {'<5.0': {'*': ['legacy/*']}, '*': {'*': ['wrong/*'], client: ['src/client.ts'], 'index.d.ts': ['src/index.ts']}},
      }),
      'tsconfig.json': JSON.stringify({compilerOptions: options, include: ['src', 'legacy', 'wrong']}),
      'src/index.ts': 'export const main = 1;',
      'src/client.ts': 'export const client = 2;',
      'legacy/index.ts': 'export const legacy = 1;',
      'legacy/client.ts': 'export const legacy = 2;',
      'wrong/client.ts': 'export const wrong = 2;',
    }),
    ['. main', './client client'],
  )
  // As the compiler lays output out: a `.d.mts` comes from the `.mts` beside a `.ts`; without `rootDir`, from the
  // common directory of every emitted file (not only the roots); a composite project's from its own directory; and a
  // wildcard of output from the sources it is built from.
  assert.deepEqual(
    await labels({
      'package.json': JSON.stringify({
        name: 'library',
        exports: {
          '.': {types: './dist/index.d.mts'},
          './public': {types: './dist/public/index.d.ts'},
          './features/*': {types: './dist/features/*.d.ts'},
        },
      }),
      'tsconfig.json': JSON.stringify({
        compilerOptions: {...options, outDir: 'dist'},
        files: ['src/index.mts', 'src/public/index.ts', 'src/features/one.ts'],
      }),
      'src/index.mts': 'export const module = 1;',
      'src/index.ts': 'export const script = 1;',
      'src/public/index.ts': 'export {internal as exposed} from "../internal.js";',
      'src/internal.ts': 'export const internal = 1;',
      'src/features/one.ts': 'export const one = 1;',
    }),
    ['. module', './features/one one', './public exposed'],
  )
  assert.deepEqual(
    await labels({
      'package.json': JSON.stringify({name: 'library', types: './dist/src/index.d.ts'}),
      'tsconfig.json': JSON.stringify({
        compilerOptions: {...options, composite: true, declarationMap: true, outDir: 'dist'},
        include: ['src'],
      }),
      'src/index.ts': 'export const main = 1;',
    }),
    ['. main'],
  )
  // Nothing maps it: the error says it is build output and how to name the source, in its failure report too, so the
  // runner names it rather than only the helper's exit status.
  await assert.rejects(
    collectTypeScript(
      await fixture(
        t,
        {
          'package.json': JSON.stringify({name: 'library', exports: {'.': {types: './dist/index.d.mts'}}}),
          'tsconfig.json': JSON.stringify({compilerOptions: options, include: ['src']}),
          'src/index.ts': 'export const main = 1;',
        },
        'typescript-public-api',
      ),
    ),
    (error: HelperFailure) => {
      const buildOutput = /\x60dist\/index\.d\.mts\x60 for \x60library\x60 \(\x60\.\x60\) is build output.*\{"\.": "src\/index\.ts"\}/u
      assert.match(error.message, buildOutput)
      assert.ok(error.report, 'a failure report')
      assert.match(error.report.failure.summary, buildOutput)
      return true
    },
  )
})
test('a wildcard export skips files that are not modules, such as an ambient global.d.ts', async t => {
  const context = await fixture(
    t,
    {
      'package.json': JSON.stringify({name: 'library', exports: {'./*': ['./src/*.ts', './src/*.js']}}),
      'src/global.d.ts': 'interface Window { custom: string }',
      'src/one.ts': 'export const one: number = 1;',
      // Nor is a CommonJS script the checker has no module symbol for, which can't be an entry point either.
      'src/two.js': 'exports.two = 2;',
    },
    'typescript-public-api',
  )
  assert.deepEqual(
    (await collectTypeScript(context)).entities.map(node => [node.label, node.data?.subpath]),
    [['one', './one']],
  )
})
test('a bundle of ambient module declarations, as dts-buddy writes, gives each subpath its own block', async t => {
  const bundle = (blocks: Record<string, string[]>): string =>
    [
      ...Object.entries(blocks).flatMap(([name, lines]) => [
        `declare module '${name}' {`,
        ...lines.map(line => `\t${line}`),
        '\texport {};',
        '}',
        '',
      ]),
      '//# sourceMappingURL=index.d.ts.map',
    ].join('\n')
  const files = {
    'package.json': JSON.stringify({
      name: 'bundle',
      type: 'module',
      exports: {
        '.': {types: './types/index.d.ts', default: './src/index.js'},
        './compiler': {types: './types/index.d.ts', default: './src/compiler/index.js'},
        './package.json': './package.json',
      },
    }),
    'types/index.d.ts': bundle({
      bundle: ['export function mount(target: string): Component;', 'export interface Component { destroy(): void }'],
      'bundle/compiler': ["import type { Component } from 'bundle';", 'export function compile(source: string): Component;'],
      // A module the package doesn't export isn't its API.
      'bundle/internal': ['export const hidden: number;'],
    }),
  }
  const labels = async (contents: Record<string, string>, inputs?: Record<string, Json>): Promise<string[]> =>
    (await collectTypeScript(await fixture(t, contents, 'typescript-public-api', inputs))).entities
      .filter(node => node.kind !== 'member')
      .map(node => `${stringData(node, 'subpath')} ${node.label}: ${stringData(node, 'signature')}`)
      .toSorted()
  const expected = [
    '. Component: interface Component',
    '. mount: mount(target: string): Component',
    './compiler compile: compile(source: string): Component',
  ]
  assert.deepEqual(await labels(files), expected)
  // Named in `inputs.entrypoints`, each subpath reads its own block of the one file.
  assert.deepEqual(await labels(files, {entrypoints: {'.': 'types/index.d.ts', './compiler': 'types/index.d.ts'}}), expected)
  // A subpath the bundle declares no module for says which it declares.
  await assert.rejects(
    labels({...files, 'types/index.d.ts': bundle({bundle: ['export const main: number;']})}),
    /\x60types\/index\.d\.ts\x60 declares \x60bundle\x60, but not \x60bundle\/compiler\x60, the module its subpath \x60\.\/compiler\x60 stands for/u,
  )
  // Read with the package's tsconfig, which includes the ambient declarations the bundle was built from, the bundle
  // stands for them: it copies them, so they would declare its modules twice (TS6200). Whether the tsconfig includes the
  // bundle too (`types`) or not, which reads the bundle apart from the sources.
  const read = async (ambient: string, include = ['src']): Promise<string[]> =>
    labels(
      {
        ...files,
        'tsconfig.json': JSON.stringify({compilerOptions: {strict: true, types: [], noEmit: true}, include}),
        'src/ambient.d.ts': ambient,
        'src/globals.d.ts': 'declare const VERSION: string;',
        'src/internal.d.ts': 'export type Internal = number;',
      },
      {
        tsconfig: 'tsconfig.json',
        entrypoints: {'.': 'types/index.d.ts', './compiler': 'types/index.d.ts', './internal': 'src/internal.d.ts'},
      },
    )
  // The source the bundle copied, formatted and commented differently.
  const source = [
    "declare module 'bundle' {",
    '  // Mounts a component.',
    '  export function mount(target: string): Component;',
    '  export interface Component {',
    '    destroy(): void',
    '  }',
    '  export {};',
    '}',
  ].join('\n')
  assert.deepEqual(await read(source), [...expected, './internal Internal: type Internal = number'].toSorted())
  assert.deepEqual(await read(source, ['src', 'types']), [...expected, './internal Internal: type Internal = number'].toSorted())
  // The bundle, which the tsconfig doesn't include, is read as those importing the package read it: its sources'
  // declarations never merge into it, whatever they add.
  const merged = await read(`${source}\ndeclare module 'bundle' {\n  export interface Component { extra(): void }\n}`)
  assert.deepEqual(merged, [...expected, './internal Internal: type Internal = number'].toSorted())
})
test('without `noImplicitAny`, a name from an untyped JavaScript module is `any`; a name nothing declares is unresolved', async t => {
  const options = {strict: false, noImplicitAny: false, skipLibCheck: true, types: [], module: 'ESNext', moduleResolution: 'Bundler'}
  const files = {
    'package.json': JSON.stringify({name: 'library', types: './src/index.ts'}),
    'tsconfig.json': JSON.stringify({compilerOptions: options, include: ['src']}),
    'src/index.ts': [
      'import * as untyped from "untyped";',
      'import {make} from "untyped";',
      'export function create(): untyped.Thing { return make(); }',
      'export const made = make();',
      'export function read(value: import("untyped").Value, count): string { return String(value) + count; }',
      'export function counted(count = 0): untyped.Thing { return {count}; }',
    ].join('\n'),
    'node_modules/untyped/package.json': '{"name":"untyped","main":"index.js"}',
    'node_modules/untyped/index.js': 'exports.make = function () { return {}; };',
  }
  const collect = async (contents: Record<string, string>): Promise<Extraction> => {
    const context = await fixture(t, contents, 'typescript-public-api')
    context.files = context.files.filter(file => !file.startsWith('node_modules/'))
    return collectTypeScript(context)
  }
  assert.deepEqual((await collect(files)).entities.map(node => `${node.label}: ${stringData(node, 'signature')}`).toSorted(), [
    // The return type as written: the checker types it `any`.
    'counted: counted(count?: number): Thing',
    'create: create(): Thing',
    'made: made: any',
    'read: read(value: any, count: any): string',
  ])
  // A declaration file the compiler skips still names what doesn't resolve: a missing module's, or an undeclared name.
  await assert.rejects(
    collect({
      ...files,
      'src/index.ts': 'export * from "./types.js";',
      'src/types.d.ts': [
        'import type {Thing} from "not-installed";',
        'import type {Made} from "untyped";',
        'export declare function make(options: Missing, made: Made): Thing;',
      ].join('\n'),
    }),
    (error: Error) => {
      assert.match(error.message, /didn't resolve: \x60Missing\x60 \(src\/types\.d\.ts:3\), \x60Thing\x60 \(src\/types\.d\.ts:3\)\./u)
      return true
    },
  )
  // An untyped module's name beside an inferred type doesn't hide that type's own failure, here a helper's.
  await assert.rejects(
    collect({
      ...files,
      'src/index.ts': [
        'import * as untyped from "untyped";',
        'import {helper} from "./helper.js";',
        'export function both(value: untyped.Thing) { return helper(); }',
      ].join('\n'),
      'src/helper.ts': 'import type {Thing} from "not-installed"; export const helper = (): Thing => null!;',
    }),
    /didn't resolve: \x60the type of both\x60 \(src\/index\.ts:3\)[\s\S]*src\/helper\.ts:1: TS2307/u,
  )
  // JavaScript the compiler reads (`allowJs`) is typed: a member it doesn't export is unresolved.
  await assert.rejects(
    collect({
      ...files,
      'tsconfig.json': JSON.stringify({compilerOptions: {...options, allowJs: true}, include: ['src']}),
      'src/index.ts': 'export * from "./types.js";',
      'src/types.d.ts': 'import type {Absent} from "./lib.js"; export declare function use(value: Absent): void;',
      'src/lib.js': 'export const present = 1;',
    }),
    /didn't resolve: \x60Absent\x60 \(src\/types\.d\.ts:1\)/u,
  )
  // With it, the compiler reports the untyped module.
  await assert.rejects(
    collect({...files, 'tsconfig.json': JSON.stringify({compilerOptions: {...options, noImplicitAny: true}, include: ['src']})}),
    /TS7016/u,
  )
})
test('without `noImplicitAny`, indexing a type that has no index signature is `any`', async t => {
  const options = {strict: false, noImplicitAny: false, types: [], module: 'ESNext', moduleResolution: 'Bundler'}
  const source = [
    'export class Context<T = unknown[]> {',
    '  constructor(protected readonly args: T) {}',
    '  getArg(index: number) { return this.args[index]; }',
    '}',
    // A signature for another kind of key doesn't apply: a `string` key on a number index is `any` too.
    'export function numbered(values: {[n: number]: string}, key: string) { return values[key]; }',
  ].join('\n')
  const collect = async (compilerOptions: Json): Promise<Extraction> =>
    collectTypeScript(
      await fixture(
        t,
        {'index.ts': source, 'tsconfig.json': JSON.stringify({compilerOptions, include: ['index.ts']})},
        'typescript-public-api',
      ),
    )
  const state = await collect(options)
  assert.match(
    stringData(
      state.entities.find(node => node.label === 'getArg'),
      'signature',
    ),
    /getArg"?\(index: number\): any$/u,
  )
  assert.match(
    stringData(
      state.entities.find(node => node.label === 'numbered'),
      'signature',
    ),
    /\): any$/u,
  )
  // With it, the compiler reports the index (TS7053).
  await assert.rejects(collect({...options, noImplicitAny: true}), /TS7053/u)
  // An index signature that applies to the key, whose own type didn't resolve, is unresolved, not `any`.
  const unresolved = await fixture(
    t,
    {
      'index.ts': [
        'import {named, values} from "./values.js";',
        'export function pick(key: string) { return values[key]; }',
        'export function pickNamed(key: "a" | "b") { return named[key]; }',
      ].join('\n'),
      'values.d.ts': 'export declare const values: {[key: string]: Missing}; export declare const named: {a: Missing; b: Missing};',
      'tsconfig.json': JSON.stringify({compilerOptions: {...options, skipLibCheck: true}, include: ['index.ts']}),
    },
    'typescript-public-api',
  )
  // So is a property a literal key names, whose type didn't resolve.
  await assert.rejects(
    collectTypeScript(unresolved),
    /didn't resolve: \x60the type of pick\x60 \(index\.ts:2\), \x60the type of pickNamed\x60 \(index\.ts:3\)/u,
  )
})
test('a wildcard target with several `*` matches only files where each `*` is the same text', async t => {
  const context = await fixture(
    t,
    {
      'package.json': JSON.stringify({name: 'library', exports: {'./features/*': './features/*/*.ts'}}),
      'features/one/one.ts': 'export const one: number = 1;',
      'features/one/two.ts': 'export const two: number = 2;',
    },
    'typescript-public-api',
  )
  const state = await collectTypeScript(context)
  assert.deepEqual(
    state.entities.map(node => [node.label, node.data?.subpath]),
    [['one', './features/one']],
  )
})
test('a wildcard target needs a subpath with exactly one `*`', async t => {
  const context = await fixture(
    t,
    {
      'package.json': JSON.stringify({name: 'library', exports: {'./features': './features/*.ts'}}),
      'features/one.ts': 'export const one = 1;',
    },
    'typescript-public-api',
  )
  await assert.rejects(collectTypeScript(context), /maps to wildcard .* without exactly one/u)
})
test('a wildcard subpath reports each declaration once, and leaves out tests and tooling', async t => {
  const files = {
    'package.json': JSON.stringify({name: 'library', exports: {'.': './src/index.ts', './*': './src/*.ts'}}),
    'src/index.ts': 'export * from "./button.js"; export {Reexported} from "./b.js";',
    'src/button.ts': 'export interface Button { label: string }',
    // Only wildcard subpaths reach `A`: it is `./a`'s, the module declaring it, not `./b`'s, which re-exports it.
    'src/a.ts': 'export const a: number = 1;',
    'src/b.ts': 'export {a} from "./a.js"; export const Reexported: string = "b";',
    'src/internal/deep.ts': 'export const deep: boolean = true;',
    'src/button.test.ts': 'export const test: number = 1;',
    'src/__tests__/helper.ts': 'export const helper: number = 1;',
    'src/global.d.ts': 'export declare const declared: number;',
  }
  const labels = async (inputs?: Record<string, Json>): Promise<string[]> =>
    (await collectTypeScript(await fixture(t, files, 'typescript-public-api', inputs))).entities
      .filter(node => node.kind !== 'member')
      .map(node => `${stringData(node, 'subpath')} ${node.label}`)
      .toSorted()
  const expected = ['. Button', '. Reexported', './a a', './internal/deep deep']
  assert.deepEqual(await labels(), expected)
  // The same pattern in `inputs.entrypoints` is one entry for every module it matches, written as any path to it.
  assert.deepEqual(await labels({entrypoints: {'.': 'src/index.ts', './*': 'src/*.ts'}}), expected)
  assert.deepEqual(await labels({entrypoints: {'.': 'src/index.ts', './*': './src/./*.ts'}}), expected)
  await assert.rejects(
    collectTypeScript(await fixture(t, files, 'typescript-public-api', {entrypoints: ['src/*.ts']})),
    /pattern \x60src\/\*\.ts\x60 needs a subpath key with exactly one \x60\*\x60/u,
  )
})
test('a wildcard of modules reaches declarations through the module each declares, as TypeScript resolves them', async t => {
  const files = {
    'package.json': JSON.stringify({name: 'library', exports: {'.': './src/index.ts', './types/*': {types: './types/*'}}}),
    'src/index.ts': 'export const index: number = 1;',
    'types/payload.d.ts': 'export interface Payload { kind: string }',
    'types/events.d.mts': 'export interface Event { name: string }',
  }
  const labels = async (inputs?: Record<string, Json>): Promise<string[]> =>
    (await collectTypeScript(await fixture(t, files, 'typescript-public-api', inputs))).entities
      .filter(node => node.kind !== 'member')
      .map(node => `${stringData(node, 'subpath')} ${node.label}`)
      .toSorted()
  const expected = ['. index', './types/events.mjs Event', './types/payload.js Payload']
  assert.deepEqual(await labels(), expected)
  // The same pattern in `inputs.entrypoints`, spelled as the export spells it.
  assert.deepEqual(await labels({entrypoints: {'.': 'src/index.ts', './types/*': 'types/*'}}), expected)
})
test('a subpath a more specific export excludes with null is no entry, as Node resolves it', async t => {
  const files = {
    'package.json': JSON.stringify({
      name: 'library',
      exports: {'.': './src/index.ts', './types/*': {types: './types/*'}, './types/internal/*': null},
    }),
    'src/index.ts': 'export const index: number = 1;',
    'types/payload.d.ts': 'export interface Payload { kind: string }',
    'types/internal/state.d.ts': 'export interface State { secret: string }',
  }
  const labels = async (inputs?: Record<string, Json>): Promise<string[]> =>
    (await collectTypeScript(await fixture(t, files, 'typescript-public-api', inputs))).entities
      .filter(node => node.kind !== 'member')
      .map(node => `${stringData(node, 'subpath')} ${node.label}`)
      .toSorted()
  const expected = ['. index', './types/payload.js Payload']
  assert.deepEqual(await labels(), expected)
  // `inputs.entrypoints` takes the same `null`; without it, the pattern reaches the internal modules too.
  assert.deepEqual(await labels({entrypoints: {'.': 'src/index.ts', './types/*': 'types/*', './types/internal/*': null}}), expected)
  assert.deepEqual(await labels({entrypoints: [{'.': 'src/index.ts', './types/*': 'types/*', './types/internal/*': null}]}), expected)
  assert.deepEqual(await labels({entrypoints: {'.': 'src/index.ts', './types/*': 'types/*'}}), [
    '. index',
    './types/internal/state.js State',
    './types/payload.js Payload',
  ])
  // A pattern whose matches are all excluded adds nothing, rather than matching nothing.
  const internalOnly = Object.fromEntries(Object.entries(files).filter(([file]) => file !== 'types/payload.d.ts'))
  const onlyExcluded = await fixture(t, internalOnly, 'typescript-public-api', {
    entrypoints: {'.': 'src/index.ts', './types/*': 'types/*', './types/internal/*': null},
  })
  assert.deepEqual(
    (await collectTypeScript(onlyExcluded)).entities.filter(node => node.kind !== 'member').map(node => node.label),
    ['index'],
  )
  await assert.rejects(labels({entrypoints: {'./types/internal/*': null}}), /must name at least one source path/u)
  await assert.rejects(labels({entrypoints: {'.': 'src/index.ts', './types/internal/*': false}}), /or \x60null\x60 to exclude a subpath/u)
})
test('the most specific export key owns a subpath, whatever order the keys are written in', async t => {
  const files = {
    'package.json': JSON.stringify({
      name: 'library',
      exports: {
        './types/internal/*': null,
        './types/*': './types/*',
        './types/internal/kept': './types/internal/kept.d.ts',
        './types/special/*': './special/*.d.ts',
      },
    }),
    'types/payload.d.ts': 'export interface Payload { kind: string }',
    'types/internal/state.d.ts': 'export interface State { secret: string }',
    'types/internal/kept.d.ts': 'export interface Kept { name: string }',
    'types/special/shadowed.d.ts': 'export interface Shadowed { name: string }',
    'special/shadowed.d.ts': 'export interface Special { name: string }',
  }
  const labels = async (inputs?: Record<string, Json>): Promise<string[]> =>
    (await collectTypeScript(await fixture(t, files, 'typescript-public-api', inputs))).entities
      .filter(node => node.kind !== 'member')
      .map(node => `${stringData(node, 'subpath')} ${node.label}`)
      .toSorted()
  // A key naming the subpath beats a pattern `null`, and a longer pattern beats a shorter one, as in Node.
  const expected = ['./types/internal/kept Kept', './types/payload.js Payload', './types/special/shadowed Special']
  assert.deepEqual(await labels(), expected)
  assert.deepEqual(
    await labels({
      entrypoints: {
        './types/internal/*': null,
        './types/*': 'types/*',
        './types/internal/kept': 'types/internal/kept.d.ts',
        './types/special/*': 'special/*.d.ts',
      },
    }),
    expected,
  )
})
test('conditional exports with conflicting class members fail rather than dropping a surface', async t => {
  const context = await fixture(
    t,
    {
      'package.json': '{"name":"dual","exports":{".":{"import":"./a.ts","require":"./b.ts"}}}',
      'a.ts': 'export class Client { a(): string { return "a"; } }',
      'b.ts': 'export class Client { b(): number { return 1; } }',
    },
    'typescript-public-api',
  )
  await assert.rejects(collectTypeScript(context), /Conflicting public exports/u)
  // So do a wildcard subpath's, even where a subpath of its own reports one of them.
  const wildcard = await fixture(
    t,
    {
      'package.json': JSON.stringify({
        name: 'dual',
        exports: {'.': './esm/client.ts', './*': {import: './esm/*.ts', require: './cjs/*.ts'}},
      }),
      'esm/client.ts': 'export class Client { a(): string { return "a"; } }',
      'cjs/client.ts': 'export class Client { b(): number { return 1; } }',
    },
    'typescript-public-api',
  )
  await assert.rejects(collectTypeScript(wildcard), /Conflicting public exports for \x60dual:\.\/client:Client\x60/u)
})
test('an environment condition reaching a different source is its own entry, labelled with the condition', async t => {
  const options = {strict: true, types: [], module: 'ESNext', moduleResolution: 'Bundler', outDir: 'dist', rootDir: 'src'}
  const labels = async (exports: Json): Promise<string[]> =>
    (
      await collectTypeScript(
        await fixture(
          t,
          {
            'package.json': JSON.stringify({name: 'library', type: 'module', exports}),
            'tsconfig.json': JSON.stringify({compilerOptions: options, include: ['src']}),
            'src/index.ts': 'export function create(): string { return "client"; }\nexport const shared = 1;',
            'src/server.ts': 'export function create(): number { return 1; }',
            'src/query/index.ts': 'export const query = 1;',
            'src/query/server.ts': 'export const serverQuery = 2;',
          },
          'typescript-public-api',
        ),
      )
    ).entities
      .filter(node => node.kind !== 'member')
      .map(node => `${stringData(node, 'subpath')} ${node.label}`)
      .toSorted()
  // Nested format conditions under `react-server`, as bundlers emit them, and a subpath of its own.
  const dual = (stem: string): Record<string, Json> => ({
    import: {types: `./dist/${stem}.d.mts`, default: `./dist/${stem}.mjs`},
    require: {types: `./dist/${stem}.d.cts`, default: `./dist/${stem}.cjs`},
  })
  assert.deepEqual(
    await labels({
      '.': {'react-server': dual('server'), ...dual('index')},
      './query': {'react-server': './dist/query/server.js', default: './dist/query/index.js'},
    }),
    ['. (react-server) create', '. create', '. shared', './query (react-server) serverQuery', './query query'],
  )
  // Conditions reaching the default's source, or listed after `types` or `default` where TypeScript never reaches
  // them, add nothing.
  const unlabelled = ['. create', '. shared']
  assert.deepEqual(await labels({'.': {'react-server': './dist/index.js', node: dual('index'), default: './dist/index.js'}}), unlabelled)
  assert.deepEqual(
    await labels({'.': {types: './dist/index.d.ts', 'react-server': './dist/server.js', default: './dist/index.js'}}),
    unlabelled,
  )
  assert.deepEqual(await labels({'.': {default: './dist/index.js', 'react-server': './dist/server.js'}}), unlabelled)
  // That includes the format conditions after them, and the conditions nested in those, whose sources needn't exist.
  assert.deepEqual(
    await labels({'.': {default: './dist/index.js', import: {'react-server': './dist/missing.js', default: './dist/index.js'}}}),
    unlabelled,
  )
  // A `default` that can match nothing falls through to the conditions after it.
  assert.deepEqual(await labels({'.': {default: {'react-server': './dist/server.js'}, browser: './dist/index.js'}}), [
    '. (browser) create',
    '. (browser) shared',
    '. (react-server) create',
  ])
  // Conditions that all reach one source, without a default, are the subpath's one entry.
  assert.deepEqual(await labels({'.': {node: './dist/index.js', browser: {types: './dist/index.d.ts'}}}), unlabelled)
  // A nested condition reaching its enclosing condition's source is that condition's entry.
  assert.deepEqual(
    await labels({'.': {'react-server': {node: './dist/server.js', default: './dist/server.js'}, default: './dist/index.js'}}),
    ['. (react-server) create', '. create', '. shared'],
  )
  // A nested condition reaching a source of its own is labelled with every condition on the way.
  assert.deepEqual(
    await labels({'.': {'react-server': {node: './dist/query/server.js', default: './dist/server.js'}, default: './dist/index.js'}}),
    ['. (react-server) create', '. (react-server, node) serverQuery', '. create', '. shared'],
  )
})
test('tsconfig programs honor JSONC, extends, excludes and checker path aliases', async t => {
  const context = await fixture(
    t,
    {
      'tsconfig.base.json':
        '{ "compilerOptions": { "target":"ES2022", "module":"ESNext", "moduleResolution":"Bundler", "strict":true, "skipLibCheck":true, "types":[], "baseUrl":".", "paths":{"@models/*":["src/*"]} } }',
      'tsconfig.json': '{ // JSONC\n "extends":"./tsconfig.base.json", "include":["src/**/*.ts"], "exclude":["src/ignored.ts"] }',
      'src/index.ts': 'export { Value as PublicValue } from "@models/value";',
      'src/value.ts': 'export interface Value { id: number }',
      'src/ignored.ts': 'const broken: number = "wrong";',
    },
    'typescript-public-api',
    {entrypoints: {'.': 'src/index.ts'}},
  )
  const state = await collectTypeScript(context)
  assert.ok(state.entities.some(node => node.label === 'PublicValue'))
})
test('untracked installed declarations are read through guarded module resolution', async t => {
  const context = await fixture(
    t,
    {
      'index.ts': 'import { Thing } from "external"; export function read(value: Thing): string { return value.name; }',
      'node_modules/external/package.json': '{"name":"external","types":"./types.d.ts"}',
      'node_modules/external/types.d.ts': 'export interface Thing { name: string }',
    },
    'typescript-public-api',
  )
  context.files = context.files.filter(file => !file.startsWith('node_modules/'))
  const state = await collectTypeScript(context)
  assert.match(stringData(state.entities[0], 'signature'), /Thing/u)
})
test('tsconfig default ambient type discovery respects installed @types packages', async t => {
  const context = await fixture(
    t,
    {
      'tsconfig.json':
        '{"compilerOptions":{"target":"ES2022","module":"ESNext","moduleResolution":"Bundler","skipLibCheck":true},"include":["index.ts"]}',
      'index.ts': 'export const value: number = fixtureAmbient;',
      'node_modules/@types/fixture-runtime/package.json': '{"name":"@types/fixture-runtime","types":"index.d.ts"}',
      'node_modules/@types/fixture-runtime/index.d.ts': 'declare const fixtureAmbient: number;',
    },
    'typescript-public-api',
  )
  context.files = context.files.filter(file => !file.startsWith('node_modules/'))
  assert.match(stringData((await collectTypeScript(context)).entities[0], 'signature'), /value: number/u)
})
test('a program scoped to entry points keeps the ambient type packages its tsconfig loads', async t => {
  // As trpc's before #8118: `types` leaves out the global package, which a test file the tsconfig includes loads.
  const context = await fixture(
    t,
    {
      'tsconfig.json': JSON.stringify({
        compilerOptions: {strict: true, module: 'ESNext', moduleResolution: 'Bundler', skipLibCheck: true, types: []},
        include: ['src'],
      }),
      'src/index.ts': 'export function open(): FixtureDisposable { return {dispose() {}} }\nexport interface Options { path: string }',
      'src/index.test.ts': '/// <reference types="fixture-node" />\nimport "fixture-augment"\nexport {}',
      'node_modules/@types/fixture-node/package.json': '{"name":"@types/fixture-node","types":"index.d.ts"}',
      'node_modules/@types/fixture-node/index.d.ts': 'interface FixtureDisposable { dispose(): void }',
      // A module only a test imports, which augments the API's own types: not a global, so it is left out.
      'node_modules/fixture-augment/package.json': '{"name":"fixture-augment","types":"index.d.ts"}',
      'node_modules/fixture-augment/index.d.ts': 'declare module "../../src/index" { interface Options { injected: true } }\nexport {}',
    },
    'typescript-public-api',
    {tsconfig: 'tsconfig.json', entrypoints: {'.': 'src/index.ts'}},
  )
  context.files = context.files.filter(file => !file.startsWith('node_modules/'))
  const state = await collectTypeScript(context)
  assert.equal(
    stringData(
      state.entities.find(node => node.label === 'open'),
      'signature',
    ),
    'open(): FixtureDisposable',
  )
  // Its globals add no declarations to the API, which only entry points give, and a test-only augmentation adds none.
  assert.deepEqual(
    state.entities.map(node => node.label),
    ['Options', 'path', 'open'],
  )
})
test('an ambient type package a narrowed program keeps is no API package, even when the root manifest shares a name', async t => {
  // A monorepo whose root manifest has its main workspace package's name: the installed `@types` package the narrowed
  // program keeps as a root sits under `node_modules`, which only the root manifest's directory contains.
  const context = await fixture(
    t,
    {
      'package.json': JSON.stringify({name: '@acme/core', private: true}),
      'packages/core/package.json': JSON.stringify({name: '@acme/core', types: './index.ts'}),
      'packages/core/tsconfig.json': JSON.stringify({
        compilerOptions: {strict: true, module: 'ESNext', moduleResolution: 'Bundler', skipLibCheck: true, types: ['fixture-node']},
        include: ['.'],
      }),
      'packages/core/index.ts': 'export function open(): FixtureDisposable { return {dispose() {}} }',
      'node_modules/@types/fixture-node/package.json': '{"name":"@types/fixture-node","types":"index.d.ts"}',
      'node_modules/@types/fixture-node/index.d.ts': 'interface FixtureDisposable { dispose(): void }',
    },
    'typescript-public-api',
    {tsconfig: 'packages/core/tsconfig.json', entrypoints: {'.': 'packages/core/index.ts'}},
  )
  context.files = context.files.filter(file => !file.startsWith('node_modules/'))
  const state = await collectTypeScript(context)
  assert.deepEqual(
    state.entities.map(node => node.label),
    ['open'],
  )
})
test("`--only` reads one of a group's tsconfigs with the entry points it owns in the group", async t => {
  const options = {compilerOptions: {strict: true, module: 'ESNext', moduleResolution: 'Bundler', skipLibCheck: true, types: []}}
  const context = await fixture(
    t,
    {
      'package.json': JSON.stringify({name: 'workspace', private: true}),
      'packages/a/package.json': JSON.stringify({name: '@acme/a', types: './index.ts'}),
      'packages/a/tsconfig.json': JSON.stringify({...options, include: ['.']}),
      'packages/a/index.ts': 'export const alpha = 1',
      'packages/b/package.json': JSON.stringify({name: '@acme/b', types: './index.ts'}),
      'packages/b/tsconfig.json': JSON.stringify({...options, include: ['.']}),
      'packages/b/index.ts': 'export const beta = 2',
      'packages/c/package.json': JSON.stringify({name: '@acme/c', types: './index.ts'}),
      'packages/c/tsconfig.json': JSON.stringify({...options, include: ['.']}),
      'packages/c/index.ts': 'export const gamma = 3',
    },
    'typescript-public-api',
    {
      tsconfigs: ['packages/a/tsconfig.json', 'packages/b/tsconfig.json', 'packages/c/tsconfig.json'],
      // Each package's map, as explore writes them.
      entrypoints: [{'.': 'packages/a/index.ts'}, {'.': './packages/b/index.ts'}],
    },
  )
  const labels = async (only?: string) => (await collectTypeScript({...context, only})).entities.map(entity => entity.label)
  assert.deepEqual(await labels(), ['alpha', 'beta'])
  assert.deepEqual(await labels('packages/a/tsconfig.json'), ['alpha'])
  assert.deepEqual(await labels('packages/b/tsconfig.json'), ['beta'])
  // A tsconfig the entry points don't reach adds nothing, as in the group.
  assert.deepEqual(await labels('packages/c/tsconfig.json'), [])
  await assert.rejects(collectTypeScript({...context, only: 'packages/d/tsconfig.json'}), /is not one of the definition's/u)
  // Read alone, it names the packages it read.
  assert.deepEqual((await collectTypeScript({...context, only: 'packages/a/tsconfig.json'})).metadata?.packages, [
    {name: '@acme/a', directory: 'packages/a'},
  ])
  // Entry points no package manifest holds are the repository root's API, read alone as together.
  const rootless = structuredClone(context)
  rootless.files = rootless.files.filter(file => !file.endsWith('package.json'))
  assert.deepEqual(
    (await collectTypeScript({...rootless, only: 'packages/a/tsconfig.json'})).entities.map(entity => entity.label),
    ['alpha'],
  )
  // One map is one package's API: one naming two tsconfigs' sources can't be read apart.
  const spanning = structuredClone(context)
  spanning.input.projection.definition.inputs = {
    tsconfigs: ['packages/a/tsconfig.json', 'packages/b/tsconfig.json'],
    entrypoints: [{'.': 'packages/a/index.ts', './b': 'packages/b/index.ts'}],
  }
  await assert.rejects(collectTypeScript({...spanning, only: 'packages/b/tsconfig.json'}), /can't be read apart/u)
  // Nor can a package whose separate items different tsconfigs own (`packages/a/b/tsconfig.json` is in `@acme/a`).
  const split = structuredClone(context)
  split.input.projection.definition.inputs = {
    tsconfigs: ['packages/a/tsconfig.json', 'packages/a/b/tsconfig.json'],
    entrypoints: [{'.': 'packages/a/index.ts'}, {'./b': 'packages/a/b/index.ts'}],
  }
  await mkdir(path.join(context.input.repository.root, 'packages/a/b'), {recursive: true})
  await writeFile(path.join(context.input.repository.root, 'packages/a/b/index.ts'), 'export const inner = 4')
  await writeFile(path.join(context.input.repository.root, 'packages/a/b/tsconfig.json'), JSON.stringify({...options, include: ['.']}))
  split.files = [...split.files, 'packages/a/b/index.ts', 'packages/a/b/tsconfig.json']
  await assert.rejects(collectTypeScript({...split, only: 'packages/a/tsconfig.json'}), /can't be read apart from them/u)
})
test("`--only` keeps the group's packages: a solution read alone adds none the group leaves out", async t => {
  const options = {compilerOptions: {strict: true, module: 'ESNext', moduleResolution: 'Bundler', skipLibCheck: true, types: []}}
  const context = await fixture(
    t,
    {
      'package.json': JSON.stringify({name: 'workspace', private: true}),
      'packages/a/package.json': JSON.stringify({name: '@acme/a', types: './index.ts'}),
      'packages/a/tsconfig.json': JSON.stringify({...options, include: ['.']}),
      'packages/a/index.ts': 'export const alpha = 1',
      // A package-local solution: no files of its own, referencing another package's project.
      'packages/s/package.json': JSON.stringify({name: '@acme/s', private: true}),
      'packages/s/tsconfig.json': JSON.stringify({files: [], references: [{path: '../c'}]}),
      'packages/c/package.json': JSON.stringify({name: '@acme/c', types: './index.ts'}),
      'packages/c/tsconfig.json': JSON.stringify({compilerOptions: {...options.compilerOptions, composite: true}, include: ['.']}),
      'packages/c/index.ts': 'export const gamma = 3',
    },
    'typescript-public-api',
    {tsconfigs: ['packages/a/tsconfig.json', 'packages/s/tsconfig.json']},
  )
  const labels = async (only?: string) => (await collectTypeScript({...context, only})).entities.map(entity => entity.label)
  // Read together, the group's packages are those its tsconfigs are in: `@acme/c`, which the solution reaches, isn't.
  assert.deepEqual(await labels(), ['alpha'])
  assert.deepEqual(await labels('packages/a/tsconfig.json'), ['alpha'])
  assert.deepEqual(await labels('packages/s/tsconfig.json'), [])
})
test('actionable diagnostics and missing config/entrypoints fail instead of empty success', async t => {
  await assert.rejects(
    collectTypeScript(await fixture(t, {'index.ts': 'export const x: number = "bad";'}, 'typescript-public-api')),
    /index\.ts:1: TS2322/u,
  )
  await assert.rejects(
    collectTypeScript(await fixture(t, {'index.ts': 'export const = ;'}, 'typescript-public-api')),
    /TypeScript analysis failed/u,
  )
  await assert.rejects(
    collectTypeScript(await fixture(t, {'index.ts': 'export const x = 1;'}, 'typescript-public-api', {tsconfig: 'missing.json'})),
    /ENOENT|Missing/u,
  )
  await assert.rejects(
    collectTypeScript(await fixture(t, {'package.json': '{"name":"app"}', 'index.ts': 'export const x = 1;'}, 'typescript-public-api')),
    /Cannot identify the public API. Define \x60package.json\x60 \x60exports\x60 or \x60types\x60/u,
  )
})
test('a repository with no declared public API fails before any program is built', async t => {
  // Building the program would fail on the reference leaving the repository; finding no public API comes first.
  const files = {
    'package.json': '{"name":"app"}',
    'tsconfig.json': '{"references":[{"path":"../outside"}]}',
    'index.ts': 'export const x = 1;',
  }
  await assert.rejects(collectTypeScript(await fixture(t, files, 'typescript-public-api')), /^Error: Cannot identify the public API\./u)
  // Entry points, or a manifest that declares them, still build it, and fail on the reference.
  await assert.rejects(
    collectTypeScript(await fixture(t, files, 'typescript-public-api', {entrypoints: ['index.ts']})),
    /references must stay within the repository/u,
  )
  await assert.rejects(
    collectTypeScript(await fixture(t, {...files, 'package.json': '{"name":"app","types":"index.ts"}'}, 'typescript-public-api')),
    /references must stay within the repository/u,
  )
})
test('unsafe paths and symlinks leaving the repository are rejected; symlinks inside it are followed', async t => {
  const context = await fixture(t, {'index.ts': 'export const value = 1;'}, 'typescript-public-api')
  const escaping = structuredClone(context)
  escaping.input.projection.definition.inputs = {entrypoints: ['../outside.ts']}
  await assert.rejects(collectTypeScript(escaping), /Path must stay within/u)
  const root = context.input.repository.root
  await symlink(path.join(root, 'index.ts'), path.join(root, 'linked.ts'))
  // An in-repository link is an alias of its target, never a second source.
  const followed = await collectTypeScript({...context, files: [...context.files, 'linked.ts']})
  assert.deepEqual(
    followed.entities.map(node => node.label),
    ['value'],
  )
  const outside = await fixture(t, {'secret.ts': 'export const secret = 1;'}, 'typescript-public-api')
  await symlink(path.join(outside.input.repository.root, 'secret.ts'), path.join(root, 'escape.ts'))
  await assert.rejects(collectTypeScript({...context, files: [...context.files, 'escape.ts']}), /symlinks that leave the repository/u)
})
/** A materialized revision of an npm workspace, without `node_modules`, and the user's checkout of it, installed. */
async function materializedWithCheckout(t: TestContext): Promise<{context: Fixture; checkout: string}> {
  const workspace = {
    'package.json': JSON.stringify({name: 'workspace', private: true, workspaces: ['packages/*']}),
    'packages/shapes/package.json': JSON.stringify({name: '@acme/shapes', type: 'module', exports: {'.': {types: './src/index.ts'}}}),
  }
  // The examined revision: no node_modules, as the runner materializes it.
  const context = await fixture(
    t,
    {
      ...workspace,
      'packages/client/package.json': JSON.stringify({name: '@acme/client', exports: {'.': {types: './src/index.ts'}}}),
      'packages/client/tsconfig.json': JSON.stringify({
        compilerOptions: {target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, types: [], noEmit: true},
        include: ['src/**/*.ts'],
      }),
      'packages/client/src/index.ts':
        'import type {Shape} from "@acme/shapes"; import type {Money} from "@acme/money"; export function price(shape: Shape, rate: Money, side: keyof Shape): Money { return {...rate, amount: rate.amount * shape[side]} }',
      'packages/shapes/src/index.ts': 'export interface Shape { width: number; height: number }',
    },
    'typescript-public-api',
    {tsconfig: 'packages/client/tsconfig.json'},
  )
  // The user's checkout: installed packages, a workspace link and an older working copy of the linked package.
  const checkout = path.join(fixtureDirectory, `.checkout-${randomUUID()}`)
  t.after(() => rm(checkout, {recursive: true, force: true}))
  await installToolchain(checkout)
  for (const [file, text] of Object.entries({
    ...workspace,
    'packages/shapes/src/index.ts': 'export interface Shape { width: number }',
    'node_modules/@acme/money/package.json': JSON.stringify({name: '@acme/money', types: './index.d.ts'}),
    'node_modules/@acme/money/index.d.ts': 'export interface Money { amount: number; currency: string }',
  })) {
    await mkdir(path.dirname(path.join(checkout, file)), {recursive: true})
    await writeFile(path.join(checkout, file), text)
  }
  await symlink(path.join(checkout, 'packages/shapes'), path.join(checkout, 'node_modules/@acme/shapes'), 'dir')
  return {context, checkout}
}
test('a materialized revision reads installed dependencies from the checkout, and workspace packages from the revision', async t => {
  const {context, checkout} = await materializedWithCheckout(t)
  const state = await collectTypeScript({...context, checkout})
  const price = state.entities.find(node => node.label === 'price')
  // `Shape` is the revision's (with `height`), `Money` the installed package's declaration; each is spelled by name.
  assert.equal(price?.data?.signature, 'price(shape: Shape, rate: Money, side: "height" | "width"): Money')
  assert.ok(state.entities.every(node => !node.evidence?.some(item => item.source.includes('node_modules'))))
  // Links in the checkout may not leave it.
  const outside = path.join(fixtureDirectory, `.outside-${randomUUID()}`)
  t.after(() => rm(outside, {recursive: true, force: true}))
  await mkdir(outside, {recursive: true})
  await writeFile(path.join(outside, 'package.json'), JSON.stringify({name: '@acme/money', types: './index.d.ts'}))
  await rm(path.join(checkout, 'node_modules/@acme/money'), {recursive: true})
  await symlink(outside, path.join(checkout, 'node_modules/@acme/money'), 'dir')
  await assert.rejects(collectTypeScript({...context, checkout}), /symlinks that leave the repository/u)
})
test("a revision lent the checkout's installed packages reads them as the checkout's, and no other link that leaves it", async t => {
  const {context, checkout} = await materializedWithCheckout(t)
  const root = context.input.repository.root
  // As the runner lends them: a `node_modules` and `@acme` of the revision's own, each installed entry a link to the
  // checkout's at the same path, and the workspace package's to the revision's own source.
  await mkdir(path.join(root, 'node_modules/@acme'), {recursive: true})
  await symlink(path.join(checkout, 'node_modules/typescript'), path.join(root, 'node_modules/typescript'), 'dir')
  await symlink(path.join(checkout, 'node_modules/@acme/money'), path.join(root, 'node_modules/@acme/money'), 'dir')
  await symlink(path.join(root, 'packages/shapes'), path.join(root, 'node_modules/@acme/shapes'), 'dir')
  const signature = async (from: Fixture) =>
    (await collectTypeScript({...from, checkout})).entities.find(node => node.label === 'price')?.data?.signature
  // As without them: `Shape` is the revision's (with `height`), `Money` the installed package's.
  assert.equal(await signature(context), 'price(shape: Shape, rate: Money, side: "height" | "width"): Money')
  // In a workspace whose commit tracks files in that `node_modules`, they're lent beside them.
  await writeFile(path.join(root, 'node_modules/README.md'), 'Tracked.')
  execFileSync('git', ['init', '--quiet', '--template='], {cwd: root})
  execFileSync('git', ['add', 'node_modules/README.md'], {cwd: root})
  await writeFile(path.join(root, '.gitignore'), 'node_modules/@acme/\nnode_modules/typescript\n')
  const workspace = {...context, input: {...context.input, repository: {...context.input.repository, mode: 'workspace' as const}}}
  assert.equal(await signature(workspace), 'price(shape: Shape, rate: Money, side: "height" | "width"): Money')
  // A link that leaves the revision for anything but the checkout's own entry at that path is still refused.
  await rm(path.join(root, 'node_modules/@acme/money'))
  await symlink(path.join(checkout, 'node_modules/@acme'), path.join(root, 'node_modules/@acme/money'), 'dir')
  await assert.rejects(signature(context), /symlinks that leave the repository/u)
})
test('a workspace reads installed packages from the checkout it names, never packages earlier installs left there', async t => {
  const context = await fixture(
    t,
    {
      // The return type, inferred, is the installed package's.
      'index.ts': 'import type {Money} from "money"; export function total(rate: Money) { return rate.amount }',
      // Left by an earlier install in the workspace: ignored, so the revision doesn't list it.
      'node_modules/money/package.json': JSON.stringify({name: 'money', types: './index.d.ts'}),
      'node_modules/money/index.d.ts': 'export interface Money { amount: string }',
    },
    'typescript-public-api',
  )
  // A workspace lists its files with Git, which ignores the leftover packages.
  const root = context.input.repository.root
  execFileSync('git', ['init', '--quiet', '--template='], {cwd: root})
  await writeFile(path.join(root, '.gitignore'), 'node_modules/\n')
  const workspace = {...context, input: {...context.input, repository: {...context.input.repository, mode: 'workspace' as const}}}
  const checkout = path.join(fixtureDirectory, `.checkout-${randomUUID()}`)
  t.after(() => rm(checkout, {recursive: true, force: true}))
  await installToolchain(checkout)
  for (const [file, text] of Object.entries({
    'node_modules/money/package.json': JSON.stringify({name: 'money', types: './index.d.ts'}),
    'node_modules/money/index.d.ts': 'export interface Money { amount: number }',
  })) {
    await mkdir(path.dirname(path.join(checkout, file)), {recursive: true})
    await writeFile(path.join(checkout, file), text)
  }
  const signature = async () =>
    (await collectTypeScript({...workspace, checkout})).entities.find(node => node.label === 'total')?.data?.signature
  assert.equal(await signature(), 'total(rate: Money): number')
  // Packages the revision lists are its own.
  await rm(path.join(root, '.gitignore'))
  assert.equal(await signature(), 'total(rate: Money): string')
})
test("inherited library members cite the repository declaration, never the compiler's lib files", async t => {
  const context = await fixture(
    t,
    {'index.ts': 'export class HttpError extends Error {\n  constructor(readonly status: number) { super() }\n}'},
    'typescript-public-api',
  )
  const state = await collectTypeScript(context)
  const message = state.entities.find(node => node.id.endsWith(':instance:message'))
  assert.deepEqual(message?.evidence, [{kind: 'typescript', source: 'index.ts', location: {line: 1, column: 1}}])
  const sources = state.entities.flatMap(node => node.evidence ?? []).map(item => item.source)
  assert.deepEqual([...new Set(sources)], ['index.ts'])
})
test('run on a checkout, installed packages and tagged build caches are not program sources', async t => {
  const context = await fixture(
    t,
    {
      'index.ts': 'export const value = 1;',
      // Without a tsconfig every listed source is a root: these would fail if listed.
      'target/CACHEDIR.TAG': 'Signature: 8a477f597d28d172789f06886806bc55',
      'target/debug/broken.ts': 'export const broken: number = "wrong";',
      'node_modules/unrelated/broken.ts': 'export const broken: number = "wrong";',
    },
    'typescript-public-api',
  )
  assert.deepEqual(
    (await collectTypeScript(context)).entities.map(node => node.label),
    ['value'],
  )
})
test('a byte order mark before a manifest is ignored, and only the API packages’ manifests are parsed', async t => {
  const bom = '\uFEFF'
  const context = await fixture(
    t,
    {
      'package.json': bom + JSON.stringify({name: '@example/app', types: './index.ts'}),
      'tsconfig.json': bom + JSON.stringify({compilerOptions: {strict: true, types: [], noEmit: true}, files: ['index.ts']}),
      'index.ts': 'export const value = 1',
      // Unrelated fixtures (as in vite's playground): one with a byte order mark, one that isn't JSON.
      'playground/utf8-bom-package/package.json': bom + JSON.stringify({name: '@example/utf8-bom-package', main: './index.js'}),
      'fixtures/broken/package.json': '{"name": "broken",',
    },
    'typescript-public-api',
    {tsconfig: 'tsconfig.json'},
  )
  const state = await collectTypeScript(context)
  assert.deepEqual(
    state.entities.map(node => [node.label, node.data?.package]),
    [['value', '@example/app']],
  )
  // The API package's own manifest must still be JSON.
  await writeFile(path.join(context.input.repository.root, 'package.json'), '{"name": "@example/app",')
  await assert.rejects(collectTypeScript(context), /Invalid package manifest \x60package\.json\x60/u)
})
test('a monorepo: workspace symlinks are followed and only the selected packages need unique names', async t => {
  const context = await fixture(
    t,
    {
      'package.json': JSON.stringify({name: 'workspace', private: true, workspaces: ['packages/*', 'examples/*']}),
      'packages/client/package.json': JSON.stringify({name: '@acme/client', exports: {'.': {types: './src/index.ts'}}}),
      'packages/client/tsconfig.json': JSON.stringify({
        compilerOptions: {target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, types: [], noEmit: true},
        include: ['src/**/*.ts'],
      }),
      'packages/client/src/index.ts':
        'import type {Shape} from "@acme/shapes"; export function area(shape: Shape): number { return shape.width * shape.height }',
      'packages/shapes/package.json': JSON.stringify({name: '@acme/shapes', type: 'module', exports: {'.': {types: './src/index.ts'}}}),
      'packages/shapes/src/index.ts': 'export interface Shape { width: number; height: number }',
      // Unrelated fixtures that reuse a package name: not part of the selected program.
      'examples/one/package.json': JSON.stringify({name: 'example', types: './index.ts'}),
      'examples/one/index.ts': 'export const one = 1',
      'examples/two/package.json': JSON.stringify({name: 'example', types: './index.ts'}),
      'examples/two/index.ts': 'export const two = 2',
    },
    'typescript-public-api',
    {tsconfig: 'packages/client/tsconfig.json'},
  )
  const root = context.input.repository.root
  // The package manager's workspace link, untracked like the rest of node_modules.
  await mkdir(path.join(root, 'node_modules/@acme'), {recursive: true})
  await symlink(path.join(root, 'packages/shapes'), path.join(root, 'node_modules/@acme/shapes'), 'dir')
  const state = await collectTypeScript(context)
  const area = state.entities.find(node => node.label === 'area')
  assert.equal(area?.data?.package, '@acme/client')
  // `Shape` resolved through the link (not `any`); another package's declared type is spelled by name.
  assert.equal(area.data.signature, 'area(shape: Shape): number')
  // The dependency isn't exported itself, and nothing is attributed to node_modules.
  assert.ok(!state.entities.some(node => node.data?.package === '@acme/shapes' || node.data?.package === 'example'))
  assert.ok(state.entities.every(node => !node.evidence?.some(item => item.source.includes('node_modules'))))
  // Selecting the duplicates themselves still fails.
  const both = structuredClone(context)
  both.input.projection.definition.inputs = {entrypoints: {'.': 'examples/one/index.ts', './two': 'examples/two/index.ts'}}
  await assert.rejects(collectTypeScript(both), /Duplicate package name \x60example\x60/u)
})
test('grouped packages are each checked under their own tsconfig, even one whose `include` leaves out the entry point', async t => {
  const compilerOptions = {strict: true, types: [], module: 'ESNext', moduleResolution: 'Bundler', noEmit: true}
  const context = await fixture(
    t,
    {
      'package.json': JSON.stringify({name: 'workspace', private: true, workspaces: ['packages/*']}),
      'packages/plain/package.json': JSON.stringify({name: '@acme/plain', types: './index.d.ts'}),
      'packages/plain/tsconfig.json': JSON.stringify({compilerOptions, include: ['**/*.js']}),
      'packages/plain/index.d.ts': 'export declare const plain: number;',
      // Declarations the compiler skips only under this package's own `skipLibCheck`.
      'packages/lenient/package.json': JSON.stringify({name: '@acme/lenient', types: './index.d.ts'}),
      'packages/lenient/tsconfig.json': JSON.stringify({compilerOptions: {...compilerOptions, skipLibCheck: true}, include: ['index.js']}),
      'packages/lenient/index.d.ts': [
        'export declare function run(): number;',
        'interface Merged { value: string }',
        'interface Merged { value: number }',
      ].join('\n'),
      // A solution whose project has the options: the project checks the entry point, never the solution.
      'packages/solved/package.json': JSON.stringify({name: '@acme/solved', types: './index.d.ts'}),
      'packages/solved/tsconfig.json': JSON.stringify({files: [], references: [{path: './tsconfig.lib.json'}]}),
      'packages/solved/tsconfig.lib.json': JSON.stringify({compilerOptions: {...compilerOptions, skipLibCheck: true}, include: ['src']}),
      'packages/solved/src/index.js': 'export const solved = 1;',
      'packages/solved/index.d.ts': [
        'export declare const solved: number;',
        'interface Twice { value: string }',
        'interface Twice { value: number }',
      ].join('\n'),
      // A repository-wide solution, listed first and named longer, is above every package but nearest to none, and a
      // project it references that is listed too keeps its own options.
      'tsconfig.workspace-declarations-build.json': JSON.stringify({files: [], references: [{path: './packages/lenient'}]}),
    },
    'typescript-public-api',
    {
      entrypoints: [{'.': 'packages/plain/index.d.ts'}, {'.': 'packages/lenient/index.d.ts'}, {'.': 'packages/solved/index.d.ts'}],
      tsconfigs: [
        'tsconfig.workspace-declarations-build.json',
        'packages/plain/tsconfig.json',
        'packages/lenient/tsconfig.json',
        'packages/solved/tsconfig.json',
      ],
    },
  )
  const state = await collectTypeScript(context)
  assert.ok(['plain', 'run', 'solved'].every(label => state.entities.some(node => node.label === label)))
})
test("a declaration bundle its tsconfig doesn't include is read apart from the sources it was built from", async t => {
  // As SvelteKit's: a dts-buddy bundle beside the package's sources, which import the ambient file it copies.
  const options = {strict: true, types: [], noEmit: true, allowJs: true, module: 'nodenext', moduleResolution: 'nodenext'}
  const ambient =
    "declare module '$app/types' {\n  export type RouteId = string;\n}\ndeclare namespace App {\n  export interface Locals {}\n}"
  const files = {
    'package.json': JSON.stringify({name: 'workspace', private: true}),
    'packages/kit/package.json': JSON.stringify({
      name: 'kit',
      exports: {'.': {types: './types/index.d.ts'}, './internal/types': {types: './src/exports/internal/types.d.ts'}},
    }),
    'packages/kit/tsconfig.json': JSON.stringify({compilerOptions: options, include: ['src/**/*']}),
    'packages/kit/src/types/ambient.d.ts': ambient,
    'packages/kit/src/exports/public.d.ts': "import '../types/ambient.js';\nexport interface Config { name: string }",
    'packages/kit/src/exports/internal/types.d.ts': 'export type Internal = number;',
    'packages/kit/types/index.d.ts': `declare module 'kit' {\n  export interface Config { name: string; label: string | null }\n}\n${ambient}`,
    'packages/adapter/package.json': JSON.stringify({name: 'adapter', types: './index.d.ts'}),
    // Its own entry point included, and without `strict`: kit's bundle, which it imports, is still read with kit's options.
    'packages/adapter/tsconfig.json': JSON.stringify({
      compilerOptions: {...options, strict: false, paths: {kit: ['../kit/types/index']}},
      include: ['index.js', 'index.d.ts'],
    }),
    'packages/adapter/index.js': 'export default () => ({name: "adapter"});',
    'packages/adapter/index.d.ts': "import type {Config} from 'kit';\nexport default function adapter(): Config;",
  }
  const kit = {'.': 'packages/kit/types/index.d.ts', './internal/types': 'packages/kit/src/exports/internal/types.d.ts'}
  const labels = async (inputs: Record<string, Json>): Promise<string[]> =>
    (await collectTypeScript(await fixture(t, files, 'typescript-public-api', inputs))).entities
      .filter(node => node.kind !== 'member')
      .map(node => node.label)
      .toSorted()
  assert.deepEqual(await labels({tsconfig: 'packages/kit/tsconfig.json', entrypoints: kit}), ['Config', 'Internal'])
  assert.deepEqual(
    await labels({
      tsconfigs: ['packages/kit/tsconfig.json', 'packages/adapter/tsconfig.json'],
      entrypoints: [kit, {'.': 'packages/adapter/index.d.ts'}],
    }),
    ['Config', 'Internal', 'default'],
  )
  const grouped = await collectTypeScript(
    await fixture(t, files, 'typescript-public-api', {
      tsconfigs: ['packages/adapter/tsconfig.json', 'packages/kit/tsconfig.json'],
      entrypoints: [{'.': 'packages/adapter/index.d.ts'}, kit],
    }),
  )
  assert.equal(
    stringData(
      grouped.entities.find(node => node.label === 'label'),
      'signature',
    ),
    'label: null | string',
  )
})
test('composite projects reference unbuilt projects by source, and entry points keep ambient declarations', async t => {
  const compilerOptions = {
    composite: true,
    strict: true,
    types: [],
    module: 'ESNext',
    moduleResolution: 'Bundler',
    outDir: 'dist',
    rootDir: 'src',
  }
  const context = await fixture(
    t,
    {
      'package.json': JSON.stringify({name: 'workspace', private: true, workspaces: ['packages/*']}),
      'packages/core/package.json': JSON.stringify({name: '@acme/core', types: './dist/index.d.ts'}),
      'packages/core/tsconfig.json': JSON.stringify({compilerOptions, include: ['src']}),
      'packages/core/src/index.ts': 'export interface Shape { width: number }',
      'packages/client/package.json': JSON.stringify({name: '@acme/client', types: './dist/index.d.ts'}),
      'packages/client/tsconfig.json': JSON.stringify({compilerOptions, include: ['src'], references: [{path: '../core'}]}),
      'packages/client/src/deno.d.ts': 'declare namespace Deno { const version: { deno: string } }',
      'packages/client/src/globals.ts': 'export {}; declare global { interface Shape { origin?: number } }',
      'packages/client/src/runtime.ts': 'export const runtime = (shape: Shape): string => Deno.version.deno + String(shape.origin ?? 0);',
      'packages/client/src/index.ts':
        'import type {Shape} from "@acme/core"; export {runtime} from "./runtime.js"; export function area(shape: Shape): number { return shape.width }',
    },
    'typescript-public-api',
    {tsconfig: 'packages/client/tsconfig.json'},
  )
  const root = context.input.repository.root
  await mkdir(path.join(root, 'node_modules/@acme'), {recursive: true})
  await symlink(path.join(root, 'packages/core'), path.join(root, 'node_modules/@acme/core'), 'dir')
  const labels = async (inputs: Record<string, Json>): Promise<string[]> => {
    const run = structuredClone(context)
    run.input.projection.definition.inputs = inputs
    return (await collectTypeScript(run)).entities
      .filter(node => node.kind !== 'member')
      .map(node => `${stringData(node, 'package')} ${node.label}`)
      .toSorted()
  }
  // The referenced project is a dependency, not part of the API.
  assert.deepEqual(await labels({tsconfig: 'packages/client/tsconfig.json'}), ['@acme/client area', '@acme/client runtime'])
  // Entry points are roots on top of the tsconfig's ambient declarations, and a composite project needn't list what they reach.
  assert.deepEqual(await labels({tsconfig: 'packages/client/tsconfig.json', entrypoints: {'.': 'packages/client/src/index.ts'}}), [
    '@acme/client area',
    '@acme/client runtime',
  ])
  // A solution tsconfig stands for the projects it references.
  await writeFile(
    path.join(root, 'tsconfig.json'),
    JSON.stringify({files: [], references: [{path: 'packages/core'}, {path: 'packages/client'}]}),
  )
  assert.deepEqual(await labels({tsconfig: 'tsconfig.json'}), ['@acme/client area', '@acme/client runtime', '@acme/core Shape'])
  // Several packages in one program: their tsconfigs, and each package's own subpath map, which may name `.` again.
  const both = ['@acme/client area', '@acme/client runtime', '@acme/core Shape']
  const tsconfigs = ['packages/core/tsconfig.json', 'packages/client/tsconfig.json']
  assert.deepEqual(await labels({tsconfigs}), both)
  assert.deepEqual(
    await labels({tsconfigs, entrypoints: [{'.': 'packages/core/src/index.ts'}, {'.': 'packages/client/src/index.ts'}]}),
    both,
  )
  await assert.rejects(labels({tsconfigs, entrypoints: [{'.': 7}]}), /\x60inputs\.entrypoints\x60 values must be/u)
})
test("a package's own tsconfig selects only that package, even when it includes another's sources", async t => {
  const context = await fixture(
    t,
    {
      'package.json': JSON.stringify({name: 'workspace', private: true}),
      'packages/app/package.json': JSON.stringify({name: '@acme/app', types: './src/index.ts'}),
      'packages/app/tsconfig.json': JSON.stringify({
        compilerOptions: {strict: true, types: [], module: 'ESNext', moduleResolution: 'Bundler'},
        include: ['src', '../shared/src'],
      }),
      'packages/app/src/index.ts': 'export {helper as app} from "../../shared/src/index.js";',
      // Its own API can't be found, which would otherwise fail this package's extraction.
      'packages/shared/package.json': JSON.stringify({name: '@acme/shared', types: './dist/index.d.ts'}),
      'packages/shared/src/index.ts': 'export const helper = 1;',
    },
    'typescript-public-api',
    {tsconfig: 'packages/app/tsconfig.json'},
  )
  assert.deepEqual(
    (await collectTypeScript(context)).entities.map(node => [node.data?.package, node.label]),
    [['@acme/app', 'app']],
  )
  // A solution tsconfig in a package's directory stands for the packages it references.
  const root = context.input.repository.root
  await mkdir(path.join(root, 'packages/group'), {recursive: true})
  await writeFile(path.join(root, 'packages/group/package.json'), JSON.stringify({name: '@acme/group', private: true}))
  await writeFile(path.join(root, 'packages/group/tsconfig.json'), JSON.stringify({files: [], references: [{path: '../app'}]}))
  await writeFile(
    path.join(root, 'packages/app/tsconfig.json'),
    JSON.stringify({
      compilerOptions: {composite: true, strict: true, types: [], module: 'ESNext', moduleResolution: 'Bundler'},
      include: ['src'],
    }),
  )
  await writeFile(path.join(root, 'packages/app/src/index.ts'), 'export const app = 1;')
  const group = structuredClone(context)
  group.files = [...context.files, 'packages/group/package.json', 'packages/group/tsconfig.json']
  group.input.projection.definition.inputs = {tsconfig: 'packages/group/tsconfig.json'}
  assert.deepEqual(
    (await collectTypeScript(group)).entities.map(node => [node.data?.package, node.label]),
    [['@acme/app', 'app']],
  )
})
test('a file linked into an installed package does not link its directory', async t => {
  const context = await fixture(
    t,
    {
      'index.ts': 'import type {One, Two} from "pkg"; export function read(one: keyof One, two: keyof Two): void {}',
      'shared/one.d.ts': 'export interface One { linked: number }',
      'shared/two.d.ts': 'export interface Two { wrong: number }',
      'node_modules/pkg/package.json': JSON.stringify({name: 'pkg', types: './index.d.ts'}),
      'node_modules/pkg/index.d.ts': 'export type {One} from "./one.js"; export type {Two} from "./two.js";',
      'node_modules/pkg/two.d.ts': 'export interface Two { right: number }',
    },
    'typescript-public-api',
    {entrypoints: ['index.ts']},
  )
  const root = context.input.repository.root
  await symlink(path.join(root, 'shared/one.d.ts'), path.join(root, 'node_modules/pkg/one.d.ts'))
  context.files = context.files.filter(file => !file.startsWith('node_modules/'))
  const read = (await collectTypeScript(context)).entities.find(node => node.label === 'read')
  assert.equal(stringData(read, 'signature'), 'read(one: "linked", two: "right"): void')
})
test('compiler resolution cannot follow outside-root imports or unlisted symlinked source', async t => {
  const outside = await fixture(t, {'index.ts': 'export interface Secret { value: string }'}, 'typescript-public-api')
  const context = await fixture(
    t,
    {
      'index.ts': `export { Secret } from ${JSON.stringify(path.join(outside.input.repository.root, 'index.js'))};`,
    },
    'typescript-public-api',
  )
  await assert.rejects(collectTypeScript(context), /TS2307/u)
  await writeFile(path.join(context.input.repository.root, 'index.ts'), 'export { Secret } from "./linked.js";')
  await symlink(path.join(outside.input.repository.root, 'index.ts'), path.join(context.input.repository.root, 'linked.ts'))
  await assert.rejects(collectTypeScript(context), /symlinks/u)
})
test('missing dependencies cannot be downgraded to success-shaped any public APIs', async t => {
  const context = await fixture(
    t,
    {
      'index.ts': 'import type { Missing } from "not-installed"; export function read(value: Missing): Missing { return value; }',
    },
    'typescript-public-api',
  )
  await assert.rejects(collectTypeScript(context), /TS2307/u)
  // There is no input that skips semantic diagnostics.
  context.input.projection.definition.inputs = {diagnostics: 'syntax'}
  await assert.rejects(collectTypeScript(context), /TS2307/u)
})
test("errors outside the public API's declarations are recorded; ones in it, or reaching its types, fail", async t => {
  const files = {
    'package.json': JSON.stringify({name: 'library', types: './src/index.ts'}),
    'tsconfig.json': JSON.stringify({
      compilerOptions: {strict: true, types: [], module: 'ESNext', moduleResolution: 'Bundler'},
      include: ['src'],
    }),
    'src/index.ts': 'import {make} from "./factory.js"; export function greet(name: string): string { return make(name) }',
    'src/factory.ts': 'export const make = (name: string): string => name;',
    // A dependency the installed packages lack, used only inside an implementation, and a type error in a test.
    'src/commands.ts': 'import * as z from "zod/v4"; export const schema = z.object({});',
    'src/index.test.ts': 'const count: number = "one";',
  }
  const state = await collectTypeScript(await fixture(t, files, 'typescript-public-api'))
  assert.equal(stringData(state.entities[0], 'signature'), 'greet(name: string): string')
  const recorded = state.metadata?.limitations
  assert.ok(Array.isArray(recorded))
  const limitations = recorded.filter(item => typeof item === 'string').join('\n')
  assert.match(limitations, /2 errors outside the public API's declarations/u)
  assert.match(limitations, /src\/commands\.ts:1: TS2307/u)
  assert.match(limitations, /src\/index\.test\.ts:1: TS2322/u)
  // An unresolved type that reaches a signature fails, wherever its error is: here only the expanded return shape
  // of a helper in another file carries it.
  await assert.rejects(
    collectTypeScript(
      await fixture(
        t,
        {
          ...files,
          'src/factory.ts': 'import type {Thing} from "not-installed"; export const make = (): {value: Thing} => null!;',
          'src/index.ts': 'import {make} from "./factory.js"; export const value = make();',
        },
        'typescript-public-api',
      ),
    ),
    /TypeScript analysis failed[\s\S]*src\/factory\.ts:1: TS2307/u,
  )
  // A type the API names, from a file it doesn't otherwise declare, is judged as the API's.
  const checked = JSON.stringify({
    compilerOptions: {strict: true, types: [], module: 'ESNext', moduleResolution: 'Bundler'},
    include: ['src'],
  })
  await assert.rejects(
    collectTypeScript(
      await fixture(
        t,
        {
          ...files,
          'tsconfig.json': checked,
          'src/types.d.ts': 'export interface Options { value: Missing }',
          'src/index.ts': 'import type {Options} from "./types.js"; export function read(options: Options): void {}',
        },
        'typescript-public-api',
      ),
    ),
    /src\/types\.d\.ts:1: TS2304/u,
  )
  // So is an error in the configuration, which can change every type.
  await assert.rejects(
    collectTypeScript(
      await fixture(
        t,
        {
          ...files,
          'tsconfig.json': JSON.stringify({compilerOptions: {strict: true, strictNullChecks: 'yes', types: []}, include: ['src']}),
        },
        'typescript-public-api',
      ),
    ),
    /TS5024: Compiler option .strictNullChecks./u,
  )
  // So does an error in a file that declares it, even when the declared type looks right.
  await assert.rejects(
    collectTypeScript(
      await fixture(
        t,
        {...files, 'src/index.ts': 'export function greet(name: string): string { return name.length }'},
        'typescript-public-api',
      ),
    ),
    /src\/index\.ts:1: TS2322/u,
  )
})
test('an analysis failure reports its first error located, by its headline rather than its nested reasons', async t => {
  const files = {
    'package.json': JSON.stringify({name: 'library', types: './src/index.ts'}),
    'tsconfig.json': JSON.stringify({compilerOptions: {strict: true, types: []}, include: ['src']}),
    'src/index.ts': 'export {plugin} from "./plugin.js"',
    // Nested: the property's type, then why each member of its union doesn't fit, `null` last.
    'src/plugin.ts': [
      'interface Options { paths: {sources: string[]} }',
      'const sources: (string | null)[] = []',
      'export const plugin: Options = {paths: {sources}}',
    ].join('\n'),
  }
  await assert.rejects(collectTypeScript(await fixture(t, files, 'typescript-public-api')), (error: HelperFailure) => {
    assert.ok(error.report, 'a failure report')
    const {summary, first} = error.report.failure
    assert.equal(summary, 'TypeScript reported 1 error in the sources the public API reads')
    assert.ok(first, 'its first error')
    assert.deepEqual([first.path, first.line, first.code], ['src/plugin.ts', 3, 'TS2322'])
    assert.match(first.message, /^Type '\(string \| null\)\[\]' is not assignable to type 'string\[\]'\.$/u)
    // The whole explanation stays on stderr.
    assert.match(error.message, /TypeScript analysis failed[\s\S]*Type 'null' is not assignable to type 'string'/u)
    return true
  })
  // So is one whose program is everything its tsconfig includes (no entry points), where finding the API itself fails.
  const unscoped = {
    ...files,
    'src/plugin.ts': 'export const plugin = 1',
    'src/index.ts': 'export {missing} from "./nope.js"\nexport const count: number = "one"',
  }
  const tsconfigOnly = await fixture(t, unscoped, 'typescript-public-api', {tsconfig: 'tsconfig.json'})
  await assert.rejects(collectTypeScript(tsconfigOnly), (error: HelperFailure) => {
    assert.ok(error.report, 'a failure report')
    assert.match(error.report.failure.summary, /^TypeScript reported 2 errors in the sources the public API reads/u)
    assert.deepEqual([error.report.failure.first?.path, error.report.failure.first?.code], ['src/index.ts', 'TS2307'])
    assert.match(error.message, /^Cannot resolve public export \x60library:missing\x60/u)
    return true
  })
  // Errors outside the API's declarations are a warning beside the extraction, located at the first. A warning and a
  // limitation may be shared, so they name where each error is and its code, never TypeScript's message, which quotes
  // the sources (here, the literal).
  const tolerated = await collectTypeScript(
    await fixture(
      t,
      {...files, 'src/plugin.ts': 'export const plugin = 1', 'src/plugin.test.ts': 'const count: 1 = "not-a-token"'},
      'typescript-public-api',
    ),
  )
  assert.deepEqual(tolerated.warnings, [
    {
      message: "TypeScript reported 1 error outside the public API's declarations, which don't reach its types. The first is TS2322",
      path: 'src/plugin.test.ts',
      line: 1,
      code: 'TS2322',
    },
  ])
  const limitations = tolerated.metadata?.limitations
  assert.ok(
    Array.isArray(limitations) &&
      limitations.includes(
        "TypeScript reported 1 error outside the public API's declarations, which don't reach its types:\nsrc/plugin.test.ts:1: TS2322",
      ),
    JSON.stringify(limitations),
  )
  assert.ok(!JSON.stringify(tolerated).includes('not-a-token'), JSON.stringify(tolerated))
})
test('an unresolved type TypeScript reports no error for is named, with where it is written', async t => {
  // `skipLibCheck` skips declaration files, so the compiler reports nothing for these names.
  const failure = collectTypeScript(
    await fixture(
      t,
      {
        'package.json': JSON.stringify({name: 'library', types: './index.d.ts'}),
        'tsconfig.json': JSON.stringify({
          compilerOptions: {strict: true, types: [], skipLibCheck: true, module: 'ESNext', moduleResolution: 'Bundler'},
          include: ['index.d.ts', 'shape.d.ts', 'check.ts'],
        }),
        'index.d.ts': [
          'import type {Thing} from "not-installed";',
          'export {shape} from "./shape.js";',
          'export declare function make(options: Missing): {thing: Thing};',
        ].join('\n'),
        'shape.d.ts': 'export declare const shape: {inner: Gone};',
        // An error the API doesn't reach: listed with the rest, but never the report's summary or first error.
        'check.ts': 'export const count: number = "one"',
      },
      'typescript-public-api',
    ),
  )
  await assert.rejects(failure, (error: HelperFailure) => {
    assert.ok(error.report, 'a failure report')
    const {summary, first} = error.report.failure
    assert.equal(summary, "3 types the public API uses didn't resolve; install the dependencies that declare them")
    // TypeScript reported none of them, so the report's first error is the first that didn't resolve, where it is.
    assert.deepEqual(first, {message: "The type `Missing` didn't resolve", path: 'index.d.ts', line: 3})
    assert.match(error.message, /TypeScript analysis failed/u)
    assert.match(error.message, /Types the public API uses didn't resolve: .*\x60Missing\x60 \(index\.d\.ts:3\)/u)
    assert.match(error.message, /\x60Thing\x60 \(index\.d\.ts:3\)/u)
    // A re-exported declaration's is named where that declaration is written.
    assert.match(error.message, /\x60Gone\x60 \(shape\.d\.ts:1\)/u)
    return true
  })
  // Each is named where it is written: an inherited index signature in its base, never a private member or an
  // implementation, and an import type by its file's name rather than a host path.
  const named = collectTypeScript(
    await fixture(
      t,
      {
        'package.json': JSON.stringify({name: 'library', types: './index.d.ts'}),
        'tsconfig.json': JSON.stringify({
          compilerOptions: {strict: true, types: [], skipLibCheck: true, module: 'ESNext', moduleResolution: 'Bundler'},
          include: ['index.d.ts', 'base.d.ts', 'arrow.ts'],
        }),
        'base.d.ts': 'export interface Base { [key: string]: Lost }',
        'arrow.ts': 'export const arrow = (): Wanted => implementationOnly;',
        'index.d.ts': [
          'import type {Base} from "./base.js";',
          'export interface Child extends Base { name: string }',
          'export declare class Box<T extends Absent> { private hidden: Gone; #secret: Gone; }',
          'export declare const remote: import("/nonexistent/private/types").Far;',
          'export {arrow} from "./arrow.js";',
        ].join('\n'),
      },
      'typescript-public-api',
    ),
  )
  await assert.rejects(named, (error: Error) => {
    const listed = /didn't resolve: (.*?)\. Install/u.exec(error.message)?.[1] ?? ''
    assert.equal(
      listed,
      '\x60Wanted\x60 (arrow.ts:1), \x60Lost\x60 (base.d.ts:1), \x60Absent\x60 (index.d.ts:3), \x60import("types").Far\x60 (index.d.ts:4)',
    )
    return true
  })
})
test('an unresolved type a dependency tells TypeScript to ignore is extracted with a limitation, not a failure', async t => {
  // A dependency's optional peer, imported under `@ts-ignore`: the compiler accepts it uninstalled, as a bundler's
  // declarations do for an add-on its users may not install.
  const devtools = [
    '// @ts-ignore `devtools-addon` may not be installed',
    'import type * as DevToolsNs from "devtools-addon/config";',
    'export type DevToolsConfig = DevToolsNs.DevToolsConfig;',
  ]
  const dependency = {
    'node_modules/bundler/package.json': JSON.stringify({name: 'bundler', types: './index.d.ts'}),
    'node_modules/bundler/devtools.d.ts': devtools.join('\n'),
    'node_modules/bundler/index.d.ts': [
      'import type {DevToolsConfig} from "./devtools.js";',
      'export interface UserConfig {',
      '  root?: string;',
      '  devtools?: boolean | DevToolsConfig;',
      '  // @ts-expect-error `Inspector` is declared by an add-on too',
      '  inspector?: Inspector;',
      '}',
    ].join('\n'),
  }
  const library = (source: string): Record<string, string> => ({
    ...dependency,
    'package.json': JSON.stringify({name: 'site', types: './index.ts'}),
    'tsconfig.json': JSON.stringify({
      compilerOptions: {strict: true, types: [], skipLibCheck: true, module: 'ESNext', moduleResolution: 'Bundler'},
      include: ['index.ts'],
    }),
    'index.ts': source,
  })
  const source = [
    'import type {UserConfig} from "bundler";',
    'export interface SiteConfig extends Omit<UserConfig, "root"> { site?: string }',
    'export declare function defineConfig(config: SiteConfig): SiteConfig;',
    '// @ts-ignore `theme-addon` may not be installed',
    'import type {Theme, makeTheme} from "theme-addon";',
    'export type SiteTheme = Theme;',
    'export declare const theme: Theme;',
    'export declare const made: typeof makeTheme<string>;',
    '// @ts-ignore a generated file that may not exist',
    'export declare const far: import("/nonexistent/private/types").Far;',
  ].join('\n')
  const extraction = await collectTypeScript(await fixture(t, library(source), 'typescript-public-api'))
  const signature = (label: string): string =>
    stringData(
      extraction.entities.find(entity => entity.label === label),
      'signature',
    )
  // Written by name, as declared, rather than as the `any` the checker makes of it.
  assert.equal(signature('devtools'), 'devtools?: DevToolsConfig | boolean')
  assert.equal(signature('inspector'), 'inspector?: Inspector')
  assert.equal(signature('SiteTheme'), 'type SiteTheme = Theme')
  assert.equal(signature('theme'), 'theme: Theme')
  assert.equal(signature('made'), 'made: typeof makeTheme<string>')
  // One named by an absolute path is written by its file's name, never the host path, in its signature and limitation.
  assert.equal(signature('far'), 'far: import("types").Far')
  const limitations = JSON.stringify(extraction.metadata?.limitations)
  assert.ok(!limitations.includes('/nonexistent'), limitations)
  assert.match(limitations, /\x60import\(\\"types\\"\)\.Far\x60 \(index\.ts:10\)/u)
  assert.match(
    limitations,
    /\x60DevToolsConfig\x60 \(node_modules\/bundler\/index\.d\.ts:4\), \x60Inspector\x60 \(node_modules\/bundler\/index\.d\.ts:6\)/u,
  )
  assert.equal(extraction.warnings?.length, 1)
  // The same name without the comment is an error TypeScript only skips, so it still fails the extraction.
  const reported = {...library(source), 'node_modules/bundler/devtools.d.ts': devtools.slice(1).join('\n')}
  await assert.rejects(
    collectTypeScript(await fixture(t, reported, 'typescript-public-api')),
    /\x60DevToolsConfig\x60 \(node_modules\/bundler\/index\.d\.ts:4\)/u,
  )
  // Nor does a name that doesn't resolve, written as an argument of an accepted one, pass as accepted.
  const argument = library(`${source}\nexport declare const wrapped: Theme<Unknown>;`)
  await assert.rejects(
    collectTypeScript(await fixture(t, argument, 'typescript-public-api')),
    /didn't resolve: \x60Unknown\x60 \(index\.ts:11\)/u,
  )
})
test('a failure says to generate an ungenerated client or a file imported by path, and to install only a missing package', async t => {
  const context = await fixture(
    t,
    {
      'package.json': JSON.stringify({name: 'service', types: './src/index.ts'}),
      'tsconfig.json': JSON.stringify({
        compilerOptions: {strict: true, types: [], skipLibCheck: true, module: 'ESNext', moduleResolution: 'Bundler'},
        include: ['src'],
      }),
      'src/index.ts': [
        'import {PrismaClient} from "@prisma/client";',
        'import type {Tables} from "./generated/types";',
        'export const client: PrismaClient = new PrismaClient();',
        'export type Database = Tables;',
      ].join('\n'),
      'src/cache.ts': 'import type {Store} from "not-installed";\nexport type Cache = Store;',
      // Installed, as `npm ci --ignore-scripts` leaves it: its types re-export a client that isn't generated yet.
      'node_modules/@prisma/client/package.json': '{"name":"@prisma/client","types":"index.d.ts"}',
      'node_modules/@prisma/client/index.d.ts': "export * from '.prisma/client/default'",
    },
    'typescript-public-api',
    {tsconfig: 'tsconfig.json', entrypoints: {'.': 'src/index.ts'}},
  )
  context.files = context.files.filter(file => !file.startsWith('node_modules/'))
  await assert.rejects(collectTypeScript(context), (error: HelperFailure) => {
    assert.ok(error.report, 'a failure report')
    assert.equal(
      error.report.failure.summary,
      'TypeScript reported 2 errors in the sources the public API reads; ' +
        "the Prisma client isn't generated, so run \x60prisma generate\x60 in a prepare step (\x60.github/projections/environment.json\x60); " +
        'modules the sources import by path are missing, so generate or build them in a prepare step (\x60.github/projections/environment.json\x60)',
    )
    assert.doesNotMatch(error.message, /install the repository's dependencies/u)
    return true
  })
  // A package that isn't installed still says to install the dependencies.
  context.input.projection.definition.inputs = {tsconfig: 'tsconfig.json', entrypoints: {'.': 'src/cache.ts'}}
  await assert.rejects(collectTypeScript(context), (error: HelperFailure) => {
    assert.match(error.report?.failure.summary ?? '', /; some modules didn't resolve, so install the repository's dependencies$/u)
    return true
  })
  // A handwritten JavaScript module without declarations resolved: it needs declarations, not generating.
  context.input.projection.definition.inputs = {tsconfig: 'tsconfig.json', entrypoints: {'.': 'src/old.ts'}}
  await writeFile(path.join(context.input.repository.root, 'src/legacy.js'), 'export const legacy = 1\n')
  await writeFile(path.join(context.input.repository.root, 'src/old.ts'), 'export {legacy} from "./legacy.js";\n')
  context.files.push('src/legacy.js', 'src/old.ts')
  await assert.rejects(collectTypeScript(context), (error: HelperFailure) => {
    assert.match(error.report?.failure.summary ?? '', /; modules resolved to JavaScript without type declarations, so /u, error.message)
    assert.doesNotMatch(error.report?.failure.summary ?? '', /generate|install the repository's dependencies/u)
    return true
  })
  // Once the client is generated, a name it doesn't export is the source's mistake, which no generating fixes.
  await mkdir(path.join(context.input.repository.root, 'node_modules/.prisma/client'), {recursive: true})
  await writeFile(
    path.join(context.input.repository.root, 'node_modules/.prisma/client/default.d.ts'),
    'export declare class PrismaClien {}',
  )
  context.input.projection.definition.inputs = {tsconfig: 'tsconfig.json', entrypoints: {'.': 'src/index.ts'}}
  await assert.rejects(collectTypeScript(context), (error: HelperFailure) => {
    assert.doesNotMatch(error.report?.failure.summary ?? '', /Prisma client isn't generated/u)
    return true
  })
  // Each package's own installation decides: one package's generated client says nothing of another's.
  const client = (generated: boolean): Record<string, string> => ({
    'node_modules/@prisma/client/package.json': '{"name":"@prisma/client","types":"index.d.ts"}',
    'node_modules/@prisma/client/index.d.ts': "export * from '.prisma/client/default'",
    ...(generated ? {'node_modules/.prisma/client/default.d.ts': 'export declare class PrismaClient {}'} : {}),
  })
  const prefixed = (prefix: string, files: Record<string, string>) =>
    Object.fromEntries(Object.entries(files).map(([file, text]) => [`${prefix}/${file}`, text]))
  const packages = await fixture(
    t,
    {
      'tsconfig.json': JSON.stringify({
        compilerOptions: {strict: true, types: [], skipLibCheck: true, module: 'ESNext', moduleResolution: 'Bundler'},
        include: ['packages'],
      }),
      'packages/a/index.ts': 'import {PrismaClient} from "@prisma/client";\nexport const a: PrismaClient = new PrismaClient();',
      'packages/b/index.ts': 'import {PrismaClient} from "@prisma/client";\nexport const b: PrismaClient = new PrismaClient();',
      ...prefixed('packages/a', client(true)),
      ...prefixed('packages/b', client(false)),
    },
    'typescript-public-api',
    {tsconfig: 'tsconfig.json', entrypoints: {'./a': 'packages/a/index.ts', './b': 'packages/b/index.ts'}},
  )
  packages.files = packages.files.filter(file => !file.includes('node_modules/'))
  await assert.rejects(collectTypeScript(packages), (error: HelperFailure) => {
    assert.match(error.report?.failure.summary ?? '', /^TypeScript reported 1 error .*; the Prisma client isn't generated, so /u)
    assert.match(error.report?.failure.first?.path ?? '', /^packages\/b\//u)
    return true
  })
})
test('a namespace that declares types alone is its exports, its imports through an alias and its own types resolving', async t => {
  // An interface extends another namespace's through an import alias (Hono's JSX), and an unexported member that an
  // exported one uses is declared in the same file: neither is a type that didn't resolve.
  const extraction = await collectTypeScript(
    await fixture(
      t,
      {
        'package.json': JSON.stringify({name: 'jsx', types: './src/index.ts'}),
        'tsconfig.json': JSON.stringify({
          compilerOptions: {strict: true, types: [], module: 'ESNext', moduleResolution: 'Bundler'},
          include: ['src'],
        }),
        'src/intrinsic.ts': 'export namespace JSX { export interface IntrinsicElements { div: { id?: string } } }',
        'src/index.ts': [
          "import type { JSX as BaseJSX } from './intrinsic';",
          'export namespace JSX {',
          '  export interface IntrinsicElements extends BaseJSX.IntrinsicElements { [tagName: string]: unknown }',
          '  interface ContentPartImage { url: string }',
          '  export type ContentPart = string | ContentPartImage',
          '}',
          'export namespace Values { export const answer = 42 }',
          'export interface Api { value: string }',
          'export namespace Shapes { export interface Left { a: string } export interface Right { a: string } }',
          'export function pick(shape: Shapes.Left): void {}',
          'export { Shapes as Forms }',
          'export namespace Api { export type Options = number }',
        ].join('\n'),
      },
      'typescript-public-api',
    ),
  )
  const byLabel = new Map(extraction.entities.map(entity => [entity.label, entity]))
  const jsx = byLabel.get('JSX')
  assert.equal(jsx?.kind, 'type')
  // The other namespace's interface isn't the package's to name, so it is spelled out, as unexported types are.
  const members =
    'type ContentPart = string | { url: string }; interface IntrinsicElements extends { div: { id?: string } } { [key: string]: unknown; div: { id?: string } }'
  assert.equal(stringData(jsx, 'signature'), `namespace JSX { ${members} }`)
  // Its members are a contract fact, so changing one is a contract change.
  assert.deepEqual(jsx.data?.contract, {declaration: 'module', term: 'namespace', visibility: 'public', native: {members}})
  // A namespace's exported member is the API's, named by its namespace, so naming another of the same shape is a change.
  // Exported under two names, it is named by the first in name order, whichever the entry point gives first.
  assert.ok(stringData(byLabel.get('pick'), 'signature').includes('Forms.Left'), stringData(byLabel.get('pick'), 'signature'))
  // A namespace with values is its value, as before.
  assert.equal(stringData(byLabel.get('Values'), 'signature'), 'Values: { answer: 42 }')
  // A namespace merged with an interface is the interface, with its members.
  assert.deepEqual(byLabel.get('Api')?.data?.contract, {declaration: 'interface', term: 'interface', visibility: 'public'})
  assert.equal(byLabel.get('value')?.kind, 'member')
})
test('entry points without a tsconfig use the nearest one, with its `paths`', async t => {
  const context = await fixture(
    t,
    {
      'package.json': JSON.stringify({name: 'workspace', private: true}),
      'tsconfig.json': JSON.stringify({compilerOptions: {strict: true, types: []}}),
      'packages/cli/package.json': JSON.stringify({name: 'cli', types: './dist/index.d.ts'}),
      'packages/cli/tsconfig.json': JSON.stringify({
        compilerOptions: {strict: true, types: [], moduleResolution: 'node', baseUrl: '.', paths: {'@/*': ['./src/*']}},
        include: ['src/**/*.ts'],
      }),
      'packages/cli/src/index.ts': 'export {config} from "@/commands/config";',
      'packages/cli/src/commands/config.ts':
        'import {helper} from "@/utils/helper"; export const config = (name: string): string => helper(name);',
      'packages/cli/src/utils/helper.ts': 'export const helper = (name: string): string => name;',
    },
    'typescript-public-api',
    {entrypoints: {'.': 'packages/cli/src/index.ts'}},
  )
  assert.equal(stringData((await collectTypeScript(context)).entities[0], 'signature'), 'config(name: string): string')
})
test('each entry point is checked under its own nearest tsconfig only, or the defaults without one', async t => {
  const cli = {
    'packages/cli/package.json': JSON.stringify({name: 'cli', types: './dist/index.d.ts'}),
    'packages/cli/tsconfig.json': JSON.stringify({
      compilerOptions: {strict: true, types: [], lib: ['es5'], moduleResolution: 'node', baseUrl: '.', paths: {'@/*': ['./src/*']}},
      include: ['src/**/*.ts'],
    }),
    'packages/cli/src/index.ts': 'export {config} from "@/config";',
    'packages/cli/src/config.ts': 'export const config = (name: string): string => name;',
  }
  const labels = async (files: Record<string, string>, entrypoints: Record<string, string>): Promise<string[]> =>
    (await collectTypeScript(await fixture(t, files, 'typescript-public-api', {entrypoints}))).entities.map(node => node.label).toSorted()
  // A root tsconfig that includes the package too, without its aliases, doesn't check the package's entry point.
  assert.deepEqual(
    await labels(
      {
        ...cli,
        'package.json': JSON.stringify({name: 'workspace', types: './src/index.ts'}),
        'tsconfig.json': JSON.stringify({compilerOptions: {strict: true, types: []}}),
        'src/index.ts': 'export const root = 1;',
      },
      {'.': 'src/index.ts', './cli': 'packages/cli/src/index.ts'},
    ),
    ['config', 'root'],
  )
  // An entry point without a tsconfig above it gets the defaults, not the package's (whose `lib` lacks `includes`).
  assert.deepEqual(
    await labels(
      {
        ...cli,
        'package.json': JSON.stringify({name: 'workspace', private: true}),
        'lib/package.json': JSON.stringify({name: 'lib', types: './index.ts'}),
        'lib/index.ts': 'export const has = (items: string[], item: string): boolean => items.includes(item);',
      },
      {'.': 'lib/index.ts', './cli': 'packages/cli/src/index.ts'},
    ),
    ['config', 'has'],
  )
})
test("a tsconfig broader than the entry points records its tests' errors, which naming the entry points avoids", async t => {
  const context = await fixture(
    t,
    {
      'package.json': JSON.stringify({name: 'library', types: './src/index.ts'}),
      // Its tests use a library its `lib` lacks.
      'tsconfig.json': JSON.stringify({compilerOptions: {strict: true, types: [], lib: ['es5']}, include: ['src', 'test']}),
      'src/index.ts': 'export function greet(name: string): string { return name }',
      'test/index.test.ts': 'export const found = ["a"].includes("a");',
    },
    'typescript-public-api',
  )
  const broad = await collectTypeScript(context)
  assert.match(JSON.stringify(broad.metadata?.limitations), /test\/index\.test\.ts:1: TS2550/u)
  context.input.projection.definition.inputs = {tsconfig: 'tsconfig.json', entrypoints: {'.': 'src/index.ts'}}
  const scoped = await collectTypeScript(context)
  assert.equal(stringData(scoped.entities[0], 'signature'), 'greet(name: string): string')
  assert.doesNotMatch(JSON.stringify(scoped.metadata?.limitations), /TS2550/u)
})
test('contract facts record checker-resolved types for API compatibility', async t => {
  const root = path.resolve('test/fixtures/compatibility/before')
  const state = await collectTypeScript({
    extractor: 'typescript-public-api',
    files: ['package.json', 'tsconfig.json', 'index.ts'],
    input: {
      protocolVersion: 0,
      projection: {
        id: 'api',
        definition: {id: 'api', extractor: 'typescript-public-api', renderer: 'api', inputs: {tsconfig: 'tsconfig.json'}},
      },
      repository: {root, mode: 'materialized', revision: {kind: 'working-tree', ref: 'WORKTREE', commit: 'fixture', dirty: false}},
      capabilities: {trusted: false, network: false},
    },
  })
  t.diagnostic(`${state.entities.length} declarations`)
  assert.equal(state.metadata?.ecosystem, 'typescript')
  const contract = (label: string) => state.entities.find(node => node.label === label)?.data?.contract as Record<string, Json>
  assert.deepEqual(contract('retry'), {
    declaration: 'function',
    term: 'function',
    visibility: 'public',
    signatures: [
      {
        parameters: [
          {name: 'job', type: {text: 'Job<unknown>', union: [{text: 'Job<unknown>'}]}, optional: false, variadic: false, passing: 'value'},
          {
            name: 'attempts',
            type: {
              text: 'number | string',
              union: [
                {text: 'number', primitive: 'number'},
                {text: 'string', primitive: 'string'},
              ],
            },
            optional: false,
            variadic: false,
            passing: 'value',
          },
        ],
        returns: {text: 'void', union: [{text: 'void', primitive: 'void'}]},
      },
    ],
  })
  assert.deepEqual(contract('Job'), {
    declaration: 'interface',
    term: 'interface',
    visibility: 'public',
    typeParameters: [{name: 'T', constraints: []}],
  })
  assert.equal(contract('Status').declaration, 'alias')
  assert.deepEqual(
    (contract('priority').type as {union: Json[]}).union.map(item => (item as {text: string}).text),
    ['"high"', '"low"', '"normal"'],
  )
  assert.equal(contract('attempts').declaration, 'property')
  assert.equal(contract('name').readonly, true)
  assert.equal(contract('constructor').declaration, 'constructor')
  assert.equal(contract('Queue').declaration, 'class')
  assert.equal(contract('VERSION').declaration, 'variable')
})
test('merged interface and const exports preserve both instance type members and value members', async t => {
  const before = await collectTypeScript(
    await fixture(
      t,
      {
        'index.ts': [
          'export interface Companion { readonly id: string }',
          'export const Companion = { create(id: string): Companion { return { id }; }, tag: "v1" as const };',
        ].join('\n'),
      },
      'typescript-public-api',
    ),
  )
  const after = await collectTypeScript(
    await fixture(
      t,
      {
        'index.ts': ['export interface Companion { readonly id: string }', 'export const Companion = { tag: "v1" as const };'].join('\n'),
      },
      'typescript-public-api',
    ),
  )
  const companion = before.entities.find(node => node.label === 'Companion')
  assert.equal(companion?.kind, 'export')
  assert.equal(stringData(companion, 'signature'), 'interface Companion')
  assert.equal(
    stringData(
      before.entities.find(node => node.id.endsWith(':Companion:instance:id')),
      'signature',
    ),
    'readonly id: string',
  )
  assert.equal(
    stringData(
      before.entities.find(node => node.id.endsWith(':Companion:static:create')),
      'signature',
    ),
    'static create(id: string): Companion',
  )
  assert.equal(
    stringData(
      before.entities.find(node => node.id.endsWith(':Companion:static:tag')),
      'signature',
    ),
    'static tag: "v1"',
  )
  const comparison = await compareExtractions(before, after)
  assert.equal(comparison.changed, true)
  const removed = comparison.changes
    .filter(change => change.collection === 'entities' && change.status === 'removed')
    .flatMap(change => change.before)
  assert.ok(removed.some(entityId => entityId.endsWith(':Companion:static:create')))
  assert.ok(after.entities.some(node => node.id.endsWith(':Companion:instance:id')))
})
test('merged function and namespace exports preserve both callable signatures and namespace value members', async t => {
  const before = await collectTypeScript(
    await fixture(
      t,
      {
        'index.ts': [
          'export function run(input: string): string { return input; }',
          'export namespace run {',
          '  export const version = 1;',
          '  export function reset(): void {}',
          '}',
        ].join('\n'),
      },
      'typescript-public-api',
    ),
  )
  const after = await collectTypeScript(
    await fixture(
      t,
      {
        'index.ts': [
          'export function run(input: string): string { return input; }',
          'export namespace run {',
          '  export function reset(): void {}',
          '}',
        ].join('\n'),
      },
      'typescript-public-api',
    ),
  )
  const fn = before.entities.find(node => node.label === 'run')
  assert.equal(fn?.kind, 'export')
  assert.equal(stringData(fn, 'signature'), 'run(input: string): string')
  assert.equal(
    stringData(
      before.entities.find(node => node.id.endsWith(':run:static:version')),
      'signature',
    ),
    'static readonly version: 1',
  )
  assert.equal(
    stringData(
      before.entities.find(node => node.id.endsWith(':run:static:reset')),
      'signature',
    ),
    'static reset: () => void',
  )
  // The function's own call signature stays on `run` itself, not duplicated as a child `call` member.
  assert.ok(!before.entities.some(node => node.id.endsWith(':run:call')))
  const comparison = await compareExtractions(before, after)
  assert.equal(comparison.changed, true)
  const removed = comparison.changes
    .filter(change => change.collection === 'entities' && change.status === 'removed')
    .flatMap(change => change.before)
  assert.ok(removed.some(entityId => entityId.endsWith(':run:static:version')))
  assert.ok(after.entities.some(node => node.id.endsWith(':run:static:reset')))
})
test('callable const values with properties do not synthesize static namespace members', async t => {
  const state = await collectTypeScript(
    await fixture(
      t,
      {
        'index.ts': [
          'export interface Context<T> {',
          '  (props: { value: T }): string;',
          '  readonly $$typeof: symbol;',
          '  Provider: { (props: { value: T }): string };',
          '  Consumer: { (props: { children: (value: T) => string }): string };',
          '  displayName?: string;',
          '}',
          'export declare const ThemeContext: Context<"light" | "dark">;',
        ].join('\n'),
      },
      'typescript-public-api',
    ),
  )
  const contextExport = state.entities.find(node => node.label === 'ThemeContext')
  assert.equal(contextExport?.kind, 'export')
  assert.equal(stringData(contextExport, 'signature'), 'ThemeContext(props: { value: "dark" | "light" }): string')
  assert.deepEqual(
    state.entities.filter(node => node.kind === 'member' && node.id.includes(':ThemeContext:')),
    [],
  )
})
test('callable companion objects with a call property do not collide on member IDs', async t => {
  const extraction = await collectTypeScript(
    await fixture(
      t,
      {
        'index.ts': [
          'export interface Companion { readonly id: string }',
          'export const Companion: { (): Companion; call: string } = Object.assign(() => ({ id: "1" }), { call: "ok" });',
        ].join('\n'),
      },
      'typescript-public-api',
    ),
  )
  const ids = extraction.entities.map(node => node.id)
  assert.equal(new Set(ids).size, ids.length)
  assert.equal(
    stringData(
      extraction.entities.find(node => node.id.endsWith(':Companion:static:call')),
      'signature',
    ),
    'static call: string',
  )
  assert.equal(
    stringData(
      extraction.entities.find(node => node.id.endsWith(':Companion:static-call')),
      'signature',
    ),
    'static (): Companion',
  )
})
test('primitive and non-object companions record value types instead of prototype members', async t => {
  const before = await collectTypeScript(
    await fixture(
      t,
      {
        'index.ts': [
          'export interface Companion { readonly id: string }',
          'export const Companion = 1;',
          'export interface Tagged { readonly name: string }',
          'export const Tagged = "v1";',
          'export interface Items { readonly count: number }',
          'export const Items = [1, 2];',
        ].join('\n'),
      },
      'typescript-public-api',
    ),
  )
  const after = await collectTypeScript(
    await fixture(
      t,
      {
        'index.ts': [
          'export interface Companion { readonly id: string }',
          'export const Companion = 2;',
          'export interface Tagged { readonly name: string }',
          'export const Tagged = "v2";',
          'export interface Items { readonly count: number }',
          'export const Items = [1, 2];',
        ].join('\n'),
      },
      'typescript-public-api',
    ),
  )
  const companionMembers = before.entities.filter(node => node.kind === 'member' && node.id.includes(':Companion:'))
  assert.ok(!companionMembers.some(node => node.label === 'toFixed' || node.label === 'valueOf'))
  const companionValue = before.entities.find(node => node.id.endsWith(':Companion:value'))
  assert.equal(stringData(companionValue, 'signature'), 'static value: 1')
  const itemsMembers = before.entities.filter(node => node.kind === 'member' && node.id.includes(':Items:'))
  assert.ok(!itemsMembers.some(node => node.label === 'push' || node.label === 'map'))
  assert.equal(
    stringData(
      before.entities.find(node => node.id.endsWith(':Items:value')),
      'signature',
    ),
    'static value: Array<number>',
  )
  const comparison = await compareExtractions(before, after)
  assert.equal(comparison.changed, true)
  const modified = comparison.changes
    .filter(change => change.collection === 'entities' && change.status === 'modified')
    .flatMap(change => change.after)
  assert.ok(modified.some(entityId => entityId.endsWith(':Companion:value')))
  assert.ok(modified.some(entityId => entityId.endsWith(':Tagged:value')))
})
test('merged function namespace members distinguish let from const when explicitly annotated', async t => {
  const before = await collectTypeScript(
    await fixture(
      t,
      {
        'index.ts': ['export function run(): void {}', 'export namespace run {', '  export let version: number = 1;', '}'].join('\n'),
      },
      'typescript-public-api',
    ),
  )
  const after = await collectTypeScript(
    await fixture(
      t,
      {
        'index.ts': ['export function run(): void {}', 'export namespace run {', '  export const version: number = 1;', '}'].join('\n'),
      },
      'typescript-public-api',
    ),
  )
  const letMember = before.entities.find(node => node.id.endsWith(':run:static:version'))
  const constMember = after.entities.find(node => node.id.endsWith(':run:static:version'))
  assert.equal(stringData(letMember, 'signature'), 'static version: number')
  assert.equal(stringData(constMember, 'signature'), 'static readonly version: number')
  const letContract = letMember?.data?.contract
  const constContract = constMember?.data?.contract
  assert.equal(typeof letContract === 'object' && letContract !== null && 'readonly' in letContract, false)
  assert.equal(typeof constContract === 'object' && constContract !== null && Reflect.get(constContract, 'readonly'), true)
  const comparison = await compareExtractions(before, after)
  assert.equal(comparison.changed, true)
})
test('type-only class re-exports omit runtime construction and static members while keeping instance shape', async t => {
  const widget = [
    'export interface WidgetOptions { label: string }',
    'export class Widget {',
    '  private secret = 1;',
    '  static create(id: string): Widget { return new Widget(id); }',
    '  constructor(public readonly id: string) {}',
    '  render(): string { return this.id; }',
    '}',
  ].join('\n')
  const extract = async (files: Record<string, string>) =>
    collectTypeScript(await fixture(t, {'widget.ts': widget, ...files}, 'typescript-public-api'))
  const valueNamed = await extract({'index.ts': `export { Widget, WidgetOptions } from './widget.js';`})
  const valueStar = await extract({'index.ts': `export * from './widget.js';`})
  // Value re-exports keep runtime construction and static members.
  for (const state of [valueNamed, valueStar]) {
    const cls = state.entities.find(node => node.label === 'Widget')
    assert.ok(cls)
    assert.equal(cls.kind, 'export')
    assert.equal(stringData(cls, 'signature'), 'class Widget')
    assert.deepEqual(cls.data?.contract, {
      declaration: 'class',
      term: 'class',
      visibility: 'public',
      native: {nominalBrand: true, privateMembers: ['secret']},
    })
    assert.ok(state.entities.some(node => node.id.endsWith(':Widget:constructor')))
    assert.ok(state.entities.some(node => node.id.endsWith(':Widget:static:create')))
    assert.ok(state.entities.some(node => node.id.endsWith(':Widget:instance:id')))
    assert.ok(state.entities.some(node => node.id.endsWith(':Widget:instance:render')))
  }
  const typeOnlyForms: Record<string, Record<string, string>> = {
    'export type { Widget }': {'index.ts': `export type { Widget, WidgetOptions } from './widget.js';`},
    'export { type Widget }': {'index.ts': `export { type Widget, type WidgetOptions } from './widget.js';`},
    'export type *': {'index.ts': `export type * from './widget.js';`},
    'chained export type *': {
      'mid.ts': `export type * from './widget.js';`,
      'index.ts': `export * from './mid.js';`,
    },
    'chained export type named': {
      'mid.ts': `export type { Widget, WidgetOptions } from './widget.js';`,
      'index.ts': `export { Widget, WidgetOptions } from './mid.js';`,
    },
    'import type then export': {
      'index.ts': `import type { Widget, WidgetOptions } from './widget.js'; export { Widget, WidgetOptions };`,
    },
  }
  const valueOptions = valueNamed.entities.find(node => node.label === 'WidgetOptions')
  for (const [label, files] of Object.entries(typeOnlyForms)) {
    const state = await extract(files)
    const cls = state.entities.find(node => node.label === 'Widget')
    assert.ok(cls, `${label}: Widget should exist`)
    assert.equal(cls.kind, 'type', `${label}: Widget should be a type entity`)
    assert.equal(stringData(cls, 'signature'), 'type class Widget', `${label}: signature`)
    assert.deepEqual(
      cls.data?.contract,
      {declaration: 'class', term: 'type-only class', visibility: 'public', native: {nominalBrand: true, privateMembers: ['secret']}},
      `${label}: contract`,
    )
    assert.ok(!state.entities.some(node => node.id.endsWith(':Widget:constructor')), `${label}: constructor omitted`)
    assert.ok(!state.entities.some(node => node.id.endsWith(':Widget:static:create')), `${label}: static omitted`)
    assert.ok(
      state.entities.some(node => node.id.endsWith(':Widget:instance:id')),
      `${label}: instance property kept`,
    )
    assert.ok(
      state.entities.some(node => node.id.endsWith(':Widget:instance:render')),
      `${label}: instance method kept`,
    )
    // A pure interface is unchanged by export type.
    const options = state.entities.find(node => node.label === 'WidgetOptions')
    assert.deepEqual(options, valueOptions, `${label}: interface unchanged`)
    // Switching from a value export to a type-only export reports removed runtime members and modified Widget.
    const comparison = await compareExtractions(valueNamed, state)
    assert.equal(comparison.changed, true, `${label}: comparison detects change`)
    const removed = comparison.changes
      .filter(change => change.collection === 'entities' && change.status === 'removed')
      .flatMap(change => change.before)
    assert.ok(
      removed.some(entityId => entityId.endsWith(':Widget:constructor')),
      `${label}: constructor removed`,
    )
    assert.ok(
      removed.some(entityId => entityId.endsWith(':Widget:static:create')),
      `${label}: static create removed`,
    )
    assert.ok(modifiedLabels(comparison, state).has('Widget'), `${label}: Widget modified`)
  }
})
test('diamond, mixed and circular re-exports preserve type-only and runtime class semantics', async t => {
  const widget = [
    'export interface WidgetOptions { label: string }',
    'export class Widget {',
    '  private secret = 1;',
    '  static create(id: string): Widget { return new Widget(id); }',
    '  constructor(public readonly id: string) {}',
    '  render(): string { return this.id; }',
    '}',
  ].join('\n')
  const extract = async (files: Record<string, string>) =>
    collectTypeScript(await fixture(t, {'widget.ts': widget, ...files}, 'typescript-public-api'))
  const assertTypeOnly = (state: Extraction, label: string) => {
    const cls = state.entities.find(node => node.label === 'Widget')
    assert.ok(cls, `${label}: Widget should exist`)
    assert.equal(cls.kind, 'type', `${label}: Widget should be a type entity`)
    assert.equal(stringData(cls, 'signature'), 'type class Widget', `${label}: signature`)
    assert.deepEqual(
      cls.data?.contract,
      {declaration: 'class', term: 'type-only class', visibility: 'public', native: {nominalBrand: true, privateMembers: ['secret']}},
      `${label}: contract`,
    )
    assert.ok(!state.entities.some(node => node.id.endsWith(':Widget:constructor')), `${label}: constructor omitted`)
    assert.ok(!state.entities.some(node => node.id.endsWith(':Widget:static:create')), `${label}: static omitted`)
    assert.ok(
      state.entities.some(node => node.id.endsWith(':Widget:instance:id')),
      `${label}: instance property kept`,
    )
    assert.ok(
      state.entities.some(node => node.id.endsWith(':Widget:instance:render')),
      `${label}: instance method kept`,
    )
  }
  const assertRuntime = (state: Extraction, label: string) => {
    const cls = state.entities.find(node => node.label === 'Widget')
    assert.ok(cls, `${label}: Widget should exist`)
    assert.equal(cls.kind, 'export', `${label}: Widget should be a runtime export`)
    assert.equal(stringData(cls, 'signature'), 'class Widget', `${label}: signature`)
    assert.deepEqual(
      cls.data?.contract,
      {declaration: 'class', term: 'class', visibility: 'public', native: {nominalBrand: true, privateMembers: ['secret']}},
      `${label}: contract`,
    )
    assert.ok(
      state.entities.some(node => node.id.endsWith(':Widget:constructor')),
      `${label}: constructor kept`,
    )
    assert.ok(
      state.entities.some(node => node.id.endsWith(':Widget:static:create')),
      `${label}: static kept`,
    )
    assert.ok(
      state.entities.some(node => node.id.endsWith(':Widget:instance:id')),
      `${label}: instance property kept`,
    )
    assert.ok(
      state.entities.some(node => node.id.endsWith(':Widget:instance:render')),
      `${label}: instance method kept`,
    )
  }
  const typeOnlyCases: Record<string, Record<string, string>> = {
    'diamond export * converging on export type named': {
      'types.ts': `export type { Widget, WidgetOptions } from './widget.js';`,
      'barrelA.ts': `export * from './types.js';`,
      'barrelB.ts': `export * from './types.js';`,
      'index.ts': `export * from './barrelA.js';\nexport * from './barrelB.js';`,
    },
    'diamond export * converging on export type *': {
      'types.ts': `export type * from './widget.js';`,
      'barrelA.ts': `export * from './types.js';`,
      'barrelB.ts': `export * from './types.js';`,
      'index.ts': `export * from './barrelA.js';\nexport * from './barrelB.js';`,
    },
    'circular export * with type-only source from cycle entry': {
      'types.ts': `export type { Widget, WidgetOptions } from './widget.js';`,
      'a.ts': `export * from './b.js';\nexport * from './types.js';`,
      'b.ts': `export * from './a.js';`,
      'index.ts': `export * from './a.js';`,
    },
    'circular export * with type-only source from peer': {
      'types.ts': `export type { Widget, WidgetOptions } from './widget.js';`,
      'a.ts': `export * from './b.js';\nexport * from './types.js';`,
      'b.ts': `export * from './a.js';`,
      'index.ts': `export * from './b.js';`,
    },
  }
  for (const [label, files] of Object.entries(typeOnlyCases)) {
    assertTypeOnly(await extract(files), label)
  }
  const runtimeCases: Record<string, Record<string, string>> = {
    'mixed diamond (type-only then runtime)': {
      'types.ts': `export type { Widget, WidgetOptions } from './widget.js';`,
      'barrelA.ts': `export * from './types.js';`,
      'barrelB.ts': `export * from './widget.js';`,
      'index.ts': `export * from './barrelA.js';\nexport * from './barrelB.js';`,
    },
    'mixed diamond (runtime then type-only)': {
      'types.ts': `export type { Widget, WidgetOptions } from './widget.js';`,
      'barrelA.ts': `export * from './types.js';`,
      'barrelB.ts': `export * from './widget.js';`,
      'index.ts': `export * from './barrelB.js';\nexport * from './barrelA.js';`,
    },
    'mixed export type * and export * on shared barrel': {
      'mid.ts': `export * from './widget.js';`,
      'index.ts': `export type * from './mid.js';\nexport * from './mid.js';`,
    },
    'circular export * with runtime source': {
      'a.ts': `export * from './b.js';\nexport * from './widget.js';`,
      'b.ts': `export * from './a.js';`,
      'index.ts': `export * from './b.js';`,
    },
    'circular export * mixing type-only and runtime branches': {
      'types.ts': `export type { Widget, WidgetOptions } from './widget.js';`,
      'a.ts': `export * from './b.js';\nexport * from './types.js';`,
      'b.ts': `export * from './a.js';\nexport * from './widget.js';`,
      'index.ts': `export * from './a.js';`,
    },
  }
  for (const [label, files] of Object.entries(runtimeCases)) {
    assertRuntime(await extract(files), label)
  }
})
test('wildcard subpaths preserve distinct type-only and runtime export surfaces without duplicate declarations', async t => {
  const widget = [
    'export interface WidgetOptions { label: string }',
    'export class Widget {',
    '  private secret = 1;',
    '  static create(id: string): Widget { return new Widget(id); }',
    '  constructor(public readonly id: string) {}',
    '  render(): string { return this.id; }',
    '}',
  ].join('\n')
  const pkg = JSON.stringify({name: 'library', exports: {'.': './src/index.ts', './*': './src/*.ts'}})
  const topLevel = (state: Extraction): string[] =>
    state.entities
      .filter(node => node.kind !== 'member')
      .map(node => `${stringData(node, 'subpath')} ${node.kind} ${node.label}`)
      .toSorted()
  // Fixed `.` exports Widget type-only while `./*` exposes the runtime class file and duplicate re-exports.
  const typeOnlyRoot = await collectTypeScript(
    await fixture(
      t,
      {
        'package.json': pkg,
        'src/widget.ts': widget,
        'src/index.ts': `export type { Widget, WidgetOptions } from './widget.js';`,
        'src/reexport.ts': `export { Widget } from './widget.js';`,
        'src/types.ts': `export type { Widget } from './widget.js';`,
      },
      'typescript-public-api',
    ),
  )
  assert.deepEqual(topLevel(typeOnlyRoot), ['. type Widget', '. type WidgetOptions', './widget export Widget'])
  const entityAt = (state: Extraction, subpath: string, label: string): Entity | undefined =>
    state.entities.find(node => node.kind !== 'member' && node.label === label && stringData(node, 'subpath') === subpath)
  const rootWidget = entityAt(typeOnlyRoot, '.', 'Widget')
  assert.ok(rootWidget)
  assert.equal(stringData(rootWidget, 'signature'), 'type class Widget')
  assert.ok(!typeOnlyRoot.entities.some(node => node.id === `${rootWidget.id}:constructor`))
  assert.ok(!typeOnlyRoot.entities.some(node => node.id === `${rootWidget.id}:static:create`))
  assert.ok(typeOnlyRoot.entities.some(node => node.id === `${rootWidget.id}:instance:id`))
  const wildcardWidget = entityAt(typeOnlyRoot, './widget', 'Widget')
  assert.ok(wildcardWidget)
  assert.equal(stringData(wildcardWidget, 'signature'), 'class Widget')
  assert.ok(typeOnlyRoot.entities.some(node => node.id === `${wildcardWidget.id}:constructor`))
  assert.ok(typeOnlyRoot.entities.some(node => node.id === `${wildcardWidget.id}:static:create`))
  assert.ok(typeOnlyRoot.entities.some(node => node.id === `${wildcardWidget.id}:instance:id`))
  // Fixed `.` exports runtime Widget while wildcard `./types` exposes a distinct type-only surface (deduplicated across wildcards).
  const runtimeRoot = await collectTypeScript(
    await fixture(
      t,
      {
        'package.json': pkg,
        'src/widget.ts': widget,
        'src/index.ts': `export { Widget } from './widget.js';\nexport type { WidgetOptions } from './widget.js';`,
        'src/types-a.ts': `export type { Widget, WidgetOptions } from './widget.js';`,
        'src/types-b.ts': `export type { Widget } from './widget.js';`,
      },
      'typescript-public-api',
    ),
  )
  assert.deepEqual(topLevel(runtimeRoot), ['. export Widget', '. type WidgetOptions', './types-a type Widget'])
  const runtimeRootWidget = entityAt(runtimeRoot, '.', 'Widget')
  const wildcardTypesWidget = entityAt(runtimeRoot, './types-a', 'Widget')
  assert.ok(runtimeRootWidget && wildcardTypesWidget)
  assert.ok(runtimeRoot.entities.some(node => node.id === `${runtimeRootWidget.id}:constructor`))
  assert.ok(!runtimeRoot.entities.some(node => node.id === `${wildcardTypesWidget.id}:constructor`))
  assert.ok(runtimeRoot.entities.some(node => node.id === `${wildcardTypesWidget.id}:instance:id`))
  // When both `.` and `./*` expose only the runtime surface, Widget is reported once under `.`.
  const runtimeOnly = await collectTypeScript(
    await fixture(
      t,
      {
        'package.json': pkg,
        'src/widget.ts': widget,
        'src/index.ts': `export { Widget, WidgetOptions } from './widget.js';`,
      },
      'typescript-public-api',
    ),
  )
  assert.deepEqual(topLevel(runtimeOnly), ['. export Widget', '. type WidgetOptions'])
})
test('type-only re-exports of an interface merged with a value omit its static and constructor members', async t => {
  const companion = [
    'export interface Companion { readonly id: string }',
    'export declare const Companion: { new (id: string): Companion; create(id: string): Companion; readonly tag: "v1" };',
  ].join('\n')
  const extract = async (index: string) =>
    collectTypeScript(await fixture(t, {'companion.ts': companion, 'index.ts': index}, 'typescript-public-api'))
  const runtime = await extract(`export { Companion } from './companion.js';`)
  const typeOnly = await extract(`export type { Companion } from './companion.js';`)
  const members = (state: Extraction): string[] =>
    state.entities
      .filter(node => node.kind === 'member' && node.id.includes(':Companion:'))
      .map(node => node.id.slice(node.id.indexOf(':Companion:') + ':Companion:'.length))
      .toSorted()
  assert.equal(runtime.entities.find(node => node.label === 'Companion')?.kind, 'export')
  assert.deepEqual(members(runtime), ['constructor', 'instance:id', 'static:create', 'static:tag'])
  assert.equal(typeOnly.entities.find(node => node.label === 'Companion')?.kind, 'type')
  assert.deepEqual(members(typeOnly), ['instance:id'])
  const comparison = await compareExtractions(runtime, typeOnly)
  const removed = comparison.changes
    .filter(change => change.collection === 'entities' && change.status === 'removed')
    .flatMap(change => change.before)
  for (const member of ['constructor', 'static:create', 'static:tag']) {
    assert.ok(removed.some(entityId => entityId.endsWith(`:Companion:${member}`)))
  }
})
test('shadowed generic type parameters preserve outer versus inner binding identity in inferred return types', async t => {
  const source = (shadowBody: string) =>
    [
      'export class Outer<T> {',
      '  outerVal!: T;',
      `  shadow<T>(inner: T) { return ${shadowBody}; }`,
      '  unshadowed<U>(inner: U) { return { outer: this.outerVal, inner }; }',
      '  nested<T>(inner: T) { return <T>(deep: T) => ({ outer: this.outerVal, inner, deep }); }',
      '}',
    ].join('\n')
  const before = await collectTypeScript(await fixture(t, {'index.ts': source('{ outer: this.outerVal, inner }')}, 'typescript-public-api'))
  const repeated = await collectTypeScript(
    await fixture(t, {'index.ts': source('{ outer: this.outerVal, inner }')}, 'typescript-public-api'),
  )
  const after = await collectTypeScript(await fixture(t, {'index.ts': source('{ outer: inner, inner }')}, 'typescript-public-api'))
  const member = (state: Extraction, name: string) => state.entities.find(node => node.id.endsWith(`:Outer:instance:${name}`))
  assert.equal(stringData(member(before, 'shadow'), 'signature'), 'shadow<T>(inner: T): { inner: T; outer: T#1 }')
  assert.equal(stringData(member(after, 'shadow'), 'signature'), 'shadow<T>(inner: T): { inner: T; outer: T }')
  // Unaffected unshadowed generic methods keep plain type parameter names.
  assert.equal(stringData(member(before, 'unshadowed'), 'signature'), 'unshadowed<U>(inner: U): { inner: U; outer: T }')
  assert.equal(
    stringData(member(before, 'nested'), 'signature'),
    'nested<T>(inner: T): <T>(deep: T) => { deep: T; inner: T#1; outer: T#2 }',
  )
  // Determinism control: repeated extraction produces zero diff.
  assert.equal((await compareExtractions(before, repeated)).changed, false)
  // Changing the inferred return field from outer T to inner T changes the contract.
  const comparison = await compareExtractions(before, after)
  assert.equal(comparison.changed, true)
  assert.deepEqual([...modifiedLabels(comparison, after)], ['shadow'])
})
test('composite shadow bindings distinguish inferred outer and inner type parameters', async t => {
  const cases = {
    keys: 'keyof T',
    indexed: 'T["a"]',
    conditional: 'T extends string ? 1 : 2',
    mapped: '{ [K in keyof T]: T[K] }',
    object: '{ T: keyof T; label: "T" }',
  }
  const collect = async (result: string) => {
    const members = Object.entries(cases).map(
      ([name, type]) => `
      ${name}Field!: ${type};
      ${name}<T extends { a: string }>(inner: ${type}) { return ${result || `this.${name}Field`}; }
    `,
    )
    const source = `export class Outer<T extends { a: string }> { ${members.join('\n')} }`
    return collectTypeScript(await fixture(t, {'index.ts': source}, 'typescript-public-api'))
  }
  const before = await collect('')
  const after = await collect('inner')
  const signature = (state: Extraction, name: string) =>
    stringData(
      state.entities.find(node => node.id.endsWith(`:Outer:instance:${name}`)),
      'signature',
    )
  for (const name of Object.keys(cases)) {
    assert.match(signature(before, name), /T#1/u, name)
    assert.doesNotMatch(signature(after, name), /T#1/u, name)
  }
  assert.match(signature(before, 'object'), /T: keyof T#1; label: "T"/u)
  assert.deepEqual(new Set(modifiedLabels(await compareExtractions(before, after), after)), new Set(Object.keys(cases)))
})
test('inferred composite types count their own shadowing binders', async t => {
  const collect = async (outer: boolean) => {
    const source = `
      declare function mapped<U, V>(u: U, v: V): { [T in keyof U]: V };
      declare function keys<U>(u: U): { [T in keyof U]: T };
      declare function inferred<U, V>(u: U, v: V): U extends (infer T)[] ? ${outer ? 'V' : 'T'} : V;
      declare function callable<U, V>(u: U, v: V): U extends string ? <T>(x: T) => ${outer ? 'V' : 'T'} : never;
      export class Outer<T> {
        value!: T;
        map<U>(u: U) { return ${outer ? 'mapped(u, this.value)' : 'keys(u)'}; }
        double<T, U>(u: U, v: T) { return mapped(u, ${outer ? 'this.value' : 'v'}); }
        infer<U>(u: U) { return inferred(u, this.value); }
        fn<U>(u: U) { return callable(u, this.value); }
      }`
    return collectTypeScript(await fixture(t, {'index.ts': source}, 'typescript-public-api'))
  }
  const before = await collect(true)
  const after = await collect(false)
  const signature = (state: Extraction, name: string) =>
    stringData(
      state.entities.find(node => node.id.endsWith(`:Outer:instance:${name}`)),
      'signature',
    )
  assert.match(signature(before, 'map'), /\[T in keyof U\]: T#1;/u)
  assert.match(signature(before, 'double'), /\[T in keyof U\]: T#2;/u)
  assert.match(signature(after, 'double'), /\[T in keyof U\]: T#1;/u)
  assert.match(signature(before, 'infer'), /\? T#1 : T$/u)
  assert.match(signature(before, 'fn'), /<T>\(x: T\) => T#1 : never$/u)
  for (const name of ['map', 'infer', 'fn']) assert.doesNotMatch(signature(after, name), /T#1/u)
  assert.deepEqual(new Set(modifiedLabels(await compareExtractions(before, after), after)), new Set(['map', 'double', 'infer', 'fn']))
})
test('mapped constraints and nested infer declarations preserve the enclosing binding', async t => {
  const collect = async (outer: boolean) => {
    const result = outer ? 'V' : 'T'
    const source = `
      declare function mapped<U, V>(u: U, v: V): { [T in keyof U]: V };
      declare function constrained<U, V>(u: U, v: V): U extends Promise<infer A extends Promise<infer T>> ? ${result} : never;
      declare function nested<U, W, V>(u: U, w: W, v: V): U extends (W extends string ? (infer T)[] : never) ? ${result} : never;
      declare function isolated<U, V>(u: U, v: V): U extends (infer T)[] ? U extends [infer T] ? V : V : V;
      export class Outer<T> {
        value!: T;
        map() { return mapped(this.value, this.value); }
        constrained<U>(u: U) { return constrained(u, this.value); }
        nested<U, W>(u: U, w: W) { return nested(u, w, this.value); }
        isolated<U>(u: U) { return isolated(u, this.value); }
      }`
    return collectTypeScript(await fixture(t, {'index.ts': source}, 'typescript-public-api'))
  }
  const before = await collect(true)
  const after = await collect(false)
  const signature = (state: Extraction, name: string) =>
    stringData(
      state.entities.find(node => node.id.endsWith(`:Outer:instance:${name}`)),
      'signature',
    )
  assert.match(signature(before, 'map'), /\[T in keyof T#1\]: T#1;/u)
  assert.match(signature(before, 'isolated'), /\? T#2 : T#1 : T$/u)
  for (const name of ['constrained', 'nested']) {
    assert.match(signature(before, name), /\? T#1 : never$/u)
    assert.match(signature(after, name), /\? T : never$/u)
  }
  assert.deepEqual(new Set(modifiedLabels(await compareExtractions(before, after), after)), new Set(['constrained', 'nested']))
})
test('readonly arrays of shadowed generic type parameters keep readonly and inner/outer identity', async t => {
  const source = (modifier: string) =>
    [
      'export class Outer<T> {',
      `  outerItems!: ${modifier}T[];`,
      `  shadowArrays<T>(inner: ${modifier}T[]) { return { outer: this.outerItems, inner }; }`,
      `  outerArray<T>(_inner: T) { return this.outerItems; }`,
      '}',
    ].join('\n')
  const readonlyState = await collectTypeScript(await fixture(t, {'index.ts': source('readonly ')}, 'typescript-public-api'))
  const mutableState = await collectTypeScript(await fixture(t, {'index.ts': source('')}, 'typescript-public-api'))
  const member = (state: Extraction, name: string) => state.entities.find(node => node.id.endsWith(`:Outer:instance:${name}`))
  assert.equal(
    stringData(member(readonlyState, 'shadowArrays'), 'signature'),
    'shadowArrays<T>(inner: ReadonlyArray<T>): { inner: ReadonlyArray<T>; outer: ReadonlyArray<T#1> }',
  )
  assert.equal(stringData(member(readonlyState, 'outerArray'), 'signature'), 'outerArray<T>(_inner: T): ReadonlyArray<T#1>')
  assert.equal(
    stringData(member(mutableState, 'shadowArrays'), 'signature'),
    'shadowArrays<T>(inner: Array<T>): { inner: Array<T>; outer: Array<T#1> }',
  )
  assert.equal(stringData(member(mutableState, 'outerArray'), 'signature'), 'outerArray<T>(_inner: T): Array<T#1>')
  assert.deepEqual(member(readonlyState, 'outerArray')?.data?.contract, {
    declaration: 'method',
    term: 'method',
    visibility: 'public',
    signatures: [
      {
        parameters: [{name: '_inner', type: {text: 'T', union: [{text: 'T'}]}, optional: false, variadic: false, passing: 'value'}],
        returns: {text: 'ReadonlyArray<T#1>', union: [{text: 'ReadonlyArray<T#1>', array: 'readonly'}]},
        typeParameters: [{name: 'T', constraints: []}],
      },
    ],
  })
  assert.deepEqual(member(mutableState, 'outerArray')?.data?.contract, {
    declaration: 'method',
    term: 'method',
    visibility: 'public',
    signatures: [
      {
        parameters: [{name: '_inner', type: {text: 'T', union: [{text: 'T'}]}, optional: false, variadic: false, passing: 'value'}],
        returns: {text: 'Array<T#1>', union: [{text: 'Array<T#1>', array: 'mutable'}]},
        typeParameters: [{name: 'T', constraints: []}],
      },
    ],
  })
  const comparison = await compareExtractions(readonlyState, mutableState)
  assert.equal(comparison.changed, true)
  assert.deepEqual(modifiedLabels(comparison, mutableState), new Set(['outerArray', 'outerItems', 'shadowArrays']))
})
test('type-only re-exports of merged interface or type alias and value exports drop the value side', async t => {
  const inner = [
    'export interface NumCompanion { a: string }',
    'export const NumCompanion = 1;',
    'export interface ObjCompanion { readonly id: string }',
    'export const ObjCompanion = { create(id: string): ObjCompanion { return { id }; } };',
    'export type AliasConst = { a: string };',
    'export const AliasConst = 1;',
    'export type AliasObj = { readonly id: string };',
    'export const AliasObj = { make(id: string): AliasObj { return { id }; } };',
    'export type AliasFn = { readonly id: string };',
    'export function AliasFn(id: string): AliasFn { return { id }; }',
    'export function run(x: string): string { return x; }',
    'export namespace run { export const version = 1; }',
    'export interface PureInterface { a: string }',
    'export type PureAlias = { a: string };',
  ].join('\n')
  const runCase = async (index: string) =>
    collectTypeScript(await fixture(t, {'inner.ts': inner, 'index.ts': index}, 'typescript-public-api'))

  const runtime = await runCase(
    'export { NumCompanion, ObjCompanion, AliasConst, AliasObj, AliasFn, run, PureInterface, PureAlias } from "./inner";\n',
  )
  const typeOnlyNamed = await runCase(
    'export type { NumCompanion, ObjCompanion, AliasConst, AliasObj, AliasFn, run, PureInterface, PureAlias } from "./inner";\n',
  )
  const typeOnlyStar = await runCase('export type * from "./inner";\n')

  // Runtime export preserves value sides for both interfaces and type aliases.
  assert.equal(runtime.entities.find(node => node.label === 'NumCompanion')?.kind, 'export')
  assert.equal(
    stringData(
      runtime.entities.find(node => node.id.endsWith(':NumCompanion:value')),
      'signature',
    ),
    'static value: 1',
  )
  assert.equal(runtime.entities.find(node => node.label === 'ObjCompanion')?.kind, 'export')
  assert.equal(
    stringData(
      runtime.entities.find(node => node.id.endsWith(':ObjCompanion:static:create')),
      'signature',
    ),
    'static create(id: string): ObjCompanion',
  )
  assert.equal(runtime.entities.find(node => node.label === 'AliasConst')?.kind, 'export')
  assert.equal(
    stringData(
      runtime.entities.find(node => node.id.endsWith(':AliasConst:value')),
      'signature',
    ),
    'static value: 1',
  )
  assert.equal(runtime.entities.find(node => node.label === 'AliasObj')?.kind, 'export')
  assert.equal(
    stringData(
      runtime.entities.find(node => node.id.endsWith(':AliasObj:static:make')),
      'signature',
    ),
    'static make(id: string): AliasObj',
  )
  assert.equal(runtime.entities.find(node => node.label === 'AliasFn')?.kind, 'export')
  assert.equal(
    stringData(
      runtime.entities.find(node => node.id.endsWith(':AliasFn:static-call')),
      'signature',
    ),
    'static (id: string): AliasFn',
  )
  assert.equal(runtime.entities.find(node => node.label === 'run')?.kind, 'export')
  assert.equal(
    stringData(
      runtime.entities.find(node => node.id.endsWith(':run:static:version')),
      'signature',
    ),
    'static readonly version: 1',
  )

  // Both `export type { ... }` and `export type *` omit every companion value/static/call while keeping the type side.
  for (const state of [typeOnlyNamed, typeOnlyStar]) {
    for (const name of ['NumCompanion', 'ObjCompanion', 'AliasConst', 'AliasObj', 'AliasFn', 'run', 'PureInterface', 'PureAlias']) {
      assert.equal(state.entities.find(node => node.label === name)?.kind, 'type', name)
    }
    assert.ok(state.entities.some(node => node.id.endsWith(':NumCompanion:instance:a')))
    assert.ok(state.entities.some(node => node.id.endsWith(':ObjCompanion:instance:id')))
    assert.ok(!state.entities.some(node => node.id.endsWith(':NumCompanion:value')))
    assert.ok(!state.entities.some(node => node.id.endsWith(':ObjCompanion:static:create')))
    assert.ok(!state.entities.some(node => node.id.endsWith(':AliasConst:value')))
    assert.ok(!state.entities.some(node => node.id.endsWith(':AliasObj:static:make')))
    assert.ok(!state.entities.some(node => node.id.endsWith(':AliasFn:static-call')))
    assert.ok(!state.entities.some(node => node.id.endsWith(':run:static:version')))
  }

  // Switching from `export { ... }` to `export type { ... }` reports every removed value surface.
  const comparison = await compareExtractions(runtime, typeOnlyNamed)
  assert.equal(comparison.changed, true)
  const removed = comparison.changes
    .filter(change => change.collection === 'entities' && change.status === 'removed')
    .flatMap(change => change.before)
  for (const suffix of [
    ':NumCompanion:value',
    ':ObjCompanion:static:create',
    ':AliasConst:value',
    ':AliasObj:static:make',
    ':AliasFn:static-call',
    ':run:static:version',
  ]) {
    assert.ok(
      removed.some(entityId => entityId.endsWith(suffix)),
      `expected removed ${suffix}`,
    )
  }
})
