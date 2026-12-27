import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {plain} from '../../kit/test/markup.mjs'
import {overloadsOf} from '../node_modules/.cache/test/overloads.js'
import {Segments} from '../node_modules/.cache/test/runs.js'
import {signatureLayout, signatureSegments, signatureTokens} from '../node_modules/.cache/test/signature.js'
import {writtenOverloads} from '../node_modules/.cache/test/written.js'

/** A parameter as api/v0 records it. */
const parameter = (name, type = 'T', extra = {}) => ({
  name,
  type: {text: type},
  optional: false,
  variadic: false,
  passing: 'value',
  ...extra,
})
/** A signature of parameters named (each `name` or `[name, type]`), in the contract's order. */
const signature = (...parameters) => ({
  parameters: parameters.map(item => (Array.isArray(item) ? parameter(...item) : parameter(item))),
  returns: {text: 'void'},
})
const nameOf = item => (Array.isArray(item) ? item[0] : item)

/**
 * A declaration whose extractor wrote it as `notation` says: `⟨…⟩` around its parameter list (brackets included), `«…»`
 * around each parameter, in written order; the parameters are `names` in the contract's order, written in `order`
 * (names, the contract's order when absent). Overloads are separated by a line break, each with its own `names`.
 */
function declaration(notation, names, order) {
  const lines = notation.split('\n')
  const overloads = lines.length > 1 ? names : [names]
  const fragments = []
  const add = (text, of, kind) => text && fragments.push({text, ...(of ? {of} : {}), ...(kind ? {kind} : {})})
  /** The list's own text, tagged as an extractor writes it: brackets bare, `, ` separators, `*` and `/` markers, the rest receivers. */
  const own = (text, list) => {
    for (const piece of text.split(/(, )/u)) {
      if (piece === ', ') add(piece, list, 'separator')
      else {
        const [, open = '', inner = '', close = ''] = /^(\(?)(.*?)(\)?)$/u.exec(piece) ?? []
        add(open, list)
        add(inner, list, /^[*/]$/u.test(inner) ? 'operator' : 'receiver')
        add(close, list)
      }
    }
  }
  for (const [index, line] of lines.entries()) {
    const overload = `/signatures/${index}`,
      list = `${overload}/parameters`
    const written = (index === 0 && order) || overloads[index].map(nameOf)
    if (index) add('\n', '/signatures')
    const [head, inside = '', tail = ''] = line.split(/[⟨⟩]/u)
    add(head, overload)
    let at = 0
    for (const [run, part] of inside.split(/[«»]/u).entries()) {
      if (run % 2) add(part, `${list}/${overloads[index].map(nameOf).indexOf(written[at++])}`)
      else own(part, list)
    }
    add(tail, overload)
  }
  return {
    id: 'f',
    kind: 'function',
    label: 'f',
    data: {
      signature: fragments.map(fragment => fragment.text).join(''),
      written: fragments,
      contract: {declaration: 'function', term: 'function', visibility: 'public', signatures: overloads.map(list => signature(...list))},
    },
  }
}
const textOf = entity => entity.data.signature

/** Each side's text from the merged runs. */
function texts(segments) {
  const side = name =>
    signatureTokens(segments, name)
      .map(token => token.text)
      .join('')
  return {before: side('before'), after: side('after')}
}
/** The runs a merged line marks, as `+text`, `-text` or `~text` (moved), in order; quiet separators are unmarked. */
const marks = segments =>
  segments
    .filter(segment => segment.kind !== 'same' && !segment.quiet && !(segment.kind === 'moved' && segment.side === 'before'))
    .map(segment => `${{added: '+', removed: '-', moved: '~'}[segment.kind]}${segment.text}`)

