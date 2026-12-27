// The mutation catalogue for the compiler oracle (docs/design/public-api-fidelity.md, move 3): one synthetic package and
// the edits made to it. A mutation meant to break carries a probe, a consumer that compiles before and fails after, so
// the suite knows the change was exercised; a compatible control carries the usages that must keep compiling. Each
// control is compatible for its own usages only: no kind of change is safe for every consumer.
import type {Files} from './package.ts'

/** The package's entry points, by subpath. */
export const ENTRYPOINTS = {'.': 'src/index.ts', './plugin': 'src/plugin.ts'}

export const BASE: Files = {
  'src/index.ts': `export {Client, Outer} from './client.js'
export type {ClientOptions} from './client.js'
export * from './util.js'
export {Companion, run} from './merged.js'
export {Session} from './session.js'
`,
  // A nominal class: declaration emit lists its private members by name, and its `#private` ones as one `#private;`.
  'src/session.ts': `export class Session {
  #state = 0
  private token = ''
  private retries = 0
  private static count = 0
  readonly id: string = 's'
  close(): void {}
}
`,
  'src/client.ts': `export interface ClientOptions {
  readonly host: string
  port?: number
  retries: number
}

export class Client {
  static readonly version: string = '1'
  readonly options: ClientOptions
  timeout: number = 0
  constructor(options: ClientOptions) {
    this.options = options
  }
  send(path: string): Promise<string>
  send(path: string, body: string): Promise<string>
  send(path: string, body?: string): Promise<string> {
    return Promise.resolve(path + (body ?? ''))
  }
  close(): void {}
}

export class Outer<T> {
  readonly outerVal: T
  constructor(outerVal: T) {
    this.outerVal = outerVal
  }
  shadow<T>(inner: T) {
    return {outer: this.outerVal, inner}
  }
}
`,
  'src/util.ts': `export type Level = 'debug' | 'info' | 'warn'
export type Handler<T = string> = (value: T) => void
export const limits = {max: 10}

export function parse(text: string, level?: Level): string[] {
  return level ? [level, text] : [text]
}

export function list(items: readonly string[]): string[] {
  return [...items]
}
`,
  'src/merged.ts': `export interface Companion {
  host: string
}
export const Companion = {
  create(host: string): Companion {
    return {host}
  },
}

export function run(x: number): string {
  return String(x)
}
export namespace run {
  export const version = 1
}
`,
  'src/plugin.ts': `import type {Client} from './client.js'

declare module './client.js' {
  interface Client {
    plugin(): string
  }
}

export function install(client: Client): string {
  return client.options.host
}
`,
}

/** One text replacement in one of the package's files; `from` occurs there exactly once. */
export interface Edit {
  readonly file: string
  readonly from: string
  readonly to: string
}

export interface Mutation {
  readonly name: string
  readonly edits: readonly Edit[]
  /** A consumer that compiles before and fails after: the mutation breaks. */
  readonly probe?: string
  /** Whether the consumer generated from the compiler's view reaches the break too; the probe alone shows it when not. */
  readonly generated?: boolean
  /** Usages that compile before and after: the mutation is a compatible control. */
  readonly usages?: string
  /** A control whose extraction mustn't change at all. */
  readonly unchanged?: boolean
}

const edit = (file: string, from: string, to: string): Edit => ({file, from, to})
const IMPORT = `import {Client, Companion, Outer, list, parse, run, type ClientOptions, type Handler, type Level} from '@fixture/widgets'\n`
const options = `{host: 'h', retries: 1}`
const SESSION = `import {Session} from '@fixture/widgets'\n`

