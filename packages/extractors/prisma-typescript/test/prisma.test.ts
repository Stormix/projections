import assert from 'node:assert/strict'
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {fixtureRequest, matchGolden} from '@githubnext/projections-sdk/extractor/testing'
import {
  build,
  contractRequest,
  defaults,
  extract,
  NEWEST_FORMAT_VERSION,
  parseContract,
  percent,
  type ContractRequest,
  type Extraction,
} from '../src/index.ts'
import {generatedIdentity} from '../src/key-identity.ts'

const fixtures = fileURLToPath(new URL('fixtures/', import.meta.url))
// prisma-schema's golden extraction of the Prisma 7 schema the prisma7 fixture's contract was emitted from.
const rustGolden = fileURLToPath(new URL('../../../extractors/prisma-schema/tests/fixtures/goldens/schema.json', import.meta.url))

const request = (fixture: string, files: string[], inputs: Record<string, unknown> = {}, trusted = false): ContractRequest => ({
  root: path.join(fixtures, fixture),
  files,
  inputs,
  trusted,
})

/** The shop fixture as the runner would send it: every file of the revision. */
const shop = () => contractRequest(fixtureRequest(path.join(fixtures, 'shop')))
const ids = (extraction: Pick<Extraction, 'entities' | 'relationships'>) =>
  [...extraction.entities, ...extraction.relationships].map(item => item.id)
const entity = (extraction: Extraction, id: string) => extraction.entities.find(item => item.id === id)

/** A saved extraction's items, checked: each has an ID. */
function itemsOf(value: unknown): Pick<Extraction, 'entities' | 'relationships'> {
  const lists = (field: string) => {
    const items: unknown = typeof value === 'object' && value !== null && field in value ? Reflect.get(value, field) : undefined
    assert.ok(Array.isArray(items), `the extraction has ${field}`)
    return items.map(item => {
      const id: unknown = typeof item === 'object' && item !== null ? Reflect.get(item, 'id') : undefined
      assert.equal(typeof id, 'string')
      return {id: String(id), kind: '', label: ''}
    })
  }
  return {entities: lists('entities'), relationships: lists('relationships').map(item => ({...item, from: '', to: ''}))}
}

/** A saved extraction's constraints' `data.fields`, by ID. */
function constraintFields(value: unknown): Map<string, unknown> {
  const entities: unknown = typeof value === 'object' && value !== null ? Reflect.get(value, 'entities') : undefined
  assert.ok(Array.isArray(entities), 'the extraction has entities')
  const result = new Map<string, unknown>()
  for (const item of entities) {
    if (typeof item !== 'object' || item === null || Reflect.get(item, 'kind') !== 'constraint') continue
    const data: unknown = Reflect.get(item, 'data')
    result.set(String(Reflect.get(item, 'id')), typeof data === 'object' && data !== null ? Reflect.get(data, 'fields') : undefined)
  }
  return result
}