/** Two declarations merged from their written forms, checked to rebuild both texts. */
function merged(before, beforeNames, after, afterNames, {beforeOrder, afterOrder} = {}) {
  const was = declaration(before, beforeNames, beforeOrder),
    now = declaration(after, afterNames, afterOrder)
  const forms = {before: writtenOverloads(was, textOf(was)), after: writtenOverloads(now, textOf(now))}
  assert.ok(forms.before && forms.after, 'both written forms are read')
  const segments = signatureSegments(textOf(was), textOf(now), forms)
  assert.deepEqual(texts(segments), {before: textOf(was), after: textOf(now)})
  return segments
}

test("a declaration's written form gives each overload, its list and its parameters, wherever the contract lists them", () => {
  const entity = declaration('products⟨(«first: Int = 20», «after: String»)⟩: Connection', ['after', 'first'], ['first', 'after'])
  const [overload] = writtenOverloads(entity, textOf(entity))
  const {text, list} = overload
  assert.deepEqual(
    list.parameters.map(written => [written.parameter.name, text.slice(written.start, written.end)]),
    [
      ['first', 'first: Int = 20'],
      ['after', 'after: String'],
    ],
  )
  // Its items start after the list's opening and end at its closing, so a receiver is compared with them.
  const method = declaration('def post⟨(self, «amount: Amount»)⟩ -> None', ['amount'])
  const [post] = writtenOverloads(method, textOf(method))
  assert.equal(post.text.slice(post.list.open, post.list.close), 'self, amount: Amount')
  // Overloads, each with its separator.
  const overloads = declaration('f⟨(«a: A»)⟩\nf⟨(«b: B», «c: C»)⟩', [['a'], ['b', 'c']])
  assert.deepEqual(
    writtenOverloads(overloads, textOf(overloads)).map(written => [written.separator, written.text]),
    [
      ['', 'f(a: A)'],
      ['\n', 'f(b: B, c: C)'],
    ],
  )
  // Nothing to read: no written form, one that doesn't join to the signature, an overload without a run, or text
  // outside the overloads.
  const without = {...entity, data: {...entity.data, written: undefined}}
  assert.equal(writtenOverloads(without, textOf(entity)), undefined)
  assert.equal(writtenOverloads(entity, `${textOf(entity)} `), undefined)
  const unstructured = {...entity, data: {...entity.data, written: [{text: textOf(entity)}]}}
  assert.equal(writtenOverloads(unstructured, textOf(entity)), undefined)
  const outside = {
    ...entity,
    data: {...entity.data, signature: `export ${textOf(entity)}`, written: [{text: 'export '}, ...entity.data.written]},
  }
  assert.equal(writtenOverloads(outside, textOf(outside)), undefined)
})

test('where only one revision has a written form, the texts are compared token by token', () => {
  const was = declaration('f⟨(«a: A»)⟩: void', ['a']),
    now = declaration('f⟨(«b: A», «a: A»)⟩: void', ['b', 'a'])
  const segments = signatureSegments(textOf(was), textOf(now), {after: writtenOverloads(now, textOf(now))})
  assert.deepEqual(segments, signatureSegments(textOf(was), textOf(now)))
})

test("a parameter appended after the others marks it, not the comma before it (the owner's case)", () => {
  const before = 'charge(cardToken: string, amountCents: number): Promise<string>',
    after = 'charge(cardToken: string, amountCents: number, signal?: AbortSignal): Promise<string>'
  const segments = merged(
    'charge⟨(«cardToken: string», «amountCents: number»)⟩: Promise<string>',
    ['cardToken', 'amountCents'],
    'charge⟨(«cardToken: string», «amountCents: number», «signal?: AbortSignal»)⟩: Promise<string>',
    ['cardToken', 'amountCents', 'signal'],
  )
  assert.deepEqual(segments, [
    {text: 'charge(cardToken: string, amountCents: number', kind: 'same'},
    {text: ', ', kind: 'added', quiet: true},
    {text: 'signal?: AbortSignal', kind: 'added'},
    {text: '): Promise<string>', kind: 'same'},
  ])
  assert.equal(signatureLayout(segments), 'inline')
  const markup = renderToStaticMarkup(createElement(Segments, {segments}))
  assert.deepEqual(
    [...markup.matchAll(/<ins[^>]*>(.*?)<\/ins>/gu)].map(([, run]) => plain(run)),
    ['signal?: AbortSignal'],
  )
  // Without a written form the token diff keeps the same rule.
  assert.deepEqual(signatureSegments(before, after), segments)
})

