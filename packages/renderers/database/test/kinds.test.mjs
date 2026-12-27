import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {extractionModel, scheduleSteps, stepEmphasis} from '@githubnext/projections-renderer-kit'
// `npm test` compiles src/ (without the browser entry) to this cache directory first.
import {createDatabaseTransition} from '../node_modules/.cache/test/transition.js'
import {DatabaseRenderer} from '../node_modules/.cache/test/view.js'

const noop = () => undefined

const extraction = (entities, relationships) => ({protocolVersion: 0, schema: 'database/v0', entities, relationships})
const frameOf = value => createDatabaseTransition(extractionModel(value), [], {available: 1100})(1)
const markupOf = value => {
  const model = extractionModel(value)
  return renderToStaticMarkup(
    createElement(DatabaseRenderer, {
      init: {},
      model,
      comparing: false,
      progress: 1,
      highlighting: 0,
      direction: 1,
      schedule: scheduleSteps(model),
      rendererName: 'database',
      selectedId: null,
      onSelect: noop,
      onOpen: noop,
      reportSteps: noop,
      controls: {},
      declareControls: noop,
      emphasis: stepEmphasis([], 1, 0),
      onAction: () => noop,
      options: {},
      viewport: undefined,
    }),
  )
}

/** One EF Core table, as `efcore-schema` writes it: keys, indexes and checks are entities its table links to. */
function efCore() {
  const table = 'table:dbo.Products'
  const columns = ['Id', 'Sku', 'Price']
  const entities = [
    {id: table, kind: 'table', label: 'dbo.Products'},
    ...columns.map(name => ({id: `${table}:column:${name}`, kind: 'column', label: name, data: {type: 'int'}})),
    {id: `${table}:key:PK`, kind: 'primary-key', label: 'PK_Products', data: {columns: ['Id']}},
    {id: `${table}:key:AK`, kind: 'unique-key', label: 'AK_Products_Sku', data: {columns: ['Sku']}},
    {id: `${table}:check:CK`, kind: 'check-constraint', label: 'CK_Products_Price', data: {sql: '[Price] > 0'}},
  ]
  const relationships = [
    ...columns.map(name => ({id: `contains:${name}`, kind: 'contains', from: table, to: `${table}:column:${name}`})),
    ...['key:PK', 'key:AK', 'check:CK'].map(key => ({id: `constraint:${key}`, kind: 'constraint', from: table, to: `${table}:${key}`})),
    {id: 'key-column:PK', kind: 'key-column', from: `${table}:key:PK`, to: `${table}:column:Id`},
    {id: 'key-column:AK', kind: 'key-column', from: `${table}:key:AK`, to: `${table}:column:Sku`},
  ]
  return extraction(entities, relationships)
}

test("EF Core's unique keys and check constraints are key rows of their table, marked UK and CK", () => {
  const frame = frameOf(efCore())
  assert.deepEqual(frame.tags, [], 'nothing floats free')
  const [products] = frame.tables
  const keys = products.columns.filter(row => row.kind === 'key').map(row => [row.key.marker, row.key.title, row.key.text, row.key.name])
  assert.deepEqual(keys, [
    ['UK', 'Unique', 'Sku', 'AK_Products_Sku'],
    ['CK', 'Check', 'CK_Products_Price', undefined],
  ])
})

/**
 * One table with keys on expressions rather than columns, as `rails-schema` and `sql-schema` write them: an expression
 * index (`t.index "lower((name)::text)"`, `CREATE INDEX … ON entries (lower(name))`) and checks, named and unnamed.
 */
function expressionKeys() {
  const table = 'table:/entries'
  const constraint = (name, data, label = name) => ({
    id: `constraint:${table}/${data.type}/${encodeURIComponent(label)}`,
    kind: 'constraint',
    label,
    data: {table, columns: [], databaseName: name, ...data},
  })
  const entities = [
    {id: table, kind: 'table', label: 'entries'},
    {id: `column:${table}/name`, kind: 'column', label: 'name', data: {type: 'string'}},
    constraint('index_entries_on_lower_name', {type: 'index', expression: 'lower((name)::text)'}),
    constraint('entries_name_present', {type: 'check', expression: 'char_length((name)::text) > 0'}),
    constraint(null, {type: 'check', expression: 'amount > 0'}, 'check (amount > 0)'),
  ]
  const relationships = [{id: 'contains:name', kind: 'contains', from: table, to: `column:${table}/name`}]
  return extraction(entities, relationships)
}