test('the shop contract adds its tables, columns, keys, foreign keys and enum', async () => {
  const extraction = await extract(shop())
  assert.equal(extraction.schema, 'database/v0')
  const kinds = extraction.entities.map(item => item.kind)
  assert.deepEqual([...new Set(kinds)].toSorted(), ['column', 'constraint', 'enum', 'table'])
  assert.deepEqual(entity(extraction, 'table:/orders')?.data, {namespace: null, provider: 'postgresql'})
  assert.deepEqual(entity(extraction, 'column:table%3A%2Forders/total')?.data, {
    table: 'table:/orders',
    type: 'numeric',
    nativeType: null,
    databaseType: 'numeric(10,2)',
    nullable: false,
    list: false,
    hasDefault: false,
    default: null,
    updatedAt: false,
  })
  assert.equal(entity(extraction, 'column:table%3A%2Forders/status')?.data?.type, 'enum:OrderStatus')
  assert.deepEqual(entity(extraction, 'enum:OrderStatus')?.data, {values: ['pending', 'paid', 'shipped']})
  // A key Prisma generated a hashed name for is identified by its columns.
  assert.equal(
    entity(extraction, 'constraint:table%3A%2Forders/index/%5B%22customer_id%22%5D')?.data?.databaseName,
    'orders_customer_id_idx_e16dfa6b',
  )
  // The contract leaves out NO ACTION, the SQL default.
  assert.deepEqual(entity(extraction, 'constraint:table%3A%2Forders/foreign-key/%5B%22customer_id%22%5D/table%3A%2Fcustomers')?.data, {
    table: 'table:/orders',
    type: 'foreign-key',
    columns: ['customer_id'],
    target: 'table:/customers',
    references: ['id'],
    onDelete: 'Cascade',
    onUpdate: 'NoAction',
  })
  assert.deepEqual(extraction.metadata?.sources, ['prisma/contract.json'])
  matchGolden(path.join(fixtures, 'shop/expected.json'), extraction)
})

test('a contract emitted from a Prisma 7 schema keeps every item prisma-schema gives that schema', async () => {
  const extraction = await extract(request('prisma7', ['prisma/contract.json', 'prisma/schema.prisma']))
  const golden = itemsOf(JSON.parse(await readFile(rustGolden, 'utf8')))
  const kept = new Set(ids(extraction))
  assert.deepEqual(
    ids(golden).filter(id => !kept.has(id)),
    [],
  )
  // The implicit many-to-many relation's join table is a table, as the database has it.
  assert.ok(kept.has('table:/_TagToUser'))
})

// The sorted-indexes contract is the shop's, edited by hand into the form Prisma emits from 8.0.0-rc.29 on for
// `sort(...)` (an index column `{direction?, name, nulls?}`, formatVersion still 1), since no Prisma the package feed has
// emits it yet. Re-emit it from its contract.prisma with Prisma 8.0.1 once the feed has that.
test("an index Prisma 8 named itself carries its columns' orders in its ID, and one with a Prisma 7 name does not", async () => {
  const extraction = await extract(request('sorted-indexes', ['prisma/contract.json', 'prisma/contract.prisma']))
  // Two indexes Prisma named on the same column, one sorted: each keeps its own ID, whatever else the table has.
  const plain = entity(extraction, 'constraint:table%3A%2Forders/index/%5B%22placed_at%22%5D')
  assert.equal(plain?.label, 'index (placed_at)')
  assert.deepEqual(plain.data?.fields, [{name: 'placed_at'}])
  const placed = 'constraint:table%3A%2Forders/index/%5B%22placed_at%22%20desc%20nulls%20last%5D'
  assert.equal(entity(extraction, placed)?.label, 'index (placed_at desc nulls last)')
  assert.deepEqual(entity(extraction, placed)?.data?.fields, [{name: 'placed_at', sortOrder: 'desc nulls last'}])
  const lines = entity(extraction, 'constraint:table%3A%2Forder_lines/index/%5B%22order_id%22%2C%22quantity%22%20desc%5D')
  assert.equal(lines?.label, 'index (order_id, quantity desc)')
  assert.deepEqual(lines.data?.fields, [{name: 'order_id'}, {name: 'quantity', sortOrder: 'desc'}])
  // `customers_name_idx` is Prisma 7's name for its column, so it is identified by its column alone, as prisma-schema
  // identifies it, beside the sorted index Prisma named on the same column.
  const name = entity(extraction, 'constraint:table%3A%2Fcustomers/index/%5B%22name%22%5D')
  assert.equal(name?.label, 'index (name)')
  assert.deepEqual(name.data?.fields, [{name: 'name', sortOrder: 'nulls first'}])
  assert.deepEqual(entity(extraction, 'constraint:table%3A%2Fcustomers/index/%5B%22name%22%20desc%5D')?.data?.fields, [
    {name: 'name', sortOrder: 'desc'},
  ])
  const indexes = extraction.entities.filter(item => item.kind === 'constraint' && item.data?.type === 'index')
  assert.equal(indexes.length, 7)
  const constrained = extraction.relationships.filter(item => item.kind === 'constrains' && item.from === placed).map(item => item.to)
  assert.deepEqual(constrained, ['column:table%3A%2Forders/placed_at'])
  const known = new Set(extraction.entities.map(item => item.id))
  assert.deepEqual(
    extraction.relationships.filter(item => !known.has(item.from) || !known.has(item.to)).map(item => item.id),
    [],
  )
  // Everything else is the shop's.
  const kept = new Set(ids(extraction))
  assert.deepEqual(
    ids(await extract(shop())).filter(id => !kept.has(id)),
    [],
  )
})

