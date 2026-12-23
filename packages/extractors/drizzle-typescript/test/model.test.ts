import assert from 'node:assert/strict'
import {test} from 'node:test'
import {model} from '../src/model.ts'
import {columnType, unqualified} from '../src/sql.ts'

test('type arguments normalize across versions without changing enum values', () => {
  assert.deepEqual(columnType('numeric(8, 2)[][]', 0), columnType('numeric(8,2)', 2))
  assert.equal(columnType("enum('a, b', 'c')", 0).type, "enum('a, b','c')")
})

test('checks keep qualifiers in strings, comments and schema-qualified references', () => {
  const suffix = ` <> 'it''s "books".title' /* "books".price */ AND "archive". "books"."id" = $tag$"books".x$tag$`
  assert.equal(unqualified('postgresql', 'books', `"books"."title"${suffix}`), `"title"${suffix}`)
  assert.equal(unqualified('mysql', 'books', "`books`.`title` <> 'it\\'s `books`.title'"), "`title` <> 'it\\'s `books`.title'")
})

test('SQLite checks and partial indexes preserve string literals after a backslash', () => {
  const sql = String.raw`"books"."sep" = '\' AND "books"."label" <> 'see "books"."x"'`
  const expected = String.raw`"sep" = '\' AND "label" <> 'see "books"."x"'`
  const at = {path: 'snapshot.json'}
  const {tables} = model('sqlite', [
    {entityType: 'tables', name: 'books', at},
    {entityType: 'checks', table: 'books', name: 'valid_label', value: sql, at},
    {entityType: 'indexes', table: 'books', name: 'label_idx', columns: [{value: 'label'}], where: sql, at},
  ])
  const constraints = tables[0]?.constraints
  assert.ok(constraints)
  assert.equal(constraints.find(item => item.data.type === 'check')?.data.expression, expected)
  assert.equal(constraints.find(item => item.data.type === 'index')?.data.where, expected)
})