test('a key on an expression draws the expression where the columns go, and keeps its own name', () => {
  const frame = frameOf(expressionKeys())
  assert.deepEqual(frame.tags, [], 'nothing floats free')
  const [entries] = frame.tables
  const keys = entries.columns.filter(row => row.kind === 'key').map(row => [row.key.marker, row.key.text, row.key.name])
  assert.deepEqual(keys, [
    ['IX', 'lower((name)::text)', 'index_entries_on_lower_name'],
    ['CK', 'amount > 0', undefined],
    ['CK', 'char_length((name)::text) > 0', 'entries_name_present'],
  ])
  const markup = markupOf(expressionKeys())
  assert.match(markup, /lower\(\(name\)::text\)/u)
})

/**
 * One table with partial indexes, each as its extractor writes it: Rails' `where` (`rails-schema`, as rubygems.org's
 * `index_versions_on_rubygem_id_and_position_where_latest` beside its sibling on every row), EF Core's `filter`, and
 * Django's `condition`, deconstructed at run time (`django-schema`) and read from a migration (`django-migrations`).
 */
function partialIndexes() {
  const table = 'table:/versions'
  const columns = ['rubygem_id', 'position', 'latest', 'yanked_at']
  const index = (name, data) => ({
    id: `constraint:${table}/index/${name}`,
    kind: 'constraint',
    label: name,
    data: {table, type: 'index', databaseName: name, columns: ['rubygem_id', 'position'], ...data},
  })
  const q = (shape, args, kwargs) => ({
    definition: {
      class: 'django.db.models.Index',
      args: [],
      options: {condition: {[shape]: 'django.db.models.Q', args, ...(kwargs ? {kwargs} : {})}},
    },
  })
  const entities = [
    {id: table, kind: 'table', label: 'versions'},
    ...columns.map(name => ({id: `column:${table}/${name}`, kind: 'column', label: name, data: {type: 'integer'}})),
    index('a_every_row', {}),
    index('b_where_latest', {where: '(latest = true)'}),
    index('c_filter', {filter: '[IsDeleted] = 0'}),
    index('d_condition', q('expression', [['latest', true]], {})),
    index('e_condition_migration', q('call', [['yanked_at__isnull', true]])),
    index(
      'f_condition_or',
      q(
        'expression',
        [
          ['latest', true],
          ['position', 0],
        ],
        {_connector: 'OR', _negated: true},
      ),
    ),
    index('g_condition_unread', q('expression', [['latest', {opaque: true}]], {})),
    {
      ...index('h_unique_where', {where: '(yanked_at IS NULL)'}),
      data: {table, type: 'unique', databaseName: 'h_unique_where', columns: ['rubygem_id'], where: '(yanked_at IS NULL)'},
    },
    // A migration's source text it doesn't read is drawn as written, never as a call.
    index('j_condition_source', {
      definition: {class: 'django.db.models.Index', args: [], options: {condition: {expression: 'models.Q(a=1) | models.Q(b=2)'}}},
    }),
    // Nested expressions come before lookups, as Python's arguments go; a compound one joined with ^ is grouped.
    index(
      'k_condition_and_nested',
      q(
        'expression',
        [
          ['latest', true],
          {
            expression: 'django.db.models.Q',
            args: [
              ['position', 0],
              ['position', 1],
            ],
            kwargs: {_connector: 'OR'},
          },
        ],
        {},
      ),
    ),
    index(
      'l_condition_xor',
      q(
        'expression',
        [
          {
            expression: 'django.db.models.Q',
            args: [
              ['latest', true],
              ['position', 0],
            ],
            kwargs: {_connector: 'OR'},
          },
          ['yanked_at__isnull', true],
        ],
        {_connector: 'XOR'},
      ),
    ),
    // A bound past JavaScript's range is an exact number, written as Python writes it.
    index('m_condition_exact', q('call', [['position__lt', {exactNumber: '9223372036854775807'}]])),
    // A Django check's condition is what it checks, not a predicate.
    {
      ...index('i_check', {}),
      data: {table, type: 'check', databaseName: 'i_check', columns: [], ...q('expression', [['position__gte', 0]], {})},
    },
  ]
  const relationships = columns.map(name => ({id: `contains:${name}`, kind: 'contains', from: table, to: `column:${table}/${name}`}))
  return extraction(entities, relationships)
}