test('a removed parameter is struck whole, its separator plain, wherever it was', () => {
  const was = 'refund⟨(«chargeId: string», «amountCents: number», «reason: string»)⟩: Promise<void>',
    names = ['chargeId', 'amountCents', 'reason']
  assert.deepEqual(marks(merged(was, names, 'refund⟨(«chargeId: string», «reason: string»)⟩: Promise<void>', ['chargeId', 'reason'])), [
    '-amountCents: number',
  ])
  assert.deepEqual(
    marks(merged(was, names, 'refund⟨(«amountCents: number», «reason: string»)⟩: Promise<void>', ['amountCents', 'reason'])),
    ['-chargeId: string'],
  )
  const last = merged(was, names, 'refund⟨(«chargeId: string», «amountCents: number»)⟩: Promise<void>', ['chargeId', 'amountCents'])
  assert.deepEqual(marks(last), ['-reason: string'])
  // The comma before the last one is quiet, so the merged line reads `…number, ~~reason: string~~)`.
  assert.ok(last.some(segment => segment.text === ', ' && segment.kind === 'removed' && segment.quiet))
})

test('a changed parameter marks only what changed in it', () => {
  assert.deepEqual(
    marks(
      merged(
        'pub fn retry⟨(«&self», «attempts: u32», «backoff: Duration»)⟩ -> Result<(), Error>',
        ['self', ['attempts', 'u32'], 'backoff'],
        'pub fn retry⟨(«&self», «attempts: u8», «backoff: Duration»)⟩ -> Result<(), Error>',
        ['self', ['attempts', 'u8'], 'backoff'],
      ),
    ),
    ['-u32', '+u8'],
  )
  // A default holding commas gains an item: the item is marked, not the comma before it.
  assert.deepEqual(
    marks(
      merged(
        "def export_rows⟨(«rows: list[Row]», *, «columns: tuple[str, ...] = ('id', 'amount')»)⟩ -> str",
        ['rows', 'columns'],
        "def export_rows⟨(«rows: list[Row]», *, «columns: tuple[str, ...] = ('id', 'amount', 'memo')»)⟩ -> str",
        ['rows', 'columns'],
      ),
    ),
    ["+'memo'"],
  )
  // Renamed in place (same position and type): the name is marked.
  assert.deepEqual(marks(merged('f⟨(«a: A», «b: B»)⟩: void', ['a', ['b', 'B']], 'f⟨(«a: A», «c: B»)⟩: void', ['a', ['c', 'B']])), [
    '-b',
    '+c',
  ])
  // A parameter appended after a default that is a comma: the default's comma is the default, the separator quiet.
  assert.deepEqual(
    marks(
      merged(
        "public function __construct⟨(«private string $separator = ','»)⟩",
        ['separator'],
        "public function __construct⟨(«private string $separator = ','», «private bool $header = true»)⟩",
        ['separator', 'header'],
      ),
    ),
    ['+private bool $header = true'],
  )
})

