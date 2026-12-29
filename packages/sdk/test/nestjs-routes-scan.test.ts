import assert from 'node:assert/strict'
import test from 'node:test'
import {
  base,
  type Expr,
  is,
  method,
  parameterWritten,
  property,
  scan,
  template,
  tokenize,
  written,
} from '@githubnext/projections-sdk/extractors/nestjs-routes'

// The tokenizer.

function texts(source: string): string[] {
  return tokenize(source).map(token => token.text)
}

/** The message of the error tokenizing `source` throws. */
function tokenizeError(source: string): string {
  try {
    tokenize(source)
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  return assert.fail(`${source}: tokenized`)
}

test('comments strings templates and regexes are one token or none', () => {
  const source = `
// @Get(':commented')
/* @Post('block') */
const a = "@Delete(':id')"; const b = '@Put(\\'x\\')';
const c = \`@Patch(\${route('@Get(')}) \${\`nested \${'@All('}\`}\`;
const d = /@Get\\(['"]/g.test(x) / 2;
`
  const tokens = tokenize(source)
  assert.ok(!tokens.some(token => is(token, '@')), JSON.stringify(tokens))
  const literal = tokens.find(token => token.kind === 'template')
  assert.equal(literal?.value, undefined)
  const regex = tokens.find(token => token.kind === 'regex')
  assert.equal(regex?.text, String.raw`/@Get\(['"]/g`)
  assert.ok(
    tokens.some(token => is(token, '/')),
    'the division after the call stays a division',
  )
  const string = tokens.find(token => token.kind === 'str')
  assert.equal(string?.value, "@Delete(':id')")
  assert.equal(tokens.at(-1)?.line, 6)
})

test('values lines and spacing are recorded', () => {
  const tokens = tokenize('@Get( `orders/:id` )\n@Header(\'X-A\', "b\\u0041")')
  assert.equal(tokens[3]?.value, 'orders/:id')
  assert.ok(tokens[3].spaced && !tokens[1]?.spaced)
  const header = tokens.filter(token => token.kind === 'str')[1]
  assert.equal(header?.value, 'bA')
  assert.equal(header.line, 2)
})

test('operators and numbers are whole', () => {
  assert.deepEqual(texts('a?.b ?? c => ...d === 1e-3'), ['a', '?.', 'b', '??', 'c', '=>', '...', 'd', '===', '1e-3'])
  assert.deepEqual(texts('x = a / b / c'), ['x', '=', 'a', '/', 'b', '/', 'c'])
  assert.deepEqual(texts('return /a/i'), ['return', '/a/i'])
  assert.deepEqual(texts('#!/usr/bin/env node\n#private'), ['#private'])
})

test('a surrogate escape stands for nothing and its digits are read with it', () => {
  // As Rust's char::from_u32 reads them: a surrogate code is no character, but its hexadecimal digits are the escape's.
  const values = (source: string) => tokenize(source).map(token => token.value)
  assert.deepEqual(values(String.raw`'a\uD83D\uDE00b'`), ['ab'])
  assert.deepEqual(values(String.raw`'\u{D83D}y'`), ['y'])
  assert.deepEqual(values(String.raw`'\uD8x'`), ['D8x'])
  assert.deepEqual(values(String.raw`'\u{1F600}'`), ['\u{1F600}'])
})

test('what never ends is an error naming its line', () => {
  for (const [source, message] of [
    ["\n'open", 'line 2: a string never ends'],
    [`\`open \${a}`, 'line 1: a template literal never ends'],
    [`\`\${ open\``, 'a template literal'],
    ['/* open', 'line 1: a comment never ends'],
  ] as const) {
    const error = tokenizeError(source)
    assert.ok(error.includes(message), `${source}: ${error}`)
  }
})

test('nesting past the limit is an error not a stack overflow', () => {
  const templates = `${'`${'.repeat(20_000)}0${'}`'.repeat(20_000)}`
  let error = tokenizeError(templates)
  assert.ok(error.includes('nest deeper than 256'), error)
  const arrays = `@Get(${'['.repeat(20_000)}${']'.repeat(20_000)})`
  error = tokenizeError(arrays)
  assert.ok(error.includes('line 1: brackets nest deeper than 256'), error)
  // Nesting within the limit reads.
  const nested = `@Get(${'['.repeat(200)}'a'${']'.repeat(200)})`
  assert.equal(tokenize(nested).length, 405)
})

test('a slash after a control head or in a substitution starts a regular expression', () => {
  let tokens = tokenize("if (true) /}/.test('x'); while (a) /b/g; f(x) / 2")
  const regexes = tokens.filter(token => token.kind === 'regex').map(token => token.text)
  assert.deepEqual(regexes, ['/}/', '/b/g'])
  assert.ok(
    tokens.some(token => is(token, '/')),
    "a call's `)` is still followed by a division",
  )
  tokens = tokenize(`const t = \`\${/\`/.test('x')}\`; @Get() x`)
  assert.equal(tokens.filter(token => token.kind === 'template').length, 1)
  assert.ok(tokens.some(token => is(token, '@')))
})

test('each opening bracket knows its closer', () => {
  const tokens = tokenize('f(a, [b, {c}]) (')
  const closers = tokens.map(token => token.closer)
  assert.deepEqual([closers[1], closers[4], closers[7]], [10, 6, 2])
  assert.equal(closers[12], undefined, 'an unclosed bracket has no closer')
})

test('a keyword after a member access is no control head', () => {
  const tokens = tokenize("@Get() a() { obj.if(4) / 2; obj?.while(1) / 3; } @Get('/later') b() {}")
  assert.ok(!tokens.some(token => token.kind === 'regex'), JSON.stringify(tokens))
  assert.equal(tokens.filter(token => is(token, '@')).length, 2)
})

test('slashes that open no regular expression on a long line tokenize in linear time', () => {
  // Each `/` may start a regular expression, and none closes on the line.
  // `x = ( / '[' + …` tries a regular expression at each `/`, and each try runs into the `[`'s class to the line's end.
  for (const unit of ["obj.if(4) / '['.length + ", 'x = ( / 1 + ', "x = ( / '[' + ", "obj.return / '['.length + "]) {
    finishes(() => tokenize(unit.repeat(100_000)))
  }
})

test("a keyword as a property's name is no keyword and a failed regex doesn't hide a later one", () => {
  const regexes = (source: string) =>
    tokenize(source)
      .filter(token => token.kind === 'regex')
      .map(token => token.text)
  for (const access of ['.', '?.']) {
    const source = `const n = obj${access}return / '['.length; const r = /}/; const q = /"/;`
    assert.deepEqual(regexes(source), ['/}/', '/"/'], source)
  }
  // A `/` that can't close its regular expression is a division, and the next one on the line still starts one.
  assert.deepEqual(regexes("x = ( / '[' + 1; const r = /}/;"), ['/}/'])
  assert.deepEqual(regexes('return /a/; obj.typeof / 2; void /b/'), ['/a/', '/b/'])
})

test("a template literal's parts are its texts and its substitutions as written", () => {
  const parts = template(`\`\${ApiPath.Rest}/a\\u0062/\${\`\${nested}\`}\``)
  assert.deepEqual(parts?.texts, ['', '/ab/', ''])
  assert.deepEqual(parts.substitutions, ['ApiPath.Rest', `\`\${nested}\``])
  assert.deepEqual(template('`plain`')?.texts, ['plain'])
  assert.equal(template("'string'"), undefined)
  assert.equal(template('`a` + `b`'), undefined)
})

// The scanner.

const SOURCE = `
import { Controller, Get as Fetch, Post, UseGuards } from '@nestjs/common';
import * as common from '@nestjs/common';
import type { Request } from 'express';
import Default, { Injectable } from './injectable';

@Controller({ path: 'orders', version: ['1', '2'], host: 'api.example.com' })
@UseGuards(AuthGuard('jwt'), RolesGuard)
export class OrdersController {
  private readonly cache = new Map<string, number>()
  static label = 'orders'
  handler = async () => {
    return { ok: true }
  }

  constructor(@Inject(TOKEN) private readonly orders: OrdersService) {}

  @Fetch(':id')
  async findOne(@Param('id', ParseUUIDPipe) id: string, @Query() query: Record<string, number>): Promise<{ id: string }> {
    const route = '@Get(not-this)';
    return this.orders.find(id);
  }

  @common.Post()
  create(@Body() dto: CreateOrderDto): void;
  create(dto: CreateOrderDto) {}

  get count(): number { return 0 }

  @Get([\`a\`, 'b']) static legacy() {}
}

const app = await NestFactory.create<NestExpressApplication>(AppModule);
app.setGlobalPrefix('api', { exclude: [{ path: 'health', method: RequestMethod.GET }] });
`

const str = (value: string): Expr => ({kind: 'str', value})
const other = (text: string): Expr => ({kind: 'other', text})

/** The argument at `index` of `decorator`, which it must be called with. */
function argument(decorator: {readonly arguments: readonly Expr[] | undefined} | undefined, index = 0): Expr {
  return decorator?.arguments?.[index] ?? assert.fail('no such argument')
}

/** Whether `body` holds the token at `at`. */
function contains(body: {readonly start: number; readonly end: number}, at: number): boolean {
  return body.start <= at && at < body.end
}

/** Runs `read` to its end, an error included, as a quadratic scan of a large input would take far longer to reach. */
function finishes(read: () => unknown): void {
  try {
    read()
  } catch {
    // An error, as for a file whose brackets nest past the limit, ends it too.
  }
}

test("a file's imports classes methods and calls", () => {
  const scanned = scan(SOURCE)
  assert.deepEqual(
    scanned.imports.map(imported => [imported.local, imported.imported, imported.source]),
    [
      ['Controller', 'Controller', '@nestjs/common'],
      ['Fetch', 'Get', '@nestjs/common'],
      ['Post', 'Post', '@nestjs/common'],
      ['UseGuards', 'UseGuards', '@nestjs/common'],
      ['common', '*', '@nestjs/common'],
      ['Request', 'Request', 'express'],
      ['Default', 'default', './injectable'],
      ['Injectable', 'Injectable', './injectable'],
    ],
  )

  assert.equal(scanned.classes.length, 1, JSON.stringify(scanned.classes))
  const [declared] = scanned.classes
  assert.ok(declared)
  assert.deepEqual([declared.name, declared.line], ['OrdersController', 9])
  assert.equal(declared.decorators[1]?.text, "@UseGuards(AuthGuard('jwt'), RolesGuard)")
  const options = argument(declared.decorators[0])
  assert.deepEqual(property(options, 'path'), {found: str('orders')})
  assert.deepEqual(property(options, 'version'), {found: {kind: 'array', items: [str('1'), str('2')]}})

  assert.deepEqual(
    declared.methods.map(read => [read.name, read.decorators.length, read.isStatic]),
    [
      ['constructor', 0, false],
      ['findOne', 1, false],
      ['create', 1, false],
      ['create', 0, false],
      ['count', 0, false],
      ['legacy', 1, true],
    ],
  )
  const find = declared.methods[1]
  assert.equal(find?.line, 19)
  assert.equal(find.returns, 'Promise<{ id: string }>')
  assert.deepEqual(find.parameters.map(parameterWritten), [
    "@Param('id', ParseUUIDPipe) id: string",
    '@Query() query: Record<string, number>',
  ])
  assert.equal(declared.methods[2]?.decorators[0]?.name, 'common.Post')
  assert.equal(declared.methods[2].returns, 'void')

  assert.deepEqual(
    scanned.calls.map(call => [call.callee, call.line]),
    [
      ['NestFactory.create', 33],
      ['app.setGlobalPrefix', 34],
    ],
  )
  const exclude = property(argument(scanned.calls[1], 1), 'exclude')
  assert.ok('found' in exclude && exclude.found)
  assert.equal(written(exclude.found), "[{ path: 'health', method: RequestMethod.GET }]")
})

test('computed arguments are kept as written', () => {
  const scanned = scan(`@Controller(\`\${BASE}/orders\`)\nclass A {\n  @Get(ROUTES.one) @Post(path(), ...rest) one() {}\n}\n`)
  const declared = scanned.classes[0]
  assert.deepEqual(argument(declared?.decorators[0]), other(`\`\${BASE}/orders\``))
  const decorators = declared?.methods[0]?.decorators
  assert.deepEqual(argument(decorators?.[0]), other('ROUTES.one'))
  assert.deepEqual(argument(decorators?.[1], 1), other('...rest'))
})

test("a class's base is its extends clause when that is a name", () => {
  const scanned = scan('class A<T extends X> extends Base<T> implements I {}\nclass B extends mixin(Base) {}\nclass C {}\n')
  assert.deepEqual(
    scanned.classes.map(declared => [declared.extends, base(declared)]),
    [
      ['Base<T>', 'Base'],
      ['mixin(Base)', undefined],
      [undefined, undefined],
    ],
  )
})

test('a malformed import is a problem not a panic', () => {
  const scanned = scan(
    "import {} {x} from '@nestjs/common';\nimport { Get, a-b } from '@nestjs/common';\nimport { Post } from '@nestjs/common';\n",
  )
  assert.deepEqual(
    scanned.imports.map(imported => imported.local),
    ['Post'],
  )
  assert.deepEqual(
    scanned.problems.map(problem => [problem.line, problem.message]),
    [
      [1, "an import declaration isn't read, as its bindings aren't followed by `from '…'`"],
      [2, "an import declaration isn't read, as `a-b` isn't a binding"],
    ],
  )
  assert.ok(scan("import { Get from '@nestjs/common'").problems[0]?.message.includes('never closed'))
})

test('many uncalled or unclosed decorators and declarations scan in linear time', () => {
  // Unclosed parentheses nest past the limit, so that file is an error, quickly too.
  for (const unit of ['@D\n', '@D(\n', 'x.create<\n', 'class \n', 'import \n', 'class A extends B<\n', 'class A<const \n', 'class A<\n']) {
    const source = `${unit.repeat(200_000)}class C {}`
    finishes(() => scan(source))
  }
})

test("a regular expression after a control head doesn't close the class", () => {
  const source = "class A {\n  @Get('a') a() { if (true) /}/.test('x'); }\n  @Get('b') b() {}\n}\n"
  const scanned = scan(source)
  assert.deepEqual(
    scanned.classes[0]?.methods.map(read => read.name),
    ['a', 'b'],
  )
})

test('a spread may set any property it comes before', () => {
  const scanned = scan("@C({ ...options }) @C({ path: 'safe', ...options }) @C({ ...options, path: 'set' }) class A {}")
  const options = scanned.classes[0]?.decorators.map(decorator => argument(decorator)) ?? []
  assert.deepEqual(property(options[0] ?? other(''), 'path'), {unknown: '...options'})
  assert.deepEqual(property(options[1] ?? other(''), 'path'), {unknown: '...options'})
  assert.deepEqual(property(options[2] ?? other(''), 'path'), {found: str('set')})
  assert.deepEqual(property(options[2] ?? other(''), 'version'), {unknown: '...options'})
  assert.deepEqual(property(other('config'), 'path'), {unknown: 'config'})
})

test("const in and out type parameters are a class's header", () => {
  const source =
    'class C<const T extends string> {\n  @Get() list() {}\n}\nclass D<in out T, const U> extends Base<T> {\n  @Get() one() {}\n}\n'
  const scanned = scan(source)
  assert.deepEqual(
    scanned.classes.flatMap(declared => declared.methods.map(read => [declared.name, read.name])),
    [
      ['C', 'list'],
      ['D', 'one'],
    ],
  )
  assert.equal(base(scanned.classes[1] ?? assert.fail('no D')), 'Base')
})

test('functions declared by name and their bodies', () => {
  const source =
    "export function configure(app: INestApplication): void {\n  app.use(x);\n}\nconst versions = async (application) => application.enableVersioning();\nexport const swagger = app => SwaggerModule.setup('docs', app, document);\nclass NestApplication {\n  constructor(private readonly config: ApplicationConfig) {}\n  public setGlobalPrefix(prefix: string, options?: GlobalPrefixOptions): this {\n    this.config.setGlobalPrefix(prefix);\n    return this;\n  }\n}\nconst plain = function (app) {};\nif (ready(app)) {\n  run(app);\n}\n[1].map((x) => x);\n"
  const scanned = scan(source)
  assert.deepEqual(
    scanned.functions.map(declared => declared.name),
    ['configure', 'versions', 'swagger', 'constructor', 'setGlobalPrefix', 'plain'],
  )
  // A call inside a method of its own name is inside that method's body.
  const forwarded = scanned.calls.find(call => call.callee === 'this.config.setGlobalPrefix') ?? assert.fail('no forwarded call')
  assert.ok(contains(scanned.functions[4]?.body ?? assert.fail('no setGlobalPrefix'), forwarded.at))
  const enable = scanned.calls.find(call => method(call) === 'enableVersioning') ?? assert.fail('no enableVersioning')
  assert.ok(contains(scanned.functions[1]?.body ?? assert.fail('no versions'), enable.at))
  assert.ok(!contains(scanned.functions[2]?.body ?? assert.fail('no swagger'), enable.at))
})

test('generic functions and arrows without semicolons', () => {
  const source =
    'function configure<T extends Map<string, number>>(app: T) {}\nconfigure<INestApplication>(app);\nconst cors = app => app.enableCors()\nfunction unused(app) {\n  app.setGlobalPrefix(prefix)\n}\nconst versions = (app) =>\n  app\n    .enableVersioning()\n'
  const scanned = scan(source)
  assert.deepEqual(
    scanned.functions.map(declared => declared.name),
    ['configure', 'cors', 'unused', 'versions'],
  )
  // A line break ends an arrow's expression body where the statement can't go on, and nowhere else.
  const [, cors, unused, versions] = scanned.functions
  assert.ok(cors && unused && versions)
  assert.ok(cors.body.end <= unused.body.start, JSON.stringify([cors, unused]))
  const enable = scanned.calls.find(call => method(call) === 'enableVersioning') ?? assert.fail('no enableVersioning')
  assert.ok(contains(versions.body, enable.at), JSON.stringify(versions))
})

test('bindings name function expressions and object return types are not bodies', () => {
  const source =
    "const configure = function apply(app) {};\nconst typed: Configure = async (app) => {};\nfunction ready(app): { ready: boolean } { app.setGlobalPrefix('api'); }\nclass Wrapper {\n  setGlobalPrefix = (prefix: string) => this.app.setGlobalPrefix(prefix);\n}\n"
  const scanned = scan(source)
  assert.deepEqual(
    scanned.functions.map(declared => declared.name),
    ['configure', 'typed', 'ready', 'setGlobalPrefix'],
  )
  // An object return type isn't the function's body.
  assert.ok(contains(scanned.functions[2]?.body ?? assert.fail('no ready'), scanned.calls[0]?.at ?? assert.fail('no call')))
  assert.ok(contains(scanned.functions[3]?.body ?? assert.fail('no setGlobalPrefix'), scanned.calls[1]?.at ?? assert.fail('no call')))
})

test('top level constants enums and exports are read as written', () => {
  const source = `
import { Base } from './base';
export const PREFIX: Record<string, string> = 'api' as const
export const A = 'a', B = Base.Rest, C = compute()
const { destructured } = options;
let mutable = 'm';
export const enum ApiPath { Rest = 'rest', Nested = \`\${Rest}/nested\`, Bare }
function inner() { const hidden = 'h'; }
export { A as Alias, type Hidden, mutable };
export * from './all';
export * as admin from './admin';
export { Rest as Renamed } from './paths.js';
export type { Only } from './types';
`
  const scanned = scan(source)
  assert.deepEqual(
    scanned.constants.map(constant => [constant.name, constant.value]),
    [
      ['PREFIX', "'api'"],
      ['A', "'a'"],
      ['B', 'Base.Rest'],
      ['C', undefined],
      ['destructured', undefined],
    ],
  )
  assert.equal(scanned.enums.length, 1)
  assert.deepEqual(scanned.enums[0]?.members, [
    ['Rest', "'rest'"],
    ['Nested', `\`\${Rest}/nested\``],
    ['Bare', undefined],
  ])
  assert.deepEqual(
    scanned.exports.map(exported => [exported.exported, exported.local, exported.source]),
    [
      ['Alias', 'A', undefined],
      ['mutable', 'mutable', undefined],
      ['*', '*', './all'],
      ['admin', '*', './admin'],
      ['Renamed', 'Rest', './paths.js'],
    ],
  )
})