test('an index Prisma 8 named itself carries its access method, options and predicate in its ID', async () => {
  const extraction = await extract(request('qualified-indexes', ['prisma/contract.json', 'prisma/contract.prisma']))
  const article = (part: string) => entity(extraction, `constraint:table%3A%2Farticles/index/${percent(part)}`)
  assert.equal(article('["slug"]')?.label, 'index (slug)')
  const hash = article('["slug"] using hash')
  assert.equal(hash?.label, 'index (slug) using hash')
  assert.equal(hash.data?.algorithm, 'Hash')
  // Two btree indexes on one column that differ only in their options.
  const seventy = article('["slug"] using btree with {"fillfactor":"70"}')
  assert.equal(seventy?.label, 'index (slug) using btree with {"fillfactor":"70"}')
  assert.deepEqual(seventy.data?.options, {fillfactor: '70'})
  assert.deepEqual(article('["slug"] using btree with {"fillfactor":"90"}')?.data?.options, {fillfactor: '90'})
  assert.equal(article('["email"]')?.label, 'index (email)')
  const partial = article('["email"] where deleted_at IS NULL')
  assert.equal(partial?.label, 'index (email) where deleted_at IS NULL')
  assert.equal(partial.data?.where, 'deleted_at IS NULL')
  // A column named `slug desc` is its name, quoted, and a column sorted descending has its order outside the quotes.
  assert.equal(article('["slug desc"]')?.label, 'index (slug desc)')
  assert.notEqual(
    generatedIdentity({columns: ['slug desc'], prefix: 'articles_slug_desc_idx'}),
    generatedIdentity({columns: [{name: 'slug', direction: 'desc'}], prefix: 'articles_slug_idx'}),
  )
  assert.equal(generatedIdentity({columns: [{name: 'slug', direction: 'desc'}], prefix: 'articles_slug_idx'}), '["slug" desc]')
  assert.equal(extraction.entities.filter(item => item.kind === 'constraint' && item.data?.type === 'index').length, 7)
})