test("a value replaced by one it would touch reads as two values, the kit's arrow between them", () => {
  const runs = (was, now) => {
    const markup = renderToStaticMarkup(createElement(Segments, {segments: signatureSegments(was, now)}))
    // Each struck run, arrow and inserted run, as a sighted reader sees them, in order.
    return [...markup.matchAll(/<(del|ins)[^>]*>(.*?)<\/\1>|<span class="pk-replaced-by"[^>]*>(.*?)<\/span>/gu)].map(
      ([, tag, run, arrow]) => (tag ? `${tag}:${plain(run)}` : `arrow:${arrow}`),
    )
  }
  // Not `2025` or `u32u8`: struck and inserted runs that touch.
  assert.deepEqual(runs('users(first: Int = 20): [User!]!', 'users(first: Int = 25): [User!]!'), ['del:20', 'arrow:→', 'ins:25'])
  assert.deepEqual(
    runs('pub fn retry(&self, attempts: u32) -> Result<(), Error>', 'pub fn retry(&self, attempts: u8) -> Result<(), Error>'),
    ['del:u32', 'arrow:→', 'ins:u8'],
  )
  // A run that only adds needs none.
  assert.deepEqual(runs('f(a: A): void', 'f(a: A, b: B): void'), ['ins:b: B'])
})

test('a reordered parameter reads as moved, not removed and added', () => {
  const after = 'transfer(amountCents: number, from: Account, to: Account): Promise<Receipt>'
  const segments = merged(
    'transfer⟨(«from: Account», «to: Account», «amountCents: number»)⟩: Promise<Receipt>',
    ['from', 'to', 'amountCents'],
    'transfer⟨(«amountCents: number», «from: Account», «to: Account»)⟩: Promise<Receipt>',
    ['amountCents', 'from', 'to'],
  )
  assert.deepEqual(marks(segments), ['~amountCents: number'])
  // Nothing reads as removed or added: what isn't the same is the move or a quiet separator.
  assert.ok(segments.every(segment => segment.kind === 'same' || segment.kind === 'moved' || segment.quiet))
  // Each pane marks it at its own place; the merged line draws After's text.
  for (const side of ['before', 'after']) {
    assert.deepEqual(
      signatureTokens(segments, side).filter(token => token.changed),
      [{text: 'amountCents: number', changed: true, moved: true}],
    )
  }
  const markup = renderToStaticMarkup(createElement(Segments, {segments}))
  assert.equal(plain(markup).replaceAll('&lt;', '<').replaceAll('&gt;', '>'), after)
  // A move shows what changed in the declaration, as the `changes-shown` check reads it.
  assert.match(markup, /<mark class="api-moved" data-change-hue="moved" data-projections-changed-value="">/u)
  assert.equal(signatureLayout(segments), 'inline')
  // Swapped: one of the two moved.
  const swapped = merged('f⟨(«a: A», «b: B»)⟩: void', ['a', 'b'], 'f⟨(«b: B», «a: A»)⟩: void', ['b', 'a'])
  assert.equal(marks(swapped).length, 1)
  assert.match(marks(swapped)[0], /^~/u)
})

test('overloads are merged parameter by parameter, each by its written run', () => {
  const segments = merged(
    'def post⟨(self, «entry: Entry»)⟩ -> None\ndef post⟨(self, «amount: Amount»)⟩ -> None',
    [['entry'], ['amount']],
    'def post⟨(self, «entry: Entry»)⟩ -> None\ndef post⟨(self, «amount: Amount», «memo: str = ...»)⟩ -> None',
    [['entry'], ['amount', 'memo']],
  )
  assert.deepEqual(marks(segments), ['+memo: str = ...'])
  // A separator between two overloads both keep that changes only its text keeps its mark, or the change wouldn't show.
  assert.deepEqual(marks(signatureSegments('f(); g()', 'f()\ng()')), ['-; ', '+\n'])
})

test("a quoted literal's brackets, quotes and separators never join or split overloads", () => {
  const split = text => overloadsOf(text).map(overload => overload.text)
  assert.deepEqual(split(`f(x: str = '"'); g()`), [`f(x: str = '"')`, 'g()'])
  assert.deepEqual(split("f(): '['; g()"), ["f(): '['", 'g()'])
  // An apostrophe inside a double-quoted literal opens no single-quoted one.
  assert.deepEqual(split(`f(x: "['a"): A; f(x: "b']"): B`), [`f(x: "['a"): A`, `f(x: "b']"): B`])
  assert.deepEqual(split("f(x: Literal['a;b']); g(y: &'a str)"), ["f(x: Literal['a;b'])", "g(y: &'a str)"])
})

