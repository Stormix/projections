import assert from 'node:assert/strict'
import {test} from 'node:test'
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