test('an index Prisma 8 named itself keeps its ID however its SQL and options are spelled, as Prisma does', async () => {
  // Prisma compares SQL with its whitespace collapsed, keeping a line comment's line break, and an option's value as
  // text, so these are each one index to Prisma, with one wire name.
  assert.equal(generatedIdentity({columns: ['email'], prefix: 'p', where: 'deleted_at  IS\n  NULL '}), '["email"] where deleted_at IS NULL')
  assert.equal(
    generatedIdentity({columns: ['a'], prefix: 'p', where: 'a = 1 -- one\n\n   AND b = 2'}),
    '["a"] where a = 1 -- one\nAND b = 2',
  )
  assert.equal(generatedIdentity({expression: ' lower(handle)\n', prefix: 'p'}), '"lower(handle)"')
  assert.equal(
    generatedIdentity({columns: ['slug'], prefix: 'p', type: 'btree', options: {fillfactor: 70}}),
    '["slug"] using btree with {"fillfactor":"70"}',
  )
  // Empty options are none, as Prisma's content hash reads them.
  assert.equal(generatedIdentity({columns: ['slug'], prefix: 'p', type: 'btree', options: {}}), '["slug"] using btree')
  assert.equal(generatedIdentity({columns: ['slug'], prefix: 'p', type: 'btree'}), '["slug"] using btree')
  assert.equal(
    generatedIdentity({columns: ['body'], prefix: 'p', type: 'gin', options: {fastupdate: true}}),
    generatedIdentity({columns: ['body'], prefix: 'p', type: 'gin', options: {fastupdate: 'on'}}),
  )
  // Its label and data keep the contract's spelling.
  const root = await mkdtemp(path.join(tmpdir(), 'prisma-contract-'))
  try {
    const contract = parseContract(await readFile(path.join(fixtures, 'qualified-indexes/prisma/contract.json'), 'utf8'), 'contract.json')
    const namespace = contract.storage.namespaces.public
    const articles = namespace?.entries.table?.articles
    assert.ok(namespace && articles)
    const indexes = (articles.indexes ?? []).map(index => {
      if (index.where !== undefined) return {...index, where: 'deleted_at   IS NULL'}
      if (index.options?.fillfactor === '70') return {...index, options: {fillfactor: 70}}
      if (index.type === 'hash') return {...index, options: {}}
      return index
    })
    const entries = {...namespace.entries, table: {...namespace.entries.table, articles: {...articles, indexes}}}
    await mkdir(path.join(root, 'prisma'))
    await writeFile(
      path.join(root, 'prisma/contract.json'),
      JSON.stringify({...contract, storage: {...contract.storage, namespaces: {public: {...namespace, entries}}}}),
    )
    const respelled = await extract({root, files: ['prisma/contract.json'], inputs: {}, trusted: false})
    const original = await extract(request('qualified-indexes', ['prisma/contract.json']))
    assert.deepEqual(ids(respelled), ids(original))
    const article = (part: string) => entity(respelled, `constraint:table%3A%2Farticles/index/${percent(part)}`)
    const partial = article('["email"] where deleted_at IS NULL')
    assert.equal(partial?.label, 'index (email) where deleted_at   IS NULL')
    assert.equal(partial.data?.where, 'deleted_at   IS NULL')
    assert.deepEqual(article('["slug"] using btree with {"fillfactor":"70"}')?.data?.options, {fillfactor: 70})
    // Empty options leave the ID and label as without them, and the data as the contract writes them.
    const hash = article('["slug"] using hash')
    assert.equal(hash?.label, 'index (slug) using hash')
    assert.deepEqual(hash.data?.options, {})
  } finally {
    await rm(root, {recursive: true, force: true})
  }
})

// prisma7-indexes' contract is what Prisma 8.0.0-rc.28's prisma7Schema emitted from its schema.prisma, with its
// `createdAt(sort: Desc)` index added by hand in the form 8.0.0-rc.30 and later emit, since rc.28 refuses `sort`.
// prisma-schema.json is the built-in prisma-schema's extraction of the same schema.prisma.
test('a contract emitted from a Prisma 7 schema gives its keys the IDs and fields prisma-schema gives them', async () => {
  const extraction = await extract(request('prisma7-indexes', ['prisma/contract.json', 'prisma/schema.prisma']))
  const golden: unknown = JSON.parse(await readFile(path.join(fixtures, 'prisma7-indexes/prisma-schema.json'), 'utf8'))
  const ours = constraintFields(extraction)
  const theirs = constraintFields(golden)
  assert.deepEqual([...ours.keys()].toSorted(), [...theirs.keys()].toSorted())
  for (const [id, fields] of theirs) assert.deepEqual(ours.get(id), fields, id)
})