test('without a written form, the token diff still never marks a separator alone', () => {
  // A type's members: `; ` beside an added member is quiet.
  const segments = signatureSegments('interface A { a: string; b: number }', 'interface A { a: string; c: boolean; b: number }')
  assert.deepEqual(marks(segments), ['+c: boolean'])
  // A change that is only a separator keeps its mark, or it would not show.
  assert.deepEqual(marks(signatureSegments('{ a: A, b: B }', '{ a: A; b: B }')), ['-,', '+;'])
  // Punctuation inside a single-quoted value is value, not a separator.
  assert.deepEqual(marks(signatureSegments("def f(sep: str = 'a,b') -> None", "def f(sep: str = 'c;d') -> None")), ['-a,b', '+c;d'])
  // So is punctuation inside a union's single-quoted member.
  assert.deepEqual(marks(signatureSegments("type Mode = 'a' | 'b,c'", "type Mode = 'a' | 'b;d'")), ['-,c', '+;d'])
  // And in a prefixed string, or a generic's quoted argument.
  assert.deepEqual(marks(signatureSegments("def f(sep: str = r'a,b') -> None", "def f(sep: str = r'c;d') -> None")), ['-a,b', '+c;d'])
  assert.deepEqual(marks(signatureSegments("type T = Box<'a,b'>", "type T = Box<'c;d'>")), ['-a,b', '+c;d'])
  // A lifetime is no string: the comma before an added one is still a separator.
  assert.deepEqual(marks(signatureSegments("fn f<'a>(x: &'a str)", "fn f<'a, 'b>(x: &'a str)")), ["+'b"])
  // An escaped quote doesn't close the value.
  assert.deepEqual(marks(signatureSegments("def f(sep: str = 'can\\'t,a') -> None", "def f(sep: str = 'can\\'t;b') -> None")), [
    '-,a',
    '+;b',
  ])
})

test("a single-quoted literal at the text's start is a value, not a lifetime", () => {
  assert.deepEqual(marks(signatureSegments("'a,b' | Other", "'c;d' | Other")), ['-a,b', '+c;d'])
})

test("a backticked literal's `,` and `;` are its value, marked when they change", () => {
  assert.deepEqual(marks(signatureSegments('type T = `a,b`', 'type T = `c;d`')), ['-a,b', '+c;d'])
})

test("a union's or a directive's new member is marked, never the `|` beside it", () => {
  assert.deepEqual(marks(signatureSegments('union SearchResult = Product | Category', 'union SearchResult = Product | Category | Brand')), [
    '+Brand',
  ])
  assert.deepEqual(
    marks(
      signatureSegments(
        '@auth(requires: Role = CUSTOMER) on OBJECT | FIELD_DEFINITION',
        '@auth(requires: Role = CUSTOMER) on OBJECT | INTERFACE | FIELD_DEFINITION',
      ),
    ),
    ['+INTERFACE'],
  )
})

test('a GraphQL argument renamed and retyped reads as one removed and one added, in written order', () => {
  // The contract lists the arguments by name; the written form, as the schema writes them.
  const segments = merged(
    'products⟨(«first: Int = 20», «after: String», «category: String»)⟩: ProductConnection!',
    [
      ['after', 'String'],
      ['category', 'String'],
      ['first', 'Int'],
    ],
    'products⟨(«first: Int = 25», «after: String», «categoryId: ID»)⟩: ProductConnection!',
    [
      ['after', 'String'],
      ['categoryId', 'ID'],
      ['first', 'Int'],
    ],
    {beforeOrder: ['first', 'after', 'category'], afterOrder: ['first', 'after', 'categoryId']},
  )
  assert.deepEqual(marks(segments), ['-20', '+25', '-category: String', '+categoryId: ID'])
})