export const CATALOGUE: readonly Mutation[] = [
  {
    // githubnext/projections#1451
    name: 'a class re-exported with export type',
    edits: [
      edit(
        'src/index.ts',
        `export {Client, Outer} from './client.js'`,
        `export {Outer} from './client.js'\nexport type {Client} from './client.js'`,
      ),
    ],
    probe: `${IMPORT}new Client(${options})`,
  },
  {
    // githubnext/projections#1452
    name: 'a merged declaration loses its value side',
    edits: [edit('src/merged.ts', `export const Companion = {\n  create(host: string): Companion {\n    return {host}\n  },\n}\n`, '')],
    probe: `${IMPORT}Companion.create('h')`,
  },
  {
    // githubnext/projections#1453
    name: "a method's result rebinds to its own type parameter, shadowing the class's",
    edits: [edit('src/client.ts', 'return {outer: this.outerVal, inner}', 'return {outer: inner, inner}')],
    probe: `${IMPORT}const shadowed: {outer: number; inner: string} = new Outer(1).shadow('x')`,
    generated: false,
  },
  {
    name: 'a namespace merged into a function loses a member',
    edits: [edit('src/merged.ts', '  export const version = 1\n', '')],
    probe: `${IMPORT}const version: number = run.version`,
  },
  {
    name: 'a property becomes readonly',
    edits: [edit('src/client.ts', '  timeout: number = 0', '  readonly timeout: number = 0')],
    probe: `${IMPORT}declare const client: Client\nclient.timeout = 1`,
  },
  {
    name: 'an interface property becomes optional',
    edits: [edit('src/client.ts', '  retries: number\n', '  retries?: number\n')],
    probe: `${IMPORT}declare const given: ClientOptions\nconst retries: number = given.retries`,
  },
  {
    name: 'a method is removed',
    edits: [edit('src/client.ts', '  close(): void {}\n', '')],
    probe: `${IMPORT}declare const client: Client\nclient.close()`,
  },
  {
    name: 'a static member is removed',
    edits: [edit('src/client.ts', `  static readonly version: string = '1'\n`, '')],
    probe: `${IMPORT}const version: string = Client.version`,
  },
  {
    name: 'overloads are reordered',
    edits: [
      edit(
        'src/client.ts',
        '  send(path: string): Promise<string>\n  send(path: string, body: string): Promise<string>\n',
        '  send(path: string, body: string): Promise<string>\n  send(path: string): Promise<string>\n',
      ),
    ],
    // `Parameters` reads the last overload.
    probe: `${IMPORT}const parameters: Parameters<Client['send']> = ['a', 'b']`,
    generated: false,
  },
  {
    name: 'a class becomes abstract',
    edits: [edit('src/client.ts', 'export class Client {', 'export abstract class Client {')],
    probe: `${IMPORT}new Client(${options})`,
  },
  {
    name: "a type parameter's default changes",
    edits: [edit('src/util.ts', 'Handler<T = string>', 'Handler<T = number>')],
    probe: `${IMPORT}const handler: Handler = (value: string) => {}`,
  },
  {
    name: 'an optional parameter becomes required',
    edits: [edit('src/util.ts', 'level?: Level', 'level: Level')],
    probe: `${IMPORT}parse('x')`,
  },
  {
    name: 'a union alias loses a member',
    edits: [edit('src/util.ts', `'debug' | 'info' | 'warn'`, `'info' | 'warn'`)],
    probe: `${IMPORT}const level: Level = 'debug'`,
  },
  {
    name: 'a returned array becomes readonly',
    edits: [edit('src/util.ts', 'list(items: readonly string[]): string[]', 'list(items: readonly string[]): readonly string[]')],
    probe: `${IMPORT}list([]).push('x')`,
  },
  {
    name: "a constant's type becomes literal and readonly",
    edits: [edit('src/util.ts', 'export const limits = {max: 10}', 'export const limits = {max: 10} as const')],
    probe: `import {limits} from '@fixture/widgets'\nlimits.max = 20`,
  },
  {
    name: "a subpath's module augmentation is removed",
    edits: [edit('src/plugin.ts', `declare module './client.js' {\n  interface Client {\n    plugin(): string\n  }\n}\n`, '')],
    probe: `import '@fixture/widgets/plugin'\n${IMPORT}declare const client: Client\nclient.plugin()`,
    generated: false,
  },
  {
    name: 'an optional parameter is added',
    edits: [edit('src/client.ts', '  close(): void {}', '  close(force?: boolean): void {}')],
    usages: `${IMPORT}declare const client: Client\nclient.close()`,
  },
  {
    name: 'a parameter accepts more',
    edits: [
      edit(
        'src/util.ts',
        'parse(text: string, level?: Level): string[] {\n  return level ? [level, text] : [text]',
        "parse(text: string | readonly string[], level?: Level): string[] {\n  const parts = typeof text === 'string' ? [text] : [...text]\n  return level ? [level, ...parts] : parts",
      ),
    ],
    usages: `${IMPORT}const parts: string[] = parse('x', 'info')`,
  },
  {
    name: 'a method is added to a class',
    edits: [edit('src/client.ts', '  close(): void {}\n', '  close(): void {}\n  open(): void {}\n')],
    usages: `${IMPORT}const client = new Client(${options})\nclient.close()`,
  },
  {
    name: "a declaration moves between the package's own modules",
    edits: [
      edit(
        'src/util.ts',
        `export type Level = 'debug' | 'info' | 'warn'\n`,
        `import type {Level} from './levels.js'\nexport * from './levels.js'\n`,
      ),
      edit('src/levels.ts', '', `export type Level = 'debug' | 'info' | 'warn'\n`),
    ],
    usages: `${IMPORT}const level: Level = 'debug'`,
  },
  {
    name: 'members are reordered, reformatted and commented',
    edits: [
      edit('src/client.ts', `  close(): void {}\n}`, `}`),
      edit('src/client.ts', `  timeout: number = 0\n`, `  // Milliseconds.\n  timeout: number = 0\n  close(  ): void {\n  }\n`),
    ],
    usages: `${IMPORT}const client = new Client(${options})\nclient.close()`,
    unchanged: true,
  },
  {
    name: 'a class that is already nominal gains a private member',
    edits: [edit('src/session.ts', `  private token = ''\n`, `  private token = ''\n  private secret = ''\n`)],
    probe: `${SESSION}export class Mine extends Session {\n  secret = 'mine'\n}`,
    generated: false,
  },
  {
    name: 'a class that is already nominal gains a private static member',
    edits: [edit('src/session.ts', '  private static count = 0\n', '  private static count = 0\n  private static shared = 0\n')],
    probe: `${SESSION}export class Mine extends Session {\n  static shared = 1\n}`,
    generated: false,
  },
  {
    name: 'a private member is renamed',
    edits: [edit('src/session.ts', '  private retries = 0\n', '  private attempts = 0\n')],
    probe: `${SESSION}export class Mine extends Session {\n  attempts = 1\n}`,
  },
  {
    name: 'a private member is removed from a class that keeps others',
    edits: [edit('src/session.ts', '  private retries = 0\n', '')],
    // Bracket access reaches a private member.
    probe: `${SESSION}declare const session: Session\nconst retries: number = session['retries']`,
  },
  {
    name: 'a #private member is renamed',
    edits: [edit('src/session.ts', '  #state = 0\n', '  #phase = 0\n')],
    usages: `${SESSION}export class Mine extends Session {\n  state = 1\n  phase = 1\n}`,
    unchanged: true,
  },
  {
    name: 'a class with a #private member gains another',
    edits: [edit('src/session.ts', '  #state = 0\n', '  #state = 0\n  #cache = 0\n')],
    usages: `${SESSION}export class Mine extends Session {\n  cache = 1\n}`,
    unchanged: true,
  },
]

/** The package's files after `mutation`'s edits; an edit of a file that doesn't exist yet, with an empty `from`, creates it. */
export function mutated(files: Files, mutation: Mutation): Files {
  const result = {...files}
  for (const {file, from, to} of mutation.edits) {
    const text = result[file]
    if (text === undefined && from === '') {
      result[file] = to
      continue
    }
    if (text?.split(from).length !== 2) {
      throw new Error(`${mutation.name}: ${file} doesn't contain ${JSON.stringify(from)} once`)
    }
    result[file] = text.replace(from, () => to)
  }
  return result
}