test('an expression index Prisma 8 named is identified by its SQL, as Prisma identifies it, with no columns', async () => {
  const extraction = await extract(request('expression-indexes', ['prisma/contract.json', 'prisma/contract.prisma']))
  const account = (kind: string, part: string) => entity(extraction, `constraint:table%3A%2Faccounts/${kind}/${percent(part)}`)
  // Two with one `name:` (so one prefix) and different SQL, which Prisma keeps apart.
  const lower = account('unique', '"lower(handle)"')
  assert.equal(lower?.label, 'unique (lower(handle))')
  assert.deepEqual(lower.data, {
    table: 'table:/accounts',
    type: 'unique',
    fields: [],
    expression: 'lower(handle)',
    databaseName: 'accounts_handle_lower_7b5f591a',
  })
  assert.equal(account('unique', '"upper(handle)"')?.data?.databaseName, 'accounts_handle_lower_822ac4ea')
  // `map:` is identified by the exact name it sets.
  const email = account('index', 'accounts_email_lower_idx')
  assert.equal(email?.label, 'accounts_email_lower_idx')
  assert.deepEqual(email.data, {
    table: 'table:/accounts',
    type: 'index',
    indexType: 'normal',
    fields: [],
    expression: 'lower(email)',
    databaseName: 'accounts_email_lower_idx',
  })
  const expressions = new Set(
    extraction.entities.filter(item => item.kind === 'constraint' && item.data?.expression !== undefined).map(item => item.id),
  )
  assert.equal(expressions.size, 3)
  assert.deepEqual(
    extraction.relationships.filter(item => item.kind === 'constrains' && expressions.has(item.from)),
    [],
  )
})

test('a list column is a list, and a default with a quoted comma stays one expression', async () => {
  const extraction = await extract(request('prisma7', ['prisma/contract.json', 'prisma/schema.prisma']))
  const root = await mkdtemp(path.join(tmpdir(), 'prisma-contract-'))
  try {
    const contract = parseContract(await readFile(path.join(fixtures, 'prisma7/prisma/contract.json'), 'utf8'), 'contract.json')
    const namespace = contract.storage.namespaces.public
    const users = namespace?.entries.table?.users
    assert.ok(namespace && users)
    const {name, email_address: email} = users.columns
    assert.ok(name && email)
    const columns = {
      ...users.columns,
      name: {...name, many: {elementNullable: true}},
      email_address: {...email, default: {kind: 'function', expression: "concat('a,b', 'c')"}},
    }
    const entries = {...namespace.entries, table: {...namespace.entries.table, users: {...users, columns}}}
    const changedContract = {...contract, storage: {...contract.storage, namespaces: {public: {...namespace, entries}}}}
    await mkdir(path.join(root, 'prisma'))
    await writeFile(path.join(root, 'prisma/contract.json'), JSON.stringify(changedContract))
    const changed = await extract({root, files: ['prisma/contract.json'], inputs: {}, trusted: false})
    assert.equal(entity(extraction, 'column:table%3A%2Fusers/name')?.data?.list, false)
    assert.equal(entity(changed, 'column:table%3A%2Fusers/name')?.data?.list, true)
    assert.deepEqual(entity(changed, 'column:table%3A%2Fusers/email_address')?.data?.default, {
      name: 'dbgenerated',
      args: ["concat('a,b', 'c')"],
    })
  } finally {
    await rm(root, {recursive: true, force: true})
  }
})