test('a partial index draws its predicate after the columns it covers, apart from its sibling on every row', () => {
  const frame = frameOf(partialIndexes())
  const [versions] = frame.tables
  const keys = new Map(versions.columns.filter(row => row.kind === 'key').map(row => [row.entity.label, row.key.text]))
  assert.deepEqual(Object.fromEntries(keys), {
    a_every_row: 'rubygem_id, position',
    b_where_latest: 'rubygem_id, position WHERE (latest = true)',
    c_filter: 'rubygem_id, position WHERE [IsDeleted] = 0',
    d_condition: 'rubygem_id, position WHERE Q(latest=True)',
    e_condition_migration: 'rubygem_id, position WHERE Q(yanked_at__isnull=True)',
    f_condition_or: 'rubygem_id, position WHERE ~(Q(latest=True) | Q(position=0))',
    // A condition it can't read is left out rather than drawn wrong.
    g_condition_unread: 'rubygem_id, position',
    h_unique_where: 'rubygem_id WHERE (yanked_at IS NULL)',
    i_check: 'i_check',
    j_condition_source: 'rubygem_id, position WHERE models.Q(a=1) | models.Q(b=2)',
    k_condition_and_nested: 'rubygem_id, position WHERE Q(Q(position=0) | Q(position=1), latest=True)',
    l_condition_xor: 'rubygem_id, position WHERE (Q(latest=True) | Q(position=0)) ^ Q(yanked_at__isnull=True)',
    m_condition_exact: 'rubygem_id, position WHERE Q(position__lt=9223372036854775807)',
  })
  assert.match(markupOf(partialIndexes()), /WHERE \(latest = true\)/u)
})

/** Prisma's implicit many-to-many relations: tags on posts, and users following users. */
function prisma() {
  const table = name => ({id: `table:/${name}`, kind: 'table', label: name})
  const column = (owner, name) => ({id: `column:${owner}/${name}`, kind: 'column', label: name, data: {type: 'Int', primaryKey: true}})
  const contains = (owner, name) => ({
    id: `contains:${owner}/${name}`,
    kind: 'contains',
    from: `table:/${owner}`,
    to: `column:${owner}/${name}`,
  })
  const relation = (from, to, name) => ({
    id: `many-to-many:table:/${from}/table:/${to}/${name}`,
    kind: 'many-to-many',
    from: `table:/${from}`,
    to: `table:/${to}`,
    data: {implicit: true},
  })
  return extraction(
    [table('Post'), table('Tag'), table('User'), column('Post', 'id'), column('Tag', 'id'), column('User', 'id')],
    [
      contains('Post', 'id'),
      contains('Tag', 'id'),
      contains('User', 'id'),
      relation('Post', 'Tag', 'PostToTag'),
      relation('User', 'User', 'Follows'),
    ],
  )
}

test("Prisma's implicit many-to-many relations link their tables, with no arrowhead", () => {
  const frame = frameOf(prisma())
  assert.deepEqual(frame.tags, [], 'nothing floats free')
  const links = frame.links.map(link => [link.type, link.dependent, link.principal, link.dependentColumn, link.principalColumn])
  assert.deepEqual(links.toSorted(), [
    ['many-to-many', 'table:/Post', 'table:/Tag', undefined, undefined],
    ['many-to-many', 'table:/User', 'table:/User', undefined, undefined],
  ])
  for (const link of frame.links) assert.ok(link.points.length >= 2, `${link.key} is drawn`)
  const markup = markupOf(prisma())
  assert.match(markup, /aria-label="Many-to-many relationship between Post and Tag"/u)
  assert.match(markup, /aria-label="Many-to-many relationship between User and User"/u)
  // Neither end depends on the other, so neither gets an arrowhead.
  assert.doesNotMatch(markup, /data-head-of-link=/u)
})