test('a run of changes split only by quiet separators still counts once for the layout', () => {
  // `→ Plug, header: "x"` added after a short signature: one added run, so it stays inline.
  const segments = signatureSegments(':accepts, ["json"]', ':accepts, ["json"] → StorefrontWeb.Plugs.ApiKey, header: "x-api-key"')
  assert.ok(segments.some(segment => segment.quiet))
  assert.equal(signatureLayout(segments), 'inline')
})

test('a parameter both moved and changed is removed and added, so neither version is hidden', () => {
  assert.deepEqual(
    marks(merged('f⟨(«a: A», «b: B», «c: C»)⟩: void', ['a', 'b', 'c'], 'f⟨(«c: D», «a: A», «b: B»)⟩: void', ['c', 'a', 'b'])),
    ['+c: D', '-c: C'],
  )
})

test('a parameter added to an empty list marks only the parameter, not the brackets', () => {
  assert.deepEqual(marks(merged('f⟨()⟩: void', [], 'f⟨(«a: A»)⟩: void', ['a'])), ['+a: A'])
  assert.deepEqual(marks(merged('f⟨(«a: A»)⟩: void', ['a'], 'f⟨()⟩: void', [])), ['-a: A'])
  // A parameter with brackets of its own is still added whole, not matched against the list's.
  assert.deepEqual(marks(merged('f⟨()⟩: void', [], 'f⟨(«cb: () => void»)⟩: void', ['cb'])), ['+cb: () => void'])
})

test("a receiver the contract leaves out doesn't make the separator after it a change", () => {
  assert.deepEqual(marks(merged('def close⟨(self)⟩ -> None', [], 'def close⟨(self, «timeout: int»)⟩ -> None', ['timeout'])), [
    '+timeout: int',
  ])
  assert.deepEqual(marks(merged('def close⟨(self, «timeout: int»)⟩ -> None', ['timeout'], 'def close⟨(self)⟩ -> None', [])), [
    '-timeout: int',
  ])
})

test('a parameter removed or added beside a keyword-only marker both keep leaves the marker plain', () => {
  assert.deepEqual(
    marks(merged('def f⟨(«a: A», «b: B», *, «c: C»)⟩ -> None', ['a', 'b', 'c'], 'def f⟨(«a: A», *, «c: C»)⟩ -> None', ['a', 'c'])),
    ['-b: B'],
  )
  assert.deepEqual(
    marks(merged('def f⟨(«a: A», *, «c: C»)⟩ -> None', ['a', 'c'], 'def f⟨(«a: A», «b: B», *, «c: C»)⟩ -> None', ['a', 'b', 'c'])),
    ['+b: B'],
  )
})

test('a keyword-only marker both keep stays plain when the parameters before it swap', () => {
  for (const [before, after] of [
    [
      ['a', 'b'],
      ['b', 'a'],
    ],
    [
      ['b', 'a'],
      ['a', 'b'],
    ],
  ]) {
    const text = names => `def f⟨(«${names[0]}: ${names[0].toUpperCase()}», «${names[1]}: ${names[1].toUpperCase()}», *, «c: C»)⟩ -> None`
    const segments = merged(text(before), [...before, 'c'], text(after), [...after, 'c'])
    const moved = after[1] ?? ''
    assert.deepEqual(marks(segments), [`~${moved}: ${moved.toUpperCase()}`])
  }
})

test('a keyword-only marker lost with a move still shows as removed', () => {
  const segments = merged('def f⟨(«a: A», «b: B», *, «c: C»)⟩ -> None', ['a', 'b', 'c'], 'def f⟨(«c: C», «a: A», «b: B»)⟩ -> None', [
    'c',
    'a',
    'b',
  ])
  assert.deepEqual(marks(segments), ['~c: C', '-*'])
  // The merged line reads `f(c: C, a: A, b: B, ~~*~~)`.
  const markup = renderToStaticMarkup(createElement(Segments, {segments}))
  assert.equal(plain(markup), 'def f(c: C, a: A, b: B, *) -&gt; None')
})