test('a revision without the named contract is absent, and one with two unnamed contracts names them', async () => {
  const missing = await extract(request('shop', ['prisma.config.ts'], {contract: 'prisma/contract.json'}))
  assert.equal(missing.presence, 'absent')
  assert.deepEqual(missing.missingInputs, ['prisma/contract.json'])
  const root = await mkdtemp(path.join(tmpdir(), 'prisma-contract-'))
  try {
    const text = await readFile(path.join(fixtures, 'shop/prisma/contract.json'), 'utf8')
    for (const file of ['a/contract.json', 'b/contract.json', 'migrations/snapshots/abc/contract.json']) {
      await mkdir(path.dirname(path.join(root, file)), {recursive: true})
      await writeFile(path.join(root, file), text)
    }
    const files = ['a/contract.json', 'b/contract.json', 'migrations/snapshots/abc/contract.json']
    await assert.rejects(
      extract({root, files, inputs: {}, trusted: false}),
      /2 Prisma contracts \(a\/contract\.json, b\/contract\.json\): name the one/u,
    )
    // Migration snapshots are Prisma's own copies, never the project's contract.
    const one = await extract({root, files: files.slice(1), inputs: {}, trusted: false})
    assert.deepEqual(one.metadata?.sources, ['b/contract.json'])
  } finally {
    await rm(root, {recursive: true, force: true})
  }
})

test('a contract format newer than the library reads, or none, is refused before anything else', () => {
  const newer = JSON.stringify({formatVersion: NEWEST_FORMAT_VERSION + 1})
  assert.throws(() => parseContract(newer, 'contract.json'), /formatVersion 2, newer than the 1 this version of Projections reads/u)
  assert.throws(() => parseContract('{"targetFamily":"sql"}', 'contract.json'), /has no formatVersion: a Prisma 8 pre-release wrote it/u)
  assert.throws(
    () =>
      parseContract(JSON.stringify({formatVersion: 1, targetFamily: 'mongo', target: 'mongo', storage: {namespaces: {}}}), 'contract.json'),
    /reads SQL contracts/u,
  )
})

test("emitting needs --trust and the project's own Prisma 8, which it never installs", async () => {
  await assert.rejects(extract(request('shop', [], {emit: true})), /run with --trust/u)
  const root = await mkdtemp(path.join(tmpdir(), 'prisma-contract-'))
  try {
    await assert.rejects(
      extract({root, files: [], inputs: {emit: true}, trusted: true}),
      /@prisma\/orm-toolchain\), which isn't installed in .*Projections installs nothing/su,
    )
  } finally {
    await rm(root, {recursive: true, force: true})
  }
})

test("numeric enum values are named, and a generator's parameters are kept", async () => {
  const shopContract = await readFile(path.join(fixtures, 'shop/prisma/contract.json'), 'utf8')
  // A numeric value set beside the shop's, and parameters on its first client-generated default.
  const text = shopContract
    .replace(/"valueSet":\s*\{(?=\s*"OrderStatus":\s*\{\s*"kind")/u, '$&"Priority": {"kind": "valueSet", "values": [1, 10]},')
    .replace(/"onCreate":\s*\{/u, '$&"params": {"size": 12},')
  const contract = parseContract(text, 'prisma/contract.json')
  const extraction = await build({contract, source: 'prisma/contract.json', emitted: false}, defaults())
  assert.deepEqual(entity(extraction, 'enum:Priority')?.data?.values, [
    {name: '1', value: 1},
    {name: '10', value: 10},
  ])
  assert.deepEqual(entity(extraction, 'column:table%3A%2Fcustomers/id')?.data?.default, {name: 'uuidv4', args: [], params: {size: 12}})
})

test('inputs.namespaces "all" keeps the default database schema in IDs', async () => {
  const files = ['prisma.config.ts', 'prisma/contract.json', 'prisma/contract.prisma']
  const named = await extract(request('shop', files, {namespaces: 'all'}))
  assert.equal(entity(named, 'table:public/customers')?.data?.namespace, 'public')
  assert.ok(entity(await extract(shop()), 'table:/customers'))
  await assert.rejects(extract(request('shop', files, {namespaces: 'some'})), /inputs\.namespaces must be one of "all", "named"/u)
  await assert.rejects(extract(request('shop', files, {snapshot: 'x'})), /inputs\.snapshot isn't an option of this extractor/u)
  await assert.rejects(
    extract(request('shop', [], {contract: 'c.json', emit: true})),
    /inputs\.emit is an alternative to inputs\.contract/u,
  )
})
